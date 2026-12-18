/** What the popup and the welcome page say and offer in each connection state. */

/** state → [message key, button key or null] */
export const MESSAGES = {
  "not-installed": ["popupNotInstalled", "popupRetry"],
  "host-failed": ["popupHostFailed", "popupRetry"],
  "app-not-running": ["popupAppNotRunning", "popupRetry"],
  connecting: ["popupConnecting", null],
  disconnected: ["popupDisconnected", "popupRetry"],
  locked: ["popupLockedTitle", "popupRetry"],
  "update-app": ["popupUpdateApp", "popupRetry"],
  "update-extension": ["popupUpdateExtension", "popupRetry"],
  "app-changed": ["popupAppChanged", "popupForget"],
  unpaired: ["popupUnpaired", "popupConnect"],
  rejected: ["popupRejected", "popupTryAgain"],
  expired: ["popupExpired", "popupTryAgain"],
  wait: ["popupWait", "popupTryAgain"],
  pairing: ["popupPairing", "popupCodesMatch"],
};

/** button key → message to the background worker */
export const ACTIONS = {
  popupConnect: "SV_DESKTOP_PAIR",
  popupTryAgain: "SV_DESKTOP_PAIR",
  popupCodesMatch: "SV_DESKTOP_CONFIRM",
  popupForget: "SV_DESKTOP_FORGET",
  popupRetry: "SV_DESKTOP_STATUS",
};

export const t = (key, sub) => chrome.i18n.getMessage(key, sub) || key;

/** Fill in texts, language and direction of an extension page. */
export function localize() {
  const lang = chrome.i18n.getUILanguage();
  document.documentElement.lang = lang;
  document.documentElement.dir = lang.startsWith("he") ? "rtl" : "ltr";
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
}

export const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

/** Only when it changed: screen readers read every write to a live region. */
export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
