/**
 * @file src/electron/secure-clipboard.ts
 * Copy a secret so Windows keeps it out of Clipboard History (Win+V) and
 * cloud clipboard sync, and clear it again if it is still ours.
 *
 * Windows honours three clipboard formats placed next to the text:
 *   ExcludeClipboardContentFromMonitorProcessing  (present = skip entirely)
 *   CanIncludeInClipboardHistory = DWORD 0
 *   CanUploadToCloudClipboard    = DWORD 0
 * Electron commits all entries of one clipboard.write() atomically, so the
 * text is never on the clipboard without them.
 *
 * When another program holds the clipboard, Electron's write resolves as if it
 * had worked but changes nothing. So the result is read back, retried for
 * about two seconds, and then reported as failed. On Windows a secret is never
 * written without the formats: no copy is better than one kept in the history.
 */
import { clipboard, ClipboardItem } from "electron";
import { createHash } from "crypto";

const osFormat = (name: string) => `electron application/osclipboard;format="${name}"`;
const EXCLUDE = osFormat("ExcludeClipboardContentFromMonitorProcessing");
const HISTORY = osFormat("CanIncludeInClipboardHistory");
const CLOUD = osFormat("CanUploadToCloudClipboard");

const ATTEMPTS = 4;
const RETRY_MS = 100;

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Hashes of what we may have put on the clipboard since the last clear. */
const ours = new Set<string>();
/** Bumped by every write and clear, so an older write stops retrying. */
let latest = 0;
/** Writes and clears run one at a time, in call order. */
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(job: (isLatest: () => boolean) => Promise<T>): Promise<T> {
  const id = ++latest;
  const result = queue.then(() => job(() => id === latest));
  queue = result.catch(() => undefined);
  return result;
}

async function writeExcluded(text: string, isLatest: () => boolean): Promise<boolean> {
  const zero = () => new Blob([new Uint8Array(4)]);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, RETRY_MS));
    if (!isLatest()) return false;
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          [EXCLUDE]: zero(),
          [HISTORY]: zero(),
          [CLOUD]: zero(),
        }),
      ]);
      if ((await clipboard.has(EXCLUDE)) && (await clipboard.readText()) === text) return true;
    } catch {
      /* busy: try again */
    }
  }
  return false;
}

/** `excluded` is true when the copy carries the history-exclusion formats. */
export function writeSecret(text: string): Promise<{ ok: boolean; excluded: boolean }> {
  return enqueue(async (isLatest) => {
    // Remembered even if the write fails: it may have landed without us being
    // able to read it back, and then it must still be cleared.
    ours.add(sha(text));
    if (process.platform === "win32") {
      const ok = await writeExcluded(text, isLatest);
      return { ok, excluded: ok };
    }
    await clipboard.writeText(text);
    return { ok: true, excluded: false };
  });
}

/** Wipe the clipboard, but only if it still holds a secret we put there. */
export function clearSecret(): Promise<boolean> {
  return enqueue(async () => {
    if (ours.size === 0) return false;
    const mine = ours.has(sha(await clipboard.readText()));
    ours.clear();
    if (mine) await clipboard.clear();
    return mine;
  });
}
