import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS } from "./settings-sections";
import { FEATURES } from "../features";

describe("settings sections", () => {
  it("lists the browser extension only when the feature is on", () => {
    expect(SETTINGS_SECTIONS.includes("extension")).toBe(FEATURES.browserExtension);
  });
  it("keeps the other sections", () => {
    expect(SETTINGS_SECTIONS).toEqual(
      expect.arrayContaining(["appearance", "security", "sync", "updates", "danger"]),
    );
  });
});
