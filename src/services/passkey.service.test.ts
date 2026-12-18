import { describe, it, expect } from "vitest";
import { rpIdFitsPage } from "./passkey.service";

describe("rpIdFitsPage", () => {
  it.each([
    ["example.com", "https://example.com", true],
    ["example.com", "https://login.example.com", true],
    ["example.com", "https://www.example.com", true],
    ["nas.lan", "https://nas.lan", true],
    ["localhost", "http://localhost:3000", true],
    ["login.example.com", "https://example.com", false],
    ["other.com", "https://example.com", false],
    ["com", "https://example.com", false],
    ["co.uk", "https://example.co.uk", false],
    ["github.io", "https://alice.github.io", false],
    ["lan", "https://nas.lan", false],
    ["corp.internal", "https://login.corp.internal", false],
    ["1.1", "https://192.168.1.1", false],
    ["example.com", "http://example.com", false],
  ])("%s on %s: %s", (rpId, origin, ok) => expect(rpIdFitsPage(rpId, origin)).toBe(ok));
});
