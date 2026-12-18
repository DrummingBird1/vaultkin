/**
 * Vaultkin — content script (isolated world), runs in every frame.
 *
 *  - Inline menu: when a login field (username, password, one-time code) has
 *    focus, a small Vaultkin button appears at its inline end. It and the
 *    menu live in ONE closed shadow root attached to <html>, positioned over
 *    the page — the page's own DOM is never restructured (the old version
 *    wrapped every password input in a <span>, which broke some layouts).
 *  - Fill: logins come from the background (desktop app over the encrypted
 *    bridge). The background decides which site this frame is from using the
 *    browser-reported frame URL; this script never sends a URL of its own.
 *  - Safeguards: a login saved for another port, or a form in a frame from
 *    another site than the page, needs a second, explicit click.
 *  - Save / update: after a login form is submitted, the background asks the
 *    app whether the login is new or changed and this script shows a small
 *    banner. The vault changes only after a trusted click on that banner.
 */
import {
  bestField,
  closestDeep,
  codeBoxes,
  kindOf,
  loginFields,
  newPasswordFields,
  scopeOf,
  typedLogin,
  visible,
  type Kind,
} from "./fields";
import { OverlayGuard } from "./overlay-guard";
import { strongPassword } from "./strong-password";

(() => {
  const w = window as unknown as { __svContent?: boolean };
  if (w.__svContent) return;
  w.__svContent = true;

  const t = (key: string, subs?: string | string[]) => {
    try {
      return chrome.i18n.getMessage(key, subs) || key;
    } catch {
      return key; // the extension was updated or removed under this page
    }
  };
  /** Site and user names keep their own direction inside Hebrew or English text. */
  const iso = (s: string) => `\u2068${s}\u2069`;
  const isRtl = () => chrome.i18n.getUILanguage().startsWith("he");

  interface Match {
    id: string;
    title: string;
    username: string;
    site: string;
    hasTotp: boolean;
    exactHost: boolean;
  }
  interface FindResponse {
    matches?: Match[];
    state?: string;
    crossSite?: { frameHost: string; topHost: string } | null;
  }

  /** Origins of the frames above this one; null where the browser can't say. */
  const ancestors = (): string[] | null =>
    location.ancestorOrigins ? [...location.ancestorOrigins] : null;

  /** Ask the background worker; null if it can't answer. */
  const tell = async (type: string, body: Record<string, unknown> = {}) => {
    // After an update the old script's runtime is gone: sendMessage throws
    // synchronously ("Extension context invalidated") instead of rejecting.
    if (stopped || !chrome.runtime?.id) return null;
    try {
      return await chrome.runtime.sendMessage({ ...body, type, origin: self.origin });
    } catch {
      return null;
    }
  };
  /** The browser was disconnected from the app: do nothing until the script is started again. */
  let stopped = false;

  /** Fields the user typed in, or Vaultkin filled. A page can fill the others by itself. */
  const entered = new WeakSet<EventTarget>();
  /** Their names too: "show password" can put a new field in the old one's place. */
  const enteredNames = new WeakMap<Element, Set<string>>();
  const nameOf = (i: HTMLInputElement) => i.name || i.id;
  const wasEntered = (i: HTMLInputElement) =>
    entered.has(i) || !!(nameOf(i) && enteredNames.get(scopeOf(i))?.has(nameOf(i)));
  addEventListener(
    "input",
    (e) => {
      const i = eventTarget(e);
      if (!e.isTrusted || !(i instanceof HTMLInputElement)) return;
      entered.add(i);
      if (i.type !== "password" || !nameOf(i)) return;
      const scope = scopeOf(i);
      enteredNames.set(scope, (enteredNames.get(scope) ?? new Set()).add(nameOf(i)));
    },
    true,
  );

  function setValue(el: HTMLInputElement, value: string) {
    // Framework-friendly: native setter + input/change events.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(el, value);
    entered.add(el);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  const eventTarget = (e: Event) => e.composedPath()[0] as Element;

  /** The login field in use. */
  let active: HTMLInputElement | null = null;
  let activeKind: Kind | null = null;

  // ── Overlay (closed shadow root) ───────────────────────────────────────
  const host = document.createElement("securevault-overlay");
  host.style.cssText =
    "all:initial;position:fixed;inset:0 auto auto 0;width:0;height:0;z-index:2147483647;";
  host.setAttribute("popover", "manual");
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      /* The page can style the host, and styles inherit: start from nothing here.
         Only generic font names, because a page can define any other. */
      .btn, .menu, .banner { all: initial; box-sizing: border-box; font-family: system-ui, sans-serif;
        user-select: none; -webkit-user-select: none; }
      * { box-sizing: border-box; font-family: inherit; }
      .btn { position: fixed; width: 24px; height: 24px; border: 0; border-radius: 6px; cursor: pointer;
        background: #6063f0; color: #fff; display: none; align-items: center; justify-content: center; padding: 0;
        box-shadow: 0 1px 3px rgb(0 0 0 / .3); }
      .btn:focus-visible, .item:focus-visible, .act:focus-visible { outline: 2px solid #8b8ef7; outline-offset: 2px; }
      .btn svg { width: 14px; height: 14px; }
      .menu, .banner { position: fixed; min-width: 260px; max-width: 360px; background: #15151b; color: #f4f4f6;
        border: 1px solid #2a2a36; border-radius: 12px; box-shadow: 0 16px 40px rgb(0 0 0 / .45); padding: 6px; display: none;
        overflow-wrap: anywhere; }
      .head { font-size: 11px; color: #8c8c96; padding: 6px 8px; text-transform: uppercase; letter-spacing: .04em; }
      .list { max-height: min(320px, calc(100vh - 32px)); overflow-y: auto; overscroll-behavior: contain; }
      .item { width: 100%; text-align: start; background: transparent; border: 0; color: inherit; padding: 8px; border-radius: 8px;
        cursor: pointer; display: block; }
      .item:hover, .item[aria-selected="true"] { background: #232330; }
      .title { font-size: 13px; font-weight: 600; }
      .sub { font-size: 12px; color: #b5b5be; }
      .warn { font-size: 12px; color: #fbbf24; padding: 2px 0 0; }
      .msg { font-size: 13px; color: #d4d4dc; padding: 8px; line-height: 1.45; }
      .banner { top: 12px; inset-inline-end: 12px; padding: 12px; }
      .row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 10px; }
      .act { border: 0; border-radius: 8px; padding: 7px 12px; font-size: 13px; cursor: pointer; background: #232330; color: #f4f4f6; }
      .act.primary { background: #6063f0; color: #fff; font-weight: 600; }
    </style>
    <button class="btn" part="btn" type="button" tabindex="-1">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
    </button>
    <div class="menu"><div class="list" role="listbox"></div></div>
    <div class="banner" role="dialog" aria-live="polite"></div>`;
  const btn = root.querySelector(".btn") as HTMLButtonElement;
  const menu = root.querySelector(".menu") as HTMLDivElement;
  const list = root.querySelector(".list") as HTMLDivElement;
  const banner = root.querySelector(".banner") as HTMLDivElement;
  btn.setAttribute("aria-label", t("openMenu"));
  btn.title = t("openMenu");
  for (const el of [btn, menu, banner]) el.dir = isRtl() ? "rtl" : "ltr";
  const menuGuard = new OverlayGuard(menu);
  const bannerGuard = new OverlayGuard(banner);
  // Mounted lazily, only when there is something to show: under <html>, or in
  // the open modal dialog that holds the field, as all else is inert then.
  function ensureMounted(): boolean {
    if (!document.documentElement) return false;
    const parent = (active && closestDeep(active, "dialog:modal")) ?? document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
    if (!host.matches(":popover-open")) host.showPopover?.();
    return true;
  }
  /** Back to the top of the browser's top layer, above anything the page opened since. */
  function raise() {
    if (!ensureMounted() || !host.showPopover) return;
    host.hidePopover();
    host.showPopover();
  }

  let armed: string | null = null; // entry id awaiting the second, confirming click

  /** The user can turn the button off; Alt+↓ and the toolbar go on working. */
  let inPage = true;
  const setInPage = (value: unknown) => {
    inPage = value !== false;
    if (btn.style.display !== "none" || inPage) place();
  };
  void chrome.storage?.local.get("inPage").then((s) => setInPage(s.inPage));
  chrome.storage?.onChanged.addListener((c) => c.inPage && setInPage(c.inPage.newValue));
  function place() {
    if (!active || !active.isConnected || !visible(active)) return hideButton();
    if (!ensureMounted()) return;
    const r = active.getBoundingClientRect();
    const rtlField = getComputedStyle(active).direction === "rtl";
    const left = rtlField ? r.left + 6 : r.right - 30;
    btn.style.left = `${Math.round(left)}px`;
    btn.style.top = `${Math.round(r.top + (r.height - 24) / 2)}px`;
    btn.style.display = inPage ? "flex" : "none";
    if (menu.style.display === "block") {
      // Below the field, else above it, else wherever all of it fits.
      const h = menu.offsetHeight;
      const below = r.bottom + 4;
      const above = r.top - 4 - h;
      const top =
        below + h <= innerHeight - 8
          ? below
          : above >= 8
            ? above
            : Math.max(8, innerHeight - 8 - h);
      menu.style.top = `${Math.round(top)}px`;
      menu.style.left = `${Math.round(Math.max(8, Math.min(rtlField ? r.left : r.right - 280, innerWidth - 300)))}px`;
    }
  }
  function hideButton() {
    btn.style.display = "none";
    closeMenu();
  }
  function closeMenu() {
    menuGuard.stop();
    menu.style.display = "none";
    list.replaceChildren();
    armed = null;
  }

  // Track the focused login field.
  function onFocus(e: Event) {
    if (stopped) return;
    const target = eventTarget(e);
    if (target === host) return;
    // Moves and submits inside a shadow root don't reach the document.
    for (const n of e.composedPath()) if (n instanceof ShadowRoot) listenIn(n);
    const k = kindOf(target);
    if (k) {
      if (active !== target) closeMenu();
      active = target as HTMLInputElement;
      activeKind = k;
      place();
    } else if (!host.contains(target)) {
      active = null;
      hideButton();
    }
  }
  function onSubmit(e: Event) {
    if (e.isTrusted) capture(e.target as HTMLFormElement);
    setTimeout(offerSave, 1500);
  }
  const listening = new WeakSet<Node>();
  function listenIn(root: Document | ShadowRoot) {
    if (listening.has(root)) return;
    listening.add(root);
    root.addEventListener("focusin", onFocus, true);
    root.addEventListener("submit", onSubmit, true);
  }
  listenIn(document);
  let raf = 0;
  const reposition = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(place); // the guard notices by itself if the menu moved
  };
  addEventListener("scroll", reposition, true);
  addEventListener("resize", reposition);

  btn.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the field
  btn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    if (menu.style.display === "block") return closeMenu();
    void openMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.style.display === "block") {
      closeMenu();
      active?.focus();
    }
    // Alt+ArrowDown on a login field opens the menu from the keyboard.
    if (e.isTrusted && e.altKey && e.key === "ArrowDown" && active && eventTarget(e) === active) {
      e.preventDefault();
      void openMenu(true);
    }
  });
  menu.addEventListener("keydown", (e) => {
    const items = [...list.querySelectorAll<HTMLElement>(".item")];
    const at = items.indexOf(root.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined || items.length === 0) return;
    e.preventDefault();
    items[(to + items.length) % items.length].focus();
  });
  document.addEventListener("mousedown", (e) => {
    if (!e.composedPath().includes(host)) closeMenu();
  });

  function message(text: string) {
    const p = document.createElement("p");
    p.className = "msg";
    p.textContent = text;
    list.replaceChildren(p);
    place();
  }

  async function openMenu(focusFirst = false) {
    if (!active) return;
    const target = { field: active, kind: activeKind };
    raise();
    menu.style.display = "block";
    if (target.kind?.includes("password") && active.type !== "password")
      return message(t("hideFirst"));
    if (!OverlayGuard.supported()) return message(t("useToolbar"));
    message(t("loading"));
    const resp: FindResponse | null = await tell("SV_FIND_FOR_URL", { ancestors: ancestors() });
    if (active !== target.field || menu.style.display !== "block") return;
    if (!resp) return message(t("notConnected"));
    if (resp.state === "locked") return message(t("locked"));
    if (resp.state !== "ready") return message(t("notConnected"));
    const matches = (resp.matches ?? []).filter((m) => target.kind !== "otp" || m.hasTotp);
    const strong = target.kind === "new-password" && newPasswordItem(target);
    if (matches.length === 0 && !strong)
      return message(t(target.kind === "otp" ? "noCodes" : "noLogins"));

    const head = document.createElement("div");
    head.className = "head";
    head.textContent = t("menuTitle", location.host.replace(/^www\./, ""));
    const items = matches.map((m) => menuItem(m, resp.crossSite ?? null, target));
    if (strong) items.unshift(strong);
    list.replaceChildren(head, ...items);
    place();
    menuGuard.watch();
    if (focusFirst) items[0]?.focus();
  }

  /** What the menu was opened for. Its items act on this, whatever the page changes later. */
  interface Target {
    field: HTMLInputElement;
    kind: Kind | null;
  }

  function item(titleText: string, subText: string) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "item";
    b.setAttribute("role", "option");
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = titleText;
    const sub = document.createElement("div");
    sub.className = "sub";
    sub.textContent = subText;
    b.append(title, sub);
    return b;
  }

  /** "Use a strong password", or null where none fits. It is saved like any other, after submit. */
  function newPasswordItem(target: Target) {
    const fields = newPasswordFields(target.field);
    const password = strongPassword(fields.map((f) => f.maxLength));
    if (!password) return null;
    const b = item(t("strongPassword"), t("strongPasswordHint"));
    b.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      if (!(await menuGuard.confirmSeen())) return message(t("notSeen"));
      if (active === target.field && kindOf(target.field) === target.kind) {
        // The app keeps it first, so it can't be lost whatever the site does next.
        const kept = await tell("SV_KEEP_GENERATED", { password });
        if (!kept?.ok) return message(t("notConnected"));
        for (const f of fields) if (f.type === "password") setValue(f, password);
        target.field.focus();
      }
      closeMenu();
    });
    return b;
  }

  function menuItem(m: Match, crossSite: FindResponse["crossSite"], target: Target) {
    const b = item(m.title || t("untitled"), target.kind === "otp" ? t("fillCode") : m.username);
    if (!m.exactHost) {
      const where = document.createElement("div");
      where.className = "sub";
      where.textContent = t("savedFor", iso(m.site || "?"));
      b.append(where);
    }

    const needsConfirm = !m.exactHost || !!crossSite;
    if (needsConfirm) {
      const warn = document.createElement("div");
      warn.className = "warn";
      warn.hidden = true;
      // One click confirms both, so name both when both apply.
      warn.textContent = [
        crossSite && t("thirdPartyFrame", iso(crossSite.frameHost)),
        !m.exactHost && t("otherSite", iso(m.site || "?")),
      ]
        .filter(Boolean)
        .join(" ");
      b.append(warn);
    }
    b.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      if (needsConfirm && armed !== m.id) {
        armed = m.id;
        (b.querySelector(".warn") as HTMLElement).hidden = false;
        b.setAttribute("aria-selected", "true");
        place();
        b.scrollIntoView({ block: "nearest" });
        menuGuard.watch(); // the menu just grew
        return;
      }
      if (!(await menuGuard.confirmSeen())) return message(t("notSeen"));
      if (active === target.field) await fill(m.id, needsConfirm, target);
      closeMenu();
    });
    return b;
  }

  /** Ask for this one login now that the user picked it, then fill it. */
  async function fill(
    entry: string,
    confirmed: boolean,
    { field, kind }: Target,
  ): Promise<boolean> {
    if (kindOf(field) !== kind) return false; // not the field the user was shown
    const ask = (type: string) => tell(type, { entry, confirmed, ancestors: ancestors() });
    if (kind === "otp") {
      const r = await ask("SV_TOTP");
      if (!r?.code || !field.isConnected) return false;
      const boxes = codeBoxes(field);
      if (!boxes) setValue(field, r.code);
      else if (boxes.length !== r.code.length) return false;
      else boxes.forEach((box, i) => setValue(box, r.code[i]));
      return true;
    }
    const r = await ask("SV_REVEAL");
    if (!r || !field.isConnected) return false;
    const { username, password } = loginFields(field);
    if (username && r.username) setValue(username, r.username);
    if (password && r.password) setValue(password, r.password);
    (password ?? username)?.focus();
    return true;
  }

  // ── Save / update after submit ─────────────────────────────────────────
  function capture(scope: Element) {
    // A page can submit a form by itself; only something the user just did counts.
    if (navigator.userActivation?.isActive === false) return;
    const typed = stopped ? null : typedLogin(scope, wasEntered);
    if (!typed) return;
    // First step of two: the password comes on the next page.
    if (!typed.password) return void tell("SV_USERNAME", { username: typed.username });
    void tell("SV_CAPTURE", typed);
    // Sites that log in without loading a page: ask once the form is gone.
    for (const ms of [2_000, 5_000])
      setTimeout(() => {
        if (!scope.isConnected || !visible(scope as HTMLElement)) void offerSave();
        else if (!typedLogin(scope)?.password) void offerSave();
      }, ms);
  }
  /** Not "show password", "forgot password" and the like. */
  const SUBMIT_RE =
    /^(log ?in|sign ?in|sign ?up|log ?on|register|create (an )?account|join|get started|create your account|reset password|set password|continue|next|submit|save|change password|update password|התחבר|התחברות|כניסה|היכנס|הרשמה|הירשם|המשך|שמירה|שמור)\b|^(התחבר|התחברות|כניסה|היכנס|הרשמה|הירשם|המשך|שמירה|שמור)/i;
  function looksLikeSubmit(b: Element): boolean {
    if (b.hasAttribute("aria-pressed") || b.getAttribute("role") === "switch") return false;
    if (b instanceof HTMLInputElement) return b.type === "submit";
    if (b instanceof HTMLButtonElement && b.form && b.getAttribute("type") === "submit")
      return true;
    const label = (b.getAttribute("aria-label") || b.textContent || "").trim();
    return label.length < 40 && SUBMIT_RE.test(label);
  }

  // Many SPAs don't submit a <form>: also capture on Enter in a login field
  // and on clicks of submit-looking buttons near one.
  document.addEventListener(
    "keydown",
    (e) => {
      const el = eventTarget(e);
      if (e.isTrusted && e.key === "Enter" && kindOf(el)) capture(scopeOf(el));
    },
    true,
  );
  document.addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted) return;
      const b = closestDeep(eventTarget(e), 'button, input[type="submit"], [role="button"]');
      if (b && looksLikeSubmit(b)) capture(scopeOf(b));
    },
    true,
  );

  let offered: string | null = null; // the login the banner is about
  async function offerSave() {
    if (window.top !== window) return; // banner only in the top frame
    const p = await tell("SV_PENDING_CAPTURE");
    // Where the page can't be checked, the toolbar button asks instead.
    if (!OverlayGuard.supported()) return;
    if (!p || (p.status !== "new" && p.status !== "changed")) return;
    if (offered === p.id && banner.style.display === "block") return; // already asking
    offered = p.id;
    const title = document.createElement("div");
    title.className = "title";
    title.textContent =
      p.status === "new" ? t("saveTitle") : t("updateTitle", iso(p.username || "—"));
    const sub = document.createElement("div");
    sub.className = "sub";
    sub.textContent = [p.site, p.username].filter(Boolean).map(iso).join(" · ");
    const row = document.createElement("div");
    row.className = "row";
    const later = document.createElement("button");
    later.className = "act";
    later.textContent = t("notNow");
    const ok = document.createElement("button");
    ok.className = "act primary";
    ok.textContent = p.status === "new" ? t("save") : t("update");
    row.append(later, ok);
    if (p.status === "new") {
      const never = document.createElement("button");
      never.className = "act";
      never.textContent = t("neverHere");
      never.addEventListener("click", async (e) => {
        if (!e.isTrusted) return;
        if (!(await bannerGuard.confirmSeen())) return;
        const r = await tell("SV_NEVER_SAVE", { id: p.id });
        if (r?.ok) banner.style.display = "none";
        else sub.textContent = t("saveFailed");
      });
      row.prepend(never);
    }
    banner.replaceChildren(title, sub, row);
    raise();
    banner.style.display = "block";
    bannerGuard.watch();
    later.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      banner.style.display = "none";
      void tell("SV_DISMISS_CAPTURE", { id: p.id });
    });
    ok.addEventListener("click", async (e) => {
      if (!e.isTrusted) return;
      if (!(await bannerGuard.confirmSeen())) {
        sub.textContent = t("notSeenSave");
        return;
      }
      const r = await tell("SV_SAVE_LOGIN", { id: p.id });
      if (r?.ok) {
        title.textContent = t("saved");
        sub.textContent = "";
        row.remove();
        setTimeout(() => (banner.style.display = "none"), 2000);
      } else {
        sub.textContent = t("saveFailed");
        bannerGuard.watch();
      }
    });
  }
  // After a full navigation the new page asks; SPAs get a delayed check too.
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", () => void offerSave(), { once: true });
  else void offerSave();
  addEventListener("popstate", () => setTimeout(offerSave, 800));

  // ── Popup "fill" and passkey relay ─────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (stopped) return;
    if (msg?.type === "SV_STOP") {
      stopped = true;
      w.__svContent = false;
      active = null;
      hideButton();
      banner.style.display = "none";
      return;
    }
    if (msg?.type === "SV_OFFER_SAVE") return void offerSave();
    if (msg?.type !== "SV_FILL_ENTRY" || window.top !== window) return;
    const target = bestField(document);
    if (!target) return sendResponse({ ok: false });
    if (kindOf(target)?.includes("password") && target.type !== "password")
      return sendResponse({ ok: false, shown: true });
    const ready = fill(String(msg.entry), msg.confirmed === true, {
      field: target,
      kind: kindOf(target),
    });
    void ready.then((ok) => sendResponse({ ok }));
    return true;
  });

  // Passkey requests from webauthn-inject (page world) → background → app.
  // The background derives the origin from the browser (sender.url).
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.data?.__sv !== "passkey-req") return;
    const { id, kind, options } = ev.data;
    if (kind !== "create" && kind !== "get") return;
    chrome.runtime.sendMessage(
      { type: "SV_PASSKEY", origin: self.origin, kind, options },
      (result) => {
        void chrome.runtime.lastError;
        window.postMessage(
          { __sv: "passkey-res", id, result: result ?? null },
          window.location.origin,
        );
      },
    );
  });
})();
