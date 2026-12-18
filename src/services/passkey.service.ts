/**
 * @file src/services/passkey.service.ts
 * Passkey requests arriving over the extension bridge (ADR 0007). Every create
 * and every sign-in needs the user's confirmation in the unlocked app
 * (PasskeyDialog). A click proves presence, not identity, so answers never
 * claim user verification; a site that requires it is refused here and the
 * browser's own passkeys handle it.
 *
 * Defense in depth on top of the extension's checks: the app re-validates the
 * RP ID against the page origin, and for sign-in parses clientDataJSON itself
 * (type, origin) before signing it.
 */
import { useVaultStore } from "../store/vault.store";
import { useUIStore } from "../store/ui.store";
import {
  createPasskey,
  fromB64u,
  rpIdAllowed,
  signAssertion,
  type StoredPasskey,
} from "../core/passkey/authenticator";
import type { Answer, Requests } from "../core/bridge/protocol";
import type { VaultEntry } from "../core/vault/schema";
import { isStrongMatch, matchSite, registrableSite } from "../core/site/match";

/**
 * The RP ID must be the page's own host or a parent domain within the same
 * site, never a shared suffix (WebAuthn's rule, with the Public Suffix List).
 */
export function rpIdFitsPage(rpId: string, origin: string): boolean {
  if (!rpIdAllowed(rpId, origin, () => false)) return false;
  const host = new URL(origin).hostname.toLowerCase();
  if (rpId === host) return true;
  const site = registrableSite(rpId);
  return site !== null && site === registrableSite(host);
}

export interface PasskeyCandidate {
  entryId: string;
  credentialId: string;
  userName: string;
  title: string;
}

export type PasskeyPrompt =
  | {
      kind: "create";
      rpId: string;
      origin: string;
      userName: string;
      resolve: (ok: boolean) => void;
    }
  | {
      kind: "get";
      rpId: string;
      origin: string;
      candidates: PasskeyCandidate[];
      resolve: (credentialId: string | null) => void;
    };

/** The browser gives up after two minutes; the prompt goes a little earlier. */
const PROMPT_TTL_MS = 110_000;

/** Ask the user. The answer is `no` if the connection goes away or time runs out. */
function ask<T>(
  no: T,
  signal: AbortSignal,
  prompt: (resolve: (v: T) => void) => PasskeyPrompt,
): Promise<T> {
  return new Promise<T>((resolve) => {
    if (signal.aborted) return resolve(no);
    const done = (v: T) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (useUIStore.getState().passkeyPrompt === shown)
        useUIStore.getState().setPasskeyPrompt(null);
      resolve(v);
    };
    const cancel = () => done(no);
    const timer = setTimeout(cancel, PROMPT_TTL_MS);
    signal.addEventListener("abort", cancel);
    const shown = prompt(done);
    useUIStore.getState().setPasskeyPrompt(shown);
  });
}

function allPasskeys(entries: VaultEntry[]): Array<{ entry: VaultEntry; pk: StoredPasskey }> {
  return entries.flatMap((entry) => (entry.passkeys ?? []).map((pk) => ({ entry, pk })));
}

export async function handlePasskeyCreate(
  req: Requests["passkey-create"],
  signal: AbortSignal,
): Promise<Answer<"passkey-create">> {
  const { origin, rpId, userHandle, userName } = req;
  if (!rpIdFitsPage(rpId, origin)) return { ok: false, error: "security" };
  if (req.userVerification === "required") return { ok: false, error: "uv-required" };
  const vault = useVaultStore.getState().vault;
  if (!vault) return { ok: false, error: "locked" };
  if (useUIStore.getState().passkeyPrompt) return { ok: false, error: "busy" };

  const approved = await ask<boolean>(false, signal, (resolve) => ({
    kind: "create",
    rpId,
    origin,
    userName,
    resolve,
  }));
  if (!approved) return { ok: false, error: "cancelled" };

  // Told only after the user agreed, so a page can't probe for accounts.
  const exclude = new Set(req.exclude);
  if (allPasskeys(vault.entries).some(({ pk }) => pk.rpId === rpId && exclude.has(pk.credentialId)))
    return { ok: false, error: "excluded" };

  const r = await createPasskey({
    rpId,
    userHandle,
    userName,
    userDisplayName: req.userDisplayName || undefined,
    userVerified: false,
  });

  // Attach to the login for this site + username if there is one, else create a login.
  const s = useVaultStore.getState();
  const current = s.vault;
  if (!current || signal.aborted) return { ok: false, error: "cancelled" };
  const match = current.entries.find(
    (e) =>
      e.type === "login" &&
      (e.username ?? "") === userName &&
      isStrongMatch(matchSite(e.url, origin)),
  );
  if (match) {
    // Same user re-registering replaces their old passkey for this RP.
    const kept = (match.passkeys ?? []).filter(
      (p) => !(p.rpId === rpId && p.userHandle === userHandle),
    );
    s.updateEntry(match.id, { passkeys: [...kept, r.passkey] });
  } else {
    s.addEntry({
      type: "login",
      title: rpId,
      username: userName,
      url: origin,
      category: "websites",
      tags: [],
      favorite: false,
      customFields: [],
      passkeys: [r.passkey],
    });
  }
  return {
    ok: true,
    credentialId: r.passkey.credentialId,
    attestationObject: r.attestationObject,
    authenticatorData: r.authenticatorData,
    publicKeySpki: r.publicKeySpki,
  };
}

export async function handlePasskeyGet(
  req: Requests["passkey-get"],
  signal: AbortSignal,
): Promise<Answer<"passkey-get">> {
  const { origin, rpId } = req;
  if (!rpIdFitsPage(rpId, origin)) return { ok: false, error: "security" };
  if (req.userVerification === "required") return { ok: false, error: "uv-required" };
  if (useUIStore.getState().passkeyPrompt) return { ok: false, error: "busy" };

  // Never sign client data that names another origin or isn't a get.
  let clientData: Uint8Array<ArrayBuffer>;
  let parsed: { type?: unknown; origin?: unknown; challenge?: unknown };
  try {
    clientData = fromB64u(req.clientDataJSON);
    parsed = JSON.parse(new TextDecoder().decode(clientData));
  } catch {
    return { ok: false, error: "bad-request" };
  }
  if (
    parsed.type !== "webauthn.get" ||
    parsed.origin !== origin ||
    typeof parsed.challenge !== "string"
  )
    return { ok: false, error: "security" };

  const vault = useVaultStore.getState().vault;
  if (!vault) return { ok: false, error: "locked" };
  const allow = new Set(req.allow);
  const matches = allPasskeys(vault.entries).filter(
    ({ pk }) => pk.rpId === rpId && (allow.size === 0 || allow.has(pk.credentialId)),
  );
  if (matches.length === 0) return { ok: false, error: "none" };

  const chosen = await ask<string | null>(null, signal, (resolve) => ({
    kind: "get",
    rpId,
    origin,
    candidates: matches.map(({ entry, pk }) => ({
      entryId: entry.id,
      credentialId: pk.credentialId,
      userName: pk.userName,
      title: entry.title,
    })),
    resolve,
  }));
  const pick = matches.find(({ pk }) => pk.credentialId === chosen);
  if (!pick) return { ok: false, error: "cancelled" };
  const a = await signAssertion(pick.pk, clientData, false);
  return { ok: true, ...a };
}
