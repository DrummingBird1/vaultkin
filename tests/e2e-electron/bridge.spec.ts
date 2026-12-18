/**
 * Electron E2E for the extension bridge (ADR 0007), without a real browser:
 * the test spawns the relay exactly as Chrome would (Vaultkin executable +
 * extension origin argument, native-messaging stdio framing) and plays the
 * extension's side with the same protocol code the extension bundles.
 */
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { randomUUID } from "crypto";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";
import {
  BridgeSession,
  connectionNonce,
  exportPublicKey,
  generateIdentity,
  pairingCode,
  pairingCommit,
  type SealedMessage,
} from "../../src/core/bridge/session";

/** A frame from the app, as the extension sees it. */
type Frame = { t?: string; pub?: string; nonce?: string; m?: SealedMessage; [k: string]: unknown };

const root = path.resolve(__dirname, "..", "..");
const electronBin = createRequire(__filename)("electron") as unknown as string;
const MASTER = "correct-horse-battery-staple-77!";
const EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";

// Isolated bridge socket for this test run (the real app uses a per-OS-user one).
const SOCKET =
  process.platform === "win32"
    ? String.raw`\\.\pipe\sv-e2e-` + `${process.pid}-${Date.now()}`
    : path.join(os.tmpdir(), `sv-e2e-${process.pid}-${Date.now()}.sock`);
const HOST_JS = path.join(root, "build", "electron", "bridge-host.js");
const STANDALONE_HOST = path.join(
  root,
  "build",
  "bridge-host",
  `vaultkin-bridge-host${process.platform === "win32" ? ".exe" : ""}`,
);

let app: ElectronApplication;
let win: Page;
let profile: string;

/** A fake browser: speaks native messaging to the relay over stdio. */
class FakeBrowser {
  private proc: ChildProcessWithoutNullStreams;
  private buf = Buffer.alloc(0);
  private waiters: Array<(m: unknown) => void> = [];
  private queue: unknown[] = [];
  closed = false;

  /** `args`: what the browser passes — Chrome: the origin; Firefox: manifest path + add-on id. */
  constructor(origin: string | string[]) {
    // Exactly what the browser runs: the standalone host shipped in release
    // builds when it has been built (pnpm build:bridge-host), otherwise the
    // dev wrapper's Electron in Node mode + bridge-host.js.
    const args = [origin].flat();
    this.proc = fs.existsSync(STANDALONE_HOST)
      ? spawn(STANDALONE_HOST, args, { env: { ...process.env, SV_BRIDGE_SOCKET: SOCKET } })
      : spawn(electronBin, [HOST_JS, ...args], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", SV_BRIDGE_SOCKET: SOCKET },
        });
    this.proc.stdout.on("data", (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      while (this.buf.length >= 4) {
        const len = this.buf.readUInt32LE(0);
        if (this.buf.length < 4 + len) break;
        const msg = JSON.parse(this.buf.subarray(4, 4 + len).toString("utf8"));
        this.buf = this.buf.subarray(4 + len);
        const w = this.waiters.shift();
        if (w) w(msg);
        else this.queue.push(msg);
      }
    });
    this.proc.on("exit", () => (this.closed = true));
  }
  send(msg: unknown) {
    const body = Buffer.from(JSON.stringify(msg));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    this.proc.stdin.write(Buffer.concat([head, body]));
  }
  next(timeout = 15_000): Promise<Frame> {
    if (this.queue.length) return Promise.resolve(this.queue.shift() as Frame);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout waiting for frame")), timeout);
      this.waiters.push((m) => {
        clearTimeout(t);
        resolve(m as Frame);
      });
    });
  }
  kill() {
    this.proc.kill();
  }
}

/** Seal one request with a fresh id. */
async function ask(b: FakeBrowser, s: BridgeSession, body: Record<string, unknown>) {
  const id = randomUUID();
  b.send({ t: "sealed", m: await s.seal({ ...body, id }) });
  return id;
}
/** The answer to the only open request, checked against it. */
async function answer(b: FakeBrowser, s: BridgeSession, id: string) {
  const r = (await s.open((await b.next()).m!)) as Record<string, unknown>;
  expect(r.id).toBe(id);
  const rest = { ...r };
  delete rest.id;
  delete rest.op;
  return rest;
}
/** Commit and reveal; returns the code and the id of the waiting request. */
async function startPairing(
  b: FakeBrowser,
  s: BridgeSession,
  keys: { appPub: string; extPub: string },
  origin: string,
) {
  const nonce = connectionNonce();
  const commit = await pairingCommit(keys, nonce);
  const c = await answer(b, s, await ask(b, s, { op: "pair-commit", commit }));
  const code = await pairingCode(keys, origin, { extension: nonce, app: c.nonce as string });
  return { code, id: await ask(b, s, { op: "pair-reveal", nonce }) };
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "sv-bridge-"));
  app = await electron.launch({
    args: [root, `--user-data-dir=${profile}`],
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: "http://localhost:5173",
      SV_NO_DEVTOOLS: "1",
      SV_BRIDGE_SOCKET: SOCKET,
      SV_BROWSER_EXTENSION: "1",
    },
  });
  win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
  fs.rmSync(profile, { recursive: true, force: true });
});

test("a locked vault answers hello with locked", async () => {
  // First run: no vault yet → still "locked" from the bridge's point of view.
  const ext = await generateIdentity();
  const b = new FakeBrowser(EXT_ORIGIN);
  b.send({ t: "hello", v: 2, pub: await exportPublicKey(ext.publicKey), nonce: connectionNonce() });
  expect(await b.next()).toEqual({ t: "hello", v: 2, locked: true });
  b.kill();
});

test("pair with numeric comparison, then fetch only this site's credentials", async () => {
  // Create a vault and one login in the app.
  await win.getByRole("button", { name: /create.*vault/i }).click();
  await win.getByLabel(/^master password/i).fill(MASTER);
  await win.getByLabel(/confirm/i).fill(MASTER);
  await win.getByRole("button", { name: /^create vault$/i }).click();
  await win.getByRole("button", { name: /skip for now/i }).click({ timeout: 45_000 });
  await win.keyboard.press("Control+N");
  const d = win.getByRole("dialog");
  await d.getByLabel(/title/i).fill("GitHub");
  await d.getByLabel(/username/i).fill("octo");
  await d.getByLabel(/^url$/i).fill("https://github.com");
  await d.locator('input[type="password"]').first().fill("gh-secret-pw-123");
  await d.getByRole("button", { name: /^add entry$/i }).click();

  const ext = await generateIdentity();
  const extPub = await exportPublicKey(ext.publicKey);
  const extNonce = connectionNonce();
  const b = new FakeBrowser(EXT_ORIGIN);
  b.send({ t: "hello", v: 2, pub: extPub, nonce: extNonce });
  const hello = await b.next();
  expect(hello).toMatchObject({ t: "hello", locked: false });

  // Not paired yet: sealed requests are refused.
  const session = await BridgeSession.establish(ext, extPub, hello.pub!, "extension", {
    extension: extNonce,
    app: hello.nonce!,
  });
  const url = "https://github.com/login";
  expect(await answer(b, session, await ask(b, session, { op: "list-for-site", url }))).toEqual({
    ok: false,
    error: "not-paired",
  });

  // Pairing: the app shows a code; it must equal the one the extension computes.
  const pairing = await startPairing(b, session, { appPub: hello.pub!, extPub }, EXT_ORIGIN);
  const dialog = win.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  const shown = (await dialog.locator("p.font-mono").innerText()).replace(/\s/g, "");
  expect(shown).toBe(pairing.code);
  await dialog.getByRole("button", { name: /codes match/i }).click();
  expect(await answer(b, session, pairing.id)).toEqual({ ok: true });

  // A list without secrets for github.com, nothing for another site.
  const list = await answer(b, session, await ask(b, session, { op: "list-for-site", url }));
  expect(list).toEqual({
    ok: true,
    logins: [
      {
        id: expect.any(String),
        title: "GitHub",
        username: "octo",
        site: "github.com",
        hasTotp: false,
        exactHost: true,
      },
    ],
  });
  const entry = (list.logins as Array<{ id: string }>)[0].id;
  const reveal = (page: string) => ({
    op: "reveal-for-fill",
    url: page,
    entry,
    confirmed: true,
  });
  expect(await answer(b, session, await ask(b, session, reveal(url)))).toEqual({
    ok: true,
    username: "octo",
    password: "gh-secret-pw-123",
  });
  const evil = "https://github.com.evil.example/login";
  expect(
    await answer(b, session, await ask(b, session, { op: "list-for-site", url: evil })),
  ).toEqual({ ok: true, logins: [] });
  expect(await answer(b, session, await ask(b, session, reveal(evil)))).toEqual({
    ok: false,
    error: "not-found",
  });

  // Copying goes through the app's own clipboard.
  const copy = { op: "copy-secret", url, entry, confirmed: true, field: "password" };
  expect(await answer(b, session, await ask(b, session, copy))).toEqual({ ok: true });

  // ── Passkeys: create, then sign in; the app asks every time ──────────────
  const origin = "https://login.example.com";
  let pending: string;
  pending = await ask(b, session, {
    op: "passkey-create",
    origin,
    rpId: "login.example.com",
    userHandle: "dXNlci0x",
    userName: "octo@example.com",
    exclude: [],
  });
  const pkDialog = win.getByRole("dialog", { name: /save a passkey/i });
  await expect(pkDialog).toBeVisible();
  await pkDialog.getByRole("button", { name: /save passkey/i }).click();
  const created = (await answer(b, session, pending)) as Record<string, string> & {
    ok: boolean;
  };
  expect(created.ok).toBe(true);
  expect(created.attestationObject.length).toBeGreaterThan(100);

  const clientData = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge: "c2lnbi1pbg", origin, crossOrigin: false }),
  ).toString("base64url");
  pending = await ask(b, session, {
    op: "passkey-get",
    origin,
    rpId: "login.example.com",
    clientDataJSON: clientData,
    allow: [],
  });
  const getDialog = win.getByRole("dialog", { name: /sign in with a passkey/i });
  await expect(getDialog).toBeVisible();
  await expect(getDialog.getByText("octo@example.com")).toBeVisible();
  await getDialog.getByRole("button", { name: /^sign in$/i }).click();
  const assertion = (await answer(b, session, pending)) as Record<string, string> & {
    ok: boolean;
  };
  expect(assertion).toMatchObject({
    ok: true,
    credentialId: created.credentialId,
    userHandle: "dXNlci0x",
  });

  // Verify like a relying party would: signature over authData || SHA-256(clientData).
  const { webcrypto } = await import("crypto");
  const pub = await webcrypto.subtle.importKey(
    "spki",
    Buffer.from(created.publicKeySpki, "base64url"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const authData = Buffer.from(assertion.authenticatorData, "base64url");
  const cdHash = Buffer.from(
    await webcrypto.subtle.digest("SHA-256", Buffer.from(clientData, "base64url")),
  );
  const der = Buffer.from(assertion.signature, "base64url");
  const rLen = der[3];
  const r = der.subarray(4, 4 + rLen);
  const s = der.subarray(6 + rLen);
  const raw = Buffer.concat([
    Buffer.alloc(32 - Math.min(32, r.length)),
    r.subarray(-32),
    Buffer.alloc(32 - Math.min(32, s.length)),
    s.subarray(-32),
  ]);
  expect(
    await webcrypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pub,
      raw,
      Buffer.concat([authData, cdHash]),
    ),
  ).toBe(true);

  // Refusals: RP ID not matching the page, client data naming another origin.
  pending = await ask(b, session, {
    op: "passkey-create",
    origin,
    rpId: "evil.example",
    userHandle: "eA",
    userName: "x",
    exclude: [],
  });
  expect(await answer(b, session, pending)).toEqual({ ok: false, error: "security" });
  const forged = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge: "eA", origin: "https://evil.example" }),
  ).toString("base64url");
  pending = await ask(b, session, {
    op: "passkey-get",
    origin,
    rpId: "login.example.com",
    clientDataJSON: forged,
    allow: [],
  });
  expect(await answer(b, session, pending)).toEqual({ ok: false, error: "security" });

  // A replayed frame drops the connection.
  const replay = await session.seal({ op: "status", id: randomUUID() });
  b.send({ t: "sealed", m: replay });
  await session.open((await b.next()).m!);
  b.send({ t: "sealed", m: replay });
  await expect.poll(() => b.closed, { timeout: 10_000 }).toBe(true);
});

test("Firefox: the host reports the add-on id and pairing codes still match", async () => {
  const FF_ID = "{40652986-4543-48c0-97f0-dd0ae5279fb6}";
  const ext = await generateIdentity();
  const extPub = await exportPublicKey(ext.publicKey);
  const b = new FakeBrowser([String.raw`C:\fake\com.securevault.bridge.json`, FF_ID]);
  const extNonce = connectionNonce();
  b.send({ t: "hello", v: 2, pub: extPub, nonce: extNonce });
  const hello = await b.next();
  expect(hello).toMatchObject({ t: "hello", locked: false });
  const session = await BridgeSession.establish(ext, extPub, hello.pub!, "extension", {
    extension: extNonce,
    app: hello.nonce!,
  });
  const origin = `moz-extension-id:${FF_ID}`;
  const pairing = await startPairing(b, session, { appPub: hello.pub!, extPub }, origin);
  const dialog = win.getByRole("alertdialog");
  await expect(dialog).toContainText(`Firefox · ${FF_ID}`);
  const shown = (await dialog.locator("p.font-mono").innerText()).replace(/\s/g, "");
  // The extension computes the code with bridgeOrigin() = "moz-extension-id:<id>".
  expect(shown).toBe(pairing.code);
  await dialog.getByRole("button", { name: /reject/i }).click();
  expect(await answer(b, session, pairing.id)).toEqual({ ok: false, error: "rejected" });
  b.kill();
});

test("a different key for the same origin is not trusted; locking closes sessions", async () => {
  // Impostor: same origin, new key pair → not paired.
  const mallory = await generateIdentity();
  const malloryPub = await exportPublicKey(mallory.publicKey);
  const nonce = connectionNonce();
  const m = new FakeBrowser(EXT_ORIGIN);
  m.send({ t: "hello", v: 2, pub: malloryPub, nonce });
  const hi = await m.next();
  const s = await BridgeSession.establish(mallory, malloryPub, hi.pub!, "extension", {
    extension: nonce,
    app: hi.nonce!,
  });
  expect(await answer(m, s, await ask(m, s, { op: "status" }))).toEqual({
    ok: true,
    paired: false,
  });
  m.kill();

  // Lock: an open connection is closed by the app.
  const ext = await generateIdentity();
  const b = new FakeBrowser(EXT_ORIGIN);
  b.send({ t: "hello", v: 2, pub: await exportPublicKey(ext.publicKey), nonce: connectionNonce() });
  await b.next();
  await win.keyboard.press("Control+L");
  await expect.poll(() => b.closed, { timeout: 10_000 }).toBe(true);
});
