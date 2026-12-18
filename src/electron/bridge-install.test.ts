// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { BridgeInstaller, defaultValue, stableCopy, type InstallEnv } from "./bridge-install";

const DEV_ID = "abcdefghijklmnopabcdefghijklmnop";
const key = (vendor: string) =>
  `HKCU\\Software\\${vendor}\\NativeMessagingHosts\\com.securevault.bridge`;

let root: string;
let values: Map<string, string>;
let host: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "sv-install-"));
  values = new Map();
  host = path.join(root, "app1", "host.exe");
  fs.mkdirSync(path.dirname(host));
  fs.writeFileSync(host, "host");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function installer(platform: NodeJS.Platform, profiles: string[]) {
  for (const p of profiles) fs.mkdirSync(path.join(root, p), { recursive: true });
  const env: InstallEnv = {
    platform,
    home: path.join(root, "home"),
    localAppData: path.join(root, "local"),
    appData: path.join(root, "roaming"),
    userData: path.join(root, "data"),
    hostCommand: () => host,
    registry: {
      get: async (k) => values.get(k) ?? null,
      set: async (k, v) => void values.set(k, v),
      remove: async (k) => void values.delete(k),
    },
  };
  return new BridgeInstaller(env);
}
const win = () =>
  installer("win32", ["local/Google/Chrome", "local/Microsoft/Edge", "roaming/Mozilla/Firefox"]);

describe("browser registration", () => {
  it("lists installed browsers only, all off at first, and changes nothing", async () => {
    const s = await win().status();
    expect(s.map((b) => [b.id, b.enabled, b.ok])).toEqual([
      ["chrome", false, false],
      ["edge", false, false],
      ["firefox", false, false],
    ]);
    expect(await win().repair()).toEqual([]);
    expect(values.size).toBe(0);
  });

  it("turns browsers on and off one by one", async () => {
    const i = win();
    await i.setBrowser("chrome", true, DEV_ID);
    expect([...values.keys()]).toEqual([key("Google\\Chrome")]);
    // The second browser keeps the first one working.
    const s = await i.setBrowser("edge", true);
    expect(s.filter((b) => b.ok).map((b) => b.id)).toEqual(["chrome", "edge"]);
    const manifest = JSON.parse(fs.readFileSync(values.get(key("Microsoft\\Edge"))!, "utf8"));
    expect(manifest).toMatchObject({
      name: "com.securevault.bridge",
      path: host,
      type: "stdio",
      allowed_origins: [`chrome-extension://${DEV_ID}/`],
    });
    await i.setBrowser("chrome", false);
    expect([...values.keys()]).toEqual([key("Microsoft\\Edge")]);
  });

  it("allows Firefox by add-on id and needs no id from the user", async () => {
    await win().setBrowser("firefox", true);
    const manifest = JSON.parse(fs.readFileSync(values.get(key("Mozilla"))!, "utf8"));
    expect(manifest.allowed_extensions).toEqual(["{40652986-4543-48c0-97f0-dd0ae5279fb6}"]);
    expect(manifest.allowed_origins).toBeUndefined();
  });

  it("turning on two at once keeps both, each with its own development id", async () => {
    const other = "ponmlkjihgfedcbaponmlkjihgfedcba";
    await Promise.all([
      win().setBrowser("chrome", true, DEV_ID),
      win().setBrowser("edge", true, other),
    ]);
    const s = await win().status();
    expect(s.filter((b) => b.ok).map((b) => b.id)).toEqual(["chrome", "edge"]);
    const manifest = fs.readFileSync(values.get(key("Google\\Chrome"))!, "utf8");
    expect(manifest).toContain(DEV_ID);
    expect(manifest).toContain(other);
  });

  it("finds Firefox on macOS by its profile and registers it where Firefox looks", async () => {
    const i = installer("darwin", ["home/Library/Application Support/Firefox"]);
    expect((await i.setBrowser("firefox", true)).map((b) => [b.id, b.ok])).toEqual([
      ["firefox", true],
    ]);
    const support = path.join(root, "home/Library/Application Support");
    expect(
      fs.existsSync(path.join(support, "Mozilla/NativeMessagingHosts/com.securevault.bridge.json")),
    ).toBe(true);
  });

  it("keeps an id saved by an earlier build, and drops ids when all are off", async () => {
    const file = path.join(root, "data/native-messaging/browsers.json");
    const write = (o: object) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(o));
    };
    write({ enabled: ["chrome"], devId: DEV_ID });
    expect(await win().repair()).toEqual(["chrome"]);
    expect((await win().status())[0].ok).toBe(true);
    write({ enabled: ["chrome"] });
    await win().repair();
    expect((await win().status())[0].ok).toBe(false); // no extension may connect
    write({ enabled: ["chrome"], devIds: [DEV_ID] });
    await win().setBrowser("chrome", false);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ enabled: [], devIds: [] });
  });

  it("reads paths in any language from an exported key", () => {
    const text =
      'Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\X]\r\n@="C:\\\\Users\\\\דנה ₪\\\\a.json"\r\n';
    expect(defaultValue(text)).toBe("C:\\Users\\דנה ₪\\a.json");
    expect(defaultValue("[HKEY_CURRENT_USER\\X]\r\n")).toBeNull();
  });

  it("refuses bad input", async () => {
    await expect(win().setBrowser("netscape", true)).rejects.toThrow();
    await expect(win().setBrowser("chrome", true, "nope")).rejects.toThrow();
    await expect(win().setBrowser("chrome", true)).rejects.toThrow();
    expect(values.size).toBe(0);
  });

  it("repairs browsers that are on after the app moved, and no others", async () => {
    await win().setBrowser("chrome", true, DEV_ID);
    expect(await win().repair()).toEqual([]);
    host = path.join(root, "app2", "host.exe");
    fs.mkdirSync(path.dirname(host));
    fs.writeFileSync(host, "host");
    expect((await win().status())[0]).toMatchObject({ enabled: true, ok: false });
    expect(await win().repair()).toEqual(["chrome"]);
    expect((await win().status())[0].ok).toBe(true);
    // Another program took the key over.
    values.set(key("Google\\Chrome"), "C:\\other.json");
    expect(await win().repair()).toEqual(["chrome"]);
    expect([...values.keys()]).toEqual([key("Google\\Chrome")]);
  });

  it.each([
    ["linux", "home/.config/google-chrome", "NativeMessagingHosts"],
    ["darwin", "home/Library/Application Support/Google/Chrome", "NativeMessagingHosts"],
  ] as const)("%s: writes the manifest into the browser's folder", async (os_, dir, sub) => {
    const i = installer(os_, [dir]);
    await i.setBrowser("chrome", true, DEV_ID);
    const file = path.join(root, dir, sub, "com.securevault.bridge.json");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).path).toBe(host);
    expect((await i.status())[0].ok).toBe(true);
    await i.setBrowser("chrome", false);
    expect(fs.existsSync(file)).toBe(false);
    expect(values.size).toBe(0);
  });
});

it("stableCopy copies the host once and replaces it when it changed", () => {
  const dir = path.join(root, "fixed");
  fs.mkdirSync(dir);
  const copy = stableCopy(host, dir);
  expect(fs.readFileSync(copy, "utf8")).toBe("host");
  fs.writeFileSync(host, "host v2");
  expect(stableCopy(host, dir)).toBe(copy);
  expect(fs.readFileSync(copy, "utf8")).toBe("host v2");
});
