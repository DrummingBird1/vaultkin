/**
 * The extension's bridge client and background worker against the app's real
 * BridgeService, joined by an in-memory native port. Hostile cases use a fake
 * app that speaks the same protocol but misbehaves. No crypto is mocked.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  BridgeSession,
  connectionNonce,
  exportPublicKey,
  generateIdentity,
  type SealedMessage,
} from "../../src/core/bridge/session";
import { createDefaultVaultData } from "../../src/core/vault/vault-types";
import type { VaultEntry } from "../../src/core/vault/schema";
import { useVaultStore } from "../../src/store/vault.store";
import { useUIStore } from "../../src/store/ui.store";
import { BridgeService } from "../../src/services/bridge.service";
import { ClipboardService } from "../../src/services/clipboard.service";

type Client = typeof import("../../extension/src/desktop-bridge");
type Any = Record<string, unknown>;
type Listener = (m: unknown) => void;

const ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";
const EXT = "abcdefghijklmnopabcdefghijklmnop";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function until(test: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (test()) return;
    await tick(5);
  }
  throw new Error(`Timed out: ${what}`);
}

const entry = (id: string, url: string, over: Partial<VaultEntry> = {}): VaultEntry => ({
  id,
  type: "login",
  title: id,
  url,
  username: `${id}-user`,
  password: `${id}-password`,
  category: "websites",
  tags: [],
  favorite: false,
  customFields: [],
  ...over,
});

/** Native port; `app` gets what the extension sends. */
function makePort(app: (m: Any, reply: (x: unknown) => void, close: () => void) => void) {
  const onMessage: Listener[] = [];
  const onDisconnect: Listener[] = [];
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    onDisconnect.forEach((l) => l(undefined));
  };
  const sent: Any[] = [];
  return {
    sent,
    close,
    isOpen: () => open,
    onMessage: { addListener: (l: Listener) => onMessage.push(l) },
    onDisconnect: { addListener: (l: Listener) => onDisconnect.push(l) },
    disconnect: () => (open = false),
    postMessage: (m: Any) => {
      sent.push(m);
      const reply = (x: unknown) => open && onMessage.forEach((l) => l(x));
      setTimeout(() => open && app(m, reply, close), 0);
    },
  };
}
type Port = ReturnType<typeof makePort>;

// ── The real app behind the port ──────────────────────────────────────────
let stopApp: () => void = () => {};
let toApp: (f: { connId: number; origin: string; msg: unknown }) => void;
let ports: Map<number, { port: Port; reply: (x: unknown) => void }>;
let nextConn = 1;
/** The relay tells the app that the newest connection is gone. */
let closePort: () => void;

function startApp() {
  ports = new Map();
  let closed: (id: number) => void = () => {};
  (window as unknown as { electron: unknown }).electron = {
    bridge: {
      onFrame: (l: typeof toApp) => ((toApp = l), () => {}),
      onClosed: (l: typeof closed) => ((closed = l), () => {}),
      send: async (id: number, msg: unknown) => (ports.get(id)?.reply(msg), true),
      close: async (id: number) => {
        ports.get(id)?.port.close();
        closed(id);
      },
    },
  };
  closePort = () => closed(nextConn - 1);
  stopApp = BridgeService.start();
}

function appPort(tamper?: (m: Any, connId: number) => void): Port {
  const connId = nextConn++;
  const port = makePort((m, reply) => {
    ports.set(connId, { port, reply });
    toApp({ connId, origin: ORIGIN, msg: m });
    tamper?.(m, connId);
  });
  return port;
}

function setVault(entries: VaultEntry[]) {
  useVaultStore.setState({ vault: { ...createDefaultVaultData(), schemaVersion: 2, entries } });
}

// ── The extension ─────────────────────────────────────────────────────────
let connectNative: () => Port;
let lastError: { message: string } | undefined;

async function loadClient(): Promise<Client> {
  vi.resetModules();
  return import("../../extension/src/desktop-bridge");
}

/** The user's click in the app's pairing dialog. */
async function answerPrompt(accept: boolean) {
  const prompt = useUIStore.getState().pairingPrompt;
  if (prompt) await BridgeService.resolvePairing(prompt, accept);
}

async function paired(make: () => Port = () => appPort()): Promise<Client> {
  connectNative = make;
  const c = await loadClient();
  await c.connect();
  await pairWith(c);
  return c;
}

async function pairWith(c: Client) {
  await c.pair();
  await until(() => !!useUIStore.getState().pairingPrompt, "app prompt");
  await answerPrompt(true);
  await c.confirmPairing();
  await until(() => c.getState().kind === "ready", "ready");
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  lastError = undefined;
  setVault([
    entry("one", "https://one.example", { totpSecret: "JBSWY3DPEHPK3PXP" }),
    entry("two", "https://two.example"),
    entry("port", "https://one.example:8443"),
  ]);
  useUIStore.setState({ pairingPrompt: null, passkeyPrompt: null });
  startApp();
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      getManifest: () => ({ version: "0.9.0" }),
      id: EXT,
      getURL: (p = "") => ORIGIN + p,
      get lastError() {
        return lastError;
      },
      connectNative: () => connectNative(),
    },
  };
});
afterEach(() => {
  BridgeService.onLock();
  stopApp();
  vi.restoreAllMocks();
});

describe("pairing", () => {
  it("shows the same code on both sides and needs both confirmations", async () => {
    const port = appPort();
    connectNative = () => port;
    const c = await loadClient();
    expect((await c.connect()).kind).toBe("unpaired");
    const code = await c.pair();
    await until(() => !!useUIStore.getState().pairingPrompt, "app prompt");
    expect(useUIStore.getState().pairingPrompt?.code).toBe(code);

    await answerPrompt(true);
    await tick(50);
    expect(c.getState().kind).toBe("pairing"); // the app alone is not enough
    expect(await c.isPaired()).toBe(false);
    await expect(c.request("list-for-site", { url: "https://one.example" })).rejects.toThrow();

    await c.confirmPairing();
    expect(c.getState().kind).toBe("ready");
    // After the hello nothing is readable.
    expect(port.sent.slice(1).every((m) => m.t === "sealed")).toBe(true);
  });

  it("confirming in the extension alone is not enough", async () => {
    connectNative = () => appPort();
    const c = await loadClient();
    await c.connect();
    await c.pair();
    await c.confirmPairing();
    await tick(50);
    expect(c.getState()).toMatchObject({ kind: "pairing", confirmed: true });
    await until(() => !!useUIStore.getState().pairingPrompt, "app prompt");
    await answerPrompt(false);
    await until(() => c.getState().kind === "rejected", "rejected");
    expect(await c.isPaired()).toBe(false);
    expect(useVaultStore.getState().vault?.bridge?.paired).toEqual([]);
  });

  it("the code expires in the app", async () => {
    connectNative = () => appPort();
    const c = await loadClient();
    await c.connect();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const p = c.pair();
      await vi.advanceTimersByTimeAsync(50);
      // The pairing handshake does real WebCrypto work, which is slower on
      // Windows runners: wait on wall-clock time (performance.now is not faked),
      // not on a fixed number of turns.
      const deadline = performance.now() + 10_000;
      while (!useUIStore.getState().pairingPrompt && performance.now() < deadline) {
        await vi.advanceTimersByTimeAsync(5);
        await new Promise((r) => setImmediate(r));
      }
      await p;
      expect(useUIStore.getState().pairingPrompt).not.toBeNull();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(useUIStore.getState().pairingPrompt).toBeNull();
      await answerPrompt(true);
    } finally {
      vi.useRealTimers();
    }
    await until(() => c.getState().kind === "expired", "expired");
    expect(useVaultStore.getState().vault?.bridge?.paired).toEqual([]);
  });

  it("reconnects without a code after a worker restart", async () => {
    await paired();
    const c = await loadClient();
    expect((await c.connect()).kind).toBe("ready");
  });

  it("stops when another app key answers, until the user accepts it", async () => {
    await paired();
    const v = useVaultStore.getState().vault!;
    useVaultStore.setState({ vault: { ...v, bridge: undefined } }); // another vault
    const c = await loadClient();
    expect((await c.connect()).kind).toBe("app-changed");
    await expect(c.request("list-for-site", { url: "https://one.example" })).rejects.toThrow();
    await c.forgetApp();
    expect((await c.connect()).kind).toBe("unpaired");
  });

  it("removing the browser in the app means a new code", async () => {
    const first = await paired();
    BridgeService.unpair(useVaultStore.getState().vault!.bridge!.paired[0]);
    await until(() => first.getState().kind === "disconnected", "dropped");
    const c = await loadClient();
    expect((await c.connect()).kind).toBe("unpaired");
    expect(await c.isPaired()).toBe(false);
  });

  it("a pairing from the previous protocol is not accepted", async () => {
    await paired();
    const v = useVaultStore.getState().vault!;
    const old = v.bridge!.paired.map(({ protocol: _, ...p }) => p);
    useVaultStore.setState({ vault: { ...v, bridge: { ...v.bridge!, paired: old } } });
    expect((await (await loadClient()).connect()).kind).toBe("unpaired");
  });
});

describe("pairing under attack or cut short", () => {
  /** A local program that speaks the protocol to the real app. */
  async function program(connId: number) {
    const id = await generateIdentity();
    const pub = await exportPublicKey(id.publicKey);
    const inbox: Any[] = [];
    const port = makePort(() => {});
    ports.set(connId, { port, reply: (x) => inbox.push(x as Any) });
    const next = async () => {
      await until(() => inbox.length > 0, "an answer");
      return inbox.shift()!;
    };
    const tell = (msg: unknown) => toApp({ connId, origin: ORIGIN, msg });
    const nonce = connectionNonce();
    tell({ t: "hello", v: 2, pub, nonce });
    const hello = await next();
    const s = await BridgeSession.establish(id, pub, hello.pub as string, "extension", {
      extension: nonce,
      app: hello.nonce as string,
    });
    const ask = async (body: Any) => {
      tell({ t: "sealed", m: await s.seal({ ...body, id: crypto.randomUUID() }) });
      return (await s.open((await next()).m as SealedMessage)) as Any;
    };
    return { ask, port, keys: { appPub: hello.pub as string, extPub: pub } };
  }

  it("gives only a few tries a minute at the code, over all connections", async () => {
    const [a, b] = [await program(901), await program(902)];
    let nonces = 0;
    for (let i = 0; i < 40; i++)
      if ((await (i % 2 ? a : b).ask({ op: "pair-commit", commit: "x" })).ok) nonces++;
    expect(nonces).toBe(5);
    expect(useUIStore.getState().pairingPrompt).toBeNull();

    connectNative = () => appPort();
    const c = await loadClient();
    await c.connect();
    await expect(c.pair()).rejects.toThrow("too-many");
    expect(c.getState().kind).toBe("wait");
  });

  it("an approval counts only for the prompt that was on screen", async () => {
    await paired();
    const p = await program(903);
    const { pairingCommit } = await import("../../src/core/bridge/session");
    const start = async () => {
      const nonce = connectionNonce();
      await p.ask({ op: "pair-commit", commit: await pairingCommit(p.keys, nonce) });
      return p.ask({ op: "pair-reveal", nonce });
    };
    const first = start();
    await until(() => !!useUIStore.getState().pairingPrompt, "first prompt");
    const shown = useUIStore.getState().pairingPrompt!;
    await BridgeService.resolvePairing(shown, false);
    await first;
    const second = start();
    await until(() => !!useUIStore.getState().pairingPrompt, "second prompt");
    await BridgeService.resolvePairing(shown, true); // the second half of a double click
    expect(useUIStore.getState().pairingPrompt).not.toBeNull();
    expect(useVaultStore.getState().vault!.bridge!.paired).toHaveLength(1);
    await answerPrompt(false);
    expect(await second).toMatchObject({ ok: false, error: "rejected" });
  });

  it("can be repeated when only the app had approved", async () => {
    connectNative = () => appPort();
    const c = await loadClient();
    await c.connect();
    await c.pair();
    await until(() => !!useUIStore.getState().pairingPrompt, "app prompt");
    await answerPrompt(true);
    c.disconnect(); // the browser was closed before its own confirmation
    await paired();
    expect(useVaultStore.getState().vault!.bridge!.paired).toHaveLength(1);
  });

  it("two clicks on Connect are one attempt", async () => {
    connectNative = () => appPort();
    const c = await loadClient();
    await c.connect();
    const codes = await Promise.all([c.pair(), c.pair()]);
    expect(codes[0]).toBe(codes[1]);
    await until(() => !!useUIStore.getState().pairingPrompt, "app prompt");
    expect(c.getState()).toMatchObject({ kind: "pairing", code: codes[0] });
  });

  it("keeps two browsers with the same extension id apart", async () => {
    const chrome = await paired();
    const list = { url: "https://one.example" };
    globalThis.indexedDB = new IDBFactory(); // another browser, another key
    const edge = await paired();
    const all = useVaultStore.getState().vault!.bridge!.paired;
    expect(all).toHaveLength(2);
    expect(await chrome.request("list-for-site", list)).toMatchObject({ ok: true });
    BridgeService.unpair(all[0]);
    await expect(chrome.request("list-for-site", list)).rejects.toThrow();
    expect(await edge.request("list-for-site", list)).toMatchObject({ ok: true });
  });

  it("a lock during the very first connection stays locked", async () => {
    const real = crypto.subtle.exportKey.bind(crypto.subtle);
    let locked = false;
    vi.spyOn(crypto.subtle, "exportKey").mockImplementation((async (f: "jwk", k: CryptoKey) => {
      if (f === "jwk" && k.type === "private" && !locked) {
        locked = true;
        useVaultStore.setState({ vault: null });
        BridgeService.onLock();
      }
      return real(f, k);
    }) as never);
    connectNative = () => appPort();
    await (await loadClient()).connect();
    await tick(50);
    expect(locked).toBe(true);
    expect(useVaultStore.getState().vault).toBeNull();
  });
});

describe("a hostile app", () => {
  /** Completes the handshake with its own key, then runs `onRequest`. */
  async function hostile(
    onRequest: (req: Any, seal: (x: unknown) => Promise<void>, raw: (x: unknown) => void) => void,
  ) {
    const id = await generateIdentity();
    const pub = await exportPublicKey(id.publicKey);
    const seen: Any[] = [];
    return {
      seen,
      port: () => {
        let s: BridgeSession;
        return makePort(async (m, reply) => {
          if (m.t === "hello") {
            const nonce = connectionNonce();
            s = await BridgeSession.establish(id, pub, m.pub as string, "app", {
              extension: m.nonce as string,
              app: nonce,
            });
            return reply({ t: "hello", v: 2, locked: false, pub, nonce, paired: true });
          }
          const req = (await s.open(m.m as SealedMessage)) as Any;
          seen.push(req);
          onRequest(req, async (x) => reply({ t: "sealed", m: await s.seal(x) }), reply);
        });
      },
    };
  }

  it("can't make itself trusted by saying it is paired", async () => {
    const h = await hostile((req, seal, raw) => {
      raw({ t: "pair-result", ok: true });
      void seal({ id: req.id, op: req.op, ok: true, paired: true });
    });
    connectNative = h.port;
    const c = await loadClient();
    await c.connect();
    await tick(50);
    expect(c.getState().kind).toBe("unpaired");
    await expect(
      c.request("save-login", { url: "https://a.example", username: "u", password: "p" }),
    ).rejects.toThrow();
    expect(h.seen.map((r) => r.op)).toEqual(["status"]);
  });

  it("gets nothing from an extension paired with another app", async () => {
    await paired();
    const h = await hostile(() => {});
    connectNative = h.port;
    const c = await loadClient();
    expect((await c.connect()).kind).toBe("app-changed");
    expect(h.seen).toEqual([]);
  });

  it("loses the connection when it answers with another operation", async () => {
    const h = await hostile((req, seal) => void seal({ id: req.id, op: "totp", ok: true }));
    connectNative = h.port;
    const c = await loadClient();
    expect((await c.connect()).kind).toBe("disconnected");
  });
});

describe("answers belong to their requests", () => {
  it("in any order, with late and unknown answers in between", async () => {
    // A relay that holds the app's sealed answers can't reorder them (counter),
    // so the app itself answers in random order here.
    const id = await generateIdentity();
    const pub = await exportPublicKey(id.publicKey);
    let s: BridgeSession;
    let reply: (x: unknown) => void;
    const held: Any[] = [];
    let pairNonce = "";
    const answer = async (req: Any, body: Any) =>
      reply({ t: "sealed", m: await s.seal({ id: req.id, op: req.op, ok: true, ...body }) });
    connectNative = () =>
      makePort(async (m, r) => {
        reply = r;
        if (m.t === "hello") {
          const nonce = connectionNonce();
          s = await BridgeSession.establish(id, pub, m.pub as string, "app", {
            extension: m.nonce as string,
            app: nonce,
          });
          return r({ t: "hello", v: 2, locked: false, pub, nonce });
        }
        const req = (await s.open(m.m as SealedMessage)) as Any;
        if (req.op === "status") return answer(req, { paired: false });
        if (req.op === "pair-commit")
          return answer(req, { nonce: (pairNonce = connectionNonce()) });
        if (req.op === "pair-reveal") return answer(req, {});
        held.push(req);
      });
    const c = await loadClient();
    await c.connect();
    await c.pair();
    expect(pairNonce).not.toBe("");
    await c.confirmPairing();
    await until(() => c.getState().kind === "ready", "ready");

    for (let round = 0; round < 15; round++) {
      const asked = Array.from({ length: 20 }, (_, i) => `https://s${round}-${i}.example`);
      const answers = asked.map((url) =>
        c.request("reveal-for-fill", { url, entry: "x", confirmed: false }),
      );
      await until(() => held.length === asked.length, "requests");
      const order = held.splice(0).sort(() => Math.random() - 0.5);
      for (const req of order) {
        if (Math.random() < 0.2) await answer({ id: crypto.randomUUID(), op: req.op }, {});
        await answer(req, { username: "", password: req.url as string });
        if (Math.random() < 0.2) await answer(req, { username: "", password: "late copy" });
      }
      const got = await Promise.all(answers);
      expect(got.map((g) => g.ok && g.password)).toEqual(asked);
    }
    expect(c.getState().kind).toBe("ready");
  });
});

describe("requests to the real app", () => {
  it("lists without secrets, then reveals one login for its own site only", async () => {
    const c = await paired();
    const list = await c.request("list-for-site", { url: "https://one.example/login" });
    expect(JSON.stringify(list)).not.toContain("password");
    expect(list.ok && list.logins.map((l) => [l.id, l.exactHost])).toEqual([
      ["one", true],
      ["port", false],
    ]);
    const ask = (url: string, e: string, confirmed = false) =>
      c.request("reveal-for-fill", { url, entry: e, confirmed });
    expect(await ask("https://one.example/", "one")).toEqual({
      ok: true,
      username: "one-user",
      password: "one-password",
    });
    const no = { ok: false, error: "not-found" };
    expect(await ask("https://two.example/", "one", true)).toEqual(no);
    expect(await ask("http://one.example/", "one", true)).toEqual(no);
    expect(await ask("https://one.example/", "port")).toEqual(no);
    expect(await ask("https://one.example/", "port", true)).toMatchObject({ ok: true });
    expect(
      await c.request("totp", { url: "https://two.example", entry: "one", confirmed: true }),
    ).toEqual(no);
  });

  it("copies through the app and reports a failed copy", async () => {
    const c = await paired();
    const copy = vi.spyOn(ClipboardService, "copy").mockResolvedValueOnce(true);
    const req = { url: "https://one.example", entry: "one", confirmed: true } as const;
    expect(await c.request("copy-secret", { ...req, field: "password" })).toEqual({ ok: true });
    expect(copy).toHaveBeenCalledWith("one-password");
    copy.mockResolvedValueOnce(false);
    expect(await c.request("copy-secret", { ...req, field: "username" })).toEqual({
      ok: false,
      error: "clipboard-busy",
    });
  });

  it("a replayed frame closes the connection", async () => {
    let replay = false;
    const c = await paired(() =>
      appPort((m, connId) => {
        if (replay && m.t === "sealed") toApp({ connId, origin: ORIGIN, msg: m });
      }),
    );
    replay = true;
    await c.request("list-for-site", { url: "https://one.example" }).catch(() => null);
    await until(() => c.getState().kind === "disconnected", "dropped");
  });

  it("a request it can't read gets an answer and costs nothing else", async () => {
    const c = await paired();
    const url = `https://one.example/${"a".repeat(5000)}`;
    expect(await c.request("list-for-site", { url })).toEqual({ ok: false, error: "bad-request" });
    expect(c.getState().kind).toBe("ready");
  });

  it("locking the app drops the connection and the request in flight", async () => {
    const c = await paired();
    const p = c.request("list-for-site", { url: "https://one.example" });
    BridgeService.onLock();
    await expect(p).rejects.toThrow();
    expect(c.getState().kind).toBe("disconnected");
    useVaultStore.setState({ vault: null });
    expect((await c.connect()).kind).toBe("locked");
  });

  it("parallel callers share one connection", async () => {
    await paired();
    let opened = 0;
    connectNative = () => (opened++, appPort());
    const c = await loadClient();
    const states = await Promise.all([c.connect(), c.connect(), c.connect()]);
    expect(states.map((s) => s.kind)).toEqual(["ready", "ready", "ready"]);
    expect(opened).toBe(1);
  });

  it.each([
    ["Specified native messaging host not found.", "not-installed"],
    ["Access to the specified native messaging host is forbidden.", "not-installed"],
    ["Failed to start native messaging host.", "host-failed"],
    ["Native host has exited.", "host-failed"],
    ["No such native application com.securevault.bridge", "not-installed"],
    ["Something else went wrong", "disconnected"],
  ])("%s → %s", async (message, kind) => {
    connectNative = () => {
      const port = makePort(() => {
        lastError = { message };
        port.close();
      });
      return port;
    };
    expect((await (await loadClient()).connect()).kind).toBe(kind);
  });

  it("refuses an app that speaks an older protocol", async () => {
    connectNative = () =>
      makePort((_m, reply) => reply({ t: "hello", locked: false, pub: "x", nonce: "y" }));
    expect((await (await loadClient()).connect()).kind).toBe("update-app");
  });
});

describe("passkeys", () => {
  const site = { origin: "https://one.example", rpId: "one.example", userVerification: "" };
  const create = { ...site, userHandle: "dTE", userName: "u", userDisplayName: "" };
  const prompt = () => useUIStore.getState().passkeyPrompt;
  const UV = 0x04;
  const flags = (authData: string) => Buffer.from(authData, "base64url")[32];

  it("never claim user verification, and tell 'excluded' only after approval", async () => {
    const c = await paired();
    const p = c.request("passkey-create", { ...create, exclude: [] });
    await until(() => !!prompt(), "create prompt");
    (prompt() as { resolve: (v: boolean) => void }).resolve(true);
    const made = await p;
    if (!made.ok) throw new Error(made.error);
    expect(flags(made.authenticatorData) & UV).toBe(0);

    const again = c.request("passkey-create", { ...create, exclude: [made.credentialId] });
    await until(() => !!prompt(), "second prompt");
    (prompt() as { resolve: (v: boolean) => void }).resolve(false);
    expect(await again).toEqual({ ok: false, error: "cancelled" });

    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge: "eA", origin: site.origin }),
    ).toString("base64url");
    const get = c.request("passkey-get", { ...site, clientDataJSON, allow: [] });
    await until(() => !!prompt(), "get prompt");
    (prompt() as { resolve: (v: string) => void }).resolve(made.credentialId);
    const got = await get;
    expect(got.ok && flags(got.authenticatorData) & UV).toBe(0);
  });

  it("a question closes with its connection", async () => {
    const c = await paired();
    const p = c.request("passkey-create", { ...create, exclude: [] });
    await until(() => !!prompt(), "create prompt");
    const shown = prompt() as { resolve: (v: boolean) => void };
    c.disconnect();
    closePort();
    await expect(p).rejects.toThrow();
    await until(() => !prompt(), "prompt closed");
    shown.resolve(true); // too late
    await tick(50);
    const { entries } = useVaultStore.getState().vault!;
    expect(entries.some((e) => e.passkeys?.length)).toBe(false);
  });

  it("refuse required verification and shared or foreign RP IDs", async () => {
    const c = await paired();
    const ask = (over: Any) =>
      c.request("passkey-create", { ...create, exclude: [], ...over } as never);
    expect(await ask({ userVerification: "required" })).toEqual({
      ok: false,
      error: "uv-required",
    });
    const security = { ok: false, error: "security" };
    expect(await ask({ rpId: "two.example" })).toEqual(security);
    expect(await ask({ origin: "https://alice.github.io", rpId: "github.io" })).toEqual(security);
    expect(await ask({ origin: "https://shop.com.tr", rpId: "com.tr" })).toEqual(security);
  });
});

describe("background worker", () => {
  let onSites: Any[] = [];
  let opened: string[] = [];
  let badges: string[] = [];
  let told: Array<[number, string]> = [];
  let installed: (d: { reason: string }) => void = () => {};

  type Send = (msg: Any, sender?: Any) => Promise<unknown>;
  async function worker(make: () => Port): Promise<{ send: Send; c: Client }> {
    connectNative = make;
    vi.resetModules();
    let handler: (m: Any, s: Any, r: (x: unknown) => void) => boolean = () => false;
    const chrome = (globalThis as unknown as { chrome: Any }).chrome;
    (chrome.runtime as Any).onMessage = { addListener: (h: typeof handler) => (handler = h) };
    chrome.tabs = {
      onRemoved: { addListener: () => {} },
      get: async () => ({ url: "https://one.example/" }),
      query: async () => [{ id: 7 }],
      sendMessage: async (id: number, m: Any) => void told.push([id, m.type as string]),
      create: async (o: Any) => void opened.push(o.url as string),
    };
    onSites = [];
    opened = [];
    badges = [];
    told = [];
    chrome.action = { setBadgeText: async (b: { text: string }) => void badges.push(b.text) };
    chrome.scripting = {
      getRegisteredContentScripts: async () => onSites,
      registerContentScripts: async (list: Any[]) => void onSites.push(...list),
      unregisterContentScripts: async () => void (onSites = []),
      executeScript: async () => {},
    };
    (chrome.runtime as Any).onInstalled = { addListener: (h: typeof installed) => (installed = h) };
    (chrome.runtime as Any).onStartup = { addListener: () => {} };
    chrome.storage = { local: { get: async () => ({}) } };
    const c = await import("../../extension/src/desktop-bridge");
    await import("../../extension/src/background");
    const page = {
      id: EXT,
      url: "https://one.example/",
      frameId: 0,
      tab: { id: 1, url: "https://one.example/" },
    };
    // As content.ts does, every message says which origin its document has.
    const send: Send = (msg, sender = page) =>
      new Promise((r) =>
        handler({ origin: new URL(sender.url as string).origin, ...msg }, sender, r),
      );
    return { send, c };
  }
  const capture = { type: "SV_CAPTURE", username: "new", password: "typed-secret" };

  it("runs on sites only while paired, and opens the welcome page once", async () => {
    const { send, c } = await worker(() => appPort());
    installed({ reason: "install" });
    installed({ reason: "update" });
    await send({ type: "SV_FIND_FOR_URL" });
    expect(c.getState().kind).toBe("unpaired");
    expect(onSites).toEqual([]);
    expect(opened).toHaveLength(1);

    await pairWith(c);
    await vi.waitFor(() => expect(onSites).toHaveLength(1));
    // Removed in the app: the next connection finds out.
    BridgeService.unpair(useVaultStore.getState().vault!.bridge!.paired[0]);
    await vi.waitFor(() => expect(c.getState().kind).not.toBe("ready"));
    await c.connect();
    await vi.waitFor(() => expect(onSites).toEqual([]));
    // Scripts already running in open tabs stop too.
    await vi.waitFor(() => expect(told).toEqual([[7, "SV_STOP"]]));
  });

  it("a login in a frame makes the page itself ask", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    const frame = {
      id: EXT,
      url: "https://one.example/",
      frameId: 3,
      tab: { id: 1, url: "https://one.example/" },
    };
    await send(capture, frame);
    await vi.waitFor(() => expect(told).toEqual([[1, "SV_OFFER_SAVE"]]), { timeout: 4000 });
  });

  it("a login nobody was seen to enter never replaces a saved password", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    const entry = useVaultStore.getState().vault!.entries.find((e) => e.url?.includes("one."))!;
    const changed = { ...capture, username: entry.username, password: "from-the-page" };
    await send({ ...changed, unsure: true });
    expect(await send({ type: "SV_PENDING_CAPTURE" })).toBeNull();
    await send(changed);
    expect(await send({ type: "SV_PENDING_CAPTURE" })).toMatchObject({ status: "changed" });
    await send({ ...capture, username: "someone-new", unsure: true });
    expect(await send({ type: "SV_PENDING_CAPTURE" })).toMatchObject({ status: "new" });
  });

  it("a generated password is kept in the vault at once", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    expect(await send({ type: "SV_KEEP_GENERATED", password: "made-1" })).toMatchObject({
      ok: true,
    });
    expect(useVaultStore.getState().vault!.bridge!.generated).toMatchObject([
      { site: "one.example", password: "made-1" },
    ]);
  });

  it("keeps no typed password without a paired app", async () => {
    const { send } = await worker(() => appPort());
    expect(await send(capture)).toEqual({ ok: false });
    expect(await send({ type: "SV_PENDING_CAPTURE" })).toBeNull();
  });

  it("offers a submitted login, and forgets it when the app locks", async () => {
    await paired();
    const { send, c } = await worker(() => appPort());
    expect(await send(capture)).toEqual({ ok: true });
    expect(await send({ type: "SV_PENDING_CAPTURE" })).toEqual({
      id: expect.any(String),
      status: "new",
      username: "new",
      site: "one.example",
    });
    BridgeService.onLock();
    await c.connect();
    expect(c.getState().kind).toBe("ready");
    expect(await send({ type: "SV_SAVE_LOGIN" })).toEqual({ ok: false });
  });

  it("sends a page secrets only for the login it picked", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    const list = await send({ type: "SV_FIND_FOR_URL", url: "https://two.example" });
    expect(list).toMatchObject({ state: "ready", crossSite: null });
    expect(JSON.stringify(list)).not.toContain("password");
    expect(JSON.stringify(list)).not.toContain("two"); // a page can't name its own URL
    expect(await send({ type: "SV_REVEAL", entry: "two" })).toBeNull();
    expect(await send({ type: "SV_REVEAL", entry: "one" })).toEqual({
      username: "one-user",
      password: "one-password",
    });
  });

  it("a foreign frame needs the confirming click", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    const frame = {
      id: EXT,
      url: "https://one.example/",
      frameId: 4,
      tab: { id: 1, url: "https://evil.example/" },
    };
    const anc = ["https://evil.example"];
    expect(await send({ type: "SV_REVEAL", entry: "one", ancestors: anc }, frame)).toBeNull();
    expect(
      await send({ type: "SV_REVEAL", entry: "one", ancestors: anc, confirmed: true }, frame),
    ).toMatchObject({ password: "one-password" });
  });

  it("pages can't use the popup's messages, and passkeys are off", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    for (const type of ["SV_DESKTOP_PAIR", "SV_DESKTOP_LOCK", "SV_COPY", "SV_GET_ALL"])
      expect(await send({ type, entry: "one", field: "password" })).toBeNull();
    expect(
      await send({
        type: "SV_PASSKEY",
        kind: "create",
        options: { challenge: "eA", rpId: "one.example", user: { id: "eA", name: "u" } },
      }),
    ).toBeNull();
    expect(useUIStore.getState().passkeyPrompt).toBeNull();
  });

  const popup = { id: EXT, url: `${ORIGIN}popup/popup.html` };

  it("a login in two steps can be saved from the popup", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    await send({ type: "SV_USERNAME", username: "octo" });
    await send({ ...capture, username: "" });
    await send({ type: "SV_PENDING_CAPTURE" }); // the page where it can't ask by itself
    expect(badges.at(-1)).toBe("+");
    const asked = (await send({ type: "SV_PENDING_CAPTURE", tabId: 1 }, popup)) as Any;
    expect(asked).toMatchObject({ status: "new", username: "octo" });
    expect(await send({ type: "SV_SAVE_LOGIN", tabId: 1, id: asked.id }, popup)).toEqual({
      ok: true,
    });
    expect(badges.at(-1)).toBe("");
    expect(useVaultStore.getState().vault!.entries.at(-1)).toMatchObject({
      username: "octo",
      password: "typed-secret",
    });
  });

  it("'never here' is kept in the vault and stops the question", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    await send(capture);
    const asked = (await send({ type: "SV_PENDING_CAPTURE" })) as Any;
    expect(await send({ type: "SV_NEVER_SAVE", id: "another" })).toEqual({ ok: false });
    expect(await send({ type: "SV_NEVER_SAVE", id: asked.id })).toEqual({ ok: true });
    expect(useVaultStore.getState().vault!.bridge!.neverSave).toEqual(["one.example"]);
    await send(capture);
    expect(await send({ type: "SV_PENDING_CAPTURE" })).toBeNull();
    expect(useVaultStore.getState().vault!.entries).toHaveLength(3);
  });

  it("an answer about one login never saves another", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    await send(capture);
    const asked = (await send({ type: "SV_PENDING_CAPTURE" })) as Any;
    // Neither a frame from elsewhere...
    const ad = {
      id: EXT,
      url: "https://ads.example/",
      frameId: 7,
      tab: { id: 1, url: "https://one.example/" },
    };
    await send({ ...capture, username: "ad", password: "ad-password" }, ad);
    expect(await send({ type: "SV_PENDING_CAPTURE" })).toEqual(asked);
    // ...nor a later login in the page changes what the button does.
    await send({ ...capture, username: "later" });
    expect(await send({ type: "SV_SAVE_LOGIN", id: asked.id })).toEqual({ ok: false });
    expect(useVaultStore.getState().vault!.entries).toHaveLength(3);
    const now = (await send({ type: "SV_PENDING_CAPTURE" })) as Any;
    expect(now.username).toBe("later");
    expect(await send({ type: "SV_SAVE_LOGIN", id: now.id })).toEqual({ ok: true });
    expect(useVaultStore.getState().vault!.entries.at(-1)).toMatchObject({
      username: "later",
      url: "https://one.example",
    });
  });

  it("works on pages with very long addresses, and keeps the path from the app", async () => {
    await paired();
    const { send, c } = await worker(() => appPort());
    const url = `https://one.example/sso?SAMLRequest=${"x".repeat(8000)}`;
    const page = { id: EXT, url, frameId: 0, tab: { id: 1, url } };
    expect(await send({ type: "SV_REVEAL", entry: "one" }, page)).toMatchObject({
      password: "one-password",
    });
    expect(c.getState().kind).toBe("ready");
  });

  it("gives nothing to a sandboxed document on the same address", async () => {
    await paired();
    const { send } = await worker(() => appPort());
    const url = "https://one.example/";
    const top = { id: EXT, url, frameId: 0, tab: { id: 1, url } };
    const ask = { type: "SV_REVEAL", entry: "one", confirmed: true };
    expect(await send(ask, { ...top, origin: "null" })).toBeNull();
    expect(await send({ ...ask, origin: "null" }, top)).toBeNull(); // Firefox reports no origin
    expect(await send(ask, { ...top, origin: "https://one.example" })).not.toBeNull();
  });
});
