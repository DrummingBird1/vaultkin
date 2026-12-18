/**
 * Who may send which message to the background worker. Anything not listed for
 * the sender is refused. The sender is classified from what the browser
 * reports, never from the message.
 */
export type SenderKind = "extension-page" | "content" | "none";

export interface Sender {
  id?: string;
  url?: string;
  /** The document's real origin: "null" when sandboxed, whatever its address. */
  origin?: string;
  frameId?: number;
  tab?: { id?: number; url?: string };
}

const ALLOWED: Record<Exclude<SenderKind, "none">, ReadonlySet<string>> = {
  "extension-page": new Set([
    "SV_DESKTOP_STATUS",
    "SV_DESKTOP_PAIR",
    "SV_DESKTOP_CONFIRM",
    "SV_DESKTOP_CANCEL",
    "SV_DESKTOP_FORGET",
    "SV_DESKTOP_LOCK",
    "SV_FIND_FOR_TAB",
    "SV_COPY",
    "SV_FILL_TAB",
    "SV_PENDING_CAPTURE",
    "SV_SAVE_LOGIN",
    "SV_NEVER_SAVE",
    "SV_DISMISS_CAPTURE",
  ]),
  content: new Set([
    "SV_FIND_FOR_URL",
    "SV_REVEAL",
    "SV_TOTP",
    "SV_USERNAME",
    "SV_KEEP_GENERATED",
    "SV_CAPTURE",
    "SV_PENDING_CAPTURE",
    "SV_SAVE_LOGIN",
    "SV_NEVER_SAVE",
    "SV_DISMISS_CAPTURE",
    "SV_PASSKEY",
  ]),
};

export function classifySender(
  sender: Sender | undefined,
  runtime: { id: string; baseUrl: string },
): SenderKind {
  if (!sender || sender.id !== runtime.id || !sender.url) return "none";
  if (sender.url.startsWith(runtime.baseUrl)) return "extension-page";
  if (sender.tab?.id === undefined || sender.frameId === undefined) return "none";
  return /^https?:/.test(sender.url) ? "content" : "none";
}

export function isAllowed(kind: SenderKind, type: unknown): type is string {
  return kind !== "none" && typeof type === "string" && ALLOWED[kind].has(type);
}

/**
 * The origin a content script speaks for, or null if its document doesn't own
 * its address (sandboxed). The script reports what it sees itself; the browser's
 * own answer must agree where there is one.
 */
export function pageOrigin(sender: Sender, reported: unknown): string | null {
  let origin: string;
  try {
    origin = new URL(sender.url ?? "").origin;
  } catch {
    return null;
  }
  if (origin === "null" || reported !== origin) return null;
  return sender.origin === undefined || sender.origin === origin ? origin : null;
}

/**
 * The hosts to warn about when a form sits in a frame that isn't entirely the
 * page's own origin, else null. `ancestors` are the origins of all frames
 * above it, from location.ancestorOrigins in the content script's own world.
 * Whatever can't be checked counts as foreign.
 */
export function foreignFrame(
  sender: Sender,
  ancestors: unknown,
): { frameHost: string; topHost: string } | null {
  if (sender.frameId === 0) return null;
  const parse = (u: unknown) => {
    try {
      return new URL(u as string);
    } catch {
      return null;
    }
  };
  const frame = parse(sender.url);
  const top = parse(sender.tab?.url);
  const own =
    !!frame &&
    !!top &&
    frame.origin !== "null" &&
    frame.origin === top.origin &&
    Array.isArray(ancestors) &&
    ancestors.length > 0 &&
    ancestors.every((a) => a === frame.origin);
  return own ? null : { frameHost: frame?.hostname || "?", topHost: top?.hostname || "?" };
}
