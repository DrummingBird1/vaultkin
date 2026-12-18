# Microsoft Edge Add-ons listing

Upload `release/extension/Vaultkin-extension-edge-<version>.zip` (built by
`pnpm package:extension`) in Partner Center. The package is the Chrome build.

**Name:** Vaultkin
**Category:** Productivity
**Short description:** Autofill logins and one-time codes from your Vaultkin desktop app.

**Description:** `store-assets/description/<locale>.txt`, the same text as Chrome.

**Privacy policy:** https://github.com/solvaris-studio/vaultkin/blob/master/PRIVACY.md
**Website:** https://solvaris-website.pages.dev/projects/vaultkin/ (Hebrew listing: https://solvaris-website.pages.dev/he/projects/vaultkin/)
**Support:** https://github.com/solvaris-studio/vaultkin/issues

**Permissions** and **data use:** as in CHROME_WEB_STORE.md.

## Notes for the reviewer

1. Install the Vaultkin desktop app 1.0.0-beta.4 or later (Windows) from the
   GitHub releases page, a build with the browser connection turned on, and
   create a new vault with any test password. Do not use a real vault.
2. In the app: Settings → Browser extension → turn on Edge.
3. In the extension's welcome page, click Connect and confirm the same code in
   the app and in the extension.
4. Add a test login for a site, open its login page, and use the Vaultkin
   button in the login field or the toolbar window.
