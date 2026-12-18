import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bestField, codeBoxes, kindOf, loginFields, newPasswordFields, typedLogin } from "./fields";
import { strongPassword } from "./strong-password";

// jsdom has no layout: everything is visible unless it has the hidden attribute.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const shown = !this.closest("[hidden]") && (this as HTMLInputElement).type !== "hidden";
    return new DOMRect(0, 0, shown ? 200 : 0, shown ? 30 : 0);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** Shorthand: U/P/N/O/X mark the expected answer, the rest are attributes. */
const KIND = { U: "username", P: "password", N: "new-password", O: "otp", X: null } as const;
const inp = (want: keyof typeof KIND, attrs = "") => `<input data-want="${want}" ${attrs}>`;
const U = (a = "") => inp("U", a);
const P = (a = "") => inp("P", `type="password" ${a}`);
const N = (a = "") => inp("N", `type="password" ${a}`);
const O = (a = "") => inp("O", a);
const X = (a = "") => inp("X", a);
const form = (body: string, button = "Log in", attrs = "") =>
  `<form ${attrs}>${body}<button>${button}</button></form>`;
const boxes = (n: number, a = 'maxlength="1"') => Array.from({ length: n }, () => O(a)).join("");

const PAGES: Record<string, string> = {
  // Logins
  "standard tokens": form(U('autocomplete="username"') + P('autocomplete="current-password"')),
  "email and password": form(U('type="email" name="email"') + P()),
  "names only": form(U('name="user"') + P('name="pass"')),
  "camelCase ids": form(U('id="txtUserName"') + P('id="txtPassword"')),
  j_username: form(U('name="j_username"') + P('name="j_password"')),
  "label only": form(`<label>User ID ${U()}</label><label>PIN ${P()}</label>`),
  "label for": form(`<label for="a">Member number</label>${U('id="a"')}${P()}`),
  "aria-label": form(U('aria-label="Email or phone"') + P()),
  "aria-labelledby": form(`<b id="l">Your login</b>${U('aria-labelledby="l"')}${P()}`),
  "placeholder only": form(U('placeholder="Email address"') + P('placeholder="Password"')),
  "autocomplete off": form(U('autocomplete="off" name="login"') + P('autocomplete="off"')),
  "passkey token": form(
    U('autocomplete="username webauthn"') + P('autocomplete="current-password webauthn"'),
  ),
  "section token": form(U('autocomplete="section-a username"') + P()),
  "Hebrew login": form(`<label>שם משתמש ${U()}</label><label>סיסמה ${P()}</label>`, "כניסה"),
  "Hebrew ID number": form(
    `<label>תעודת זהות ${U('type="tel"')}</label><label>סיסמה ${P()}</label>`,
    "התחברות",
  ),
  "remember me box": form(U('name="login"') + P() + X('type="checkbox" name="login-remember"')),
  "company plus login": form(X('name="company"') + U('name="username"') + P()),
  "no form": `<div><div>${U('name="email"')}</div><div>${P()}</div><button>Sign in</button></div>`,
  "no form, search in header": `<header>${X('type="search" name="q"')}</header><section>${U('name="username"')}${P()}<button>Log in</button></section>`,
  dialog: `<div role="dialog">${U('type="email"')}${P()}<button>Log in</button></div>`,
  "div button": `<section>${U('name="user"')}${P()}<div role="button">Sign in</div></section>`,
  "login beside sign-up": form(U('name="email"') + P()) + form(U('type="email"') + N(), "Sign up"),
  "wrong new-password on a login": form(U('name="user"') + N('autocomplete="new-password"')),
  "field outside its form": `<form id="f">${P()}<button>Log in</button></form>${U('form="f" name="user"')}`,
  // Login in two steps
  "step 1 email": form(U('type="email" name="identifier"'), "Next"),
  "step 1 username token": form(U('autocomplete="username"'), "Go"),
  "step 1 loginfmt": form(U('type="email" name="loginfmt"'), "Next"),
  "step 1 without form": `<main>${U('name="login"')}<button>Continue</button></main>`,
  "step 1 Hebrew": form(`<label>דוא"ל ${U()}</label>`, "המשך"),
  "step 2 password": form(X('type="email" name="email" readonly value="a@b.c"') + P(), "Next"),
  "step 2 hidden name": form(X('type="hidden" autocomplete="username" value="octo"') + P()),
  // Sign-up and password change
  "sign-up tokens": form(
    U('type="email" autocomplete="email"') + N('autocomplete="new-password"'),
    "Sign up",
  ),
  "sign-up, one password": form(U('type="email"') + N('name="password"'), "Create account"),
  "sign-up, repeated": form(
    U('name="email"') + N('name="password"') + N('name="password2"'),
    "Submit",
  ),
  "sign-up with names": form(
    X('name="first_name"') + X('name="last_name"') + U('type="email"') + N(),
    "Register",
  ),
  "sign-up given-name": form(X('autocomplete="given-name"') + U('type="email"') + N(), "Join"),
  "sign-up Hebrew": form(`<label>אימייל ${U()}</label>${N()}`, "הרשמה"),
  "change password": form(
    P('name="current_password"') + N('name="new_password"') + N('name="confirm_password"'),
    "Save",
  ),
  "change password, no names": form(P() + N() + N(), "Save"),
  "change password, two fields": form(P('name="old"') + N('name="new"'), "Save"),
  "reset password": form(
    N('placeholder="New password"') + N('placeholder="Repeat password"'),
    "Save",
  ),
  "change password Hebrew": form(
    `<label>סיסמה נוכחית ${P()}</label><label>סיסמה חדשה ${N()}</label>`,
    "שמירה",
  ),
  // One-time codes
  "code token": form(O('autocomplete="one-time-code"'), "Verify"),
  "code by name": form(O('name="otp"'), "Verify"),
  "code by label": form(
    `<label>Authentication code ${O('inputmode="numeric" maxlength="6"')}</label>`,
    "Verify",
  ),
  "two-factor": form(O('id="two-factor-code"'), "Verify"),
  "masked code": form(O('type="password" name="totp"'), "Verify"),
  "security code, no card": form(O('placeholder="Security code" maxlength="6"'), "Verify"),
  "Hebrew code": form(`<label>קוד אימות ${O()}</label>`, "אישור"),
  "code in six boxes": form(boxes(6), "Verify"),
  "code in masked boxes": form(boxes(4, 'type="password" maxlength="1"'), "Verify"),
  "numeric boxes": form(
    [1, 2, 3, 4, 5, 6].map((d) => O(`type="number" aria-label="Digit ${d}"`)).join(""),
  ),
  "login with code": form(U('name="username"') + P() + O('name="mfa_code"')),
  // Nothing to fill
  "card payment": form(
    X('autocomplete="cc-name"') +
      X('autocomplete="cc-number"') +
      X('autocomplete="cc-exp"') +
      X('autocomplete="cc-csc" maxlength="4"'),
    "Pay",
  ),
  "card by name": form(
    X('name="cardNumber"') + X('name="expiry"') + X('name="cvv" maxlength="3"'),
    "Pay",
  ),
  "masked CVV": form(X('name="card_number"') + X('type="password" name="cvc"'), "Pay"),
  "card security code": form(
    X('placeholder="Card number"') + X('placeholder="Security code" maxlength="4"'),
    "Pay",
  ),
  "Hebrew card": form(
    `<label>מספר כרטיס ${X()}</label><label>קוד אבטחה ${X('maxlength="3"')}</label>`,
    "תשלום",
  ),
  newsletter: form(X('type="email" name="email"'), "Subscribe"),
  "newsletter by name": form(X('type="email" name="newsletter-email"'), "Continue"),
  search: form(X('type="search"') + X('name="search_user"'), "Search"),
  "contact form": form(
    X('name="name"') + X('type="email" name="email"') + X('name="subject"'),
    "Send",
  ),
  ...Object.fromEntries(
    [
      ["cc_number", "cc_cvn"],
      ["cc_number", "cc_cid"],
      ["pan", "cvn"],
      ["ccnum", "cv2"],
      ["ccnumber", "securityCode"],
      ["card_number", "pin"],
      ["gift_card_number", "gift_card_pin"],
      ["card", "pin"],
    ].map(([n, c]) => [
      `card ${n} + ${c}`,
      form(X(`name="${n}"`) + X(`type="password" name="${c}"`), "Pay"),
    ]),
  ),
  "mail settings": form(X('name="smtp_host"') + X('type="password" name="smtp_password"'), "Save"),
  ...Object.fromEntries(
    ["wpa_passphrase", "psk", "wlan_key", "bind_password", "mail_server_password"].map((n) => [
      `setting ${n}`,
      form(X(`type="password" name="${n}"`), "Save"),
    ]),
  ),
  ...Object.fromEntries(
    ["secret", "ftp_password", "database_password", "pin"].map((n) => [
      `marked login named ${n}`,
      form(
        U('name="pan" autocomplete="username"') + P(`name="${n}" autocomplete="current-password"`),
      ),
    ]),
  ),
  "chosen password and password2": form(N('name="choose_password"') + N('name="password2"'), "Go"),
  "new, confirm, current": form(
    N('name="user[password]"') +
      N('name="user[password_confirmation]"') +
      P('name="user[current_password]"'),
    "Update",
  ),
  ...Object.fromEntries(
    ["smtp_password", "api_secret", "cvv"].map((n) => [
      `${n} marked new-password only to stop autofill`,
      form(X(`type="password" name="${n}" autocomplete="new-password"`), "Save"),
    ]),
  ),
  ...Object.fromEntries(
    ["oneTimePassword", "one_time_password", "otp_password"].map((n) => [
      `visible code named ${n}`,
      form(O(`type="text" name="${n}"`), "Verify"),
    ]),
  ),
  ...Object.fromEntries(
    ["sms_pass", "temp_pass", "boarding_pass"].map((n) => [
      `${n} is no password`,
      form(X(`type="text" name="${n}"`), "Save"),
    ]),
  ),
  "password1 beside new_password": form(P('name="password1"') + N('name="new_password"'), "Save"),
  "password hint": form(X('name="password_hint"') + P(), "Log in"),
  "password beside new_password": form(P('name="password"') + N('name="new_password"'), "Save"),
  "password and its repetition": form(
    U('name="email"') + N('name="password"') + N('name="confirm_password"'),
    "Go",
  ),
  "promo code": form(X('name="promo_code" maxlength="8"'), "Apply"),
  "postal code": form(X('name="postal_code" maxlength="7"'), "Next"),
  "API token": form(X('name="access_token"'), "Save"),
  crossword: `<main>${X('maxlength="1"').repeat(40)}<button>Check</button></main>`,
  disabled: form(X('name="username" disabled') + X('type="password" disabled')),
};

describe("which fields belong to a login", () => {
  it.each(Object.entries(PAGES))("%s", (_name, html) => {
    document.body.innerHTML = html;
    const fields = [...document.querySelectorAll<HTMLInputElement>("input")];
    const got = fields.map((f) => kindOf(f));
    expect(got).toEqual(fields.map((f) => KIND[f.dataset.want as keyof typeof KIND]));
    // A password never goes into a plain text field, whichever field was used.
    for (const f of fields) {
      const { password } = loginFields(f);
      if (password) expect(password.type).toBe("password");
      for (const n of newPasswordFields(f)) expect(n.type).toBe("password");
    }
  });

  it("finds fields in shadow roots, each in its own", () => {
    document.body.innerHTML = `<form><x-a></x-a><x-b></x-b><button>Log in</button></form>`;
    const [a, b] = ["x-a", "x-b"].map((n) => {
      const root = document.querySelector(n)!.attachShadow({ mode: "open" });
      root.innerHTML =
        n === "x-a" ? `<input name="username" value="octo">` : `<input type="password" value="pw">`;
      return root.querySelector("input")!;
    });
    expect([kindOf(a), kindOf(b)]).toEqual(["username", "password"]);
    expect(loginFields(b)).toEqual({ username: a, password: b });
    expect(bestField(document)).toBe(b);
    expect(typedLogin(document.forms[0])).toEqual({ username: "octo", password: "pw" });
  });

  it("still knows a password field after it was made visible", () => {
    document.body.innerHTML = form(`<input name="user"><input type="password" id="p">`);
    const p = document.querySelector<HTMLInputElement>("#p")!;
    expect(kindOf(p)).toBe("password");
    p.type = "text";
    expect(kindOf(p)).toBe("password");
  });
});

describe("an input the page uses for something else", () => {
  const reuse = (change: (i: HTMLInputElement) => void) => {
    document.body.innerHTML = form(`<input type="password" name="password" id="p">`, "Next");
    const p = document.querySelector<HTMLInputElement>("#p")!;
    expect(kindOf(p)).toBe("password");
    p.type = "text";
    change(p);
    return p;
  };
  it("is no longer a password field", () => {
    const name = reuse((i) => Object.assign(i, { name: "username", autocomplete: "username" }));
    expect(kindOf(name)).toBe("username");
    expect(loginFields(name)).toEqual({ username: name, password: null });
    name.value = "octo";
    expect(typedLogin(document.forms[0])).toEqual({ username: "octo", password: "" });
    expect(kindOf(reuse((i) => (i.name = "sms_code")))).toBe("otp");
  });
  it("stays a password when only its label changes, or a new field takes its place", () => {
    document.body.innerHTML = form(
      `<label>Password <b>Show</b><input type="password" name="user[password]" value="TYPED"></label>`,
      "Next",
    );
    const p = document.querySelector("input")!;
    expect(kindOf(p)).toBe("password");
    p.type = "text";
    p.setAttribute("aria-label", "Hide password");
    document.querySelector("b")!.textContent = "Hide";
    expect(kindOf(p)).toBe("password");
    expect(typedLogin(document.forms[0])).toEqual({ username: "", password: "TYPED" });
    const other = p.cloneNode() as HTMLInputElement;
    p.replaceWith(other);
    expect(kindOf(other)).toBe("password");
    expect(typedLogin(document.forms[0])).toEqual({ username: "", password: "TYPED" });
  });
  it("never gets a password while it shows its text", () => {
    const shown = reuse(() => {});
    expect(loginFields(shown).password).toBeNull();
    expect(newPasswordFields(shown)).toEqual([]);
  });
});

it("reads a form with hundreds of fields quickly", () => {
  document.body.innerHTML = form(
    Array.from({ length: 400 }, (_, i) => `<input name="email_${i}" value="x">`).join(""),
    "Save",
  );
  const spy = vi.spyOn(Element.prototype, "querySelectorAll");
  typedLogin(document.forms[0]);
  expect(spy.mock.calls.length).toBeLessThan(10);
});

describe("what the user typed", () => {
  const pw = (attrs: string, value: string) => `<input type="password" ${attrs} value="${value}">`;
  it.each([
    ["by name", ['name="new_password"', 'name="confirm_password"', 'name="current_password"']],
    [
      "by token",
      [
        'autocomplete="new-password"',
        'autocomplete="new-password"',
        'autocomplete="current-password"',
      ],
    ],
    ["with no hint", ["", "", ""]],
  ])("the new password when the current one is asked last, %s", (_n, [a, b, c]) => {
    const html = form(pw(a, "NEW") + pw(b, "NEW") + pw(c, "OLD"), "Update");
    expect(typed(html)?.password).toBe("NEW");
  });
  it("not a hidden decoy, and not what the page put there", () => {
    expect(typed(form(pw("", "REAL") + pw("hidden", "DECOY")))?.password).toBe("REAL");
    document.body.innerHTML = form(pw('name="password"', "from the page"));
    expect(typedLogin(document.forms[0], () => false)).toBeNull();
    // A plain login counts however it was filled.
    document.body.innerHTML = form(`<input name="user" value="u">${pw("", "p")}`);
    expect(typedLogin(document.forms[0], () => false)).toEqual({
      username: "u",
      password: "p",
      unsure: true,
    });
    // Not the stars a profile page shows.
    document.body.innerHTML = form(`<input name="user" value="u">${pw("", "********")}`);
    expect(typedLogin(document.forms[0], () => false)?.password).toBeFalsy();
  });
  const typed = (html: string) => {
    document.body.innerHTML = html;
    return typedLogin(document.forms[0]);
  };
  it.each([
    ["login", form('<input name="user" value="a"><input type="password" value="p">'), "a", "p"],
    ["first step", form('<input type="email" name="email" value="a@b.c">', "Next"), "a@b.c", ""],
    [
      "second step",
      form(
        '<input autocomplete="username" type="hidden" value="a"><input type="password" value="p">',
      ),
      "a",
      "p",
    ],
    [
      "change",
      form(
        '<input type="password" name="old" value="1"><input type="password" name="new" value="2">',
      ),
      "",
      "2",
    ],
    [
      "email before phone",
      form(
        '<input type="email" value="a@b.c"><input type="tel" name="phone" value="5"><input type="password" value="p">',
        "Sign up",
      ),
      "a@b.c",
      "p",
    ],
  ])("%s", (_n, html, username, password) => {
    expect(typed(html)).toEqual({ username, password });
  });
  it("ignores payments and newsletters", () => {
    expect(
      typed(
        form(
          '<input name="cardnumber" value="4"><input type="password" name="cvc" value="123">',
          "Pay",
        ),
      ),
    ).toBeNull();
    expect(typed(form('<input type="email" value="a@b.c">', "Subscribe"))).toBeNull();
  });
});

describe("codes and new passwords", () => {
  it("knows the boxes of a split code", () => {
    document.body.innerHTML = form(boxes(6));
    const all = [...document.querySelectorAll("input")];
    expect(codeBoxes(all[2])).toEqual(all);
  });

  it("makes strong passwords that fit the field", () => {
    const some = Array.from({ length: 200 }, () => strongPassword([-1, -1])!);
    expect(new Set(some).size).toBe(200);
    for (const p of some) expect(p).toMatch(/^[A-Za-z0-9]{6}-[A-Za-z0-9]{6}-[A-Za-z0-9]{6}$/);
    expect(strongPassword([12, -1])).toHaveLength(12);
    expect(strongPassword([8])).toBeNull();
  });
});
