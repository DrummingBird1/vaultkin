/// <reference types="node" />
import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { HISTORY_URL, NOTES, pageAfterInstall, showSummary, siteUrl, SUPPORT } from "./updates";

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const locale = (lang: string) =>
  JSON.parse(fs.readFileSync(path.join(root, "_locales", lang, "messages.json"), "utf8"));

describe("what's new after an update", () => {
  it("opens the welcome page on install and what's new on every real update", () => {
    expect(pageAfterInstall({ reason: "install" }, "0.9.0")).toBe("welcome/welcome.html");
    expect(pageAfterInstall({ reason: "update", previousVersion: "0.1.0" }, "0.9.0")).toBe(
      "whatsnew/whatsnew.html",
    );
    // A patch is an update too.
    expect(pageAfterInstall({ reason: "update", previousVersion: "0.9.0" }, "0.9.1")).toBe(
      "whatsnew/whatsnew.html",
    );
  });

  it("opens nothing on a reload of the same version or a browser update", () => {
    expect(pageAfterInstall({ reason: "update", previousVersion: "0.9.0" }, "0.9.0")).toBeNull();
    expect(pageAfterInstall({ reason: "update" }, "0.9.0")).toBeNull();
    expect(pageAfterInstall({ reason: "chrome_update" }, "0.9.0")).toBeNull();
    expect(pageAfterInstall({ reason: "shared_module_update" }, "0.9.0")).toBeNull();
  });

  it("opens nothing after a downgrade, and compares versions as numbers", () => {
    expect(pageAfterInstall({ reason: "update", previousVersion: "0.9.0" }, "0.8.5")).toBeNull();
    expect(pageAfterInstall({ reason: "update", previousVersion: "0.9.0" }, "0.10.0")).toBe(
      "whatsnew/whatsnew.html",
    );
    expect(pageAfterInstall({ reason: "update", previousVersion: "0.9" }, "0.9.0")).toBeNull();
  });

  it("shows the toolbar summary until it is closed", () => {
    expect(showSummary({ updatedTo: "0.9.0" }, "0.9.0")).toBe(true);
    expect(showSummary({ updatedTo: "0.9.0", summaryClosed: "0.9.0" }, "0.9.0")).toBe(false);
    expect(showSummary({ updatedTo: "0.9.0", summaryClosed: "0.8.0" }, "0.9.0")).toBe(true);
    expect(showSummary({}, "0.9.0")).toBe(false);
  });

  it("describes the version in the manifest, with 3 to 5 summary lines", () => {
    expect(NOTES.version).toBe(manifest.version);
    expect(NOTES.summary.length).toBeGreaterThanOrEqual(3);
    expect(NOTES.summary.length).toBeLessThanOrEqual(5);
  });

  it("has every text in every language", () => {
    const keys = [
      ...NOTES.added,
      ...NOTES.changed,
      ...NOTES.fixed,
      ...SUPPORT.map((s) => s.key),
      "whatsNewTitle",
      "whatsNewOpen",
      "supportIntro",
      "moreFromSolvaris",
    ];
    for (const lang of ["en", "he"])
      for (const key of keys) expect(locale(lang)[key]?.message, `${lang}:${key}`).toBeTruthy();
  });

  it("links only to plain https pages without tracking parameters", () => {
    const urls = [...SUPPORT.map((s) => s.href), siteUrl("en"), siteUrl("he"), HISTORY_URL];
    for (const url of urls) {
      const u = new URL(url);
      expect(u.protocol).toBe("https:");
      expect(u.search).toBe("");
    }
    expect(SUPPORT.map((s) => new URL(s.href).hostname)).toEqual([
      "ko-fi.com",
      "buymeacoffee.com",
      "www.patreon.com",
    ]);
    expect(siteUrl("he")).toBe("https://solvaris-website.pages.dev/he/projects/vaultkin/");
  });
});
