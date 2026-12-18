import { describe, expect, it } from "vitest";
import { checksFor, STEPS, type Kind } from "./checks";

const line = (k: Kind) =>
  checksFor(k)
    .map((c) => ({ ok: "+", fail: "-", unknown: "?" })[c.result])
    .join("");

describe("connection check", () => {
  it.each<[Kind, string]>([
    ["ready", "+++++"],
    ["not-installed", "-????"],
    ["host-failed", "-????"],
    ["app-not-running", "+-???"],
    ["disconnected", "+-???"],
    ["connecting", "+????"],
    ["update-app", "++-??"],
    ["update-extension", "++-??"],
    ["locked", "+++-?"],
    ["unpaired", "++++-"],
    ["app-changed", "++++-"],
  ])("%s → %s", (kind, expected) => {
    expect(line(kind)).toBe(expected);
    expect(checksFor(kind)).toHaveLength(STEPS.length);
  });
});
