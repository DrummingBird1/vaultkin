import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { answerTarget, parseAnswer, parseRequest } from "./protocol";

const id = "0123456789abcdef";

describe("parseRequest", () => {
  it("keeps known fields only", () => {
    expect(parseRequest({ id, op: "list-for-site", url: "https://a.example", extra: 1 })).toEqual({
      id,
      op: "list-for-site",
      url: "https://a.example",
    });
  });

  it.each([
    [{ op: "status" }],
    [{ id: "short", op: "status" }],
    [{ id, op: "constructor" }],
    [{ id, op: "credentials-for-url", url: "https://a.example" }],
    [{ id, op: "list-for-site" }],
    [{ id, op: "list-for-site", url: "x".repeat(2049) }],
    [{ id, op: "reveal-for-fill", url: "https://a.example", entry: "1" }],
    [{ id, op: "reveal-for-fill", url: "https://a.example", entry: "1", confirmed: "yes" }],
    [{ id, op: "copy-secret", url: "u", entry: "1", confirmed: true, field: "notes" }],
    [{ id, op: "save-login", url: "https://a.example", username: "u", password: "" }],
    [null],
    ["status"],
  ])("refuses %j", (raw) => expect(parseRequest(raw)).toBeNull());

  it("never throws", () => {
    fc.assert(fc.property(fc.anything(), (x) => void parseRequest(x)));
  });
});

describe("parseAnswer", () => {
  it("drops fields a list must not have", () => {
    const login = {
      id: "1",
      title: "t",
      username: "u",
      site: "s",
      hasTotp: false,
      exactHost: true,
    };
    expect(
      parseAnswer("list-for-site", { ok: true, logins: [{ ...login, password: "p" }], x: 1 }),
    ).toEqual({ ok: true, logins: [login] });
  });

  it("refuses an answer shaped for another operation", () => {
    expect(() => parseAnswer("totp", { ok: true, username: "u", password: "p" })).toThrow();
    expect(() => parseAnswer("status", {})).toThrow();
    expect(() => parseAnswer("status", { ok: true, paired: "true" })).toThrow();
  });

  it("finds the request an answer belongs to", () => {
    expect(answerTarget({ id, op: "totp", ok: true })).toEqual({ id, op: "totp" });
    expect(answerTarget({ op: "totp" })).toBeNull();
    expect(answerTarget(null)).toBeNull();
  });
});
