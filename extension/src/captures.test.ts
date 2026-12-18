import { describe, it, expect, vi, afterEach } from "vitest";
import { CAPTURE_TTL_MS, Captures } from "./captures";

afterEach(() => vi.useRealTimers());

describe("Captures", () => {
  it("wipes by timer, without anyone asking", () => {
    vi.useFakeTimers();
    const c = new Captures();
    c.remember(1, { url: "https://a.example/", topFrame: true }, "u", "p");
    vi.advanceTimersByTime(CAPTURE_TTL_MS - 1);
    expect(c.size).toBe(1);
    vi.advanceTimersByTime(1);
    expect(c.size).toBe(0);
  });

  it("adds the name from the step before, on the same site only", () => {
    vi.useFakeTimers();
    const gone = vi.fn();
    const c = new Captures(gone);
    const a = { url: "https://a.example", topFrame: true };
    c.rememberName(1, a.url, "octo");
    c.remember(1, { ...a, url: "https://b.example" }, "", "p");
    expect(c.get(1)?.username).toBe("");
    c.remember(1, a, "", "p");
    expect(c.get(1)?.username).toBe("octo");
    c.remember(1, a, "typed", "p");
    expect(c.get(1)?.username).toBe("typed");
    vi.advanceTimersByTime(CAPTURE_TTL_MS);
    expect(gone).toHaveBeenLastCalledWith(1);
    c.remember(1, a, "", "p");
    expect(c.get(1)?.username).toBe("");
  });

  it("a newer login in the tab gets its own full time", () => {
    vi.useFakeTimers();
    const c = new Captures();
    c.remember(1, { url: "https://a.example/", topFrame: true }, "u", "old");
    vi.advanceTimersByTime(CAPTURE_TTL_MS - 1);
    c.remember(1, { url: "https://a.example/", topFrame: true }, "u", "new");
    vi.advanceTimersByTime(CAPTURE_TTL_MS - 1);
    expect(c.get(1)?.password).toBe("new");
  });

  it("a frame doesn't replace the page's login, but frames replace each other", () => {
    const c = new Captures();
    const from = (url: string, topFrame: boolean) => ({ url, topFrame });
    c.remember(1, from("https://ads.example", false), "ad", "x");
    c.remember(1, from("https://login.example", false), "me", "x");
    expect(c.get(1)?.username).toBe("me");
    c.remember(1, from("https://a.example", true), "top", "x");
    c.remember(1, from("https://ads.example", false), "ad", "x");
    expect(c.get(1)?.username).toBe("top");
    c.clear();
  });

  it("keeps tabs apart, forgets on request, ignores junk", () => {
    const c = new Captures();
    c.remember(1, { url: "https://a.example/", topFrame: true }, "u", "p1");
    c.remember(2, { url: "https://b.example/", topFrame: true }, 7, "p2");
    c.remember(3, { url: "file:///x", topFrame: true }, "u", "p");
    c.remember(4, { url: "https://a.example/", topFrame: true }, "u", "");
    c.remember(5, { url: "https://a.example/", topFrame: true }, "u", { p: 1 });
    expect(c.size).toBe(2);
    expect(c.get(2)).toMatchObject({ url: "https://b.example/", username: "", password: "p2" });
    c.forget(1);
    expect(c.get(1)).toBeNull();
    c.clear();
    expect(c.size).toBe(0);
  });
});
