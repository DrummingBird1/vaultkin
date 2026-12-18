/**
 * The built extension (build/extension) loaded in real Chromium. A first
 * install opens the welcome page only. Chromium can't update an extension
 * loaded from the command line, so the update itself is covered by
 * extension/src/background.install.test.ts; here the worker records an update
 * the way that handler does, and the pages are checked in the real browser.
 */
import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import fs from "fs";
import path from "path";

const DIST = path.resolve(__dirname, "..", "..", "build", "extension");
const CURRENT = JSON.parse(fs.readFileSync(path.join(DIST, "manifest.json"), "utf8")).version;
const LINKS = [
  "https://solvaris-website.pages.dev/projects/vaultkin/",
  "https://ko-fi.com/solvaris1",
  "https://buymeacoffee.com/solvaris",
  "https://www.patreon.com/c/Solvaris",
];

test.skip(({ browserName }) => browserName !== "chromium", "loads a Chromium extension");

function setVersion(dir: string, version: string) {
  const file = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  manifest.version = version;
  fs.writeFileSync(file, JSON.stringify(manifest));
}

const pagesAt = (context: BrowserContext, file: string) =>
  context.pages().filter((p) => p.url().endsWith(file));

async function supportLinks(page: Page, scope: string) {
  return page
    .locator(`${scope} a`)
    .evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
}

// eslint-disable-next-line no-empty-pattern -- needs only testInfo
test("after an update: what's new, the toolbar summary and the support links", async ({}, testInfo) => {
  const dir = testInfo.outputPath("extension");
  fs.cpSync(DIST, dir, { recursive: true });
  setVersion(dir, "0.8.0");
  const context = await chromium.launchPersistentContext(testInfo.outputPath("profile"), {
    channel: "chromium",
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, "--lang=en-US"],
  });
  try {
    const [first] = context.serviceWorkers();
    const worker = first ?? (await context.waitForEvent("serviceworker"));
    const id = new URL(worker.url()).host;

    // A first install opens the welcome page only.
    await expect.poll(() => pagesAt(context, "welcome/welcome.html").length).toBe(1);
    expect(pagesAt(context, "whatsnew/whatsnew.html")).toHaveLength(0);

    // What the install handler records after an update.
    await worker.evaluate(
      (v) =>
        (
          globalThis as unknown as {
            chrome: { storage: { local: { set(v: object): Promise<void> } } };
          }
        ).chrome.storage.local.set({ updatedTo: v }),
      CURRENT,
    );
    const whatsNew = await context.newPage();
    await whatsNew.goto(`chrome-extension://${id}/whatsnew/whatsnew.html`);
    const requests: string[] = [];
    whatsNew.on("request", (r) => requests.push(r.url()));
    await whatsNew.reload();

    await expect(whatsNew.getByRole("heading", { level: 1 })).toContainText(CURRENT);
    await expect(whatsNew.locator("#added li")).not.toHaveCount(0);
    await expect(whatsNew.getByRole("link", { name: "Full version history" })).toHaveAttribute(
      "href",
      /CHANGELOG\.md$/,
    );
    expect(await supportLinks(whatsNew, "#support")).toEqual(LINKS);
    // Nothing on the page comes from the network.
    expect(requests.filter((u) => !u.startsWith(`chrome-extension://${id}/`))).toEqual([]);

    // The toolbar window shows the summary until it is closed.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup/popup.html`);
    const note = popup.locator("#updateNote");
    await expect(note).toBeVisible();
    await expect(note.getByRole("heading")).toContainText(CURRENT);
    const lines = await note.locator("li").count();
    expect(lines).toBeGreaterThanOrEqual(3);
    expect(lines).toBeLessThanOrEqual(5);
    await expect(note.getByRole("button", { name: "What's new" })).toBeVisible();
    expect(await supportLinks(popup, "#supportLinks")).toEqual(LINKS);
    await note.getByRole("button", { name: "Close the summary" }).click();
    await expect(note).toBeHidden();
    await popup.reload();
    await expect(popup.locator("#updateNote")).toBeHidden();
    await popup.getByRole("button", { name: "Settings" }).click();
    await expect(popup.locator("#whatsNewLink")).toBeVisible();
    for (const href of LINKS)
      await expect(popup.locator(`#moreView a[href="${href}"]`)).toBeVisible();
  } finally {
    await context.close();
  }
});
