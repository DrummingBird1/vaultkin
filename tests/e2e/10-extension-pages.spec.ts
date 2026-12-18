/**
 * Every page of the built extension (build/extension) in real Chromium, in
 * English, Hebrew and German (German falls back to English): no console
 * errors, no uncaught exceptions, no serious or critical axe findings, and
 * no horizontal overflow at the popup width.
 */
import { test, expect, chromium } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import path from "path";

const DIST = path.resolve(__dirname, "..", "..", "build", "extension");
const PAGES = ["popup/popup.html", "welcome/welcome.html", "whatsnew/whatsnew.html"];

test.skip(({ browserName }) => browserName !== "chromium", "loads a Chromium extension");

for (const lang of ["en-US", "he", "de"]) {
  // eslint-disable-next-line no-empty-pattern -- needs only testInfo
  test(`extension pages are clean in ${lang}`, async ({}, testInfo) => {
    const context = await chromium.launchPersistentContext(testInfo.outputPath("profile"), {
      channel: "chromium",
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, `--lang=${lang}`],
    });
    try {
      const [first] = context.serviceWorkers();
      const worker = first ?? (await context.waitForEvent("serviceworker"));
      const id = new URL(worker.url()).host;
      for (const file of PAGES) {
        const page = await context.newPage();
        const problems: string[] = [];
        page.on("console", (m) => {
          if (m.type() === "error") problems.push(`console: ${m.text()}`);
        });
        page.on("pageerror", (e) => problems.push(`exception: ${e.message}`));
        if (file.startsWith("popup")) await page.setViewportSize({ width: 360, height: 600 });
        await page.goto(`chrome-extension://${id}/${file}`);
        await page.waitForLoadState("networkidle");

        const axe = await new AxeBuilder({ page }).analyze();
        const bad = axe.violations
          .filter((v) => v.impact === "serious" || v.impact === "critical")
          .map((v) => `${v.id}: ${v.nodes.length}`);
        expect(bad, `${file} axe (${lang})`).toEqual([]);

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${file} horizontal overflow (${lang})`).toBeLessThanOrEqual(0);
        expect(problems, `${file} (${lang})`).toEqual([]);
        await page.close();
      }
    } finally {
      await context.close();
    }
  });
}
