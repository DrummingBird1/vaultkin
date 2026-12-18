/**
 * Which inputs of a page belong to a login, and what each one takes. Works on
 * the autocomplete attribute first, then on names and labels (English and
 * Hebrew). Looks through open shadow roots. Payment and search fields are never
 * login fields. No messages and no chrome.*, so it is tested on plain HTML.
 */
export type Kind = "password" | "new-password" | "username" | "otp";

const OTP =
  /\b(t?otp|one ?time|2 ?fa|mfa|passcode|(two|2) ?(factor|step)|(verification|verify|auth\w*|security|login|sms|confirmation|digit) ?(code|pin))\b|קוד (ה?אימות|חד|זיהוי|אבטחה)|חד ?פעמי/;
/** Sure enough to say that a masked field takes a code and not a password. */
const MASKED_OTP =
  /\b(t?otp|one ?time|2 ?fa|mfa|(verification|auth\w*) ?code)\b|קוד (ה?אימות|חד)|חד ?פעמי/;
const NOT_OTP =
  /\b(promo|coupon|gift|discount|voucher|referr?al|invit\w*|zip|postal|post ?code|country|area|captcha|sort|api|product|tax)\b|קופון|מיקוד/;
const CARD =
  /\b(cvv2?|cvc2?|csc|cv2|cvn|cvd|cc ?(cid|no|num|number)|pan|(credit|debit|gift) ?card|card ?(no|num|number|code|security|verification|holder)|expir\w*|iban)\b|כרטיס|תוקף/;
const USER =
  /\b(user|login|log ?in|sign ?in|e ?mail|account|identifier|member|customer ?(id|no|number)|phone|mobile)|משתמש|אימייל|דוא|מייל|טלפון|תעודת זהות/;
const NOT_USER =
  /\b(search|newsletter|subscri\w*|first|last|full|display|company|street|city|friend|recipient|subject|message|comment|amount|quantity|account ?type)\b|חיפוש|ניוזלטר|שם פרטי|שם מלא/;
/** Passwords of something else, as on settings pages. */
const NOT_LOGIN =
  /\b(smtp|imap|pop3|ftp|sftp|ssh|proxy|database|db|wi ?fi|ssid|api|secret|private ?key|wpa\d?|psk|wlan|bind|mail ?server)\b/;
/** A text field with such a name shows a password, and is never a user name. */
const PASSWORD_NAME = /\b(password|passwd|passphrase|pwd) ?\d*$|^((user|login|account|my) ?)?pass$/;
const PASSWORD_WORD = /\b(password|passwd|passphrase|pwd)|סיסמ/;
const FRESH = /\b(new|create|choose)\b|חדשה/;
const REPEAT = /\b(repeat|confirm\w*|re ?type|re ?enter|again|verify)\b|אימות|שוב/;
const NEW =
  /\b(new|create|choose|repeat|confirm\w*|re ?type|re ?enter|again|verify)\b|חדשה|אימות|שוב/;
const CURRENT = /\b(current|old|existing)\b|נוכחית|ישנה/;
const SIGN_UP = /\b(sign ?up|regist\w*|create (an? |your )?(new )?account|join)\b|הרשמה|הירשם|הרשם/;
const LOG_IN = /^(log ?in|sign ?in|log ?on)\b|^(התחבר|כניסה|היכנס)/;
const NEXT_STEP =
  /^(next|continue|proceed|log ?in|sign ?in|log ?on|continue with e ?mail|המשך|הבא|התחבר|התחברות|כניסה|היכנס)$/;

/**
 * One call from outside looks at the page once: a form with hundreds of fields
 * would otherwise be read again for each of them. Nothing is kept between calls.
 */
let memo: Map<string, WeakMap<object, unknown>> | null = null;
function once<T>(what: string, about: object, make: () => T): T {
  if (!memo) return make();
  let kept = memo.get(what);
  if (!kept) memo.set(what, (kept = new WeakMap()));
  if (!kept.has(about)) kept.set(about, make());
  return kept.get(about) as T;
}
function pass<T>(work: () => T): T {
  if (memo) return work();
  memo = new Map();
  try {
    return work();
  } finally {
    memo = null;
  }
}

const words = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();

const autocomplete = (el: Element) =>
  (el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).filter(Boolean);

/** Everything that names a field, for the page or for the user. */
const hints = (el: HTMLInputElement) => once("hints", el, () => readHints(el));
function readHints(el: HTMLInputElement): string {
  const root = el.getRootNode() as Document | ShadowRoot;
  const labels = [
    ...(el.labels ?? []),
    ...(el.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => (id && root.getElementById ? root.getElementById(id) : null)),
  ].map((l) => (l?.textContent ?? "").slice(0, 80));
  return words(
    [el.name, el.id, el.getAttribute("aria-label") ?? "", el.placeholder, ...labels].join(" "),
  );
}

/** The parent, going from a shadow root out to the element that holds it. */
function parentOf(n: Node): Node | null {
  const p = n.parentNode;
  return p instanceof ShadowRoot ? p.host : p;
}

/** Like Element.closest, but also through shadow roots. */
export function closestDeep(el: Element, selector: string): Element | null {
  for (let n: Node | null = el; n instanceof Element; n = parentOf(n))
    if (n.matches(selector)) return n;
  return null;
}

/** All elements matching `selector` under `root` in page order, open shadow roots included. */
function deep<T extends Element>(root: ParentNode, selector: string, found: T[] = []): T[] {
  for (const el of root.querySelectorAll("*")) {
    if (el.matches(selector)) found.push(el as T);
    if (el.shadowRoot) deep(el.shadowRoot, selector, found);
  }
  return found;
}

const inputsIn = (root: ParentNode) =>
  once("inputs", root, () => {
    const found = new Set(deep<HTMLInputElement>(root, "input"));
    if (root instanceof HTMLFormElement)
      for (const el of root.elements) if (el instanceof HTMLInputElement) found.add(el); // form="id"
    return [...found];
  });

export function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 20 && r.height > 10 && getComputedStyle(el).visibility !== "hidden";
}

const usable = (el: HTMLInputElement) => !el.disabled && !el.readOnly && visible(el);
const TEXT = new Set(["text", "email", "tel", "number", ""]);

/**
 * The page itself says that the field is a login's. Goes before any guess from
 * names. Not "new-password": sites put it on card codes and API keys too, just
 * to keep browsers from filling them.
 */
const marked = (el: Element) =>
  autocomplete(el).some((a) => a === "username" || a === "current-password");

/**
 * Password fields stay password fields after "show password" turns them into
 * text or puts a text field in their place, but not when the page uses the same
 * input for something else.
 */
const masked = new WeakMap<HTMLInputElement, string>();
function isPassword(el: HTMLInputElement): boolean {
  const ac = autocomplete(el);
  const name = [el.name, el.id, ...ac].join("|");
  if (el.type === "password") {
    masked.set(el, name);
    return true;
  }
  if (ac.includes("username") || ac.includes("one-time-code")) return false;
  if (masked.get(el) === name) return true;
  // "One-time password" in a text field is a code.
  if (el.type !== "text" || OTP.test(hints(el))) return false;
  return [el.name, el.id].some((n) => PASSWORD_NAME.test(words(n)));
}

const BUTTON = 'button, input[type="submit"], input[type="button"], [role="button"]';
const buttonLabel = (b: Element) =>
  words(b.getAttribute("aria-label") || (b as HTMLInputElement).value || b.textContent || "");

const buttonLabels = (scope: Element) =>
  once("buttons", scope, () => deep(scope, BUTTON).map(buttonLabel));

/** The form a field or button belongs to, or the smallest part of the page that acts as one. */
export function scopeOf(el: Element): Element {
  const { form } = el as HTMLInputElement;
  return form ?? pass(() => once("scope", el, () => partOf(el)));
}
function partOf(el: Element): Element {
  for (let n = parentOf(el); n instanceof Element; n = parentOf(n)) {
    if (n.matches('form, dialog, [role="dialog"], main, body')) return n;
    const fields = inputsIn(n).filter((i) => i !== el && (isPassword(i) || TEXT.has(i.type)));
    if (fields.some(visible) && deep(n, BUTTON).length > 0) return n;
  }
  return document.body;
}

function isCard(el: HTMLInputElement, scope: Element): boolean {
  if (autocomplete(el).some((a) => a.startsWith("cc-"))) return true;
  if (marked(el)) return false;
  const h = hints(el);
  if (CARD.test(h)) return true;
  // "Security code" or "PIN" is a card's only next to a card number.
  return (
    /\b(security ?code|pin|cid)\b|קוד אבטחה/.test(h) &&
    inputsIn(scope).some(
      (i) =>
        i !== el &&
        (autocomplete(i).includes("cc-number") || CARD.test(hints(i)) || /\bcard\b/.test(hints(i))),
    )
  );
}

/** The boxes of a code that takes one digit in each, or null. */
export function codeBoxes(el: HTMLInputElement): HTMLInputElement[] | null {
  return pass(() => {
    const isBox = (i: HTMLInputElement) =>
      (TEXT.has(i.type) || i.type === "password") &&
      (i.maxLength === 1 || /\bdigit \d|ספרה \d/.test(hints(i)));
    if (!isBox(el)) return null;
    const scope = scopeOf(el);
    const boxes = once("boxes", scope, () => inputsIn(scope).filter((i) => isBox(i) && usable(i)));
    return boxes.length >= 4 && boxes.length <= 8 && boxes.includes(el) ? boxes : null;
  });
}

function isOtp(el: HTMLInputElement, scope: Element): boolean {
  const ac = autocomplete(el);
  if (ac.includes("one-time-code")) return true;
  if (codeBoxes(el)) return true;
  const h = hints(el);
  if (isPassword(el)) return ac.length === 0 && MASKED_OTP.test(h);
  if (NOT_OTP.test(h) || !TEXT.has(el.type) || el.type === "email") return false;
  return OTP.test(h) && (el.maxLength < 0 || el.maxLength <= 10);
}

const isOtherSecret = (el: HTMLInputElement) => !marked(el) && NOT_LOGIN.test(hints(el));

const passwordsIn = (scope: Element) =>
  once("passwords", scope, () =>
    inputsIn(scope).filter(
      (i) => isPassword(i) && !isCard(i, scope) && !isOtp(i, scope) && !isOtherSecret(i),
    ),
  );

function isNewPassword(el: HTMLInputElement, scope: Element): boolean {
  const ac = autocomplete(el);
  if (ac.includes("new-password")) return true;
  if (ac.includes("current-password")) return false;
  const h = hints(el);
  if (CURRENT.test(h)) return false;
  if (NEW.test(h)) return true;
  const all = passwordsIn(scope).filter(visible);
  // Followed by its repetition: "password" + "confirm password".
  const next = all[all.indexOf(el) + 1];
  if (next && REPEAT.test(hints(next)) && !CURRENT.test(hints(next))) return true;
  // "Password" beside "New password" is the one in use now.
  const fresh = (i: HTMLInputElement) => FRESH.test(hints(i)) && !REPEAT.test(hints(i));
  if (!/[2-9]$/.test(words(el.name || el.id)) && all.some((i) => i !== el && fresh(i)))
    return false;
  if (all.length >= 3) return all.indexOf(el) > 0;
  if (all.length === 2)
    return !all.some((i) => i !== el && autocomplete(i).includes("new-password"));
  const labels = buttonLabels(scope);
  if (labels.some((l) => LOG_IN.test(l))) return false;
  const form = scope instanceof HTMLFormElement ? words(`${scope.id} ${scope.name}`) : "";
  return labels.some((l) => SIGN_UP.test(l)) || SIGN_UP.test(form);
}

function isUsername(el: HTMLInputElement, scope: Element): boolean {
  if (!TEXT.has(el.type)) return false;
  const ac = autocomplete(el);
  if (ac.includes("username")) return true;
  const h = hints(el);
  if (NOT_USER.test(h) || PASSWORD_WORD.test(h)) return false;
  const emailOrPhone = ac.some((a) => ["email", "tel", "tel-national"].includes(a));
  // Any other precise autocomplete value says it is something else.
  if (
    ac.length > 0 &&
    !emailOrPhone &&
    !ac.some((a) => a === "on" || a === "off" || a === "webauthn")
  )
    return false;
  if (!emailOrPhone && el.type !== "email" && !USER.test(h)) return false;
  if (passwordsIn(scope).some(visible)) return true;
  // First step of a login in two steps: one field and a button that goes on.
  const texts = once("texts", scope, () =>
    inputsIn(scope).filter((i) => TEXT.has(i.type) && visible(i)),
  );
  return texts.length <= 2 && buttonLabels(scope).some((l) => NEXT_STEP.test(l));
}

/** What a field takes, or null if it isn't a login field. */
export function kindOf(el: unknown): Kind | null {
  if (!(el instanceof HTMLInputElement) || el.disabled || el.readOnly) return null;
  return pass(() => once("kind", el, () => findKind(el)));
}
function findKind(el: HTMLInputElement): Kind | null {
  if (!isPassword(el) && !TEXT.has(el.type)) return null;
  const scope = scopeOf(el);
  if (isCard(el, scope)) return null;
  if (isOtp(el, scope)) return "otp";
  if (!isPassword(el)) return isUsername(el, scope) ? "username" : null;
  if (isOtherSecret(el)) return null;
  return isNewPassword(el, scope) ? "new-password" : "password";
}

/** Surest first: marked as user name, then email or "user", then phone and the like. */
function userRank(el: HTMLInputElement): number {
  if (autocomplete(el).includes("username")) return 0;
  return el.type === "email" || /\b(user|login|e ?mail)|משתמש|מייל|דוא/.test(hints(el)) ? 1 : 2;
}

/** A password only goes where the page hides it. */
const hidesText = (i: HTMLInputElement) => i.type === "password";

/** The fields one login goes into, given any one of them. */
export function loginFields(field: HTMLInputElement) {
  return pass(() => {
    const scope = scopeOf(field);
    const kind = kindOf(field);
    const passwords = passwordsIn(scope).filter((i) => usable(i) && hidesText(i));
    let password: HTMLInputElement | null =
      passwords.find((i) => !isNewPassword(i, scope)) ?? passwords[0] ?? null;
    if (kind === "username") return { username: field, password };
    if (kind?.includes("password")) password = hidesText(field) ? field : null;
    return { username: usernameBefore(password ?? field, scope), password };
  });
}

function usernameBefore(password: HTMLInputElement, scope: Element): HTMLInputElement | null {
  const inputs = inputsIn(scope).filter(usable);
  const names = inputs
    .slice(0, Math.max(0, inputs.indexOf(password)))
    .reverse()
    .filter((i) => kindOf(i) === "username");
  return names.sort((a, b) => userRank(a) - userRank(b))[0] ?? null;
}

/** The fields a new password goes into: the password and its repetition. */
export function newPasswordFields(field: HTMLInputElement): HTMLInputElement[] {
  return pass(() => {
    const scope = scopeOf(field);
    return passwordsIn(scope).filter(
      (i) => usable(i) && hidesText(i) && (i === field || isNewPassword(i, scope)),
    );
  });
}

/** The best field to fill when the user didn't point at one. */
export function bestField(root: ParentNode): HTMLInputElement | null {
  return pass(() => {
    const fields = inputsIn(root).filter(usable);
    for (const kind of ["password", "username", "otp", "new-password"])
      for (const f of fields) if (kindOf(f) === kind) return f;
    return null;
  });
}

/** Dots or stars that a page shows in place of a saved password. */
const PLACEHOLDER = /^[*•●·∙]+$/;

/**
 * What the user typed into a form: a login, only its user name (first step), or
 * nothing. `entered` says whether a password was put in by the user or by
 * Vaultkin, and not by the page itself. `unsure` marks a login nobody was seen
 * to enter: it may be offered as a new one, but never replace a saved password.
 */
export function typedLogin(
  scope: Element,
  entered: (i: HTMLInputElement) => boolean = () => true,
): { username: string; password: string; unsure?: true } | null {
  return pass(() => {
    const all = passwordsIn(scope).filter(
      (i) => i.value && visible(i) && !PLACEHOLDER.test(i.value),
    );
    let filled = all.filter(entered);
    // Filled before this script ran, by another program, or by the page: only a
    // plain login with a user name counts.
    const unsure =
      !filled.length && all.length === 1 && !!usernameBefore(all[0], scope)?.value
        ? { unsure: true as const }
        : {};
    if (unsure.unsure) filled = all;
    // Typed twice means new, wherever the page asks for the current one.
    const twice = filled.find((i) => filled.some((o) => o !== i && o.value === i.value));
    const password = twice ?? filled.filter((i) => isNewPassword(i, scope)).at(-1) ?? filled.at(-1);
    if (!password) {
      const user = inputsIn(scope).find((i) => i.value && visible(i) && kindOf(i) === "username");
      return user ? { username: user.value, password: "" } : null;
    }
    const username = usernameBefore(password, scope);
    if (username?.value) return { username: username.value, password: password.value, ...unsure };
    // Second step: the page often keeps the name in a read-only or hidden field.
    const kept = inputsIn(scope).find(
      (i) =>
        i.value &&
        (TEXT.has(i.type) || i.type === "hidden") &&
        !isPassword(i) &&
        autocomplete(i).some((a) => a === "username" || a === "email"),
    );
    return { username: kept?.value ?? "", password: password.value };
  });
}
