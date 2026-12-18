/**
 * Opened in a new tab after every update (patch too). Everything shown here
 * ships in the package; the links open only when clicked.
 */
import { localize, t } from "../src/states";
import { addSupportLinks, HISTORY_URL, NOTES } from "../src/updates";

const $ = (id) => document.getElementById(id);
const lang = chrome.i18n.getUILanguage();

localize();
$("title").textContent = t("whatsNewTitle", [NOTES.version, NOTES.name]);
for (const part of ["added", "changed", "fixed"])
  $(part).replaceChildren(
    ...NOTES[part].map((key) => {
      const li = document.createElement("li");
      li.textContent = t(key);
      return li;
    }),
  );
$("history").href = HISTORY_URL;
const nav = $("support");
nav.setAttribute("aria-label", t("supportIntro"));
addSupportLinks(nav, t, lang);
