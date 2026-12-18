/**
 * @file src/core/site/match.ts
 * Decides whether a saved login belongs to the page asking for it. Used for
 * every security decision of the browser bridge. Not for display: the Service
 * view keeps its own heuristic (src/core/vault/grouping.ts, ADR 0003).
 *
 * Which hosts form one site comes from the Public Suffix List (tldts), with its
 * private section, so tenants of a shared host such as github.io stay apart.
 * Fails closed: under a suffix that is not on the list, only the host itself
 * matches.
 */
import { parse as parseHost } from "tldts";

/**
 * - same-origin / same-host: offered, filled after one click.
 * - other-port: same host, another service may be listening; needs a confirmation.
 * - same-site: another host of the same registrable domain; needs a confirmation.
 * - none: never offered.
 */
export type SiteMatch = "same-origin" | "same-host" | "other-port" | "same-site" | "none";

interface Site {
  scheme: "http:" | "https:";
  /** The saved address had no scheme, so "https" is an assumption. */
  assumed: boolean;
  host: string;
  port: string;
}

const isIp = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
const isLocal = (host: string) => host === "localhost" || host.endsWith(".localhost");

/** Looks a host up in the list; null when its suffix is not on it. */
function lookUp(host: string) {
  const r = parseHost(host, { allowPrivateDomains: true, extractHostname: false });
  return r.isIcann || r.isPrivate ? r : null;
}

/** "login.example.co.uk" → "example.co.uk"; null for suffixes, addresses and unknown suffixes. */
export const registrableSite = (host: string): string | null => lookUp(host)?.domain ?? null;

/** "www.example.com" → "example.com", but never down to a single label or a shared suffix. */
function withoutWww(host: string): string {
  const rest = host.startsWith("www.") ? host.slice(4) : host;
  return rest.includes(".") && lookUp(rest)?.publicSuffix !== rest ? rest : host;
}

function parse(address: string, requireScheme: boolean): Site | null {
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(address);
  if (!hasScheme && requireScheme) return null;
  let u: URL;
  try {
    u = new URL(hasScheme ? address : `https://${address}`);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  return { scheme: u.protocol, assumed: !hasScheme, host, port: u.port };
}

/** `saved` is the entry's URL field; `page` must come from the browser. */
export function matchSite(saved: string | undefined, page: string): SiteMatch {
  if (!saved) return "none";
  const s = parse(saved.trim(), false);
  const p = parse(page, true);
  if (!s || !p) return "none";

  // A login saved for https never goes to an unencrypted page. An address
  // saved without a scheme counts as https, except for local devices.
  const localDevice = isIp(s.host) || isLocal(s.host);
  if (p.scheme === "http:" && s.scheme === "https:" && !(s.assumed && localDevice)) return "none";

  const sameHost = s.host === p.host;
  if (!sameHost && (isIp(s.host) || isIp(p.host))) return "none";
  if (!sameHost && withoutWww(s.host) !== withoutWww(p.host)) {
    const site = registrableSite(s.host);
    return site && site === registrableSite(p.host) && s.port === p.port ? "same-site" : "none";
  }
  if (s.port !== p.port) return "other-port";
  return sameHost && s.scheme === p.scheme ? "same-origin" : "same-host";
}

/** True when the match needs no extra confirmation. */
export const isStrongMatch = (m: SiteMatch): boolean => m === "same-origin" || m === "same-host";

/** A frame belongs to the page only when both are the same origin. */
export function sameOrigin(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  try {
    const x = new URL(a).origin;
    return x !== "null" && x === new URL(b).origin;
  } catch {
    return false;
  }
}
