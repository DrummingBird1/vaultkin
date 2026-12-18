/**
 * Vaultkin background worker (MV3). Connects content scripts and the popup to
 * the desktop app (desktop-bridge.ts). It holds no vault data: each action asks
 * the app for exactly what it needs, and a password travels only after the user
 * picked a login, to the one document that asked.
 *
 * Page addresses always come from the browser (sender.url, tabs), never from a
 * message, and only their origin goes to the app: paths can hold
 * private tokens. router.ts decides which sender may send which message.
 */
import * as Desktop from "./desktop-bridge";
import type { BridgeState } from "./desktop-bridge";
import { Captures } from "./captures";
import { runOnSites } from "./sites";
import { pageAfterInstall } from "./updates";
import { classifySender, foreignFrame, isAllowed, pageOrigin, type Sender } from "./router";

type Message = Record<string, unknown> & { type: string };

/** The "+" on the toolbar button: there is a login to save in this tab. */
const badge = (tabId: number, text: string) =>
  void chrome.action.setBadgeText({ tabId, text }).catch(() => undefined); // tab may be gone
const captures = new Captures((tabId) => badge(tabId, ""));
// Nothing the user typed outlives the connection: lock, disconnect, unpair.
Desktop.onStateChange((s) => {
  if (s.kind !== "ready") captures.clear();
  // Pairing ends in "ready"; these mean there is no pairing any more.
  if (s.kind === "ready") void runOnSites(true);
  if (s.kind === "unpaired") void runOnSites(false);
});
const syncSites = async () => runOnSites(await Desktop.isPaired());
// An update of the extension drops its registrations.
chrome.runtime.onInstalled.addListener((details) => {
  void syncSites();
  const current = chrome.runtime.getManifest().version;
  const page = pageAfterInstall(details, current);
  if (page === "whatsnew/whatsnew.html") void chrome.storage.local.set({ updatedTo: current });
  if (page) void chrome.tabs.create({ url: chrome.runtime.getURL(page) });
});
chrome.runtime.onStartup.addListener(() => void syncSites());
chrome.tabs.onRemoved.addListener((tabId) => captures.drop(tabId));

/** Connect if needed and return where things stand. */
async function ensureDesktop(): Promise<BridgeState> {
  const s = Desktop.getState();
  // These change only in the app, so look again each time.
  const retry: BridgeState["kind"][] = ["disconnected", "locked", "app-not-running",
    "not-installed", "host-failed", "connecting", "update-app", "update-extension", "app-changed"]; // prettier-ignore
  return retry.includes(s.kind) ? Desktop.connect() : s;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

async function listFor(url: string) {
  const s = await ensureDesktop();
  if (s.kind !== "ready") return { matches: [], state: s.kind };
  const r = await Desktop.request("list-for-site", { url });
  return { matches: r.ok ? r.logins : [], state: Desktop.getState().kind };
}

function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function passkeysEnabled(): Promise<boolean> {
  const { passkeys } = await chrome.storage.local.get("passkeys");
  return passkeys === true;
}

/**
 * Returns the fields webauthn-inject needs, or null to let the browser's own
 * passkeys handle it. clientDataJSON is built here from the browser's origin.
 */
async function handlePasskey(msg: Message, sender: Sender, origin: string) {
  if (sender.frameId !== 0 || !(await passkeysEnabled())) return null;
  const o = (msg.options ?? {}) as Record<string, unknown>;
  if (typeof o.challenge !== "string" || typeof o.rpId !== "string") return null;
  if ((await ensureDesktop()).kind !== "ready") return null;
  const clientDataJSON = b64u(
    new TextEncoder().encode(
      JSON.stringify({
        type: msg.kind === "create" ? "webauthn.create" : "webauthn.get",
        challenge: o.challenge,
        origin,
        crossOrigin: false,
      }),
    ),
  );
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const common = { origin, rpId: o.rpId, userVerification: str(o.userVerification) };
  if (msg.kind === "create") {
    const user = (o.user ?? {}) as Record<string, unknown>;
    const r = await Desktop.request("passkey-create", {
      ...common,
      userHandle: str(user.id),
      userName: str(user.name),
      userDisplayName: str(user.displayName),
      exclude: ids(o.exclude),
    });
    if (r.ok) return { ...r, clientDataJSON };
    return r.error === "excluded" ? { error: "excluded" } : null;
  }
  if (msg.kind !== "get") return null;
  const r = await Desktop.request("passkey-get", {
    ...common,
    clientDataJSON,
    allow: ids(o.allow),
  });
  return r.ok ? { ...r, clientDataJSON } : null;
}

// ── "Save this login?", asked in the page or in the popup ─────────────────
async function aboutCapture(msg: Message, tabId: number): Promise<unknown> {
  const c = msg.type === "SV_PENDING_CAPTURE" ? captures.get(tabId) : captures.find(tabId, msg.id);
  if (!c) return msg.type === "SV_PENDING_CAPTURE" ? null : { ok: false };
  const done = () => {
    if (captures.find(tabId, c.id)) captures.forget(tabId);
  };
  const { url, username, password } = c;
  switch (msg.type) {
    case "SV_PENDING_CAPTURE": {
      const r = await Desktop.request("login-status", { url, username, password });
      if (!r.ok || r.status === "same" || (c.unsure && r.status !== "new")) {
        done();
        return null;
      }
      // Saving updates exactly the account the user is asked about.
      c.username = r.username;
      if (captures.find(tabId, c.id)) badge(tabId, "+");
      return { id: c.id, status: r.status, username: r.username, site: new URL(url).host };
    }
    case "SV_SAVE_LOGIN": {
      const { ok } = await Desktop.request("save-login", { url, username, password });
      if (ok) done();
      return { ok };
    }
    case "SV_NEVER_SAVE": {
      const { ok } = await Desktop.request("never-save", { url });
      if (ok) done();
      return { ok };
    }
    default:
      done();
      return { ok: true };
  }
}

// ── Messages from the popup ───────────────────────────────────────────────
async function fromExtension(msg: Message): Promise<unknown> {
  const tabUrl = async () => {
    const tab = await chrome.tabs.get(Number(msg.tabId));
    return tab.url ? new URL(tab.url).origin : "";
  };
  switch (msg.type) {
    case "SV_DESKTOP_STATUS":
      return ensureDesktop();
    case "SV_DESKTOP_PAIR":
      await Desktop.pair().catch(() => null); // the state says what went wrong
      return Desktop.getState();
    case "SV_DESKTOP_CONFIRM":
      await Desktop.confirmPairing();
      return Desktop.getState();
    case "SV_DESKTOP_CANCEL":
      Desktop.disconnect(); // also closes the question in the app
      return ensureDesktop();
    case "SV_DESKTOP_FORGET":
      await Desktop.forgetApp();
      await runOnSites(false);
      return ensureDesktop();
    case "SV_DESKTOP_LOCK":
      captures.clear();
      return Desktop.request("lock", {});
    case "SV_FIND_FOR_TAB":
      return listFor(await tabUrl());
    case "SV_COPY": {
      const { field } = msg;
      if (field !== "username" && field !== "password" && field !== "totp") return { ok: false };
      return Desktop.request("copy-secret", {
        url: await tabUrl(),
        entry: str(msg.entry),
        confirmed: true, // the popup shows the saved host and copying stays on this device
        field,
      });
    }
    case "SV_PENDING_CAPTURE":
    case "SV_SAVE_LOGIN":
    case "SV_NEVER_SAVE":
    case "SV_DISMISS_CAPTURE":
      return aboutCapture(msg, Number(msg.tabId));
    case "SV_FILL_TAB":
      // The page's own content script then asks for the login itself, so the
      // answer is bound to the document that is really there.
      return chrome.tabs.sendMessage(
        Number(msg.tabId),
        { type: "SV_FILL_ENTRY", entry: str(msg.entry), confirmed: msg.confirmed === true },
        { frameId: 0 },
      );
  }
}

// ── Messages from content scripts ─────────────────────────────────────────
async function fromContent(msg: Message, sender: Sender): Promise<unknown> {
  const url = pageOrigin(sender, msg.origin);
  if (!url) return null;
  const tabId = sender.tab!.id!;
  switch (msg.type) {
    case "SV_FIND_FOR_URL":
      return { ...(await listFor(url)), crossSite: foreignFrame(sender, msg.ancestors) };
    case "SV_REVEAL":
    case "SV_TOTP": {
      const confirmed = msg.confirmed === true;
      if (foreignFrame(sender, msg.ancestors) && !confirmed) return null;
      if ((await ensureDesktop()).kind !== "ready") return null;
      const req = { url, entry: str(msg.entry), confirmed };
      if (msg.type === "SV_TOTP") {
        const r = await Desktop.request("totp", req);
        return r.ok ? { code: r.code } : null;
      }
      const r = await Desktop.request("reveal-for-fill", req);
      return r.ok ? { username: r.username, password: r.password } : null;
    }
    case "SV_USERNAME":
      // Connecting later would wipe it.
      if (!(await Desktop.isPaired()) || (await ensureDesktop()).kind !== "ready")
        return { ok: false };
      captures.rememberName(tabId, url, msg.username);
      return { ok: true };
    case "SV_KEEP_GENERATED":
      if ((await ensureDesktop()).kind !== "ready") return { ok: false };
      return Desktop.request("keep-generated", { url, password: str(msg.password) });
    case "SV_CAPTURE":
      // Keep a typed password only while there is an app to save it to.
      if (!(await Desktop.isPaired()) || (await ensureDesktop()).kind !== "ready")
        return { ok: false };
      captures.remember(
        tabId,
        { url, topFrame: sender.frameId === 0, unsure: msg.unsure === true },
        msg.username,
        msg.password,
      );
      // Only the page itself asks, so let it know about a login in one of its frames.
      if (sender.frameId !== 0)
        setTimeout(() => {
          const ask = { type: "SV_OFFER_SAVE" };
          void chrome.tabs.sendMessage(tabId, ask, { frameId: 0 }).catch(() => undefined);
        }, 2_000);
      return { ok: true };
    case "SV_PENDING_CAPTURE":
    case "SV_SAVE_LOGIN":
    case "SV_NEVER_SAVE":
    case "SV_DISMISS_CAPTURE":
      // The question is the page's own, never one of a frame in it.
      return sender.frameId === 0 ? aboutCapture(msg, tabId) : null;
    case "SV_PASSKEY":
      return handlePasskey(msg, sender, url);
  }
}

chrome.runtime.onMessage.addListener((msg: Message, sender, sendResponse) => {
  const kind = classifySender(sender, {
    id: chrome.runtime.id,
    baseUrl: chrome.runtime.getURL(""),
  });
  if (!isAllowed(kind, msg?.type)) {
    sendResponse(null);
    return false;
  }
  const work = kind === "extension-page" ? fromExtension(msg) : fromContent(msg, sender);
  work.then(
    (r) => sendResponse(r ?? null),
    () => sendResponse(null),
  );
  return true; // answered later
});
