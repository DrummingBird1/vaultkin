/**
 * The connection check: what the bridge state says about each step between the
 * browser and an open, connected vault. Steps run in order, so after the first
 * failure the rest are unknown. Holds no vault data.
 */
import type { BridgeState } from "./desktop-bridge";

export type Kind = BridgeState["kind"];
export type CheckResult = "ok" | "fail" | "unknown";

export const STEPS = ["host", "app", "version", "vault", "paired"] as const;
export type Step = (typeof STEPS)[number];

/** The step each state fails at. "ready" passes all of them. */
const FAILS_AT: Record<Kind, Step | null> = {
  "not-installed": "host",
  "host-failed": "host",
  "app-not-running": "app",
  disconnected: "app",
  connecting: "app",
  "update-app": "version",
  "update-extension": "version",
  locked: "vault",
  "app-changed": "paired",
  unpaired: "paired",
  pairing: "paired",
  rejected: "paired",
  expired: "paired",
  wait: "paired",
  ready: null,
};

export function checksFor(kind: Kind): Array<{ step: Step; result: CheckResult }> {
  const at = FAILS_AT[kind];
  const failed = at ? STEPS.indexOf(at) : STEPS.length;
  // While connecting nothing has failed yet.
  const here: CheckResult = kind === "connecting" ? "unknown" : "fail";
  return STEPS.map((step, i) => ({
    step,
    result: i < failed ? "ok" : i === failed ? here : "unknown",
  }));
}
