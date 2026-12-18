# Vaultkin Browser Extension

A companion extension (Manifest V3; Chrome, Edge, Brave, Firefox 140+), version 0.9.0, that fills
logins from the Vaultkin desktop app. Beta, not in any store yet. The app accepts
extension connections from version 1.0.0-beta.4 on, once the browser connection is
turned on in that build (see `src/features.ts`).

The extension has no vault and no login cache. It asks the running, unlocked app
over native messaging, end-to-end encrypted. See
[ADR 0007](../docs/adr/0007-native-messaging-bridge.md) and
[ADR 0008](../docs/adr/0008-bridge-protocol-2.md).

## Development install

1. `pnpm build:extension` (again after every change).
2. Start the app with `SV_BROWSER_EXTENSION=1` and the Settings section turned on
   in `src/features.ts`. Use a test vault.
3. Chrome, Edge, Brave: `chrome://extensions` → **Developer mode** → **Load
   unpacked** → `build/extension/`.
   Firefox: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** →
   `build/extension-firefox/manifest.json`.
4. In the app: **Settings → Browser extension** → paste the extension ID → **Turn
   on** next to the browser (Firefox uses the fixed add-on id).
5. The extension's welcome page or popup → **Connect**. If both show the same code, approve in the app
   and press **The codes match** in the popup, within a minute.

## Files

- `src/background.ts`: the worker. Handles messages; holds no vault data.
- `src/router.ts`: which sender may send which message; frame checks.
- `src/desktop-bridge.ts`: connection, pairing, requests.
- `src/captures.ts`: a just-submitted login, in memory for up to 3 minutes, until
  the user answers "save?". Only while connected; wiped on disconnect.
- `src/fields.ts`: which inputs are login fields (tested on sample forms).
- `src/strong-password.ts`: the password offered on sign-up forms.
- `src/content.ts`: the in-page menu and save prompt.
- `src/overlay-guard.ts`: checks that the menu was really visible before acting.
  Without browser support for that (Firefox), filling works from the popup only.
- `src/webauthn-inject.ts`: passkeys. Built, but not enabled in the manifest.
- `src/sites.ts`: runs the content script on sites only while connected.
- `src/checks.ts`, `welcome/`: first-run page and connection check.
- `popup/`: connection state, pairing, logins for the current tab, settings, and the
  summary shown after an update.
- `src/updates.ts`, `whatsnew/`: the page opened after every update (patches too),
  its notes, and the Solvaris and donation links. Shipped in the package; nothing
  is loaded from the network.

## Permissions

- `nativeMessaging`: talk to the app.
- `scripting`: register the content script after connecting, remove it after.
- `storage`: settings, and which version's update summary was seen. No logins are stored.
- Access to all sites: find login fields and fill them on request.

## Packages

`pnpm package:extension` builds the Chrome, Edge and Firefox zips into
`dist/chrome/`, `dist/edge/` and `dist/firefox/` with SHA-256 sums in `dist/`, and checks each final package (exact
permissions, no source maps, no localhost, no `externally_connectable`, version).
Older zips are moved to `archive/<version>/` (git-ignored), never overwritten.
Firefox also needs the source archive and the build steps in
[store-assets/listings/FIREFOX_AMO.md](../store-assets/listings/FIREFOX_AMO.md).

## Checks

```bash
pnpm validate:extension       # manifest against store rules
pnpm test                     # includes the client against the app's real service
pnpm build:extension && pnpm test:e2e       # in-page menu in Chromium
pnpm test:e2e:electron        # relay and app; on Windows also the extension in real Chromium
```

Not covered by automated tests: Firefox, Edge and Brave with the extension
loaded, and the installed (packaged) app.
