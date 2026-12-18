import { describe, it, expect } from "vitest";
import { credentialsForUrl } from "./bridge.service";
import type { VaultEntry } from "../core/vault/schema";

let n = 0;
const login = (url: string | undefined, over: Partial<VaultEntry> = {}): VaultEntry => ({
  id: `e${++n}`,
  type: "login",
  title: url ?? "none",
  url,
  username: "u",
  password: "p",
  category: "websites",
  tags: [],
  favorite: false,
  customFields: [],
  ...over,
});

describe("credentialsForUrl", () => {
  const vault = [
    login("https://github.com"),
    login("https://gist.github.com"),
    login("github.com"), // stored without scheme
    login("https://github.com.evil.example"),
    login("https://notgithub.com"),
    login(undefined),
    login("https://github.com", { type: "note" }),
    login("https://bbc.co.uk"),
    login("https://news.bbc.co.uk"),
    login("https://other.co.uk"),
  ];

  it("returns this host's logins, then its subdomains as weak matches, never look-alikes", () => {
    const r = credentialsForUrl(vault, "https://github.com/login");
    expect(r.map((c) => [c.title, c.exactHost])).toEqual([
      ["https://github.com", true],
      ["github.com", true],
      ["https://gist.github.com", false],
    ]);
    expect(
      credentialsForUrl(vault, "https://www.bbc.co.uk/").map((c) => [c.title, c.exactHost]),
    ).toEqual([
      ["https://bbc.co.uk", true],
      ["https://news.bbc.co.uk", false],
    ]);
  });

  it("lists contain no secrets", () => {
    const [c] = credentialsForUrl(
      [login("https://a.example", { notes: "secret", cardCVV: "123", totpSecret: "JBSW" })],
      "https://a.example",
    );
    expect(c).toEqual({
      id: expect.any(String),
      title: "https://a.example",
      username: "u",
      site: "a.example",
      hasTotp: true,
      exactHost: true,
    });
  });

  it("refuses non-web pages", () => {
    for (const u of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "not a url"])
      expect(credentialsForUrl(vault, u)).toEqual([]);
  });
});
