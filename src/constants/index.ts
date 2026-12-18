/**
 * @file src/constants/index.ts
 * Central home for magic numbers so they stop drifting across the codebase.
 */

// ─── Auto-lock ────────────────────────────────────────────────────────────────
export const AUTO_LOCK_DEFAULT_MS = 5 * 60 * 1000; // 5 minutes
/** `labelKey` is an i18n key; translate where rendered. */
export const AUTO_LOCK_OPTIONS = [
  { labelKey: "autoLock.1m", value: 60_000 },
  { labelKey: "autoLock.5m", value: 5 * 60_000 },
  { labelKey: "autoLock.15m", value: 15 * 60_000 },
  { labelKey: "autoLock.1h", value: 60 * 60_000 },
  { labelKey: "autoLock.never", value: 0 },
] as const;

// ─── Clipboard ────────────────────────────────────────────────────────────────
export const CLIPBOARD_CLEAR_MS = 30_000; // auto-clear after 30s

// ─── Autosave ─────────────────────────────────────────────────────────────────
export const AUTOSAVE_DEBOUNCE_MS = 1500;

// ─── Unlock throttling ────────────────────────────────────────────────────────
export const UNLOCK_MAX_ATTEMPTS_BEFORE_DELAY = 3; // free attempts, then backoff
export const UNLOCK_BACKOFF_BASE_MS = 1000; // 1s, doubling each attempt
export const UNLOCK_BACKOFF_MAX_MS = 5 * 60 * 1000; // cap at 5 minutes

// ─── HIBP ─────────────────────────────────────────────────────────────────────
export const HIBP_TIMEOUT_MS = 10_000;
export const HIBP_CONCURRENCY = 6;
export const HIBP_CACHE_MAX = 2000;

// ─── Password reveal ──────────────────────────────────────────────────────────
export const SHOW_PASSWORD_TIMEOUT_MS = 10_000;

// ─── Extension bridge ─────────────────────────────────────────────────────────
// localStorage key for the extension ID typed in Settings.
export const EXTENSION_ID_STORAGE_KEY = "sv_extension_id";

// ─── Localization ─────────────────────────────────────────────────────────────
// localStorage key for the user's chosen UI language (src/i18n/index.ts sets
// this on init and whenever Settings' language switcher changes it).
export const LANGUAGE_STORAGE_KEY = "sv_language";

// ─── History ──────────────────────────────────────────────────────────────────
export const HISTORY_MAX_VERSIONS = 10;

// ─── Import ───────────────────────────────────────────────────────────────────
export const IMPORT_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB
