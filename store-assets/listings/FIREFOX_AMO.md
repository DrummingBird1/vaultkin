# Firefox Add-ons (AMO) listing

Upload `release/extension/Vaultkin-extension-firefox-<version>.zip` (built by
`pnpm package:extension`). Desktop only; do not mark Android.

**Name:** Vaultkin
**Summary:** Autofill logins and one-time codes from your Vaultkin desktop app.
**Categories:** Privacy & Security
**License:** GPL-3.0
**Description:** `store-assets/description/<locale>.txt`, the same text as Chrome.
AMO shows it as plain text with line breaks and links; it already says that
Firefox fills from the toolbar window.
**Homepage, support, privacy:** as in the table in CHROME_WEB_STORE.md.

**Add-on id:** `{40652986-4543-48c0-97f0-dd0ae5279fb6}` (fixed: the desktop app allows the
native-messaging connection by this id).
**Minimum version:** Firefox 140.
**Data collection** (`data_collection_permissions`): `none`. Logins pass only
between the page and the Vaultkin app on the same computer, over native
messaging. Nothing is sent to the developer or to any server.

## Source code for the reviewer

The background script and pages are bundled with esbuild. Attach a source
archive of the tagged commit (`git archive --format=zip <tag>`) with these steps:

1. Node.js 24.22.1 and pnpm 11.18.0 (pnpm is pinned in `package.json`,
   packages in `pnpm-lock.yaml`). Use the same Node version: the zip is
   byte-identical only with the same zlib.
2. `pnpm install --frozen-lockfile`
3. `pnpm package:extension`
4. The result is `release/extension/Vaultkin-extension-firefox-<version>.zip`;
   `SHA256SUMS-<version>.txt` next to it has its checksum. The zip is
   reproducible: same files, order and dates on every build.

## Notes for the reviewer

As in [EDGE_ADDONS.md](EDGE_ADDONS.md), with Firefox turned on in the app.
