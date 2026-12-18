/**
 * The extension content script (built build/extension/src/content.js) in real
 * Chromium pages, with chrome.* stubbed to play the background worker.
 * The overlay is a CLOSED shadow root, so the test drives it like a user:
 * keyboard (Alt+↓, Enter) and real mouse clicks at positions found through the
 * DevTools protocol (which can see inside closed shadow roots).
 */
import { test, expect, type Page } from "@playwright/test";
import path from "path";

const CONTENT = path.resolve(__dirname, "..", "..", "build", "extension", "src", "content.js");
const SITE = "https://github.com";

// The overlay is reached through the DevTools protocol (closed shadow root),
// which only Chromium exposes; the extension itself is a Chromium/Firefox MV3
// build, so the WebKit/Firefox page projects have nothing extra to cover here.
test.skip(({ browserName }) => browserName !== "chromium", "needs the Chromium DevTools protocol");

type Reply = Record<string, unknown> | null;

/** Stub chrome.runtime/i18n; `replies` maps message type → response. Sent messages are recorded. */
async function setup(page: Page, html: string, replies: Record<string, Reply>) {
  await page.route(`${SITE}/**`, (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.addInitScript((rep) => {
    const sent: unknown[] = [];
    (window as unknown as { __sent: unknown[] }).__sent = sent;
    (window as unknown as { chrome: unknown }).chrome = {
      i18n: {
        getMessage: (k: string, s?: string | string[]) => (s ? `${k}:${[s].flat().join(",")}` : k),
        getUILanguage: () => "en",
      },
      runtime: {
        id: "test-extension",
        lastError: undefined,
        sendMessage: (msg: { type: string }, cb?: (r: unknown) => void) => {
          sent.push(msg);
          const r = (rep as Record<string, unknown>)[msg.type] ?? null;
          if (cb) setTimeout(() => cb(r), 0);
          return Promise.resolve(r);
        },
        onMessage: { addListener: () => {} },
      },
    };
  }, replies);
  await page.addInitScript({ path: CONTENT });
  await page.goto(`${SITE}/login`);
}

/** Click the centre of the n-th element inside the closed shadow root whose class contains `cls`. */
async function clickInOverlay(page: Page, cls: string, n = 0) {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const found: number[] = [];
  const walk = (node: {
    nodeId: number;
    attributes?: string[];
    children?: unknown[];
    shadowRoots?: unknown[];
  }) => {
    const attrs = node.attributes ?? [];
    const i = attrs.indexOf("class");
    if (i >= 0 && attrs[i + 1].split(" ").includes(cls)) found.push(node.nodeId);
    for (const c of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) walk(c as typeof node);
  };
  walk(root as never);
  const { model } = await cdp.send("DOM.getBoxModel", { nodeId: found[n] });
  const [x1, y1, , , x3, y3] = model.content;
  await page.mouse.click((x1 + x3) / 2, (y1 + y3) / 2);
}

const FORM = `<!doctype html><form id="f" action="/session" onsubmit="event.preventDefault()">
  <div id="wrap"><input id="u" name="login" autocomplete="username"></div>
  <input id="p" type="password" name="password">
  <button id="go">Sign in</button></form>`;

const github = {
  id: "1",
  title: "GitHub",
  site: "github.com",
  username: "octo",
  hasTotp: true,
  exactHost: true,
};

const secret = { username: "octo", password: "pw-1" };
/** The menu acts only after it has been visible and still for half a second. */
const SEEN = 900;

test("fills username and password from the inline menu without restructuring the page", async ({
  page,
}) => {
  await setup(page, FORM, {
    SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.keyboard.press("Enter");
  await expect(page.locator("#u")).toHaveValue("octo");
  await expect(page.locator("#p")).toHaveValue("pw-1");
  // The page's own DOM is untouched: no wrapper around the inputs.
  expect(await page.evaluate(() => document.getElementById("p")!.parentElement!.id)).toBe("f");
  expect(await page.evaluate(() => document.getElementById("u")!.parentElement!.id)).toBe("wrap");
  // The lookup didn't send a URL: the background uses the browser-reported one.
  const find = (
    await page.evaluate(
      () => (window as unknown as { __sent: Array<Record<string, unknown>> }).__sent,
    )
  ).find((m) => m.type === "SV_FIND_FOR_URL");
  expect(find).toEqual({ type: "SV_FIND_FOR_URL", ancestors: [], origin: SITE });
});

test("a login saved for another port needs a second, explicit click", async ({ page }) => {
  const gist = { ...github, site: "github.com:8443", exactHost: false };
  await setup(page, FORM, {
    SV_FIND_FOR_URL: { matches: [gist], state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await clickInOverlay(page, "item");
  await page.waitForTimeout(SEEN);
  await expect(page.locator("#p")).toHaveValue(""); // first click only arms it
  await clickInOverlay(page, "item");
  await expect(page.locator("#p")).toHaveValue("pw-1");
});

test("one-time-code fields get the current code", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6">`,
    {
      SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
      SV_TOTP: { code: "123456" },
    },
  );
  await page.focus("#otp");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.keyboard.press("Enter");
  await expect(page.locator("#otp")).toHaveValue("123456");
});

test("submitting a login is captured and offered for saving; only a trusted click saves", async ({
  page,
}) => {
  await setup(page, FORM, {
    SV_PENDING_CAPTURE: { id: "c1", status: "new", username: "octo", site: "github.com" },
    SV_SAVE_LOGIN: { ok: true },
    SV_CAPTURE: { ok: true },
  });
  await page.fill("#u", "octo");
  await page.fill("#p", "brand-new-pw");
  await page.click("#go");
  await page.waitForTimeout(1500 + SEEN);
  const sent = () =>
    page.evaluate(() =>
      (window as unknown as { __sent: Array<Record<string, unknown>> }).__sent.map((m) => m.type),
    );
  expect(await sent()).toContain("SV_CAPTURE");
  const cap = (
    await page.evaluate(
      () => (window as unknown as { __sent: Array<Record<string, unknown>> }).__sent,
    )
  ).find((m) => m.type === "SV_CAPTURE");
  expect(cap).toMatchObject({ username: "octo", password: "brand-new-pw" });

  // A page script can't press the banner's button (closed shadow + isTrusted).
  expect(await sent()).not.toContain("SV_SAVE_LOGIN");
  await clickInOverlay(page, "primary");
  await page.waitForTimeout(600);
  const save = (
    await page.evaluate(
      () => (window as unknown as { __sent: Array<Record<string, unknown>> }).__sent,
    )
  ).find((m) => m.type === "SV_SAVE_LOGIN");
  expect(save).toMatchObject({ id: "c1" });
});

test("locked and not-connected states explain themselves instead of failing silently", async ({
  page,
}) => {
  await setup(page, FORM, { SV_FIND_FOR_URL: { matches: [], state: "locked" } });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(150);
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  expect(JSON.stringify(root)).toContain('"locked"'); // i18n key rendered as text by the stub
  await expect(page.locator("#p")).toHaveValue("");
});

test("after the extension is updated under an open page, the old menu says so", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await setup(page, FORM, {});
  // What Chrome does to the old script: no id, and sendMessage throws at once.
  await page.evaluate(() => {
    const rt = (window as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome
      .runtime;
    rt.id = undefined;
    rt.sendMessage = () => {
      throw new Error("Extension context invalidated.");
    };
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(150);
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  expect(JSON.stringify(root)).toContain('"notConnected"');
  expect(errors).toEqual([]);
});

// ── Pages that try to get a click the user didn't mean ────────────────────
const sentTypes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __sent: Array<Record<string, unknown>> }).__sent.map((m) => m.type),
  );
const HOST = "securevault-overlay";

const TRICKS: Record<string, () => void> = {
  "fades the menu": () => {
    document.querySelector<HTMLElement>("securevault-overlay")!.style.opacity = "0.01";
  },
  "fades it from a stylesheet": () => {
    const st = document.createElement("style");
    st.textContent = "securevault-overlay { opacity: 0 !important }";
    document.head.append(st);
  },
  "filters it": () => {
    document.querySelector<HTMLElement>("securevault-overlay")!.style.filter = "opacity(0)";
  },
  "clips it": () => {
    document.querySelector<HTMLElement>("securevault-overlay")!.style.clipPath =
      "inset(0 0 100% 0)";
  },
  "scales it": () => {
    document.querySelector<HTMLElement>("securevault-overlay")!.style.transform = "scale(.5)";
  },
  "covers it with a click-through popover": () => {
    const c = document.createElement("div");
    c.popover = "manual";
    c.style.cssText =
      "position:fixed;inset:0;width:100vw;height:100vh;margin:0;border:0;background:#fff;pointer-events:none";
    document.body.append(c);
    c.showPopover();
  },
  "covers part of it": () => {
    const c = document.createElement("div");
    c.popover = "manual";
    c.style.cssText =
      "position:fixed;inset:0;width:100vw;height:100vh;margin:0;border:0;padding:0;background:none;pointer-events:none";
    c.innerHTML = '<div style="position:absolute;inset:0;background:#fff;opacity:.98"></div>';
    document.body.append(c);
    c.showPopover();
  },
};

for (const [name, trick] of Object.entries(TRICKS)) {
  for (const when of ["before", "after"] as const) {
    test(`no fill when the page ${name} ${when} it opens`, async ({ page }) => {
      await setup(page, FORM, {
        SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
        SV_REVEAL: secret,
      });
      await page.focus("#p");
      await expect(page.locator(HOST)).toBeAttached();
      if (when === "before" && !name.includes("cover")) await page.evaluate(trick);
      await page.keyboard.press("Alt+ArrowDown");
      await page.waitForTimeout(SEEN);
      if (when === "after" || name.includes("cover")) {
        await page.evaluate(trick);
        // "before": long enough to be noticed; "after": right before the click.
        if (when === "before") await page.waitForTimeout(400);
      }
      await page.keyboard.press("Enter");
      await page.waitForTimeout(600);
      expect(await sentTypes(page)).not.toContain("SV_REVEAL");
      await expect(page.locator("#p")).toHaveValue("");
    });
  }
}

test("no fill from a click in the first half second, or right after the menu moved", async ({
  page,
}) => {
  await setup(page, FORM, {
    SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  expect(await sentTypes(page)).not.toContain("SV_REVEAL");

  await page.keyboard.press("Escape");
  await page.focus("#u");
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.evaluate((h) => {
    document.querySelector<HTMLElement>(h)!.style.translate = "0 120px";
  }, HOST);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  expect(await sentTypes(page)).not.toContain("SV_REVEAL");
});

test("show-password buttons don't capture what was typed", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><form onsubmit="event.preventDefault()"><input id="u" autocomplete="username">
     <input id="p" type="password"><button type="button" id="eye">Show password</button>
     <button type="button" id="forgot">Forgot password?</button><button id="go">Sign in</button></form>`,
    { SV_CAPTURE: { ok: true } },
  );
  await page.fill("#p", "typed");
  await page.click("#eye");
  await page.click("#forgot");
  expect(await sentTypes(page)).not.toContain("SV_CAPTURE");
  await page.click("#go");
  expect(await sentTypes(page)).toContain("SV_CAPTURE");
});

test("no fill when the menu was elsewhere until just before the click", async ({ page }) => {
  await setup(page, FORM, {
    SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(300);
  const move = (to: string) =>
    page.evaluate(
      ([h, v]) => (document.querySelector<HTMLElement>(h)!.style.translate = v),
      [HOST, to],
    );
  await move("0 200px");
  await page.waitForTimeout(1500);
  await move("none"); // back to where it was opened
  await page.waitForTimeout(40);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  expect(await sentTypes(page)).not.toContain("SV_REVEAL");

  // The same, but in place at the start of every frame and away again before painting.
  await page.keyboard.press("Escape");
  await page.focus("#u");
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.evaluate((h) => {
    const el = document.querySelector<HTMLElement>(h)!;
    const first = () => {
      el.style.translate = "none";
      requestAnimationFrame(first);
    };
    requestAnimationFrame(first);
    setTimeout(() => {
      const started = performance.now();
      const last = () => {
        if (performance.now() - started > 1500) return; // now it stays where it was opened
        el.style.translate = "0 200px";
        requestAnimationFrame(last);
      };
      requestAnimationFrame(last);
    }, 50);
  }, HOST);
  await page.waitForTimeout(1600);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  expect(await sentTypes(page)).not.toContain("SV_REVEAL");
});

/** Computed styles of an element in the closed shadow root. */
async function styleInOverlay(page: Page, selector: string) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  type Node = {
    nodeId: number;
    nodeName: string;
    children?: Node[];
    shadowRoots?: Node[];
  };
  const find = (n: Node): Node | null => {
    if (n.nodeName.toLowerCase() === HOST) return n;
    for (const c of n.children ?? []) {
      const f = find(c);
      if (f) return f;
    }
    return null;
  };
  const shadow = find(root as never)!.shadowRoots![0];
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: shadow.nodeId, selector });
  const { computedStyle } = await cdp.send("CSS.getComputedStyleForNode", { nodeId });
  return Object.fromEntries(computedStyle.map((c) => [c.name, c.value]));
}

test("the page can't restyle the menu's text", async ({ page }) => {
  const hostile = `<style>
    @font-face { font-family: "Segoe UI"; src: url(data:font/woff2;base64,AA) }
    ${HOST} { -webkit-text-fill-color: transparent !important; -webkit-text-security: disc !important;
      letter-spacing: 900px !important; text-indent: -900px !important; word-spacing: 900px !important;
      color: transparent !important; font-size: 1px !important; line-height: 0 !important }
  </style>`;
  const open = async (html: string) => {
    await setup(page, html, {
      SV_FIND_FOR_URL: {
        matches: [{ ...github, exactHost: false }],
        state: "ready",
        crossSite: null,
      },
    });
    await page.focus("#p");
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForTimeout(SEEN);
    await page.keyboard.press("Enter"); // shows the warning
    await page.waitForTimeout(100);
    const keys = ["color", "-webkit-text-fill-color", "-webkit-text-security", "letter-spacing",
      "text-indent", "word-spacing", "font-size", "line-height", "font-family"]; // prettier-ignore
    const out = [];
    for (const el of [".title", ".sub", ".warn"]) {
      const st = await styleInOverlay(page, el);
      out.push(keys.map((k) => `${k}: ${st[k]}`));
    }
    return out;
  };
  const clean = await open(FORM);
  expect(await open(FORM + hostile)).toEqual(clean);
  expect(clean.flat().join()).not.toContain("Segoe");
});

for (const zoom of ["0.2", "6"]) {
  test(`no fill from a menu zoomed to ${zoom}`, async ({ page }) => {
    await setup(page, FORM, {
      SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
      SV_REVEAL: secret,
    });
    await page.addStyleTag({ content: `${HOST} { zoom: ${zoom} !important }` });
    await page.focus("#p");
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForTimeout(SEEN);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(600);
    expect(await sentTypes(page)).not.toContain("SV_REVEAL");
  });
}

test("fills a login inside a modal dialog", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><dialog id="d">${FORM.replace("<!doctype html>", "")}</dialog>
     <script>document.getElementById("d").showModal()</script>`,
    {
      SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
      SV_REVEAL: secret,
    },
  );
  await page.focus("#p");
  await clickInOverlay(page, "btn");
  await page.waitForTimeout(SEEN);
  await clickInOverlay(page, "item");
  await expect(page.locator("#p")).toHaveValue("pw-1");
});

test("fills from a long list, and from a field at the bottom of the window", async ({ page }) => {
  const many = Array.from({ length: 30 }, (_, i) => ({
    ...github,
    id: `${i}`,
    title: `Login ${i}`,
  }));
  await setup(page, `${FORM}<style>form { position: fixed; bottom: 4px }</style>`, {
    SV_FIND_FOR_URL: { matches: many, state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await clickInOverlay(page, "item", 1);
  await expect(page.locator("#p")).toHaveValue("pw-1");
});

test("the menu fills only the kind of field it was opened for", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><form><input id="x" autocomplete="one-time-code" maxlength="6"></form>`,
    {
      SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
      SV_REVEAL: secret,
      SV_TOTP: { code: "123456" },
    },
  );
  await page.focus("#x");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.evaluate(() => {
    const x = document.getElementById("x") as HTMLInputElement;
    x.type = "password";
    x.removeAttribute("autocomplete");
    x.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
  await page.waitForTimeout(SEEN);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  expect(await sentTypes(page)).not.toContain("SV_REVEAL");
  await expect(page.locator("#x")).toHaveValue("");
});

test("a form the page submits by itself is not captured", async ({ page }) => {
  // From the page's own script: the test's evaluate() would count as a user action.
  const script = `<script>setTimeout(() => { p.value = "from-the-page"; f.requestSubmit();
    document.title = "submitted" }, 200)</script>`;
  await setup(page, FORM + script, { SV_CAPTURE: { ok: true } });
  await page.waitForTimeout(800); // no look at the page before: that counts as an action too
  await expect(page).toHaveTitle("submitted");
  expect(await sentTypes(page)).not.toContain("SV_CAPTURE");
});

test("a login without a page load is offered once the form is gone", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><main id="m"><input id="u" autocomplete="username"><input id="p" type="password">
     <button type="button" onclick="m.textContent='Welcome';history.pushState(0,'','/home')">Sign in</button></main>`,
    {
      SV_CAPTURE: { ok: true },
      SV_PENDING_CAPTURE: { id: "c1", status: "new", username: "octo", site: "github.com" },
      SV_SAVE_LOGIN: { ok: false },
    },
  );
  // The banner shown while loading (the stub always has one waiting) goes first.
  await page.waitForTimeout(300);
  await clickInOverlay(page, "act", 1); // "Not now"
  await page.fill("#u", "octo");
  await page.fill("#p", "typed");
  await page.click("button");
  await page.waitForTimeout(2000 + SEEN);
  await clickInOverlay(page, "primary");
  await page.waitForTimeout(600);
  // The app refused: say so instead of closing as if it had worked.
  expect(await sentTypes(page)).toContain("SV_SAVE_LOGIN");
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  expect(JSON.stringify(root)).toContain('"saveFailed"');
});

test("no fill when the menu is measured in one place and painted in another", async ({ page }) => {
  await setup(page, FORM, {
    SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  const { x, y, width, height } = (await page.locator("#p").boundingBox())!;
  await page.evaluate((h) => {
    const move = (to: string) => {
      const el = document.querySelector<HTMLElement>(h);
      if (el) el.style.translate = to;
    };
    const ch = new MessageChannel();
    ch.port1.onmessage = () => move("0 0"); // runs after painting
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;bottom:0;width:20px;height:20px";
    document.body.append(box);
    // Runs after the animation frames and before painting.
    const beforePaint = new ResizeObserver(() => move("400px 300px"));
    const frame = () => {
      move("0 0");
      requestAnimationFrame(frame);
      beforePaint.disconnect();
      beforePaint.observe(box);
      ch.port2.postMessage(0);
    };
    requestAnimationFrame(frame);
  }, HOST);
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(1500);
  // Where the menu would be: nothing is drawn here.
  await page.mouse.click(x + width - 100, y + height + 60);
  await page.waitForTimeout(1300);
  expect(await sentTypes(page)).not.toContain("SV_REVEAL");
});

test("fills on a page where something keeps scrolling", async ({ page }) => {
  const ticker = `<div id="t" style="height:20px;overflow:auto"><div style="height:9999px"></div></div>
    <script>setInterval(() => (t.scrollTop += 3), 30)</script>`;
  await setup(page, FORM + ticker, {
    SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.keyboard.press("Enter");
  await expect(page.locator("#p")).toHaveValue("pw-1");
});

test("no fill right after another window had the focus", async ({ page }) => {
  await setup(page, FORM, {
    SV_FIND_FOR_URL: { matches: [github], state: "ready", crossSite: null },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(300);
  // Playwright pretends every page has focus; the stubbed script shares the page's document.
  const focus = (on: boolean) => page.evaluate((v) => void (document.hasFocus = () => v), on);
  await focus(false);
  await page.waitForTimeout(SEEN);
  await focus(true);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  expect(await sentTypes(page)).not.toContain("SV_REVEAL");
});

// ── Real-world forms ──────────────────────────────────────────────────────
const sentOf = async (page: Page, type: string) =>
  (
    await page.evaluate(
      () => (window as unknown as { __sent: Array<Record<string, unknown>> }).__sent,
    )
  ).filter((m) => m.type === type);
const ready = { matches: [github], state: "ready", crossSite: null };
async function pickFirst(page: Page) {
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.keyboard.press("Enter");
}

test("a code split over six boxes is filled digit by digit", async ({ page }) => {
  const box = '<input maxlength="1" inputmode="numeric" style="width:40px;height:40px">';
  await setup(page, `<!doctype html><form>${box.repeat(6)}<button>Verify</button></form>`, {
    SV_FIND_FOR_URL: ready,
    SV_TOTP: { code: "492039" },
  });
  await page.locator("input").first().focus();
  await pickFirst(page);
  await expect(page.locator("input").last()).toHaveValue("9");
  const values = await page
    .locator("input")
    .evaluateAll((l) => l.map((i) => (i as HTMLInputElement).value).join(""));
  expect(values).toBe("492039");
});

test("fills and captures a login inside shadow roots", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><x-login></x-login><script>
      const r = document.querySelector("x-login").attachShadow({ mode: "open" });
      r.innerHTML = '<input id="u" name="username"><input id="p" type="password"><button type="button">Log in</button>';
    </script>`,
    { SV_FIND_FOR_URL: ready, SV_REVEAL: secret, SV_CAPTURE: { ok: true } },
  );
  await page.focus("#u");
  await page.focus("#p"); // a move the document itself doesn't hear about
  await pickFirst(page);
  await expect(page.locator("#p")).toHaveValue("pw-1");
  await expect(page.locator("#u")).toHaveValue("octo");
  await page.click("x-login button");
  expect(await sentOf(page, "SV_CAPTURE")).toMatchObject([secret]);
});

test("the first step of a login sends only the user name", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><form onsubmit="event.preventDefault()"><input id="u" type="email" name="login"><button>Next</button></form>`,
    { SV_FIND_FOR_URL: ready, SV_REVEAL: secret },
  );
  await page.focus("#u");
  await pickFirst(page);
  await expect(page.locator("#u")).toHaveValue("octo");
  await page.click("button");
  expect(await sentOf(page, "SV_USERNAME")).toMatchObject([{ username: "octo" }]);
  expect(await sentOf(page, "SV_CAPTURE")).toEqual([]);
});

test("a sign-up form gets one strong password in both fields", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><form onsubmit="event.preventDefault()"><input id="u" type="email">
     <input id="p" type="password" autocomplete="new-password"><input id="q" type="password" autocomplete="new-password">
     <button>Sign up</button></form>`,
    {
      SV_FIND_FOR_URL: { ...ready, matches: [] },
      SV_CAPTURE: { ok: true },
      SV_KEEP_GENERATED: { ok: true },
    },
  );
  await page.fill("#u", "new@example.com");
  await page.focus("#p");
  await pickFirst(page);
  await expect(page.locator("#p")).toHaveValue(/^[\w]{6}-[\w]{6}-[\w]{6}$/);
  const password = await page.inputValue("#p");
  await expect(page.locator("#q")).toHaveValue(password);
  expect(await sentOf(page, "SV_KEEP_GENERATED")).toMatchObject([{ password }]);
  expect(await sentOf(page, "SV_CAPTURE")).toEqual([]); // nothing to save before the user submits
  await page.click("button");
  expect((await sentOf(page, "SV_CAPTURE")).at(-1)).toMatchObject({
    username: "new@example.com",
    password,
  });
});

test("'never for this site' is sent only for the login asked about", async ({ page }) => {
  await setup(page, FORM, {
    SV_PENDING_CAPTURE: { id: "c1", status: "new", username: "octo", site: "github.com" },
    SV_NEVER_SAVE: { ok: true },
  });
  await page.waitForTimeout(SEEN);
  await clickInOverlay(page, "act");
  await page.waitForTimeout(600);
  expect(await sentOf(page, "SV_NEVER_SAVE")).toMatchObject([{ id: "c1" }]);
});

test("the menu works with the arrow keys, and Esc goes back to the field", async ({ page }) => {
  await setup(page, FORM, {
    SV_FIND_FOR_URL: { ...ready, matches: [github, { ...github, id: "2", username: "second" }] },
    SV_REVEAL: secret,
  });
  await page.focus("#p");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.keyboard.press("Escape");
  await expect(page.locator("#p")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(SEEN);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator("#p")).toHaveValue("pw-1");
  expect(await sentOf(page, "SV_REVEAL")).toMatchObject([{ entry: "2" }]);
});

test("a card's security code is left alone", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><form><input name="cardnumber"><input id="c" type="password" name="cvc"><button>Pay</button></form>`,
    { SV_FIND_FOR_URL: ready, SV_REVEAL: secret },
  );
  await page.focus("#c");
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForTimeout(300);
  expect(await sentOf(page, "SV_FIND_FOR_URL")).toEqual([]);
});

test("no strong password is filled unless the app has kept it", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><form><input id="p" type="password" autocomplete="new-password"></form>`,
    { SV_FIND_FOR_URL: { ...ready, matches: [] }, SV_KEEP_GENERATED: { ok: false } },
  );
  await page.focus("#p");
  await pickFirst(page);
  await page.waitForTimeout(600);
  expect(await sentOf(page, "SV_KEEP_GENERATED")).toHaveLength(1);
  await expect(page.locator("#p")).toHaveValue("");
});

test("a password the page put in by itself is not captured", async ({ page }) => {
  await setup(page, FORM.replace('id="u"', 'id="u" type="hidden"'), { SV_CAPTURE: { ok: true } });
  await page.evaluate(() => {
    (document.getElementById("p") as HTMLInputElement).value = "from-the-page";
  });
  await page.click("#go");
  expect(await sentOf(page, "SV_CAPTURE")).toEqual([]);
});

test("a password shown by the page's own button is captured as a password", async ({ page }) => {
  await setup(
    page,
    `<!doctype html><form onsubmit="event.preventDefault()">
     <input id="p" type="password" name="user[password]" aria-label="Password">
     <button type="button" id="eye" aria-pressed="false">Show</button><button id="go">Log in</button></form>
     <script>eye.onclick = () => { const n = p.cloneNode(); n.value = p.value; n.type = "text";
       n.setAttribute("aria-label", "Hide password"); p.replaceWith(n); }</script>`,
    { SV_CAPTURE: { ok: true } },
  );
  await page.locator("#p").pressSequentially("TYPED");
  await page.click("#eye");
  await page.click("#go");
  expect((await sentOf(page, "SV_CAPTURE")).at(-1)).toMatchObject({
    username: "",
    password: "TYPED",
  });
  expect(await sentOf(page, "SV_USERNAME")).toEqual([]);
});

for (const inPage of [true, false])
  test(`field button ${inPage ? "on" : "off"}: the keyboard opens the menu`, async ({ page }) => {
    await page.addInitScript((inPage) => {
      const set = () =>
        Object.assign((window as unknown as { chrome: object }).chrome, {
          storage: {
            local: { get: async () => ({ inPage }) },
            onChanged: { addListener: () => {} },
          },
        });
      // The stub is installed by the next init script.
      let value: object;
      Object.defineProperty(window, "chrome", {
        configurable: true,
        get: () => value,
        set: (v: object) => {
          value = v;
          set();
        },
      });
    }, inPage);
    await setup(page, FORM, { SV_FIND_FOR_URL: { ...ready, matches: [] } });
    await page.focus("#p");
    await page.waitForTimeout(200);
    const cdp = await page.context().newCDPSession(page);
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    // The overlay's button, as [attribute, value, …] lists in the closed shadow root.
    expect(/"class","btn"[^\]]*display: flex/.test(JSON.stringify(root))).toBe(inPage);
    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(() => sentOf(page, "SV_FIND_FOR_URL")).toHaveLength(1);
  });
