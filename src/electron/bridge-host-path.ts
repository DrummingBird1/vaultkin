/**
 * @file src/electron/bridge-host-path.ts
 * The command the browser runs.
 * - Packaged: the standalone host binary (the app binary has RunAsNode off).
 * - Dev: a wrapper that starts bridge-host.js with Electron in Node mode (the
 *   plain app binary writes a CRLF to stdout on Windows, which breaks native
 *   messaging).
 */
import { app } from "electron";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { BridgeInstaller, stableCopy, windowsRegistry } from "./bridge-install";

/** Standalone host shipped with packaged builds (scripts/build-bridge-host.mjs). */
function packagedHostPath(): string {
  const name = `vaultkin-bridge-host${process.platform === "win32" ? ".exe" : ""}`;
  return path.join(process.resourcesPath, "bridge-host", name);
}

function hostCommand(dir: string): string {
  if (app.isPackaged) {
    const exe = packagedHostPath();
    if (!fs.existsSync(exe)) throw new Error(`Browser bridge host missing: ${exe}`);
    return process.env.APPIMAGE ? stableCopy(exe, dir) : exe;
  }
  const hostJs = path.join(__dirname, "bridge-host.js");
  if (process.platform === "win32") {
    const cmd = path.join(dir, "securevault-host.cmd");
    fs.writeFileSync(
      cmd,
      `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${hostJs}" %*\r\n`,
    );
    return cmd;
  }
  const sh = path.join(dir, "securevault-host.sh");
  fs.writeFileSync(
    sh,
    `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${hostJs}" "$@"\n`,
    { mode: 0o700 },
  );
  return sh;
}

export const createInstaller = () =>
  new BridgeInstaller({
    platform: process.platform,
    home: os.homedir(),
    localAppData: process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
    appData: process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"),
    userData: app.getPath("userData"),
    registry: windowsRegistry,
    hostCommand,
  });
