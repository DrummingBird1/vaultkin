// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// A clipboard that behaves like Electron's on Windows: while another program
// holds it, writes resolve without doing anything and reads come back empty.
const os = vi.hoisted(() => ({
  items: {} as Record<string, string>,
  busy: false,
  writes: 0,
  plainWrites: 0,
}));
vi.mock("electron", () => ({
  ClipboardItem: class {
    constructor(public data: Record<string, Blob>) {}
  },
  clipboard: {
    write: async ([item]: { data: Record<string, Blob> }[]) => {
      os.writes++;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(item!.data)) next[k] = await v.text();
      if (!os.busy) os.items = next;
    },
    writeText: async (t: string) => {
      os.plainWrites++;
      if (!os.busy) os.items = { "text/plain": t };
    },
    readText: async () => (os.busy ? "" : (os.items["text/plain"] ?? "")),
    has: async (f: string) => !os.busy && f in os.items,
    clear: () => void (os.items = {}),
  },
}));

const realPlatform = process.platform;
const setPlatform = (value: string) => Object.defineProperty(process, "platform", { value });
let mod: typeof import("./secure-clipboard");

beforeEach(async () => {
  Object.assign(os, { items: {}, busy: false, writes: 0, plainWrites: 0 });
  vi.useFakeTimers();
  vi.resetModules();
  mod = await import("./secure-clipboard");
});
afterEach(() => {
  vi.useRealTimers();
  setPlatform(realPlatform);
});

describe("secret clipboard on Windows", () => {
  beforeEach(() => setPlatform("win32"));

  it("writes the text and the three exclusion formats in one write", async () => {
    expect(await mod.writeSecret("s3cret")).toEqual({ ok: true, excluded: true });
    expect(os.writes).toBe(1);
    const fmt = (n: string) => `electron application/osclipboard;format="${n}"`;
    expect(os.items).toEqual({
      "text/plain": "s3cret",
      [fmt("ExcludeClipboardContentFromMonitorProcessing")]: "\0\0\0\0",
      [fmt("CanIncludeInClipboardHistory")]: "\0\0\0\0",
      [fmt("CanUploadToCloudClipboard")]: "\0\0\0\0",
    });
  });

  it("fails, and never falls back to an unprotected copy, while the clipboard is busy", async () => {
    os.items = { "text/plain": "user text" };
    os.busy = true;
    const r = mod.writeSecret("s3cret");
    await vi.runAllTimersAsync();
    expect(await r).toEqual({ ok: false, excluded: false });
    expect(os.plainWrites).toBe(0);
    // Nothing is written later, once the clipboard is free again.
    os.busy = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(os.items).toEqual({ "text/plain": "user text" });
  });

  it("retries a short hold", async () => {
    os.busy = true;
    const r = mod.writeSecret("s3cret");
    await vi.advanceTimersByTimeAsync(50);
    os.busy = false;
    await vi.runAllTimersAsync();
    expect(await r).toEqual({ ok: true, excluded: true });
    expect(os.items["text/plain"]).toBe("s3cret");
  });

  it("an older copy stops retrying when a newer copy or a clear arrives", async () => {
    os.busy = true;
    const older = mod.writeSecret("older");
    await vi.advanceTimersByTimeAsync(50);
    const newer = mod.writeSecret("newer");
    os.busy = false;
    await vi.runAllTimersAsync();
    expect((await older).ok).toBe(false);
    expect((await newer).ok).toBe(true);
    expect(os.items["text/plain"]).toBe("newer");

    os.busy = true;
    const late = mod.writeSecret("late");
    await vi.advanceTimersByTimeAsync(50);
    const cleared = mod.clearSecret(); // e.g. the vault locked
    os.busy = false;
    await vi.runAllTimersAsync();
    expect((await late).ok).toBe(false);
    expect(await cleared).toBe(true);
    expect(os.items).toEqual({});
  });

  it("after a failed copy, still clears the earlier secret but not the user's text", async () => {
    await mod.writeSecret("first");
    os.busy = true;
    const failed = mod.writeSecret("second");
    await vi.runAllTimersAsync();
    expect((await failed).ok).toBe(false);
    os.busy = false;
    expect(await mod.clearSecret()).toBe(true);
    expect(os.items).toEqual({});

    await mod.writeSecret("third");
    os.items = { "text/plain": "user text" };
    expect(await mod.clearSecret()).toBe(false);
    expect(os.items["text/plain"]).toBe("user text");
  });
});

it.each(["darwin", "linux"])("%s: plain copy, reported as not excluded", async (platform) => {
  setPlatform(platform);
  expect(await mod.writeSecret("s3cret")).toEqual({ ok: true, excluded: false });
  expect(os.writes).toBe(0);
  expect(os.items).toEqual({ "text/plain": "s3cret" });
  expect(await mod.clearSecret()).toBe(true);
});
