/**
 * Extension endpoint of the desktop bridge (ADR 0007). Runs in the background
 * worker and talks to the Vaultkin app over native messaging. Everything after
 * the hello is sealed end to end (src/core/bridge/session.ts) and shaped by
 * src/core/bridge/protocol.ts, so the native host only relays ciphertext.
 *
 * Trust goes both ways. The app pins this extension's key, and this extension
 * pins the app's key once the user has confirmed the pairing code here too.
 * Until then, and whenever the key changes, no vault request is sent.
 *
 * Kept in this extension's IndexedDB: its own non-extractable private key and
 * the app's public key. Nothing about vault entries is stored or cached.
 */
import {
  BridgeSession,
  connectionNonce,
  exportPublicKey,
  generateIdentity,
  pairingCode,
  pairingCommit,
  type SealedMessage,
} from "../../src/core/bridge/session";
import {
  PAIRING_TTL_MS,
  PROTOCOL_VERSION,
  answerTarget,
  parseAnswer,
  type Answer,
  type Op,
  type Requests,
} from "../../src/core/bridge/protocol";

export type BridgeState =
  | { kind: "disconnected" }
  /** The browser was not turned on in the app. */
  | { kind: "not-installed" }
  /** Registered, but the helper program could not start or stopped. */
  | { kind: "host-failed" }
  | { kind: "app-not-running" }
  | { kind: "connecting" }
  | { kind: "locked" }
  | { kind: "update-app" }
  | { kind: "update-extension" }
  | { kind: "app-changed" }
  | { kind: "unpaired" }
  | { kind: "pairing"; code: string; confirmed: boolean }
  | { kind: "rejected" }
  | { kind: "expired" }
  /** Too many pairing attempts in the last minute. */
  | { kind: "wait" }
  | { kind: "ready" };

const HOST = "com.securevault.bridge";
const REQUEST_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 5_000;
/** Passkey requests wait for the user to confirm in the app. */
const PASSKEY_TIMEOUT_MS = 120_000;

interface Pending {
  op: Op;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One native connection. Replaced as a whole; callbacks of an old one are ignored. */
interface Link {
  port: chrome.runtime.Port;
  session: BridgeSession | null;
  appPub: string;
  pending: Map<string, Pending>;
}

/**
 * This extension's identity exactly as the native host reports it to the app:
 * Chrome passes "chrome-extension://<id>/"; Firefox passes the add-on id,
 * which the host turns into "moz-extension-id:<id>" (bridge-transport.ts).
 */
export function bridgeOrigin(): string {
  const url = chrome.runtime.getURL("");
  return url.startsWith("moz-extension://") ? `moz-extension-id:${chrome.runtime.id}` : url;
}

let state: BridgeState = { kind: "disconnected" };
let link: Link | null = null;
let connecting: Promise<BridgeState> | null = null;
const listeners = new Set<(s: BridgeState) => void>();

function setState(s: BridgeState) {
  state = s;
  for (const l of [...listeners]) l(s);
}
export const getState = (): BridgeState => state;
export function onStateChange(fn: (s: BridgeState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ── Keys in IndexedDB ──────────────────────────────────────────────────────
function idb<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("securevault-bridge", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("keys", mode);
      const req = fn(tx.objectStore("keys"));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

let identity: Promise<{ keys: CryptoKeyPair; pub: string }> | null = null;
function loadIdentity() {
  identity ??= (async () => {
    let keys = await idb<CryptoKeyPair | undefined>("readonly", (s) => s.get("identity"));
    if (!keys) {
      keys = await generateIdentity();
      await idb("readwrite", (s) => s.put(keys, "identity"));
    }
    return { keys, pub: await exportPublicKey(keys.publicKey) };
  })();
  identity.catch(() => (identity = null));
  return identity;
}

const pinnedApp = () => idb<string | undefined>("readonly", (s) => s.get("app"));

/** True once the user has paired this browser, connected or not. */
export async function isPaired(): Promise<boolean> {
  return !!(await pinnedApp());
}

/** Forget the paired app, e.g. to accept a new vault after "app-changed". */
export async function forgetApp(): Promise<void> {
  disconnect();
  await idb("readwrite", (s) => s.delete("app"));
}

// ── Connection ────────────────────────────────────────────────────────────
function drop(l: Link, next: BridgeState) {
  if (link !== l) return;
  link = null;
  for (const p of l.pending.values()) {
    clearTimeout(p.timer);
    p.reject(new Error("disconnected"));
  }
  l.pending.clear();
  l.port.disconnect();
  setState(next);
}

export function disconnect(): void {
  if (link) drop(link, { kind: "disconnected" });
  else setState({ kind: "disconnected" });
}

/** What a failed native connection means, across browsers' wordings. */
export function stateForPortError(message: string): BridgeState["kind"] {
  if (/host not found|forbidden|no such native application|permission to use native/i.test(message))
    return "not-installed";
  return /failed to start|host has exited|error when communicating|unexpected error/i.test(message)
    ? "host-failed"
    : "disconnected";
}

/** Connect if needed. Parallel callers share one attempt. */
export function connect(): Promise<BridgeState> {
  if (link && !connecting) return Promise.resolve(state);
  connecting ??= openLink().finally(() => (connecting = null));
  return connecting;
}

async function openLink(): Promise<BridgeState> {
  const own = await loadIdentity();
  setState({ kind: "connecting" });
  const ownNonce = connectionNonce();
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch {
    setState({ kind: "not-installed" });
    return state;
  }
  const l: Link = { port, session: null, appPub: "", pending: new Map() };
  link = l;

  const settled = new Promise<void>((resolve) => {
    const off = onStateChange((s) => {
      if (s.kind === "connecting") return;
      off();
      clearTimeout(timer);
      resolve();
    });
    const timer = setTimeout(() => drop(l, { kind: "disconnected" }), CONNECT_TIMEOUT_MS);
  });

  port.onDisconnect.addListener((p) => {
    const message =
      chrome.runtime.lastError?.message ??
      (p as unknown as { error?: { message?: string } } | undefined)?.error?.message ??
      "";
    drop(l, { kind: stateForPortError(message) } as BridgeState);
  });
  port.onMessage.addListener((raw: unknown) => {
    if (link !== l) return;
    const m = (raw ?? {}) as {
      t?: string;
      v?: number;
      code?: string;
      locked?: boolean;
      pub?: string;
      nonce?: string;
      m?: SealedMessage;
    };
    if (m.t === "sealed") return void onSealed(l, m.m);
    if (m.t === "error" && m.code === "app-not-running")
      return drop(l, { kind: "app-not-running" });
    if (m.t === "error" && m.code === "update-extension")
      return drop(l, { kind: "update-extension" });
    if (m.t !== "hello" || l.session || l.appPub) return;
    if (m.locked) return drop(l, { kind: "locked" });
    if (m.v !== PROTOCOL_VERSION) return drop(l, { kind: "update-app" });
    if (!m.pub || !m.nonce) return drop(l, { kind: "disconnected" });
    l.appPub = m.pub;
    onHello(l, own, ownNonce, m.nonce).catch(() => drop(l, { kind: "disconnected" }));
  });

  port.postMessage({ t: "hello", v: PROTOCOL_VERSION, pub: own.pub, nonce: ownNonce });
  await settled;
  return state;
}

async function onHello(
  l: Link,
  own: { keys: CryptoKeyPair; pub: string },
  ownNonce: string,
  appNonce: string,
) {
  const pinned = await pinnedApp();
  if (pinned && pinned !== l.appPub) return drop(l, { kind: "app-changed" });
  l.session = await BridgeSession.establish(own.keys, own.pub, l.appPub, "extension", {
    extension: ownNonce,
    app: appNonce,
  });
  if (link !== l) return;
  // Only an answer sealed with the pinned app's key can make this "ready".
  const s = await send(l, "status", {});
  if (link !== l) return;
  if (!s.ok) return drop(l, { kind: s.error === "locked" ? "locked" : "disconnected" });
  if (pinned && !s.paired) await idb("readwrite", (st) => st.delete("app")); // removed in the app
  setState({ kind: pinned && s.paired ? "ready" : "unpaired" });
}

// ── Requests ──────────────────────────────────────────────────────────────
async function send<K extends Op>(
  l: Link,
  op: K,
  body: Requests[K],
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Answer<K>> {
  if (!l.session) throw new Error("not-ready");
  const id = crypto.randomUUID();
  const sealed = await l.session.seal({ ...body, id, op });
  if (link !== l) throw new Error("disconnected");
  return new Promise<Answer<K>>((resolve, reject) => {
    const timer = setTimeout(() => {
      l.pending.delete(id); // a late answer finds nobody and is ignored
      reject(new Error("timeout"));
    }, timeoutMs);
    l.pending.set(id, { op, resolve: resolve as (v: unknown) => void, reject, timer });
    l.port.postMessage({ t: "sealed", m: sealed });
  });
}

async function onSealed(l: Link, m: SealedMessage | undefined) {
  if (!l.session || !m) return;
  let raw: unknown;
  try {
    raw = await l.session.open(m);
  } catch {
    return drop(l, { kind: "disconnected" }); // tampered or replayed
  }
  const target = answerTarget(raw);
  const p = target && l.pending.get(target.id);
  if (!target || !p) return;
  l.pending.delete(target.id);
  clearTimeout(p.timer);
  try {
    if (target.op !== p.op) throw new Error("Answer for another operation");
    p.resolve(parseAnswer(p.op, raw));
  } catch (e) {
    p.reject(e as Error);
    drop(l, { kind: "disconnected" });
  }
}

/** Ask the paired, unlocked app. Rejects in every other state. */
export async function request<K extends Op>(op: K, body: Requests[K]): Promise<Answer<K>> {
  const l = link;
  if (state.kind !== "ready" || !l) throw new Error("not-ready");
  const timeout = op.startsWith("passkey-") ? PASSKEY_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
  const a = await send(l, op, body, timeout);
  if (!a.ok && a.error === "locked") drop(l, { kind: "locked" });
  return a;
}

// ── Pairing ───────────────────────────────────────────────────────────────
let attempt: { link: Link; here: boolean; inApp: boolean } | null = null;

async function finishPairing() {
  const a = attempt;
  if (!a || !a.here || !a.inApp || link !== a.link) return;
  attempt = null;
  await idb("readwrite", (s) => s.put(a.link.appPub, "app"));
  if (link === a.link) setState({ kind: "ready" });
}

let starting: Promise<string> | null = null;

/** Start pairing; returns the code to compare with the one in the app. */
export function pair(): Promise<string> {
  if (state.kind === "pairing") return Promise.resolve(state.code);
  return (starting ??= startPairing().finally(() => (starting = null)));
}

async function startPairing(): Promise<string> {
  const l = link;
  if (!l || !["unpaired", "rejected", "expired", "wait"].includes(state.kind))
    throw new Error(`cannot pair in state ${state.kind}`);
  const { pub } = await loadIdentity();
  const keys = { appPub: l.appPub, extPub: pub };
  const nonce = connectionNonce();
  const committed = await send(l, "pair-commit", { commit: await pairingCommit(keys, nonce) });
  if (!committed.ok) {
    if (committed.error === "too-many" && link === l) setState({ kind: "wait" });
    throw new Error(committed.error);
  }
  const code = await pairingCode(keys, bridgeOrigin(), { extension: nonce, app: committed.nonce });
  if (link !== l) throw new Error("disconnected");

  const mine = { link: l, here: false, inApp: false };
  attempt = mine;
  setState({ kind: "pairing", code, confirmed: false });
  const fail = (kind: "rejected" | "expired") => {
    if (attempt !== mine) return;
    attempt = null;
    if (link === l) setState({ kind });
  };
  // The code is only good for one minute, whichever side is still waiting.
  const timer = setTimeout(() => fail("expired"), PAIRING_TTL_MS + 5_000);
  send(l, "pair-reveal", { nonce }, PAIRING_TTL_MS + 5_000).then(
    (r) => {
      if (!r.ok) {
        clearTimeout(timer);
        return fail(r.error === "expired" ? "expired" : "rejected");
      }
      if (attempt !== mine) return;
      mine.inApp = true;
      return finishPairing();
    },
    () => fail("expired"),
  );
  return code;
}

/** The user says the app shows the same code. */
export async function confirmPairing(): Promise<void> {
  if (!attempt || state.kind !== "pairing") return;
  attempt.here = true;
  setState({ ...state, confirmed: true });
  await finishPairing();
}
