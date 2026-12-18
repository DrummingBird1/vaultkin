/**
 * The real background script, with chrome.* stubbed, gets the browser's
 * onInstalled event for a first install, an update and a same-version reload.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

// The pairing store needs IndexedDB; not part of this test.
vi.mock("./desktop-bridge", async (real) => ({
  ...(await real<typeof import("./desktop-bridge")>()),
  isPaired: async () => false,
}));

type Listener = (details: { reason: string; previousVersion?: string }) => void;
let onInstalled: Listener;
const created: string[] = [];
const stored: Record<string, unknown> = {};
const event = () => ({ addListener: vi.fn(), removeListener: vi.fn() });

beforeAll(async () => {
  vi.stubGlobal("chrome", {
    runtime: {
      onInstalled: { addListener: (f: Listener) => (onInstalled = f) },
      onStartup: event(),
      onMessage: event(),
      onConnect: event(),
      getManifest: () => ({ version: "0.9.0" }),
      getURL: (p: string) => `chrome-extension://id/${p}`,
      connectNative: vi.fn(() => {
        throw new Error("no host");
      }),
      lastError: undefined,
    },
    tabs: {
      onRemoved: event(),
      onUpdated: event(),
      create: async (t: { url: string }) => created.push(t.url),
    },
    action: { setBadgeText: async () => undefined },
    storage: {
      local: { get: async () => ({}), set: async (v: object) => void Object.assign(stored, v) },
      session: { get: async () => ({}), set: async () => undefined, remove: async () => undefined },
      onChanged: event(),
    },
    scripting: {
      getRegisteredContentScripts: async () => [],
      registerContentScripts: async () => undefined,
      unregisterContentScripts: async () => undefined,
    },
    commands: { onCommand: event() },
    permissions: { contains: async () => false },
  });
  await import("./background");
});

const fire = async (details: Parameters<Listener>[0]) => {
  created.length = 0;
  onInstalled(details);
  await new Promise((r) => setTimeout(r, 0));
};

describe("background: install and update", () => {
  it("opens the welcome page after a first install", async () => {
    await fire({ reason: "install" });
    expect(created).toEqual(["chrome-extension://id/welcome/welcome.html"]);
    expect(stored.updatedTo).toBeUndefined();
  });

  it("opens what's new after an update and keeps the summary for the toolbar", async () => {
    await fire({ reason: "update", previousVersion: "0.8.0" });
    expect(created).toEqual(["chrome-extension://id/whatsnew/whatsnew.html"]);
    expect(stored.updatedTo).toBe("0.9.0");
  });

  it("opens nothing when the same version is reloaded", async () => {
    await fire({ reason: "update", previousVersion: "0.9.0" });
    expect(created).toEqual([]);
  });
});
