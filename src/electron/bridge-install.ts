/**
 * @file src/electron/bridge-install.ts
 * Registers the native-messaging host with the browsers the user turned on
 * (Settings → Browser extension), so that they can launch the relay. Writes
 * only to the current user's profile:
 *   - the host manifests and the list of chosen browsers under userData;
 *   - Windows: HKCU\Software\<browser>\NativeMessagingHosts\com.securevault.bridge
 *   - macOS/Linux: the browser's per-user NativeMessagingHosts directory.
 *
 * repair() runs at startup and touches only browsers that are already on: the
 * app may have moved, or an update may have changed the allowed extensions.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { HOST_NAME } from "./bridge-transport";
import { EXTENSION_IDS } from "./extension-ids";

const EXTENSION_ID = /^[a-p]{32}$/;

interface BrowserDef {
  id: string;
  name: string;
  /** Registry key under HKCU\Software (Windows). */
  key: string;
  /** Profile folders, relative to LOCALAPPDATA (Firefox: APPDATA), Application Support, home. */
  win: string;
  mac: string;
  linux: string;
  /** Where the manifest goes on macOS, if not in the profile folder. */
  macHosts?: string;
}

export const BROWSERS: BrowserDef[] = [
  {
    id: "chrome",
    name: "Google Chrome",
    key: "Google\\Chrome",
    win: "Google/Chrome",
    mac: "Google/Chrome",
    linux: ".config/google-chrome",
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    key: "Microsoft\\Edge",
    win: "Microsoft/Edge",
    mac: "Microsoft Edge",
    linux: ".config/microsoft-edge",
  },
  {
    id: "brave",
    name: "Brave",
    key: "BraveSoftware\\Brave-Browser",
    win: "BraveSoftware/Brave-Browser",
    mac: "BraveSoftware/Brave-Browser",
    linux: ".config/BraveSoftware/Brave-Browser",
  },
  {
    id: "chromium",
    name: "Chromium",
    key: "Chromium",
    win: "Chromium",
    mac: "Chromium",
    linux: ".config/chromium",
  },
  {
    id: "firefox",
    name: "Firefox",
    key: "Mozilla",
    win: "Mozilla/Firefox",
    mac: "Firefox",
    linux: ".mozilla",
    macHosts: "Mozilla",
  },
];

export interface BrowserStatus {
  id: string;
  name: string;
  /** The user turned it on here. */
  enabled: boolean;
  /** Turned on, and the registration really points at this app. */
  ok: boolean;
  /** No published extension yet: an id has to be entered by hand. */
  needsId: boolean;
}

export interface Registry {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Everything outside this module, so tests never touch the real profile. */
export interface InstallEnv {
  platform: NodeJS.Platform;
  home: string;
  localAppData: string;
  appData: string;
  userData: string;
  registry: Registry;
  /** Path of the program the browser starts. May create it inside `dir`. */
  hostCommand(dir: string): string;
}

interface Saved {
  enabled: string[];
  /** Development builds can have another id in each browser. */
  devIds: string[];
}
const MAX_DEV_IDS = 5;

/** Changes run one after another: each reads the saved list and writes it back. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

const reg = (args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile("reg", args, { windowsHide: true }, (err, out) => (err ? reject(err) : resolve(out))),
  );

/** A registry key's default value, from the text of a .reg file. */
export function defaultValue(regFile: string): string | null {
  const v = /^@="(.*)"\r?$/m.exec(regFile)?.[1];
  return v === undefined ? null : v.replace(/\\(["\\])/g, "$1");
}

export const windowsRegistry: Registry = {
  // `reg query` prints in the console's old code page and loses Hebrew paths;
  // an exported file is Unicode.
  get: async (key) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vaultkin-"));
    const file = path.join(dir, "key.reg");
    try {
      await reg(["export", key, file, "/y"]);
      return defaultValue(fs.readFileSync(file, "utf16le"));
    } catch {
      return null;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
  set: async (key, value) =>
    void (await reg(["add", key, "/ve", "/t", "REG_SZ", "/d", value, "/f"])),
  remove: async (key) => {
    const exists = () =>
      reg(["query", key]).then(
        () => true,
        () => false,
      );
    if (!(await exists())) return;
    await reg(["delete", key, "/f"]).catch(() => undefined);
    if (await exists()) throw new Error("The browser's registry key could not be removed");
  },
};

/**
 * AppImage mounts itself at a new temporary path on every start, so the host is
 * copied to a fixed place, and again whenever its content differs.
 */
export function stableCopy(source: string, dir: string): string {
  const target = path.join(dir, path.basename(source));
  const hash = (f: string) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  if (!fs.existsSync(target) || hash(target) !== hash(source)) {
    fs.copyFileSync(source, `${target}.new`);
    fs.chmodSync(`${target}.new`, 0o700);
    fs.renameSync(`${target}.new`, target); // also works while the old one runs
  }
  return target;
}

export class BridgeInstaller {
  constructor(private readonly env: InstallEnv) {}

  private get dir() {
    return path.join(this.env.userData, "native-messaging");
  }
  private get savedFile() {
    return path.join(this.dir, "browsers.json");
  }

  private load(): Saved {
    try {
      const s = JSON.parse(fs.readFileSync(this.savedFile, "utf8")) as Partial<Saved> & {
        devId?: unknown; // written by earlier development builds
      };
      const ids = [s.devId, ...(Array.isArray(s.devIds) ? s.devIds : [])];
      const known = (id: unknown) => BROWSERS.some((b) => b.id === id);
      return {
        enabled: Array.isArray(s.enabled) ? s.enabled.filter(known) : [],
        devIds: ids.filter((id): id is string => typeof id === "string" && EXTENSION_ID.test(id)),
      };
    } catch {
      return { enabled: [], devIds: [] };
    }
  }

  private save(s: Saved) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.savedFile, JSON.stringify(s, null, 2));
  }

  private profileDir(b: BrowserDef): string {
    const { platform, home, localAppData, appData } = this.env;
    if (platform === "win32") return path.join(b.id === "firefox" ? appData : localAppData, b.win);
    if (platform === "darwin") return path.join(home, "Library/Application Support", b.mac);
    return path.join(home, b.linux);
  }

  /** Where the browser looks for the manifest: a registry key or a file. */
  private slot(b: BrowserDef): string {
    if (this.env.platform === "win32")
      return `HKCU\\Software\\${b.key}\\NativeMessagingHosts\\${HOST_NAME}`;
    const sub =
      b.id === "firefox" && this.env.platform !== "darwin"
        ? "native-messaging-hosts"
        : "NativeMessagingHosts";
    const base =
      b.macHosts && this.env.platform === "darwin"
        ? path.join(this.env.home, "Library/Application Support", b.macHosts)
        : this.profileDir(b);
    return path.join(base, sub, `${HOST_NAME}.json`);
  }

  private manifestFile(b: BrowserDef) {
    const kind = b.id === "firefox" ? ".firefox" : "";
    return path.join(this.dir, `${HOST_NAME}${kind}.json`);
  }

  private manifest(b: BrowserDef, command: string, devIds: string[]): string {
    const ids = [...EXTENSION_IDS.chromium, ...devIds];
    const allowed =
      b.id === "firefox"
        ? { allowed_extensions: [EXTENSION_IDS.firefox] }
        : { allowed_origins: ids.map((id) => `chrome-extension://${id}/`) };
    const base = { name: HOST_NAME, description: "Vaultkin browser bridge", path: command };
    return JSON.stringify({ ...base, type: "stdio", ...allowed }, null, 2);
  }

  private async isRegistered(b: BrowserDef, saved: Saved, command: string): Promise<boolean> {
    const read = (f: string) => {
      try {
        return fs.readFileSync(f, "utf8");
      } catch {
        return null;
      }
    };
    const want = this.manifest(b, command, saved.devIds);
    if (!fs.existsSync(command)) return false;
    if (b.id !== "firefox" && !EXTENSION_IDS.chromium.length && !saved.devIds.length) return false;
    if (this.env.platform !== "win32") return read(this.slot(b)) === want;
    const file = this.manifestFile(b);
    return (await this.env.registry.get(this.slot(b))) === file && read(file) === want;
  }

  private async register(b: BrowserDef, saved: Saved, command: string) {
    const text = this.manifest(b, command, saved.devIds);
    if (this.env.platform === "win32") {
      fs.writeFileSync(this.manifestFile(b), text);
      await this.env.registry.set(this.slot(b), this.manifestFile(b));
    } else {
      fs.mkdirSync(path.dirname(this.slot(b)), { recursive: true });
      fs.writeFileSync(this.slot(b), text);
    }
  }

  private command(): string {
    fs.mkdirSync(this.dir, { recursive: true });
    return this.env.hostCommand(this.dir);
  }

  /** Installed browsers, and any that is still on. */
  async status(): Promise<BrowserStatus[]> {
    const saved = this.load();
    let command = "";
    if (saved.enabled.length)
      try {
        command = this.command();
      } catch {
        /* host missing: nothing is ok */
      }
    const list: BrowserStatus[] = [];
    for (const b of BROWSERS) {
      const enabled = saved.enabled.includes(b.id);
      if (!enabled && !fs.existsSync(this.profileDir(b))) continue;
      list.push({
        id: b.id,
        name: b.name,
        enabled,
        ok: enabled && !!command && (await this.isRegistered(b, saved, command)),
        needsId: b.id !== "firefox" && EXTENSION_IDS.chromium.length === 0,
      });
    }
    return list;
  }

  setBrowser(id: string, on: boolean, devId?: string): Promise<BrowserStatus[]> {
    return inTurn(() => this.change(id, on, devId));
  }

  private async change(id: string, on: boolean, devId?: string): Promise<BrowserStatus[]> {
    const b = BROWSERS.find((x) => x.id === id);
    if (!b) throw new Error("Unknown browser");
    const saved = this.load();
    if (on) {
      if (devId) {
        if (!EXTENSION_ID.test(devId)) throw new Error("Not a valid extension id");
        saved.devIds = [...new Set([devId, ...saved.devIds])].slice(0, MAX_DEV_IDS);
      }
      if (b.id !== "firefox" && !EXTENSION_IDS.chromium.length && !saved.devIds.length)
        throw new Error("No extension id");
      await this.register(b, saved, this.command());
      saved.enabled = [...new Set([...saved.enabled, id])];
    } else {
      if (this.env.platform === "win32") await this.env.registry.remove(this.slot(b));
      else fs.rmSync(this.slot(b), { force: true });
      saved.enabled = saved.enabled.filter((x) => x !== id);
      if (!saved.enabled.some((x) => x !== "firefox")) saved.devIds = [];
    }
    this.save(saved);
    return this.status();
  }

  /** Fixes registrations that no longer match. Returns the browsers it fixed. */
  repair(): Promise<string[]> {
    return inTurn(() => this.fix());
  }

  private async fix(): Promise<string[]> {
    const saved = this.load();
    if (!saved.enabled.length) return [];
    const command = this.command();
    const fixed: string[] = [];
    for (const b of BROWSERS) {
      if (!saved.enabled.includes(b.id) || (await this.isRegistered(b, saved, command))) continue;
      await this.register(b, saved, command);
      fixed.push(b.id);
    }
    return fixed;
  }
}
