/**
 * The content script runs on sites only while this browser is paired with the
 * app. It is registered here instead of in the manifest, so an extension that
 * was only installed runs nothing on any page.
 */
const ID = "vaultkin-fill";
const FILE = "src/content.js";
const MATCHES = ["http://*/*", "https://*/*"];

let queue: Promise<void> = Promise.resolve();

/** Make the registration match `on`. Calls run one after another. */
export function runOnSites(on: boolean): Promise<void> {
  queue = queue.then(() => apply(on)).catch(() => undefined);
  return queue;
}

async function apply(on: boolean) {
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] });
  if (!on) {
    if (!current) return;
    await chrome.scripting.unregisterContentScripts({ ids: [ID] });
    // Scripts in open tabs go on running, so tell them.
    const open = await chrome.tabs.query({ url: MATCHES });
    await Promise.allSettled(open.map((t) => chrome.tabs.sendMessage(t.id!, { type: "SV_STOP" })));
    return;
  }
  if (current) return;
  await chrome.scripting.registerContentScripts([
    { id: ID, js: [FILE], matches: MATCHES, allFrames: true, runAt: "document_idle" },
  ]);
  // Tabs that are already open; the script ignores a second start.
  const tabs = await chrome.tabs.query({ url: MATCHES });
  await Promise.allSettled(
    tabs.map((t) =>
      chrome.scripting.executeScript({ target: { tabId: t.id!, allFrames: true }, files: [FILE] }),
    ),
  );
}
