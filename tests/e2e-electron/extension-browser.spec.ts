/**
 * The real thing end to end: the built extension in Chromium, the native host
 * started by the browser, and the app, from a clean install to a filled login.
 * Uses throwaway profiles and a dummy vault.
 *
 * Windows only: Chromium finds the host through the registry there. The app
 * itself writes and removes that one key (HKCU\Software\Chromium); the test is
 * skipped when the key already exists.
 */
import { test, expect, chromium, _electron as electron } from "@playwright/test";
import type { BrowserContext, ElectronApplication, Page } from "@playwright/test";
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const root = path.resolve(__dirname, "..", "..");
const EXT = path.join(root, "build", "extension");
const KEY = String.raw`HKCU\Software\Chromium\NativeMessagingHosts\com.securevault.bridge`;
const SOCKET = String.raw`\\.\pipe\sv-e2e-browser-${process.pid}`;
const MASTER = "correct-horse-battery-staple-77!";
const PAGE =
  '<!doctype html><form><input id="u" autocomplete="username"><input id="p" type="password"></form>';

const keyExists = () => {
  try {
    execFileSync("reg", ["query", KEY], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

let app: ElectronApplication;
let win: Page;
let browser: BrowserContext;
const dirs: string[] = [];
const temp = () => {
  dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), "sv-ext-")));
  return dirs.at(-1)!;
};

const setBrowser = (on: boolean, id?: string) =>
  win.evaluate(
    ([o, i]) => window.electron!.bridge!.setBrowser("chromium", o as boolean, i as string),
    [on, id] as const,
  );

test.skip(process.platform !== "win32", "the registry is how Chromium finds the host here");

test.beforeAll(async () => {
  test.skip(keyExists(), "Chromium is already connected to an installed Vaultkin");
  execFileSync("node", ["scripts/build-extension.mjs"], { cwd: root });
  app = await electron.launch({
    args: [root, `--user-data-dir=${temp()}`],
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
  browser = await chromium.launchPersistentContext(temp(), {
    channel: "chromium",
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    env: { ...process.env, SV_BRIDGE_SOCKET: SOCKET } as Record<string, string>,
  });
  await browser.route("https://shop.example.com/**", (r) =>
    r.fulfill({ contentType: "text/html", body: PAGE }),
  );
});

test.afterAll(async () => {
  if (win) await setBrowser(false).catch(() => undefined);
  await browser?.close();
  await app?.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

test("from installing the extension to a filled login", async () => {
  const worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  const scripts = () =>
    worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length);

  // Installed only: one welcome page, nothing runs on sites.
  const isWelcome = (p: Page) => p.url().endsWith("/welcome/welcome.html");
  await expect.poll(() => browser.pages().filter(isWelcome).length).toBe(1);
  const welcome = browser.pages().find(isWelcome)!;
  const result = (step: string) => welcome.locator(`#checks [data-step="${step}"]`);
  await expect(result("host")).toHaveAttribute("data-result", "fail");
  expect(await scripts()).toBe(0);
  const site = await browser.newPage();
  await site.goto("https://shop.example.com/login");
  await site.focus("#p");
  await expect(site.locator("securevault-overlay")).toHaveCount(0);

  // Turned on in the app: the page notices by itself. No vault yet, so "locked".
  expect((await setBrowser(true, id)).find((b) => b.id === "chromium")).toMatchObject({ ok: true });
  await welcome.bringToFront();
  await expect(result("vault")).toHaveAttribute("data-result", "fail", {
    timeout: 15_000,
  });

  await win.getByRole("button", { name: /create.*vault/i }).click();
  await win.getByLabel(/^master password/i).fill(MASTER);
  await win.getByLabel(/confirm/i).fill(MASTER);
  await win.getByRole("button", { name: /^create vault$/i }).click();
  await win.getByRole("button", { name: /skip for now/i }).click({ timeout: 45_000 });
  await win.keyboard.press("Control+N");
  const d = win.getByRole("dialog");
  await d.getByLabel(/title/i).fill("Shop");
  await d.getByLabel(/username/i).fill("octo");
  await d.getByLabel(/^url$/i).fill("https://shop.example.com");
  await d.locator('input[type="password"]').first().fill("dummy-pw-1");
  await d.getByRole("button", { name: /^add entry$/i }).click();

  // Compare the codes and approve on both sides.
  await expect(result("paired")).toHaveAttribute("data-result", "fail", { timeout: 15_000 });
  await welcome.locator("#action").click();
  const dialog = win.getByRole("alertdialog");
  const digits = async (l: ReturnType<Page["locator"]>) => (await l.innerText()).replace(/\s/g, "");
  const code = await digits(dialog.locator("p.font-mono"));
  expect(code).toMatch(/^\d{6}$/);
  expect(await digits(welcome.locator("#code"))).toBe(code);
  await dialog.getByRole("button", { name: /codes match/i }).click();
  await welcome.locator("#action").click();
  await expect(welcome.locator('#checks [data-result="ok"]')).toHaveCount(5);
  await expect.poll(scripts).toBe(1);

  // The tab that was already open fills without a reload.
  await site.bringToFront();
  await site.focus("#u");
  await site.focus("#p");
  await site.keyboard.press("Alt+ArrowDown");
  await site.waitForTimeout(1200);
  await site.keyboard.press("Enter");
  await expect(site.locator("#p")).toHaveValue("dummy-pw-1");
  await expect(site.locator("#u")).toHaveValue("octo");

  // Turned off in the app: nothing is left in the registry.
  await setBrowser(false);
  expect(keyExists()).toBe(false);
});
