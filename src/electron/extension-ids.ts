/**
 * @file src/electron/extension-ids.ts
 * The extensions allowed to start the native-messaging host. Chrome Web Store
 * and Edge Add-ons give one extension different ids; both belong in `chromium`.
 * Empty until the store listings exist; until then the user enters the id of
 * an unpacked build in Settings.
 */
export const EXTENSION_IDS = {
  chromium: [] as string[],
  /** Must match FIREFOX_ID in scripts/build-extension.mjs. */
  firefox: "{40652986-4543-48c0-97f0-dd0ae5279fb6}",
};
