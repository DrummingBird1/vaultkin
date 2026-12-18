/**
 * What's new after an update, and the links shown on every extension page.
 * Extension pages only: nothing here runs in web pages or loads from the net.
 */

/** The notes for this version, as message keys in _locales. */
export const NOTES = {
  version: "0.9.0",
  name: "Keystone",
  added: ["note1", "note2", "note3", "note4", "note5"],
  changed: ["noteChanged1", "noteChanged2"],
  fixed: ["noteFixed1"],
  /** The short version for the toolbar window (3 to 5 lines). */
  summary: ["note1", "note2", "note4"],
};

export const HISTORY_URL = "https://github.com/solvaris-studio/vaultkin/blob/master/CHANGELOG.md";

/** Plain links, opened only by a click. No tracking parameters. */
export const SUPPORT = [
  { key: "linkKofi", href: "https://ko-fi.com/solvaris1" },
  { key: "linkCoffee", href: "https://buymeacoffee.com/solvaris" },
  { key: "linkPatreon", href: "https://www.patreon.com/c/Solvaris" },
];

export const siteUrl = (lang: string) =>
  `https://solvaris-website.pages.dev/${lang.startsWith("he") ? "he/" : ""}projects/vaultkin/`;

/**
 * What to open after `runtime.onInstalled`: a first install gets the welcome
 * page, a real update (patch too) gets the what's-new page, and a reload of
 * the same version (development) or a downgrade gets nothing.
 */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

export function pageAfterInstall(
  { reason, previousVersion }: { reason: string; previousVersion?: string },
  current: string,
): string | null {
  if (reason === "install") return "welcome/welcome.html";
  if (reason === "update" && previousVersion && newerVersion(current, previousVersion))
    return "whatsnew/whatsnew.html";
  return null;
}

/** Whether the toolbar window still shows the summary of this version. */
export const showSummary = (
  stored: { updatedTo?: string; summaryClosed?: string },
  current: string,
) => stored.updatedTo === current && stored.summaryClosed !== current;

/** Appends the Solvaris and support links to `parent`. */
export function addSupportLinks(
  parent: HTMLElement,
  t: (key: string) => string,
  lang: string,
  className = "",
) {
  const links = [{ key: "moreFromSolvaris", href: siteUrl(lang) }, ...SUPPORT];
  for (const { key, href } of links) {
    const a = document.createElement("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.className = className;
    a.textContent = t(key);
    parent.append(a);
  }
}
