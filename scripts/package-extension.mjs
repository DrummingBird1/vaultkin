#!/usr/bin/env node
/**
 * @file scripts/package-extension.mjs
 * Builds the store packages of the browser extension from build/ into dist/<browser>/:
 * one zip each for Chrome, Edge and Firefox, plus dist/<browser>/SHA256SUMS-<browser>-<version>.txt next to each zip. The zips are reproducible:
 * sorted file order, a fixed date, no source maps.
 *
 * The checks run on the final packages, not on the source manifest: exact
 * permissions, no externally_connectable, no development hosts, the version
 * from extension/manifest.json, and the Firefox add-on id and data
 * declaration. Old zips are moved to archive/<version>/, never overwritten.
 *
 *   pnpm package:extension            # builds first
 *   pnpm package:extension --no-build # packages the current build/
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "dist");
const source = JSON.parse(readFileSync(path.join(root, "extension", "manifest.json"), "utf8"));
const version = source.version;

const PERMISSIONS = ["nativeMessaging", "scripting", "storage"];
const HOSTS = ["http://*/*", "https://*/*"];
const FIREFOX_ID = "{40652986-4543-48c0-97f0-dd0ae5279fb6}";
const DEV_HOSTS = /localhost|127\.0\.0\.1|\[::1\]/;

if (!process.argv.includes("--no-build"))
  execFileSync(process.execPath, [path.join(root, "scripts", "build-extension.mjs"), "--release"], {
    stdio: "inherit",
  });

/** All files under dir, sorted, as [relative path with /, absolute path]. */
function files(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((d) => {
      const abs = path.join(dir, d.name);
      return d.isDirectory()
        ? files(abs, base)
        : [[path.relative(base, abs).split(path.sep).join("/"), abs]];
    })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ── zip writer: deflate, fixed date (1980-01-01), no extra fields ───────────
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, packed);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(8, 10);
    head.writeUInt16LE(DOS_TIME, 12);
    head.writeUInt16LE(DOS_DATE, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(nameBuf.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(head, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

// ── checks on what goes into each package ───────────────────────────────────
let errors = 0;
const fail = (target, msg) => {
  console.error(`✖ ${target}: ${msg}`);
  errors++;
};
const same = (a = [], b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

function check(target, entries) {
  const manifest = JSON.parse(entries.find(([n]) => n === "manifest.json")[1].toString("utf8"));
  if (manifest.version !== version)
    fail(target, `version ${manifest.version}, expected ${version}`);
  if (!same(manifest.permissions, PERMISSIONS))
    fail(target, `permissions ${JSON.stringify(manifest.permissions)}`);
  if (!same(manifest.host_permissions, HOSTS))
    fail(target, `host permissions ${JSON.stringify(manifest.host_permissions)}`);
  if (manifest.optional_permissions?.length) fail(target, "optional permissions present");
  if (manifest.externally_connectable) fail(target, "externally_connectable present");
  if (manifest.content_scripts)
    fail(target, "static content scripts (they are registered after connecting)");
  for (const [name, data] of entries) {
    if (name.endsWith(".map")) fail(target, `source map ${name}`);
    if (/\.(js|html|json|css)$/.test(name) && DEV_HOSTS.test(data.toString("utf8")))
      fail(target, `development host in ${name}`);
    if (/sourceMappingURL/.test(data.toString("utf8"))) fail(target, `source map link in ${name}`);
  }
  for (const page of ["popup/popup.html", "welcome/welcome.html", "whatsnew/whatsnew.html"])
    if (!entries.some(([n]) => n === page)) fail(target, `missing ${page}`);
  if (target === "firefox") {
    const gecko = manifest.browser_specific_settings?.gecko ?? {};
    if (gecko.id !== FIREFOX_ID) fail(target, `add-on id ${gecko.id}`);
    if (!same(gecko.data_collection_permissions?.required, ["none"]))
      fail(target, "data_collection_permissions must declare none");
    if (manifest.background?.service_worker) fail(target, "service_worker in the Firefox manifest");
  } else if (!manifest.background?.service_worker) fail(target, "no service worker");
}

const TARGETS = {
  chrome: path.join(root, "build", "extension"),
  edge: path.join(root, "build", "extension"),
  firefox: path.join(root, "build", "extension-firefox"),
};

// Check every package first; write nothing unless all are clean.
const built = [];
for (const [target, dir] of Object.entries(TARGETS)) {
  if (!existsSync(dir)) {
    fail(target, `${path.relative(root, dir)} is missing; run pnpm build:extension`);
    continue;
  }
  const entries = files(dir)
    .filter(([name]) => !name.endsWith(".map"))
    .map(([name, abs]) => {
      let data = readFileSync(abs);
      // Same bytes whatever line endings the checkout uses.
      if (/\.(js|json|html|css|txt|md)$/.test(name))
        data = Buffer.from(data.toString("utf8").replace(/\r\n/g, "\n"));
      // esbuild leaves a link to the map that is not shipped.
      if (name.endsWith(".js"))
        data = Buffer.from(
          data.toString("utf8").replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n"),
        );
      return [name, data];
    });
  if (!entries.some(([n]) => n === "manifest.json")) fail(target, "no manifest.json");
  else check(target, entries);
  built.push([target, entries]);
}
if (errors) {
  console.error(`${errors} problem(s); no package was written.`);
  process.exit(1);
}

/** Never overwrite: move an old file to archive/<version>/ with its date. */
function moveAside(file) {
  if (!existsSync(file)) return;
  const dir = path.join(root, "archive", version);
  mkdirSync(dir, { recursive: true });
  const stamp = statSync(file).mtime.toISOString().replace(/[:.]/g, "-");
  const base = path.join(dir, `${path.basename(file)}.${stamp}`);
  let n = 0;
  while (existsSync(`${base}${n ? `-${n}` : ""}.old`)) n++;
  renameSync(file, `${base}${n ? `-${n}` : ""}.old`);
}

mkdirSync(outDir, { recursive: true });
const sums = [];
for (const [target, entries] of built) {
  mkdirSync(path.join(outDir, target), { recursive: true });
  const file = path.join(outDir, target, `Vaultkin-extension-${target}-${version}.zip`);
  moveAside(file);
  const data = zip(entries);
  writeFileSync(file, data);
  const sha = createHash("sha256").update(data).digest("hex");
  const line = `${sha}  ${path.basename(file)}`;
  sums.push(`${sha}  ${target}/${path.basename(file)}`);
  // The checksum sits next to its package, so dist/ holds only browser folders.
  const sumsFile = path.join(outDir, target, `SHA256SUMS-${target}-${version}.txt`);
  moveAside(sumsFile);
  writeFileSync(sumsFile, line + "\n");
  console.log(
    `${target}: ${path.relative(root, file)} (${entries.length} files, ${data.length} bytes)`,
  );
}
console.log(sums.join("\n"));
