/**
 * E2E: grid view layout.
 *
 * Cards have different heights (the 2FA badge adds a line), and the grid is
 * virtualized with absolutely positioned rows, so jsdom can't catch rows drawn
 * over each other. Measure the real boxes instead.
 */
import { test, expect, type Page } from "@playwright/test";

const MASTER = "correct-horse-battery-staple-77!";
const TOTP = "JBSWY3DPEHPK3PXP";

async function addEntry(page: Page, title: string, totp: boolean) {
  await page
    .getByRole("button", { name: /add entry/i })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: /add entry/i });
  await dialog.getByLabel(/title/i).fill(title);
  await dialog.getByLabel(/username/i).fill("alice@example.com");
  await dialog.getByLabel(/^password/i).fill("super-secret-123!");
  if (totp) await dialog.locator('input[placeholder*="Base32"]').fill(TOTP);
  await dialog.getByRole("button", { name: /^add entry$/i }).click();
  await expect(dialog).toBeHidden();
}

/** Pairs of entry boxes that intersect, by index. */
async function overlaps(page: Page) {
  return page.locator("[data-entry-id]").evaluateAll((nodes) => {
    const boxes = nodes.map((n) => n.getBoundingClientRect());
    const hits: string[] = [];
    boxes.forEach((a, i) => {
      boxes.slice(i + 1).forEach((b, j) => {
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 0.5 && y > 0.5) hits.push(`${i}/${i + 1 + j} by ${Math.round(y)}px`);
      });
    });
    return hits;
  });
}

test("entry cards never overlap, at any width", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: /create.*vault/i }).click();
  await page.getByLabel(/^master password/i).fill(MASTER);
  await page.getByLabel(/confirm/i).fill(MASTER);
  await page.getByRole("button", { name: /create vault/i }).click();
  await expect(page.getByText(/your vault is empty/i)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /skip for now/i }).click();

  for (let i = 0; i < 6; i++) await addEntry(page, `Site ${i + 1}`, i % 2 === 0);

  await page.getByRole("button", { name: /grid view/i }).click();
  await expect(page.locator("[data-entry-id]")).toHaveCount(6);

  // Wide, the desktop window's minimum (single column), wide again: rows must be re-measured.
  for (const width of [1280, 800, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => overlaps(page), { message: `grid at ${width}px` }).toEqual([]);
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/grid-${width}.png` });
  }

  await page.getByRole("button", { name: /list view/i }).click();
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.locator("[data-entry-id]")).toHaveCount(6);
    await expect.poll(() => overlaps(page), { message: `list at ${width}px` }).toEqual([]);
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/list-${width}.png` });
  }
});
