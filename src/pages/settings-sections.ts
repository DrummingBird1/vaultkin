/** Settings section ids — anchors for #/settings/<id> and command-palette targets.
 *  Kept out of Settings.page.tsx so importing them doesn't pull in the lazy page. */
import { FEATURES } from "../features";

const ALL_SECTIONS = [
  "appearance",
  "security",
  "duress",
  "extension",
  "sshAgent",
  "sync",
  "updates",
  "danger",
] as const;
export type SettingsSectionId = (typeof ALL_SECTIONS)[number];
export const SETTINGS_SECTIONS: readonly SettingsSectionId[] = ALL_SECTIONS.filter(
  (s) => s !== "extension" || FEATURES.browserExtension,
);
