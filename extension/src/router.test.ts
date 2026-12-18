import { describe, it, expect } from "vitest";
import { classifySender, foreignFrame, isAllowed, pageOrigin } from "./router";

const runtime = { id: "ext", baseUrl: "chrome-extension://ext/" };
const page = { id: "ext", url: "https://a.example/", frameId: 0, tab: { id: 1 } };
const popup = { id: "ext", url: "chrome-extension://ext/popup/popup.html" };

const ADMIN = ["SV_DESKTOP_STATUS", "SV_DESKTOP_PAIR", "SV_DESKTOP_CONFIRM", "SV_DESKTOP_CANCEL", "SV_DESKTOP_FORGET",
  "SV_DESKTOP_LOCK", "SV_FIND_FOR_TAB", "SV_COPY", "SV_FILL_TAB"]; // prettier-ignore
const CONTENT = ["SV_FIND_FOR_URL", "SV_REVEAL", "SV_TOTP", "SV_CAPTURE", "SV_PENDING_CAPTURE",
  "SV_SAVE_LOGIN", "SV_DISMISS_CAPTURE", "SV_PASSKEY"]; // prettier-ignore

/** The page and the popup can both ask "save this login?". */
const SAVING = ["SV_PENDING_CAPTURE", "SV_SAVE_LOGIN", "SV_NEVER_SAVE", "SV_DISMISS_CAPTURE"];

describe("router", () => {
  it("classifies senders from what the browser reports", () => {
    expect(classifySender(popup, runtime)).toBe("extension-page");
    expect(classifySender(page, runtime)).toBe("content");
    expect(classifySender({ ...page, id: "other" }, runtime)).toBe("none");
    expect(classifySender({ ...popup, url: "chrome-extension://ext.evil/" }, runtime)).toBe("none");
    expect(classifySender({ ...page, url: "file:///x" }, runtime)).toBe("none");
    expect(classifySender({ ...page, tab: undefined }, runtime)).toBe("none");
    expect(classifySender({ id: "ext" }, runtime)).toBe("none");
    expect(classifySender(undefined, runtime)).toBe("none");
  });

  it("lets each sender use only its own messages", () => {
    for (const m of ADMIN) {
      expect(isAllowed("extension-page", m)).toBe(true);
      expect(isAllowed("content", m)).toBe(false);
    }
    for (const m of CONTENT) {
      expect(isAllowed("content", m)).toBe(true);
      expect(isAllowed("extension-page", m)).toBe(SAVING.includes(m));
    }
    for (const m of [...ADMIN, ...CONTENT]) expect(isAllowed("none", m)).toBe(false);
    for (const m of ["SV_GET_ALL", "SV_UNKNOWN", undefined, 1, "constructor"]) {
      expect(isAllowed("extension-page", m)).toBe(false);
      expect(isAllowed("content", m)).toBe(false);
    }
  });
});

describe("pageOrigin", () => {
  const at = (url: string, origin?: string) => ({ url, origin });
  it("is the address's origin when the document owns it", () => {
    const A = "https://a.example";
    expect(pageOrigin(at(`${A}/x?y`, A), A)).toBe(A);
    expect(pageOrigin(at(`${A}/x`), A)).toBe(A);
    expect(pageOrigin(at(`${A}/x`, "null"), "null")).toBeNull();
    expect(pageOrigin(at(`${A}/x`, "null"), A)).toBeNull();
    expect(pageOrigin(at(`${A}/x`), "null")).toBeNull();
    expect(pageOrigin(at(`${A}/x`), undefined)).toBeNull();
    expect(pageOrigin(at("about:blank"), "null")).toBeNull();
  });
});

describe("foreignFrame", () => {
  const A = "https://a.example";
  const frame = (url: string | undefined, top: string | undefined = `${A}/`) => ({
    id: "ext",
    frameId: 3,
    url,
    tab: { id: 1, url: top },
  });

  it("trusts the top frame and frames entirely of the page's own origin", () => {
    expect(foreignFrame({ ...frame(`${A}/`), frameId: 0 }, null)).toBeNull();
    expect(foreignFrame(frame(`${A}/f`), [A])).toBeNull();
    expect(foreignFrame(frame(`${A}/f`), [A, A])).toBeNull();
  });

  it("reports another origin anywhere in the chain", () => {
    expect(foreignFrame(frame("https://b.example/"), [A])).toEqual({
      frameHost: "b.example",
      topHost: "a.example",
    });
    expect(foreignFrame(frame(`${A}/f`), ["https://ads.example", A])).not.toBeNull();
    expect(foreignFrame(frame(`${A}:444/f`), [A])).not.toBeNull();
  });

  it("treats everything it can't check as foreign", () => {
    for (const anc of [null, undefined, [], "x", [null]])
      expect(foreignFrame(frame(`${A}/f`), anc)).not.toBeNull();
    expect(foreignFrame(frame(undefined), [A])).not.toBeNull();
    expect(foreignFrame({ ...frame(`${A}/f`), tab: { id: 1 } }, [A])).not.toBeNull();
    expect(foreignFrame(frame("about:blank", "about:blank"), ["null"])).not.toBeNull();
  });
});
