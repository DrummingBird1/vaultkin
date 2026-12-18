/**
 * @file src/core/bridge/protocol.ts
 * Messages of the extension ⇄ app bridge, protocol 2 (ADR 0007). Shared by the
 * app and the extension; both sides parse what they receive with it.
 *
 * Every request carries a random id and every answer repeats the id and the
 * operation, so an answer can only ever reach the request it belongs to.
 * Parsers copy known fields one by one: nothing else gets through.
 */
export const PROTOCOL_VERSION = 2;
/** Upper bound for one answer (native messaging allows 1 MB per message). */
export const MAX_LOGINS = 100;
export const PAIRING_TTL_MS = 60_000;
/**
 * Pairing attempts the app allows per minute, over all connections. Each one
 * is a guess at a 6-digit code, so the number has to stay small.
 */
export const MAX_PAIRING_ATTEMPTS = 5;

const MAX_URL = 2048;
const MAX_TEXT = 1024;
const MAX_LONG = 16_384;

export type SecretField = "username" | "password" | "totp";

/** A login as shown in a list. Never contains a secret. */
export interface LoginSummary {
  id: string;
  title: string;
  username: string;
  /** Host the login was saved for. */
  site: string;
  hasTotp: boolean;
  /** false = needs an extra confirmation before it is filled. */
  exactHost: boolean;
}

type ForEntry = { url: string; entry: string; confirmed: boolean };
type Submitted = { url: string; username: string; password: string };

export interface Requests {
  status: object;
  lock: object;
  "pair-commit": { commit: string };
  "pair-reveal": { nonce: string };
  "list-for-site": { url: string };
  "reveal-for-fill": ForEntry;
  totp: ForEntry;
  "copy-secret": ForEntry & { field: SecretField };
  "login-status": Submitted;
  "save-login": Submitted;
  "never-save": { url: string };
  "keep-generated": { url: string; password: string };
  "passkey-create": {
    origin: string;
    rpId: string;
    userHandle: string;
    userName: string;
    userDisplayName: string;
    userVerification: string;
    exclude: string[];
  };
  "passkey-get": {
    origin: string;
    rpId: string;
    clientDataJSON: string;
    userVerification: string;
    allow: string[];
  };
}

export interface Answers {
  status: { paired: boolean };
  lock: object;
  "pair-commit": { nonce: string };
  "pair-reveal": object;
  "list-for-site": { logins: LoginSummary[] };
  "reveal-for-fill": { username: string; password: string };
  totp: { code: string; remaining: number };
  "copy-secret": object;
  /** `username`: the account it is about, also when the page had no name. */
  "login-status": { status: "new" | "changed" | "same"; username: string };
  "save-login": { result: string };
  "never-save": object;
  "keep-generated": object;
  "passkey-create": {
    credentialId: string;
    attestationObject: string;
    authenticatorData: string;
    publicKeySpki: string;
  };
  "passkey-get": {
    credentialId: string;
    authenticatorData: string;
    signature: string;
    userHandle: string;
  };
}

export type Op = keyof Requests;
export type AnyRequest = { [K in Op]: { id: string; op: K } & Requests[K] }[Op];
export type Failure = { ok: false; error: string };
export type Answer<K extends Op> = ({ ok: true } & Answers[K]) | Failure;

/** The only operations an unpaired extension may use. */
export const UNPAIRED_OPS: ReadonlySet<Op> = new Set<Op>(["status", "pair-commit", "pair-reveal"]);

// ── Field readers: return the value or throw ──────────────────────────────
type Raw = Record<string, unknown>;

function malformed(key: string): never {
  throw new Error(`Malformed message: ${key}`);
}
function text(o: Raw, key: string, max = MAX_TEXT): string {
  const v = o[key];
  return typeof v === "string" && v.length > 0 && v.length <= max ? v : malformed(key);
}
function optionalText(o: Raw, key: string, max = MAX_TEXT): string {
  return o[key] === undefined || o[key] === "" ? "" : text(o, key, max);
}
function flag(o: Raw, key: string): boolean {
  const v = o[key];
  return typeof v === "boolean" ? v : malformed(key);
}
function texts(o: Raw, key: string): string[] {
  const v = o[key];
  if (!Array.isArray(v) || v.length > 256) return malformed(key);
  return v.map((x) => (typeof x === "string" && x.length <= MAX_TEXT ? x : malformed(key)));
}
function oneOf<T extends string>(o: Raw, key: string, allowed: readonly T[]): T {
  return allowed.find((a) => a === o[key]) ?? malformed(key);
}

const site = (o: Raw) => ({ url: text(o, "url", MAX_URL) });
const forEntry = (o: Raw): ForEntry => ({
  ...site(o),
  entry: text(o, "entry", 128),
  confirmed: flag(o, "confirmed"),
});
const submitted = (o: Raw): Submitted => ({
  ...site(o),
  username: optionalText(o, "username"),
  password: text(o, "password"),
});

const REQUESTS: { [K in Op]: (o: Raw) => Requests[K] } = {
  status: () => ({}),
  lock: () => ({}),
  "pair-commit": (o) => ({ commit: text(o, "commit", 64) }),
  "pair-reveal": (o) => ({ nonce: text(o, "nonce", 64) }),
  "list-for-site": site,
  "reveal-for-fill": forEntry,
  totp: forEntry,
  "copy-secret": (o) => ({
    ...forEntry(o),
    field: oneOf(o, "field", ["username", "password", "totp"]),
  }),
  "login-status": submitted,
  "save-login": submitted,
  "never-save": site,
  "keep-generated": (o) => ({ ...site(o), password: text(o, "password", 128) }),
  "passkey-create": (o) => ({
    origin: text(o, "origin", MAX_URL),
    rpId: text(o, "rpId", 253),
    userHandle: text(o, "userHandle", 128),
    userName: optionalText(o, "userName"),
    userDisplayName: optionalText(o, "userDisplayName"),
    userVerification: optionalText(o, "userVerification", 32),
    exclude: texts(o, "exclude"),
  }),
  "passkey-get": (o) => ({
    origin: text(o, "origin", MAX_URL),
    rpId: text(o, "rpId", 253),
    clientDataJSON: text(o, "clientDataJSON", 4096),
    userVerification: optionalText(o, "userVerification", 32),
    allow: texts(o, "allow"),
  }),
};

const ANSWERS: { [K in Op]: (o: Raw) => Answers[K] } = {
  status: (o) => ({ paired: flag(o, "paired") }),
  lock: () => ({}),
  "pair-commit": (o) => ({ nonce: text(o, "nonce", 64) }),
  "pair-reveal": () => ({}),
  "list-for-site": (o) => {
    if (!Array.isArray(o.logins) || o.logins.length > MAX_LOGINS) return malformed("logins");
    return {
      logins: o.logins.map((x: unknown) => {
        const l = (x ?? {}) as Raw;
        return {
          id: text(l, "id", 128),
          title: optionalText(l, "title"),
          username: optionalText(l, "username"),
          site: optionalText(l, "site"),
          hasTotp: flag(l, "hasTotp"),
          exactHost: flag(l, "exactHost"),
        };
      }),
    };
  },
  "reveal-for-fill": (o) => ({
    username: optionalText(o, "username", MAX_LONG),
    password: optionalText(o, "password", MAX_LONG),
  }),
  totp: (o) => ({
    code: text(o, "code", 16),
    remaining: typeof o.remaining === "number" ? o.remaining : malformed("remaining"),
  }),
  "copy-secret": () => ({}),
  "login-status": (o) => ({
    status: oneOf(o, "status", ["new", "changed", "same"]),
    username: optionalText(o, "username"),
  }),
  "save-login": (o) => ({ result: text(o, "result", 32) }),
  "never-save": () => ({}),
  "keep-generated": () => ({}),
  "passkey-create": (o) => ({
    credentialId: text(o, "credentialId"),
    attestationObject: text(o, "attestationObject", MAX_LONG),
    authenticatorData: text(o, "authenticatorData", MAX_LONG),
    publicKeySpki: text(o, "publicKeySpki"),
  }),
  "passkey-get": (o) => ({
    credentialId: text(o, "credentialId"),
    authenticatorData: text(o, "authenticatorData", MAX_LONG),
    signature: text(o, "signature"),
    userHandle: optionalText(o, "userHandle"),
  }),
};

const ID = /^[\w-]{16,64}$/;

/** App side. Null = not a valid request; requestTarget says whether it can be answered. */
export function parseRequest(raw: unknown): AnyRequest | null {
  const target = requestTarget(raw);
  if (!target) return null;
  try {
    return { ...REQUESTS[target.op](raw as Raw), ...target } as AnyRequest;
  } catch {
    return null;
  }
}

/** App side: the id and known operation of a request, valid or not. Null = drop the connection. */
export function requestTarget(raw: unknown): { id: string; op: Op } | null {
  const o = (typeof raw === "object" ? raw : null) as Raw | null;
  if (typeof o?.id !== "string" || !ID.test(o.id)) return null;
  if (typeof o.op !== "string" || !Object.hasOwn(REQUESTS, o.op)) return null;
  return { id: o.id, op: o.op as Op };
}

/** Extension side: which request a message answers, before its body is read. */
export function answerTarget(raw: unknown): { id: string; op: string } | null {
  const o = raw as Raw | null;
  return typeof o?.id === "string" && typeof o.op === "string" ? { id: o.id, op: o.op } : null;
}

/** Extension side: the body, limited to the fields of `op`. Throws if malformed. */
export function parseAnswer<K extends Op>(op: K, raw: unknown): Answer<K> {
  const o = raw as Raw;
  if (o.ok === false) return { ok: false, error: text(o, "error", 64) };
  if (o.ok !== true) return malformed("ok");
  return { ok: true, ...ANSWERS[op](o) };
}
