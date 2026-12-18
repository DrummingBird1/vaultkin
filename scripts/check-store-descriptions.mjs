// Checks the store descriptions in store-assets/description/<locale>.txt:
// one file per extension locale, every required link, no Markdown (Chrome and
// Edge show plain text), within the store length limits.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const locales = readdirSync(join(root, "extension/_locales"));
const dir = join(root, "store-assets/description");
const site = "https://solvaris-website.pages.dev/";
const common = [
  "https://github.com/solvaris-studio/vaultkin/blob/master/docs/PRIVACY.md",
  "https://github.com/solvaris-studio/vaultkin/issues",
  "https://ko-fi.com/solvaris1",
  "https://buymeacoffee.com/solvaris",
  "https://www.patreon.com/c/Solvaris",
];
const LIMIT = 10000; // Edge is the tightest (Chrome 16000, AMO larger)
const errors = [];

for (const loc of locales) {
  const file = join(dir, `${loc}.txt`);
  if (!existsSync(file)) {
    errors.push(`${loc}: no description file`);
    continue;
  }
  const text = readFileSync(file, "utf8");
  const prefix = loc === "en" ? site : `${site}${loc}/`;
  for (const url of [prefix, `${prefix}projects/vaultkin/`, ...common])
    if (!text.includes(url)) errors.push(`${loc}: missing link ${url}`);
  const md = text.split("\n").find((l) => /^\s*#|\*\*|\]\(|^\s*[-*] |`/.test(l));
  if (md) errors.push(`${loc}: Markdown in "${md.trim()}"`);
  if (!/•/.test(text)) errors.push(`${loc}: no • bullets`);
  if (text.length > LIMIT) errors.push(`${loc}: ${text.length} characters, over ${LIMIT}`);
  if (/@[a-z0-9-]+\.[a-z]{2,}|[A-Za-z]:\\|DrummingBird/i.test(text))
    errors.push(`${loc}: personal detail or local path`);
  console.log(`${loc}: ${text.length} characters`);
}
for (const f of readdirSync(dir))
  if (!locales.includes(f.replace(/\.txt$/, ""))) errors.push(`${f}: no matching locale`);

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`OK: ${locales.length} locales`);
