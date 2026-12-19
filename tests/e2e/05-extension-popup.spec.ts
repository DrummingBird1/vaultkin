/**
 * The extension popup (built build/extension/popup) with its real texts and
 * chrome.* stubbed to play the background worker. Set SV_SHOTS to a folder to
 * also save pictures of it.
 */
import { test, expect, type Page } from "@playwright/test";
import fs from "fs";
import path from "path";

const DIST = path.resolve(__dirname, "..", "..", "build", "extension");
const ORIGIN = "https://popup.test";
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".png": "image/png",
};

interface Options {
  state?: object;
  matches?: object[];
  pending?: object;
  lang?: string;
  lock?: object;
  stored?: object;
  page?: string;
  find?: object | null;
}

async function open(page: Page, o: Options = {}) {
  const lang = o.lang ?? "en";
  const messages = JSON.parse(
    fs.readFileSync(path.join(DIST, "_locales", lang, "messages.json"), "utf8"),
  );
  await page.route(`${ORIGIN}/**`, (r) => {
    const file = path.join(DIST, new URL(r.request().url()).pathname);
    return r.fulfill({ contentType: TYPES[path.extname(file)], body: fs.readFileSync(file) });
  });
  await page.addInitScript(
    ({ replies, messages, lang, initial }) => {
      const w = window as unknown as Record<string, unknown>;
      const sent: unknown[] = (w.__sent = []) as unknown[];
      const stored: Record<string, unknown> = (w.__stored = { ...initial }) as Record<
        string,
        unknown
      >;
      w.close = () => (w.__closed = true);
      w.chrome = {
        i18n: {
          getUILanguage: () => lang,
          getMessage: (k: string, sub?: string | string[]) => {
            const subs = Array.isArray(sub) ? sub : [sub ?? ""];
            let i = 0;
            return (messages[k]?.message ?? "").replace(/\$[A-Z]+\$/g, () => subs[i++] ?? "");
          },
        },
        runtime: {
          getURL: (p: string) => p,
          sendMessage: async (m: { type: string }) => {
            sent.push(m);
            const all = replies as Record<string, unknown>;
            return m.type in all ? all[m.type] : { ok: true };
          },
        },
        tabs: {
          query: (_q: unknown, cb: (t: unknown[]) => void) =>
            cb([{ id: 5, url: "https://github.com/login" }]),
          create: (t: unknown) => sent.push({ type: "open-tab", ...(t as object) }),
        },
        storage: {
          local: {
            get: async () => stored,
            set: async (v: object) => void Object.assign(stored, v),
          },
        },
        commands: {
          getAll: async () => [{ name: "_execute_action", shortcut: "Ctrl+Shift+L" }],
        },
      };
    },
    {
      lang,
      messages,
      initial: o.stored ?? {},
      replies: {
        SV_DESKTOP_STATUS: o.state ?? { kind: "ready" },
        SV_FIND_FOR_TAB: "find" in o ? o.find : { state: "ready", matches: o.matches ?? [] },
        SV_PENDING_CAPTURE: o.pending ?? false,
        SV_DESKTOP_LOCK: o.lock ?? { ok: true },
      },
    },
  );
  await page.setViewportSize({ width: 340, height: 480 });
  await page.goto(`${ORIGIN}/${o.page ?? "popup/popup.html"}`);
}

const sent = (page: Page, type: string) =>
  page.evaluate(
    (t) =>
      (window as unknown as { __sent: Array<{ type: string }> }).__sent.filter((m) => m.type === t),
    type,
  );

const github = {
  id: "a",
  title: "GitHub",
  username: "octo@example.com",
  site: "github.com",
  exactHost: true,
  hasTotp: true,
};
const other = { ...github, id: "b", title: "Work", username: "", site: "gist.github.com" };
Object.assign(other, { exactHost: false, hasTotp: false });
const many = Array.from({ length: 7 }, (_, i) => ({
  ...github,
  id: `m${i}`,
  title: `Account ${i}`,
  username: `user${i}`,
}));

test("a login fills with one click or with Enter, and copies by name", async ({ page }) => {
  await open(page, { matches: [github, other] });
  await expect(page.locator('[data-action="fill"]').first()).toBeFocused();
  await expect(page.getByRole("searchbox")).toBeHidden(); // two logins need no search
  await page.getByRole("button", { name: "Copy password: octo@example.com" }).click();
  expect(await sent(page, "SV_COPY")).toMatchObject([{ entry: "a", field: "password" }]);
  await expect(page.getByRole("status")).toContainText("30 seconds");
  await expect(page.locator(".entry").nth(1).locator("[data-action]")).toHaveCount(2);
  await page.locator('[data-action="fill"]').first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  expect(await sent(page, "SV_FILL_TAB")).toMatchObject([{ entry: "a", confirmed: false }]);
});

test("a login saved for another address fills only on a second click", async ({ page }) => {
  page.on("dialog", () => {
    throw new Error("Firefox popups can't show dialogs");
  });
  await open(page, { matches: [other] });
  await page.locator('[data-action="fill"]').first().click();
  await expect(page.getByRole("status")).toContainText("gist.github.com");
  expect(await sent(page, "SV_FILL_TAB")).toHaveLength(0);
  await page.locator('[data-action="fill"]').first().click();
  expect(await sent(page, "SV_FILL_TAB")).toMatchObject([{ entry: "b", confirmed: true }]);
});

test("no answer from the worker shows the connection screen, not an empty list", async ({
  page,
}) => {
  await open(page, { find: null });
  await expect(page.locator("#desktopMessage")).toBeVisible();
  await expect(page.getByText("No logins saved")).toHaveCount(0);
});

test("titles are shown as text, never as markup", async ({ page }) => {
  await open(page, { matches: [{ ...github, title: "<img src=x><b>x</b>" }] });
  await expect(page.locator(".name")).toContainText("<img src=x><b>x</b>");
  await expect(page.locator("#entryList img")).toHaveCount(0);
});

test("many logins can be searched; an empty site says what to do", async ({ page }) => {
  await open(page, { matches: many });
  await page.getByRole("searchbox").fill("user3");
  await expect(page.locator(".entry")).toHaveCount(1);
  await page.getByRole("searchbox").fill("nothing");
  await expect(page.getByText("No login matches your search.")).toBeVisible();
  await expect(page.getByText("Sign in as usual")).toBeHidden();
});

test("settings turn the button in fields off, and lock really locks", async ({ page }) => {
  await open(page);
  await expect(page.getByText("Sign in as usual")).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("kbd")).toHaveText("Ctrl+Shift+L");
  await page.getByRole("switch").uncheck();
  expect(await page.evaluate(() => (window as never as { __stored: object }).__stored)).toEqual({
    inPage: false,
  });
  await page.getByRole("button", { name: "Lock Vaultkin" }).click();
  expect(await sent(page, "SV_DESKTOP_LOCK")).toHaveLength(1);
  await expect(page.getByText("Vaultkin is locked.")).toBeVisible();
});

test("the lock button never claims a lock the app did not make", async ({ page }) => {
  await open(page, { lock: { ok: false, error: "timeout" } });
  await page.getByRole("button", { name: "Lock Vaultkin" }).click();
  await expect(page.getByRole("status")).toHaveText("Vaultkin did not lock. Lock it in the app.");
  await expect(page.getByText("Vaultkin is locked.")).toBeHidden();
});

test("pictures of every state", async ({ page, context }) => {
  const dir = process.env.SV_SHOTS;
  test.skip(!dir, "only when SV_SHOTS is set");
  const pending = { id: "1", status: "changed", username: "octo@example.com", site: "github.com" };
  const states: Record<string, Options> = {
    logins: { matches: [github, other] },
    many: { matches: many, pending },
    empty: {},
    pairing: { state: { kind: "pairing", code: "123456" } },
    missing: { state: { kind: "not-installed" } },
    locked: { state: { kind: "locked" } },
  };
  await page.close();
  for (const lang of ["en", "he"])
    for (const colorScheme of ["light", "dark"] as const)
      for (const [name, o] of Object.entries(states)) {
        const p = await context.newPage();
        await p.emulateMedia({ colorScheme });
        await open(p, { ...o, lang });
        if (name === "empty") await p.locator("#moreBtn").click();
        await p.waitForTimeout(150);
        await p.screenshot({ path: path.join(dir!, `${lang}-${colorScheme}-${name}.png`) });
        await p.close();
      }
});

/** Store pictures, 1280×800, English and Hebrew, dummy data only. */
test("store pictures", async ({ page, context }) => {
  const dir = process.env.SV_STORE_SHOTS;
  test.skip(!dir, "only when SV_STORE_SHOTS is set");
  const pending = { id: "1", status: "new", username: "octo@example.com", site: "github.com" };
  const version = JSON.parse(fs.readFileSync(path.join(DIST, "manifest.json"), "utf8")).version;
  const shots: Array<[string, Options, Record<string, string>]> = [
    [
      "1-logins",
      { matches: [github, other] },
      { en: "Fill a login with one click", he: "מילוי כניסה בלחיצה אחת" },
    ],
    [
      "2-save",
      { matches: [github], pending },
      { en: "Save new logins to the desktop app", he: "שמירת כניסות חדשות באפליקציה" },
    ],
    [
      "3-update",
      { matches: [github], stored: { updatedTo: version } },
      { en: "See what changed after each update", he: "מה השתנה, אחרי כל עדכון" },
    ],
    ["4-settings", {}, { en: "Simple settings, light and dark", he: "הגדרות פשוטות, בהיר וכהה" }],
  ];
  await page.close();
  for (const lang of ["en", "he"])
    for (const [name, o, caption] of shots) {
      const p = await context.newPage({ deviceScaleFactor: 2 } as never);
      await p.emulateMedia({ colorScheme: name === "4-settings" ? "dark" : "light" });
      await open(p, { ...o, lang });
      if (name === "4-settings") await p.locator("#moreBtn").click();
      await p.waitForTimeout(150);
      const png = (await p.screenshot({ fullPage: true })).toString("base64");
      const frame = await context.newPage();
      await frame.setViewportSize({ width: 1280, height: 800 });
      await frame.setContent(`<html dir="${lang === "he" ? "rtl" : "ltr"}"><body style="margin:0;width:1280px;height:800px;display:flex;align-items:center;justify-content:center;gap:72px;background:linear-gradient(135deg,#1d1f5c,#4a4dd8);font:600 44px/1.25 system-ui,sans-serif;color:#fff">
        <p style="width:440px;margin:0">${caption[lang]}</p>
        <img src="data:image/png;base64,${png}" style="width:340px;border-radius:14px;box-shadow:0 20px 60px #0008">
      </body></html>`);
      fs.mkdirSync(path.join(dir!, lang), { recursive: true });
      await frame.screenshot({ path: path.join(dir!, lang, `${name}.png`) });
      await frame.close();
      await p.close();
    }
  // Promo tile (440×280) and marquee (1400×560): a real capture of the popup.
  const promo: Record<string, { tag: string; line: string }> = {
    en: { tag: "Your logins, filled from your own vault", line: "Zero-knowledge password manager" },
    he: { tag: "הכניסות שלך, ממולאות מהכספת שלך", line: "מנהל סיסמאות בלי גישה לנתונים שלך" },
  };
  for (const lang of ["en", "he"]) {
    const p = await context.newPage({ deviceScaleFactor: 2 } as never);
    await p.emulateMedia({ colorScheme: "light" });
    await open(p, { matches: [github, other], lang });
    await p.waitForTimeout(150);
    const png = (await p.screenshot({ fullPage: true })).toString("base64");
    await p.close();
    const sizes: Array<[string, number, number, number]> = [
      ["promo-tile-440x280", 440, 280, 20],
      ["marquee-1400x560", 1400, 560, 60],
    ];
    for (const [name, w, h, font] of sizes) {
      const frame = await context.newPage();
      await frame.setViewportSize({ width: w, height: h });
      await frame.setContent(`<html lang="${lang}" dir="${lang === "he" ? "rtl" : "ltr"}"><body style="margin:0;width:${w}px;height:${h}px;overflow:hidden;display:flex;align-items:center;justify-content:center;gap:${Math.round(w / 20)}px;background:linear-gradient(135deg,#1d1f5c,#4a4dd8);font:600 ${font}px/1.2 system-ui,sans-serif;color:#fff">
        <div style="max-width:${Math.round(w * 0.5)}px"><div style="font-size:${Math.round(font * 1.3)}px;font-weight:800">Vaultkin</div><p style="margin:.4em 0 0">${promo[lang].tag}</p><p style="margin:.4em 0 0;font-weight:400;font-size:${Math.round(font * 0.6)}px;opacity:.85">${promo[lang].line}</p></div>
        <img src="data:image/png;base64,${png}" style="height:${Math.round(h * 0.88)}px;border-radius:${Math.round(h / 40)}px;box-shadow:0 10px 40px #0008">
      </body></html>`);
      await frame.screenshot({ path: path.join(dir!, lang, `${name}.png`) });
      await frame.close();
    }
  }
});
