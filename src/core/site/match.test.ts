import { describe, it, expect } from "vitest";
import { matchSite, registrableSite, sameOrigin, type SiteMatch } from "./match";

const table: Array<[saved: string, page: string, expected: SiteMatch]> = [
  ["https://a.example", "https://a.example/login?x=1", "same-origin"],
  ["https://a.example/deep/path", "https://a.example", "same-origin"],
  ["https://A.Example", "https://a.example", "same-origin"],
  ["https://a.example.", "https://a.example", "same-origin"],
  ["https://a.example", "https://a.example./", "same-origin"],
  ["a.example", "https://a.example", "same-origin"],
  ["https://a.example:443", "https://a.example", "same-origin"],
  ["https://www.a.example", "https://a.example", "same-host"],
  ["https://a.example", "https://www.a.example", "same-host"],
  ["http://a.example", "https://a.example", "same-host"],
  ["https://bücher.example", "https://xn--bcher-kva.example", "same-origin"],
  // Cyrillic look-alike
  ["https://аpple.example", "https://apple.example", "none"],
  // never down to http
  ["https://a.example", "http://a.example", "none"],
  ["a.example", "http://a.example", "none"],
  ["http://a.example", "http://a.example", "same-origin"],
  // ports
  ["https://a.example:8443", "https://a.example", "other-port"],
  ["https://a.example", "https://a.example:8443", "other-port"],
  ["https://a.example:8443", "https://a.example:8443", "same-origin"],
  // other hosts, whatever they share
  ["https://login.a.example", "https://a.example", "none"],
  ["https://a.example", "https://login.a.example", "none"],
  ["https://a.example", "https://nota.example", "none"],
  ["https://a.example", "https://a.example.evil.test", "none"],
  ["https://alice.github.io", "https://bob.github.io", "none"],
  ["https://one.pages.dev", "https://two.pages.dev", "none"],
  ["https://one.vercel.app", "https://two.vercel.app", "none"],
  ["https://b1.s3.amazonaws.com", "https://b2.s3.amazonaws.com", "none"],
  ["https://shop.com.tr", "https://bank.com.tr", "none"],
  ["https://www.com.tr", "https://com.tr", "none"],
  ["https://www.com", "https://com", "none"],
  ["https://www.github.io", "https://github.io", "none"],
  // other hosts of one registrable domain
  ["https://login.example.com", "https://example.com", "same-site"],
  ["https://example.com", "https://login.example.com", "same-site"],
  ["https://a.example.com", "https://b.example.com", "same-site"],
  ["https://www.example.com", "https://login.example.com", "same-site"],
  ["login.example.com", "https://example.com", "same-site"],
  ["http://login.example.com", "https://example.com", "same-site"],
  ["https://mail.example.co.uk", "https://example.co.uk", "same-site"],
  ["https://a.alice.github.io", "https://alice.github.io", "same-site"],
  ["https://example.com", "https://example.com.evil.com", "none"],
  ["https://example.com", "https://notexample.com", "none"],
  ["https://example.co.uk", "https://other.co.uk", "none"],
  ["https://example.com", "https://example.net", "none"],
  ["https://login.example.com", "http://example.com", "none"],
  ["https://login.example.com:8443", "https://example.com", "none"],
  ["https://github.io", "https://alice.github.io", "none"],
  ["https://s3.amazonaws.com", "https://b1.s3.amazonaws.com", "none"],
  // a suffix that is not on the list
  ["https://login.corp.internal", "https://corp.internal", "none"],
  ["https://nas.lan", "https://router.lan", "none"],
  // addresses
  ["http://192.168.1.1", "http://192.168.1.1", "same-origin"],
  ["192.168.1.1", "http://192.168.1.1", "same-host"],
  ["http://192.168.1.1", "http://192.168.1.2", "none"],
  ["http://10.0.1.1", "http://192.168.1.1", "none"],
  ["http://192.168.1.1", "http://192.168.1.1:8080", "other-port"],
  ["http://[::1]", "http://[::1]", "same-origin"],
  ["http://[::1]", "http://[::2]", "none"],
  ["localhost", "http://localhost", "same-host"],
  ["http://localhost:3000", "http://localhost:5173", "other-port"],
  ["https://localhost", "http://localhost", "none"],
  // tricks
  ["https://a.example@evil.test", "https://a.example", "none"],
  ["https://a.example", "https://a.example@evil.test", "none"],
  ["https://a.example", "https://evil.test/https://a.example", "none"],
  ["https://a.example", "https://evil.test#a.example", "none"],
  ["javascript:alert(1)", "https://a.example", "none"],
  ["ftp://a.example", "https://a.example", "none"],
  ["", "https://a.example", "none"],
  ["not a url", "https://a.example", "none"],
  ["https://a.example", "a.example", "none"],
  ["https://a.example", "file:///a.example", "none"],
  ["https://a.example", "chrome://settings", "none"],
  ["https://a.example", "about:blank", "none"],
];

describe("matchSite", () => {
  it.each(table)("%s on %s → %s", (saved, page, expected) => {
    expect(matchSite(saved, page)).toBe(expected);
  });

  it("is never wider for a page than same host", () => {
    const hosts = ["a.example", "b.example", "x.a.example", "github.io", "10.0.0.1", "localhost"];
    for (const s of hosts)
      for (const p of hosts)
        expect(matchSite(`https://${s}`, `https://${p}`)).toBe(s === p ? "same-origin" : "none");
  });
});

describe("registrableSite", () => {
  it.each([
    ["login.example.com", "example.com"],
    ["example.co.il", "example.co.il"],
    ["a.b.pages.dev", "b.pages.dev"],
    ["com", null],
    ["co.uk", null],
    ["github.io", null],
    ["nas.lan", null],
    ["localhost", null],
    ["192.168.1.1", null],
    ["[::1]", null],
  ])("%s → %s", (host, site) => expect(registrableSite(host)).toBe(site));
});

describe("sameOrigin", () => {
  it.each([
    ["https://a.example/x", "https://a.example", true],
    ["https://a.example", "https://a.example:444", false],
    ["https://a.example", "http://a.example", false],
    ["about:blank", "about:blank", false],
    [undefined, undefined, false],
    ["junk", "junk", false],
  ])("%s / %s → %s", (a, b, expected) => expect(sameOrigin(a, b)).toBe(expected));
});
