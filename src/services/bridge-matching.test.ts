import { describe, it, expect } from "vitest";
import { credentialsForUrl, entryForPage } from "./bridge.service";
import { loginStatus } from "./login-capture.service";
import type { VaultEntry } from "../core/vault/schema";

const login = (url: string): VaultEntry => ({
  id: url,
  type: "login",
  title: url,
  url,
  username: "u",
  password: "p",
  category: "websites",
  tags: [],
  favorite: false,
  customFields: [],
});
const offered = (saved: string, page: string) =>
  credentialsForUrl([login(saved)], page).map((c) => c.exactHost);

describe("which saved logins a page is offered", () => {
  it.each([
    ["https://alice.github.io", "https://mallory.github.io/"],
    ["https://one.pages.dev", "https://two.pages.dev/"],
    ["https://shop.com.tr", "https://other.com.tr/"],
    ["http://192.168.1.10", "http://10.0.1.10/"],
    ["https://login.example.com", "http://example.com/"],
  ])("%s is not offered on %s", (saved, page) => {
    expect(offered(saved, page)).toEqual([]);
  });

  it("an https login is not offered or compared on an http page", () => {
    expect(offered("https://bank.example", "http://bank.example/")).toEqual([]);
    expect(
      loginStatus([login("https://bank.example")], "http://bank.example/", "u", "p").status,
    ).toBe("new");
  });

  it("another port on the same host needs confirmation", () => {
    expect(offered("https://nas.example:5001", "https://nas.example:8443/")).toEqual([false]);
  });

  it("a subdomain of the same site needs confirmation, and comes last", () => {
    expect(offered("https://gist.github.com", "https://github.com/")).toEqual([false]);
    const entries = [login("https://login.example.com"), login("https://example.com")];
    const list = credentialsForUrl(entries, "https://example.com/");
    expect(list.map((l) => l.site)).toEqual(["example.com", "login.example.com"]);
    const ask = (confirmed: boolean) =>
      entryForPage(entries, { url: "https://example.com", entry: entries[0].id, confirmed });
    expect(ask(false)).toBeNull();
    expect(ask(true)).toBe(entries[0]);
    // Saving compares with the exact host only.
    expect(loginStatus([entries[0]], "https://example.com/", "u", "p").status).toBe("new");
  });

  it("the same host is offered without confirmation", () => {
    expect(offered("https://bank.example/login", "https://bank.example/")).toEqual([true]);
    expect(offered("bank.example", "https://bank.example/")).toEqual([true]);
    expect(offered("https://www.bank.example", "https://bank.example/")).toEqual([true]);
    expect(offered("http://bank.example", "https://bank.example/")).toEqual([true]);
  });
});
