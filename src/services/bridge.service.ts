/**
 * @file src/services/bridge.service.ts
 * App (renderer) endpoint of the browser-extension bridge (ADR 0007).
 *
 * Per relay connection:
 *   ext → {t:"hello", v, pub, nonce}   app → {t:"hello", v, pub, nonce} or locked
 *   then only {t:"sealed", m} both ways: requests and answers as defined in
 *   core/bridge/protocol.ts, matched by request id.
 *
 * Pairing runs inside the sealed channel: commit, reveal, then the user
 * compares the code and approves here. An unpaired extension can do nothing
 * else. Lists carry no secrets; a password is sent for one login at a time,
 * after the user picked it. All connections are closed on lock (invariant 4).
 */
import { useVaultStore } from "../store/vault.store";
import { useUIStore } from "../store/ui.store";
import {
  BridgeSession,
  connectionNonce,
  exportPublicKey,
  importPublicKey,
  pairingCode,
  pairingCommit,
  type SealedMessage,
} from "../core/bridge/session";
import {
  MAX_LOGINS,
  MAX_PAIRING_ATTEMPTS,
  PAIRING_TTL_MS,
  PROTOCOL_VERSION,
  UNPAIRED_OPS,
  parseRequest,
  requestTarget,
  type Answer,
  type AnyRequest,
  type LoginSummary,
  type Op,
} from "../core/bridge/protocol";
import { isStrongMatch, matchSite } from "../core/site/match";
import { generateTOTP } from "../core/totp/totp";
import type { PairedExtension, VaultBridge, VaultEntry } from "../core/vault/schema";
import { ClipboardService } from "./clipboard.service";
import { handlePasskeyCreate, handlePasskeyGet } from "./passkey.service";
import {
  handleLoginStatus,
  handleKeepGenerated,
  handleNeverSave,
  handleSaveLogin,
} from "./login-capture.service";

type Transport = NonNullable<NonNullable<Window["electron"]>["bridge"]>;

interface Conn {
  origin: string;
  appNonce: string;
  extPub?: string;
  session?: BridgeSession;
  /** lastSeenAt is written once per connection, after a sealed message proved the key. */
  seen?: boolean;
  /** Aborted when the connection is gone; closes prompts that belong to it. */
  gone: AbortController;
  /** Set by pair-commit, used once by pair-reveal. */
  pairing?: { commit: string; nonce: string; startedAt: number };
  /** Answers the waiting pair-reveal request. */
  answerPairing?: (a: Answer<"pair-reveal">) => void;
}

export interface PairingPrompt {
  connId: number;
  origin: string;
  code: string;
}

/** Chrome/Edge/Brave origin, or a Firefox add-on id as reported by the host. */
const ORIGIN_RE = /^(chrome-extension:\/\/[a-p]{32}\/|moz-extension-id:[\w.@{}-]{3,80})$/;
const conns = new Map<number, Conn>();
/** When recent pairing attempts started, over all connections. */
let pairingAttempts: number[] = [];
let transport: Transport | null = null;

function savedHost(url: string | undefined): string {
  try {
    return new URL(url?.includes("://") ? url : `https://${url}`).host;
  } catch {
    return "";
  }
}

/** Logins a page may be offered, without secrets; strong matches first. */
export function credentialsForUrl(entries: VaultEntry[], pageUrl: string): LoginSummary[] {
  return entries
    .filter((e) => e.type === "login")
    .map((e) => ({ e, match: matchSite(e.url, pageUrl) }))
    .filter(({ match }) => match !== "none")
    .map(({ e, match }) => ({
      id: e.id,
      title: e.title.slice(0, 1024),
      username: (e.username ?? "").slice(0, 1024),
      site: savedHost(e.url),
      hasTotp: !!e.totpSecret,
      exactHost: isStrongMatch(match),
    }))
    .sort((a, b) => Number(b.exactHost) - Number(a.exactHost))
    .slice(0, MAX_LOGINS);
}

/** The entry, if this page may have it. A weak match needs the user's confirmation. */
export function entryForPage(
  entries: VaultEntry[],
  req: { url: string; entry: string; confirmed: boolean },
): VaultEntry | null {
  const e = entries.find((x) => x.id === req.entry && x.type === "login");
  if (!e) return null;
  const match = matchSite(e.url, req.url);
  return isStrongMatch(match) || (match !== "none" && req.confirmed) ? e : null;
}

let creating: Promise<VaultBridge> | null = null;

/** The app's key, made on first use. Parallel callers share one. */
async function createBridge(): Promise<VaultBridge> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const bridge: VaultBridge = {
    appPublicKey: await exportPublicKey(pair.publicKey),
    appPrivateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
    paired: [],
  };
  // The vault may have been edited or locked while the key was being made.
  const { vault } = useVaultStore.getState();
  if (!vault) throw new Error("locked");
  if (vault.bridge) return vault.bridge;
  useVaultStore.setState({ vault: { ...vault, bridge }, isDirty: true });
  return bridge;
}

async function ensureIdentity(): Promise<{ bridge: VaultBridge; keys: CryptoKeyPair }> {
  const bridge =
    useVaultStore.getState().vault?.bridge ??
    (await (creating ??= createBridge().finally(() => (creating = null))));
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    bridge.appPrivateJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  return { bridge, keys: { privateKey, publicKey: await importPublicKey(bridge.appPublicKey) } };
}

function send(connId: number, msg: object) {
  void transport?.send(connId, msg);
}

function updatePaired(mutate: (b: VaultBridge) => VaultBridge) {
  const { vault } = useVaultStore.getState();
  if (!vault?.bridge) return;
  useVaultStore.setState({ vault: { ...vault, bridge: mutate(vault.bridge) }, isDirty: true });
}

const isConn = (c: Conn) => (p: PairedExtension) =>
  p.origin === c.origin && p.publicKey === c.extPub && p.protocol === PROTOCOL_VERSION;

/** Looked up every time, so removing a browser takes effect at once. */
const isPaired = (c: Conn): boolean =>
  !!useVaultStore.getState().vault?.bridge?.paired.some(isConn(c));

function pairingAllowed(): boolean {
  const now = Date.now();
  pairingAttempts = pairingAttempts.filter((t) => now - t < 60_000);
  if (pairingAttempts.length >= MAX_PAIRING_ATTEMPTS) return false;
  pairingAttempts.push(now);
  return true;
}

const fail = (error: string) => ({ ok: false as const, error });

const currentCode = (secret: string, e: VaultEntry) =>
  generateTOTP(secret, {
    algorithm: e.totpAlgorithm,
    digits: e.totpDigits,
    period: e.totpPeriod,
  });

async function handleRequest(connId: number, c: Conn, req: AnyRequest): Promise<Answer<Op>> {
  const { vault } = useVaultStore.getState();
  if (!vault) return fail("locked");
  if (!isPaired(c) && !UNPAIRED_OPS.has(req.op)) return fail("not-paired");
  switch (req.op) {
    case "status":
      return { ok: true, paired: isPaired(c) };
    case "lock": {
      const { lockApplication } = await import("../store");
      setTimeout(() => void lockApplication("manual"), 50); // let this answer out first
      return { ok: true };
    }
    case "pair-commit":
      // Also for a paired browser: it asks again when its own side was not finished.
      if (!pairingAllowed()) return fail("too-many");
      c.pairing = { commit: req.commit, nonce: connectionNonce(), startedAt: Date.now() };
      return { ok: true, nonce: c.pairing.nonce };
    case "pair-reveal":
      return askToPair(connId, c, req.nonce);
    case "list-for-site":
      return { ok: true, logins: credentialsForUrl(vault.entries, req.url) };
    case "reveal-for-fill": {
      const e = entryForPage(vault.entries, req);
      if (!e) return fail("not-found");
      return { ok: true, username: e.username ?? "", password: e.password ?? "" };
    }
    case "totp": {
      const e = entryForPage(vault.entries, req);
      if (!e?.totpSecret) return fail("not-found");
      const { code, remaining } = await currentCode(e.totpSecret, e);
      return { ok: true, code, remaining };
    }
    case "copy-secret": {
      const e = entryForPage(vault.entries, req);
      if (!e) return fail("not-found");
      const value =
        req.field !== "totp"
          ? e[req.field]
          : e.totpSecret && (await currentCode(e.totpSecret, e)).code;
      if (!value) return fail("not-found");
      return (await ClipboardService.copy(value)) ? { ok: true } : fail("clipboard-busy");
    }
    case "login-status":
      return handleLoginStatus(req);
    case "save-login":
      return handleSaveLogin(req);
    case "never-save":
      return handleNeverSave(req);
    case "keep-generated":
      return handleKeepGenerated(req);
    case "passkey-create":
      return handlePasskeyCreate(req, c.gone.signal);
    case "passkey-get":
      return handlePasskeyGet(req, c.gone.signal);
  }
}

async function askToPair(
  connId: number,
  c: Conn,
  extNonce: string,
): Promise<Answer<"pair-reveal">> {
  const attempt = c.pairing;
  c.pairing = undefined; // one use
  const appPub = useVaultStore.getState().vault?.bridge?.appPublicKey;
  if (!attempt || !appPub || !c.extPub) return fail("bad-request");
  if (Date.now() - attempt.startedAt > PAIRING_TTL_MS) return fail("expired");
  const keys = { appPub, extPub: c.extPub };
  if ((await pairingCommit(keys, extNonce)) !== attempt.commit) return fail("bad-request");
  const code = await pairingCode(keys, c.origin, { extension: extNonce, app: attempt.nonce });
  // One prompt at a time, and only while the connection is still there.
  if (useUIStore.getState().pairingPrompt || conns.get(connId) !== c) return fail("busy");

  return new Promise((resolve) => {
    const answer = (a: Answer<"pair-reveal">) => {
      clearTimeout(timer);
      c.answerPairing = undefined;
      if (useUIStore.getState().pairingPrompt?.connId === connId)
        useUIStore.getState().setPairingPrompt(null);
      resolve(a);
    };
    const timer = setTimeout(() => answer(fail("expired")), PAIRING_TTL_MS);
    c.answerPairing = answer;
    useUIStore.getState().setPairingPrompt({ connId, origin: c.origin, code });
  });
}

type Frame = { t?: unknown; v?: unknown; pub?: unknown; nonce?: unknown; m?: unknown };

async function onHello(connId: number, c: Conn, m: Frame) {
  const drop = () => void transport?.close(connId);
  if (c.extPub) return drop(); // one hello per connection
  if (m.v !== PROTOCOL_VERSION)
    return send(connId, { t: "error", v: PROTOCOL_VERSION, code: "update-extension" });
  if (typeof m.pub !== "string" || typeof m.nonce !== "string" || m.nonce.length > 64)
    return drop();
  const extPub = m.pub;
  const extNonce = m.nonce;
  c.extPub = extPub;
  try {
    await importPublicKey(extPub);
  } catch {
    return drop();
  }
  if (!useVaultStore.getState().vault)
    return send(connId, { t: "hello", v: PROTOCOL_VERSION, locked: true });

  const identity = await ensureIdentity().catch(() => null);
  if (!identity) return drop(); // locked meanwhile
  const { bridge, keys } = identity;
  const session = await BridgeSession.establish(keys, bridge.appPublicKey, extPub, "app", {
    extension: extNonce,
    app: c.appNonce,
  });
  if (conns.get(connId) !== c) return; // closed or locked meanwhile
  c.session = session;
  send(connId, {
    t: "hello",
    v: PROTOCOL_VERSION,
    locked: false,
    pub: bridge.appPublicKey,
    nonce: c.appNonce,
  });
}

async function onFrame(connId: number, origin: string, msg: unknown) {
  if (!ORIGIN_RE.test(origin)) return void transport?.close(connId);
  const m = (msg ?? {}) as Frame;
  let c = conns.get(connId);
  if (!c) {
    c = { origin, appNonce: connectionNonce(), gone: new AbortController() };
    conns.set(connId, c);
  }
  if (m.t === "hello") return onHello(connId, c, m);
  const { session } = c;
  if (m.t !== "sealed" || !session) return void transport?.close(connId);

  let raw: unknown;
  try {
    raw = await session.open(m.m as SealedMessage);
  } catch {
    return void transport?.close(connId); // tampered or replayed
  }
  const target = requestTarget(raw);
  if (!target) return void transport?.close(connId);
  if (!c.seen && isPaired(c)) {
    c.seen = true;
    const lastSeenAt = new Date().toISOString();
    updatePaired((b) => ({
      ...b,
      paired: b.paired.map((p) => (isConn(c)(p) ? { ...p, lastSeenAt } : p)),
    }));
  }
  const req = parseRequest(raw);
  const answer = req
    ? await handleRequest(connId, c, req).catch(() => fail("failed"))
    : fail("bad-request");
  if (conns.get(connId) !== c) return; // closed or locked while waiting
  send(connId, { t: "sealed", m: await session.seal({ ...answer, ...target }) });
}

/** A connection is gone: forget it and whatever waits on it. */
function forget(connId: number) {
  const c = conns.get(connId);
  conns.delete(connId);
  c?.gone.abort();
  c?.answerPairing?.(fail("cancelled"));
}

function closeWhere(test: (c: Conn) => boolean) {
  for (const [id, c] of [...conns]) {
    if (!test(c)) continue;
    void transport?.close(id);
    forget(id);
  }
}

export const BridgeService = {
  /** Start listening for relayed extension connections (desktop app only). */
  start(): () => void {
    const t = window.electron?.bridge;
    if (!t) return () => {};
    transport = t;
    const offFrame = t.onFrame(({ connId, origin, msg }) => void onFrame(connId, origin, msg));
    const offClosed = t.onClosed(forget);
    return () => {
      offFrame();
      offClosed();
      transport = null;
    };
  },

  /** The user answered this prompt. An answer to one that is gone does nothing. */
  async resolvePairing(prompt: PairingPrompt, accept: boolean): Promise<void> {
    if (useUIStore.getState().pairingPrompt !== prompt) return;
    useUIStore.getState().setPairingPrompt(null);
    const c = conns.get(prompt.connId);
    if (!c?.extPub || !c.answerPairing) return;
    if (accept) {
      const paired: PairedExtension = {
        origin: c.origin,
        publicKey: c.extPub,
        pairedAt: new Date().toISOString(),
        protocol: PROTOCOL_VERSION,
      };
      updatePaired((b) => ({
        ...b,
        // Other browsers and profiles share the origin but have their own key.
        paired: [
          ...b.paired.filter((p) => p.origin !== paired.origin || p.publicKey !== paired.publicKey),
          paired,
        ],
      }));
    }
    c.answerPairing(accept ? { ok: true } : fail("rejected"));
  },

  unpair({ origin, publicKey }: Pick<PairedExtension, "origin" | "publicKey">): void {
    updatePaired((b) => ({
      ...b,
      paired: b.paired.filter((p) => p.origin !== origin || p.publicKey !== publicKey),
    }));
    closeWhere((c) => c.origin === origin && c.extPub === publicKey);
  },

  /** Lock teardown (invariant 4): drop every session and pending prompt. */
  onLock(): void {
    closeWhere(() => true);
    pairingAttempts = []; // every code is void now, and unlocking takes the password
    useUIStore.getState().setPairingPrompt(null);
    // A passkey prompt open at lock time is answered "cancelled".
    const pk = useUIStore.getState().passkeyPrompt;
    if (pk?.kind === "create") pk.resolve(false);
    else if (pk?.kind === "get") pk.resolve(null);
  },
};
