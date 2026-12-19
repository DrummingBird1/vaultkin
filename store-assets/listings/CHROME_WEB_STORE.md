# Chrome Web Store listing

The text to paste into the Chrome Web Store developer dashboard for the
Vaultkin extension. Build the packages with `pnpm package:extension`; upload
`dist/chrome/Vaultkin-extension-chrome-<version>.zip`. Edge and Firefox:
[EDGE_ADDONS.md](EDGE_ADDONS.md), [FIREFOX_AMO.md](FIREFOX_AMO.md).

## Store listing

**Name:** Vaultkin

**Summary** (from `extDescription`, max 132 characters):
Autofill logins and one-time codes from your Vaultkin desktop app.

**Category:** Tools (Productivity › Tools)

**Language:** English (Hebrew is included through `_locales/he`)

**Description:** paste `store-assets/description/<locale>.txt` as it is, one file
per language (English: `en.txt`, Hebrew: `he.txt`). The text is plain, with no
Markdown. `pnpm check:store` checks that every locale has a file with all links.

**Form fields** (the same in every language):

| Field              | Chrome                                                                  | Edge | Firefox (AMO)       |
| ------------------ | ----------------------------------------------------------------------- | ---- | ------------------- |
| Website / Homepage | https://solvaris-website.pages.dev/projects/vaultkin/                   | same | same                |
| Support            | https://github.com/solvaris-studio/vaultkin/issues                      | same | same (Support site) |
| Privacy policy     | https://github.com/solvaris-studio/vaultkin/blob/master/docs/PRIVACY.md | same | same                |

**Graphics:**

- Icon 128×128: `extension/icons/icon-128.png`
- Screenshots 1280×800, English and Hebrew: `store-assets/screenshots/<locale>/1-4`
- Small promo tile 440×280 and marquee 1400×560 per locale: `store-assets/screenshots/<locale>/promo-tile-440x280.png`, `marquee-1400x560.png`
  (made from dummy data by the "store pictures" test in `tests/e2e/05-extension-popup.spec.ts`, run with `SV_STORE_SHOTS=<folder>`).

## Privacy practices

**Single purpose:**
Fill and save website logins and one-time codes from the user's
Vaultkin desktop password manager.

**Permission justifications:**

| Permission                                   | Why                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host permissions `http://*/*`, `https://*/*` | The content script finds login forms on any site the user visits and fills them on request. It runs only after the user has connected the extension to the app. A login is offered on the host it was saved for; another subdomain or port needs a confirming click. |
| `scripting`                                  | Registers that content script once the extension is connected, and removes it when it is disconnected.                                                                                                                                                               |
| `nativeMessaging`                            | The only channel to the Vaultkin desktop app, which holds the vault. The extension has no network access of its own.                                                                                                                                                 |
| `storage`                                    | Keeps the extension's settings and which version's update summary was seen. No logins are stored.                                                                                                                                                                    |

**Remote code:** No. All code is in the package; the extension page CSP is
`script-src 'self'`.

**Data usage** — declare:

- Authentication information (passwords, one-time codes)
- Website content (the URL and login form fields of the current page)

Both are handled only on the device, passed between the page and the local
desktop app, and never sent to the developer or any server.

Certify all three: not sold to third parties, not used for unrelated
purposes, not used for creditworthiness or lending.

**Privacy policy URL:**
https://github.com/solvaris-studio/vaultkin/blob/master/docs/PRIVACY.md

## Distribution

Public, all regions. Free.

## After the first upload

The store assigns a fixed extension ID. Users paste it in the app's
Settings → Browser extension. Once the ID is known, it can be shipped as the
app's default so pairing needs no copy-paste.
