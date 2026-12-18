/**
 * @file src/services/login-capture.service.ts
 * "Save / update this login?" support for the browser extension (ADR 0007).
 *
 *  - loginStatus: is a login the user just submitted new, a changed password
 *    for a saved account, or already saved? Only for the exact host of the
 *    page (no look-alike matches).
 *  - saveLogin: create the login, or update the password of the matching
 *    one (the old version goes to entry history, like any edit).
 *
 *  - neverSave: hosts the user doesn't want to be asked about. Kept in the
 *    vault, so the list of sites is encrypted.
 *
 * The extension only calls saveLogin after a genuine user click on its banner.
 */
import { useVaultStore } from "../store/vault.store";
import { useUIStore } from "../store/ui.store";
import i18n from "../i18n";
import type { GeneratedPassword, VaultEntry } from "../core/vault/schema";
import type { Answer, Answers, Requests } from "../core/bridge/protocol";
import { isStrongMatch, matchSite } from "../core/site/match";

function webOrigin(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

function loginsForSite(entries: VaultEntry[], url: string) {
  return entries.filter((e) => e.type === "login" && isStrongMatch(matchSite(e.url, url)));
}

export type LoginStatus = Answers["login-status"];

export function loginStatus(
  entries: VaultEntry[],
  url: string,
  username: string,
  password: string,
): LoginStatus {
  if (!webOrigin(url)) return { status: "same", username }; // nothing to offer
  const account = accountFor(loginsForSite(entries, url), username, password);
  if (!account) return { status: "new", username };
  const name = account.username ?? "";
  return { status: account.password === password ? "same" : "changed", username: name };
}

/**
 * The saved login that was typed. One that already has this password wins.
 * Between several others there is no telling, so none: it is saved as a new one
 * instead of replacing the wrong password.
 */
function accountFor(logins: VaultEntry[], username: string, password: string) {
  // A change-password page often names no account.
  const named = username ? logins.filter((e) => (e.username ?? "") === username) : logins;
  return named.find((e) => e.password === password) ?? (named.length === 1 ? named[0] : undefined);
}

const siteName = (u: URL) => u.host.replace(/^www\./, "");

export function handleLoginStatus(req: Requests["login-status"]): Answer<"login-status"> {
  const vault = useVaultStore.getState().vault;
  if (!vault) return { ok: false, error: "locked" };
  const u = webOrigin(req.url);
  if (!u) return { ok: false, error: "bad-request" };
  const s = loginStatus(vault.entries, req.url, req.username, req.password);
  if (s.status === "new" && vault.bridge?.neverSave?.includes(siteName(u))) s.status = "same";
  return { ok: true, ...s };
}

/** Don't offer to save new logins on this site. Changed passwords are still offered. */
export function handleNeverSave(req: Requests["never-save"]): Answer<"never-save"> {
  const { vault } = useVaultStore.getState();
  if (!vault?.bridge) return { ok: false, error: "locked" };
  const u = webOrigin(req.url);
  if (!u) return { ok: false, error: "bad-request" };
  setNeverSave([...(vault.bridge.neverSave ?? []), siteName(u)]);
  return { ok: true };
}

export function setNeverSave(sites: string[]): void {
  const { vault } = useVaultStore.getState();
  if (!vault?.bridge) return;
  const bridge = { ...vault.bridge, neverSave: [...new Set(sites)].sort() };
  useVaultStore.setState({ vault: { ...vault, bridge }, isDirty: true });
}

const MAX_GENERATED = 20;
const GENERATED_DAYS = 30;

/** Remember a password made on a sign-up page until it is saved in a login. */
export function handleKeepGenerated(req: Requests["keep-generated"]): Answer<"keep-generated"> {
  const u = webOrigin(req.url);
  if (!u) return { ok: false, error: "bad-request" };
  if (!useVaultStore.getState().vault?.bridge) return { ok: false, error: "locked" };
  const one = { site: siteName(u), password: req.password, at: new Date().toISOString() };
  setGenerated((old) => [one, ...old]);
  return { ok: true };
}

export function setGenerated(change: (old: GeneratedPassword[]) => GeneratedPassword[]): void {
  const { vault } = useVaultStore.getState();
  if (!vault?.bridge) return;
  const oldest = Date.now() - GENERATED_DAYS * 86_400_000;
  const generated = change(vault.bridge.generated ?? [])
    .filter((g) => Date.parse(g.at) > oldest)
    .slice(0, MAX_GENERATED);
  const bridge = { ...vault.bridge, generated };
  useVaultStore.setState({ vault: { ...vault, bridge }, isDirty: true });
}

export function handleSaveLogin(req: Requests["save-login"]): Answer<"save-login"> {
  const s = useVaultStore.getState();
  if (!s.vault) return { ok: false, error: "locked" };
  const u = webOrigin(req.url);
  if (!u) return { ok: false, error: "bad-request" };
  const { username, password } = req;
  const site = u.hostname.replace(/^www\./, "");

  const account = accountFor(loginsForSite(s.vault.entries, u.href), username, password);
  if (s.vault.bridge?.generated?.some((g) => g.password === password))
    setGenerated((old) => old.filter((g) => g.password !== password));
  const toast = useUIStore.getState().toastSuccess;
  if (account) {
    if (account.password === password) return { ok: true, result: "unchanged" };
    // A password typed on https must not be offered on the http page later.
    const url =
      u.protocol === "https:" &&
      account.url?.trim().replace(/^http:\/\/([^/?#]*?)(:80)?(?=[/?#]|$)/i, "https://$1");
    s.updateEntry(account.id, url ? { password, url } : { password });
    toast(i18n.t("capture.updated"), i18n.t("capture.from", { site }));
    return { ok: true, result: "updated" };
  }
  s.addEntry({
    type: "login",
    title: site,
    username,
    password,
    url: u.origin,
    category: "websites",
    tags: [],
    favorite: false,
    customFields: [],
  });
  toast(i18n.t("capture.saved"), i18n.t("capture.from", { site }));
  return { ok: true, result: "created" };
}
