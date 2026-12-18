import { describe, it, expect } from "vitest";
import {
  handleKeepGenerated,
  handleLoginStatus,
  handleNeverSave,
  handleSaveLogin,
  loginStatus,
} from "./login-capture.service";
import { createDefaultVaultData } from "../core/vault/vault-types";
import { useVaultStore } from "../store/vault.store";
import type { VaultEntry } from "../core/vault/schema";

const login = (url: string, username: string, password: string): VaultEntry => ({
  id: `${url}|${username}`,
  type: "login",
  title: url,
  url,
  username,
  password,
  category: "websites",
  tags: [],
  favorite: false,
  customFields: [],
});

describe("loginStatus", () => {
  const vault = [
    login("https://github.com", "octo", "old-pw"),
    login("https://gist.github.com", "octo", "gist-pw"),
  ];

  it("new account on a known site, new site, changed and same password", () => {
    expect(loginStatus(vault, "https://github.com/session", "other", "x").status).toBe("new");
    expect(loginStatus(vault, "https://gitlab.com/login", "octo", "old-pw").status).toBe("new");
    expect(loginStatus(vault, "https://github.com/session", "octo", "new-pw").status).toBe(
      "changed",
    );
    expect(loginStatus(vault, "https://www.github.com/session", "octo", "old-pw").status).toBe(
      "same",
    );
  });

  it("matches the exact host only (subdomains and look-alikes are separate)", () => {
    expect(loginStatus(vault, "https://gist.github.com/", "octo", "gist-pw").status).toBe("same");
    expect(loginStatus(vault, "https://github.com.evil.example/", "octo", "old-pw").status).toBe(
      "new",
    );
  });
});

describe("a page that names no account", () => {
  const url = "https://a.example";
  it("is about the only login of the site", () => {
    const one = [login(url, "octo", "old")];
    expect(loginStatus(one, url, "", "new")).toEqual({ status: "changed", username: "octo" });
    expect(loginStatus(one, url, "", "old")).toEqual({ status: "same", username: "octo" });
  });
  it("doesn't guess between two", () => {
    const two = [login(url, "a", "1"), login(url, "b", "2")];
    expect(loginStatus(two, url, "", "new")).toEqual({ status: "new", username: "" });
    expect(loginStatus(two, url, "", "2").status).toBe("same");
  });
});

describe("several logins with the same user name on one host", () => {
  const url = "https://host.example";
  const open = () =>
    useVaultStore.setState({
      vault: {
        ...createDefaultVaultData(),
        schemaVersion: 2,
        entries: [login(`${url}/app1`, "admin", "pw1"), login(`${url}/app2`, "admin", "pw2")],
        bridge: { appPublicKey: "x", appPrivateJwk: {}, paired: [] },
      },
    });
  const passwords = () => useVaultStore.getState().vault!.entries.map((e) => e.password);

  it("never replaces the wrong one", () => {
    open();
    const entries = useVaultStore.getState().vault!.entries;
    expect(loginStatus(entries, url, "admin", "pw2").status).toBe("same");
    expect(loginStatus(entries, url, "admin", "pw3").status).toBe("new");
    handleSaveLogin({ url, username: "admin", password: "pw2" });
    expect(passwords()).toEqual(["pw1", "pw2"]);
    handleSaveLogin({ url, username: "admin", password: "pw3" });
    expect(passwords().sort()).toEqual(["pw1", "pw2", "pw3"]);
  });

  it("keeps a generated password until it is saved in a login", () => {
    open();
    const kept = () => useVaultStore.getState().vault!.bridge!.generated!.map((g) => g.password);
    for (let i = 0; i < 25; i++) handleKeepGenerated({ url, password: `gen-${i}` });
    expect(kept()).toHaveLength(20);
    expect(kept()[0]).toBe("gen-24");
    handleSaveLogin({ url, username: "new", password: "gen-24" });
    expect(kept()[0]).toBe("gen-23");
    expect(passwords()).toContain("gen-24");
  });
});

describe("handleNeverSave", () => {
  it("stops offers for new logins of that host only, and keeps offering changes", () => {
    useVaultStore.setState({
      vault: {
        ...createDefaultVaultData(),
        schemaVersion: 2,
        entries: [login("https://a.example", "u", "old")],
        bridge: { appPublicKey: "x", appPrivateJwk: {}, paired: [] },
      },
    });
    const ask = (url: string, username: string) =>
      handleLoginStatus({ url, username, password: "p" });
    expect(handleNeverSave({ url: "https://www.a.example" })).toEqual({ ok: true });
    expect(handleNeverSave({ url: "https://a.example" })).toEqual({ ok: true });
    expect(useVaultStore.getState().vault!.bridge!.neverSave).toEqual(["a.example"]);
    expect(useVaultStore.getState().isDirty).toBe(true);
    expect(ask("https://a.example", "someone")).toMatchObject({ status: "same" });
    expect(ask("https://a.example", "u")).toMatchObject({ status: "changed" });
    expect(ask("https://b.a.example", "someone")).toMatchObject({ status: "new" });
  });
});

describe("handleSaveLogin", () => {
  const save = (saved: string, page: string) => {
    useVaultStore.setState({
      vault: { ...createDefaultVaultData(), schemaVersion: 2, entries: [login(saved, "u", "old")] },
    });
    handleSaveLogin({ url: page, username: "u", password: "new" });
    return useVaultStore.getState().vault!.entries.map((e) => [e.url, e.password]);
  };

  it("a password typed on https is no longer offered on http", () => {
    expect(save("http://a.example/login", "https://a.example")).toEqual([
      ["https://a.example/login", "new"],
    ]);
    expect(save("http://a.example:80", "https://a.example")).toEqual([
      ["https://a.example", "new"],
    ]);
    expect(save("http://a.example", "http://a.example")).toEqual([["http://a.example", "new"]]);
    expect(save("a.example", "https://a.example")).toEqual([["a.example", "new"]]);
  });
});
