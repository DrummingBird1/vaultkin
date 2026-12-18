/**
 * Vaultkin — Popup UI
 *
 * Shows the connection to the desktop app, the pairing code to compare, and
 * the logins for the current tab. Passwords never reach this page: copying is
 * done by the app, filling by the tab's own content script.
 */
import { ACTIONS, localize, MESSAGES, send, setText, t } from "../src/states";
import { addSupportLinks, NOTES, showSummary } from "../src/updates";

(function () {
  const $ = (id) => document.getElementById(id);
  const desktopView = $("desktopView");
  const desktopMessage = $("desktopMessage");
  const desktopAction = $("desktopAction");
  const desktopCancel = $("desktopCancel");
  const pairCode = $("pairCode");
  const unlockedView = $("unlockedView");
  const searchInput = $("searchInput");
  const entryList = $("entryList");
  const emptyState = $("emptyState");
  const siteLabel = $("siteLabel");
  const lockBtn = $("lockBtn");
  const status = $("status");

  /** Stroke icons, 24×24. */
  const ICONS = {
    user: ["M5 20a7 7 0 0 1 14 0", "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
    key: ["M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M11 12l8-8M16 7l3 3"],
    clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
    lock: [
      "M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z",
      "M8 11V8a4 4 0 0 1 8 0v3",
    ],
    plug: ["M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0z", "M12 17v4"],
    warning: ["M12 4l9 16H3z", "M12 10v4M12 17v.01"],
  };
  const STATE_ICONS = {
    locked: "lock",
    "app-changed": "warning",
    "host-failed": "warning",
    rejected: "warning",
    wait: "warning",
  };
  /** Enough logins to need a search box. */
  const MANY = 6;

  function draw(svg, name) {
    const paths = ICONS[name].map((d) => {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      return path;
    });
    svg.replaceChildren(...paths);
    return svg;
  }
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    return draw(svg, name);
  }
  /** Keeps a name's own direction from mixing with the text around it. */
  const isolate = (s) => `\u2068${s}\u2069`;
  function add(parent, tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
  }

  let allEntries = [];
  let activeTab = null;

  localize();
  for (const el of document.querySelectorAll("[data-i18n-placeholder]"))
    el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of document.querySelectorAll("[data-i18n-label]")) {
    el.title = t(el.dataset.i18nLabel);
    el.setAttribute("aria-label", el.title);
  }
  const supportLinks = $("supportLinks");
  supportLinks.setAttribute("aria-label", t("supportIntro"));
  addSupportLinks(supportLinks, t, chrome.i18n.getUILanguage(), "row");

  // After an update: a short summary until closed, then the link in settings.
  const openWhatsNew = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("whatsnew/whatsnew.html") });
    window.close();
  };
  $("whatsNewLink").addEventListener("click", openWhatsNew);
  $("updateMore").addEventListener("click", openWhatsNew);
  void chrome.storage.local.get(["updatedTo", "summaryClosed"]).then((stored) => {
    if (!showSummary(stored, NOTES.version)) return;
    $("updateTitle").textContent = t("whatsNewTitle", [NOTES.version, NOTES.name]);
    $("updateLines").replaceChildren(
      ...NOTES.summary.map((key) => {
        const li = document.createElement("li");
        li.textContent = t(key);
        return li;
      }),
    );
    $("updateNote").hidden = false;
  });
  $("updateClose").addEventListener("click", () => {
    $("updateNote").hidden = true;
    void chrome.storage.local.set({ summaryClosed: NOTES.version });
    moreBtn.focus();
  });

  function show(view) {
    desktopView.hidden = view !== "desktop";
    unlockedView.hidden = view !== "unlocked";
  }

  function render(query) {
    const q = query.trim().toLowerCase();
    const filtered = !q
      ? allEntries
      : allEntries.filter(
          (e) =>
            (e.title || "").toLowerCase().includes(q) ||
            (e.username || "").toLowerCase().includes(q) ||
            (e.site || "").toLowerCase().includes(q),
        );
    emptyState.hidden = filtered.length > 0;
    $("emptyTitle").textContent = t(allEntries.length ? "popupNoMatch" : "popupNoLogins");
    $("emptyHint").hidden = allEntries.length > 0;
    entryList.replaceChildren(...filtered.map(row));
  }

  function row(entry) {
    const li = document.createElement("li");
    li.className = "entry";
    const title = entry.title || t("untitled");
    const who = entry.username || title;

    const fill = add(li, "button", "fill");
    fill.type = "button";
    fill.dataset.action = "fill";
    fill.title = t("fill");
    fill.addEventListener("click", () => fillOnActiveTab(entry));
    add(fill, "span", "name", isolate(title));
    if (entry.username) add(fill, "span", "dim", isolate(entry.username));
    if (!entry.exactHost) add(fill, "span", "dim", t("savedFor", isolate(entry.site)));

    const copyButton = (action, name, label, field) => {
      const b = add(li, "button", "icon");
      b.type = "button";
      b.dataset.action = action;
      b.title = t(label);
      b.setAttribute("aria-label", `${t(label)}: ${who}`);
      b.append(icon(name));
      b.addEventListener("click", () => copy(entry, field));
    };
    if (entry.username) copyButton("copy-user", "user", "copyUser", "username");
    copyButton("copy-pass", "key", "copyPass", "password");
    if (entry.hasTotp) copyButton("copy-code", "clock", "copyCode", "totp");
    return li;
  }

  function say(key) {
    status.textContent = t(key);
  }

  /** The app copies: it clears the clipboard later and keeps it out of history. */
  async function copy(entry, field) {
    const r = await send({ type: "SV_COPY", tabId: activeTab?.id, entry: entry.id, field });
    say(r?.ok ? "copied" : "copyFailed");
  }

  // Firefox popups can't show confirm(): a login saved for another address
  // fills on a second click, after the warning is shown here.
  let armed = null;
  async function fillOnActiveTab(entry) {
    if (!activeTab?.id) return;
    if (!entry.exactHost && armed !== entry.id) {
      armed = entry.id;
      status.textContent = `${t("fillOtherSite", entry.site)} ${t("fillAgain")}`;
      return;
    }
    armed = null;
    const r = await send({
      type: "SV_FILL_TAB",
      tabId: activeTab.id,
      entry: entry.id,
      confirmed: !entry.exactHost,
    });
    if (r?.ok) window.close();
    else say(r?.shown ? "hideFirst" : "fillFailed");
  }

  // The question the page couldn't ask, or that the user didn't answer there.
  async function loadSaveQuestion() {
    const tabId = activeTab?.id;
    const p = await send({ type: "SV_PENDING_CAPTURE", tabId });
    $("saveView").hidden = !p;
    if (!p) return;
    const isNew = p.status === "new";
    $("saveTitle").textContent = isNew
      ? t("saveTitle")
      : t("updateTitle", isolate(p.username || "—"));
    $("saveSub").textContent = [p.site, p.username].filter(Boolean).map(isolate).join(" · ");
    $("saveOk").textContent = t(isNew ? "save" : "update");
    $("saveNever").hidden = !isNew;
    const answer = (type, done) => async () => {
      const r = await send({ type, tabId, id: p.id });
      if (!r?.ok) return say("saveFailed");
      $("saveView").hidden = true;
      if (done) say(done);
    };
    $("saveOk").onclick = answer("SV_SAVE_LOGIN", "saved");
    $("saveLater").onclick = answer("SV_DISMISS_CAPTURE");
    $("saveNever").onclick = answer("SV_NEVER_SAVE");
  }

  let pendingAction = null;
  function showDesktop(state) {
    show("desktop");
    const [msgKey, actionKey] = MESSAGES[state.kind] ?? ["popupDisconnected", "popupRetry"];
    const waiting = state.kind === "pairing" && state.confirmed;
    setText(desktopMessage, t(waiting ? "popupWaitingForApp" : msgKey));
    pairCode.hidden = state.kind !== "pairing";
    desktopCancel.hidden = state.kind !== "pairing";
    if (state.kind === "pairing")
      setText(pairCode, `${state.code.slice(0, 3)} ${state.code.slice(3)}`);
    draw($("stateIcon"), STATE_ICONS[state.kind] ?? "plug");
    $("helpLink").hidden = ["locked", "pairing", "connecting"].includes(state.kind);
    pendingAction = actionKey;
    desktopAction.hidden = !actionKey || waiting;
    desktopAction.textContent = actionKey ? t(actionKey) : "";
  }

  async function loadDesktopEntries() {
    const resp = await send({ type: "SV_FIND_FOR_TAB", tabId: activeTab?.id });
    // No answer at all is a connection problem, not an empty list.
    if (!resp) return showDesktop({ kind: "disconnected" });
    if (resp.state !== "ready") return showDesktop({ kind: resp.state });
    allEntries = resp?.matches ?? [];
    siteLabel.firstElementChild.textContent = activeTab?.url ? new URL(activeTab.url).host : "";
    searchInput.hidden = allEntries.length < MANY;
    show("unlocked");
    render(searchInput.value);
    await loadSaveQuestion();
    // Opened from the keyboard: Enter fills. Saving must be a choice of its own.
    entryList.querySelector('[data-action="fill"]')?.focus();
  }

  let poll = 0;
  function showState(state) {
    clearTimeout(poll);
    const s = state ?? { kind: "disconnected" };
    lockBtn.hidden = s.kind !== "ready";
    if (s.kind !== "ready") $("saveView").hidden = true;
    if (s.kind === "ready") return void loadDesktopEntries();
    showDesktop(s);
    // Pairing also needs the app; look again until both sides are done.
    if (s.kind === "pairing") poll = setTimeout(refresh, 700);
  }
  const refresh = async () => showState(await send({ type: "SV_DESKTOP_STATUS" }));

  async function act(type) {
    desktopAction.disabled = desktopCancel.disabled = true;
    const state = await send({ type });
    desktopAction.disabled = desktopCancel.disabled = false;
    showState(state);
  }
  desktopAction.addEventListener("click", () => act(ACTIONS[pendingAction] ?? "SV_DESKTOP_STATUS"));
  desktopCancel.addEventListener("click", async () => {
    await act("SV_DESKTOP_CANCEL");
    if (!desktopView.hidden) desktopMessage.textContent = t("popupCancelled");
  });

  for (const id of ["checkLink", "helpLink"])
    $(id).addEventListener("click", () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("welcome/welcome.html") });
      window.close();
    });

  // Settings
  const moreBtn = $("moreBtn");
  function showMore(open) {
    $("moreView").hidden = !open;
    moreBtn.setAttribute("aria-expanded", String(open));
  }
  moreBtn.addEventListener("click", () => showMore($("moreView").hidden));
  const inPage = $("inPage");
  void chrome.storage.local.get("inPage").then((s) => (inPage.checked = s.inPage !== false));
  inPage.addEventListener("change", () => chrome.storage.local.set({ inPage: inPage.checked }));
  void chrome.commands.getAll().then((all) => {
    const keys = all.find((c) => c.name === "_execute_action")?.shortcut;
    $("shortcutRow").hidden = !keys;
    $("shortcut").textContent = keys ?? "";
  });

  // Up and down move between logins.
  entryList.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const rows = [...entryList.children];
    const next = rows[rows.indexOf(e.target.closest(".entry")) + step];
    next?.querySelector('[data-action="fill"]').focus();
  });

  searchInput.addEventListener("input", () => render(searchInput.value));
  lockBtn.addEventListener("click", async () => {
    // Show "locked" only when the app says it locked.
    const reply = await send({ type: "SV_DESKTOP_LOCK" });
    if (reply?.ok) showState({ kind: "locked" });
    else {
      await refresh();
      say("lockFailed");
    }
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    activeTab = tabs[0] ?? null;
    void refresh();
  });
})();
