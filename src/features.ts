/**
 * @file src/features.ts
 * Build-time switches for features that are built but not shipped yet.
 *
 * browserExtension: the companion browser extension is not in any store yet,
 * so the app hides its Settings section. The code (src/services/bridge.service.ts,
 * src/electron/bridge-*.ts, extension/) stays and is still tested. The desktop
 * main process starts the bridge server only when SV_BROWSER_EXTENSION=1.
 * Turn it back on here once the extension is published.
 */
export const FEATURES = {
  browserExtension: false,
} as const;
