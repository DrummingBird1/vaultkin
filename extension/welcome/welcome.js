/**
 * Shown once after installing, and from the popup's "Check the connection".
 * Explains the desktop app and shows which step of the connection fails.
 */
import { checksFor } from "../src/checks";
import { ACTIONS, localize, MESSAGES, send, setText, t } from "../src/states";

const $ = (id) => document.getElementById(id);
const RESULT = { ok: "checkOk", fail: "checkFail", unknown: "checkUnknown" };
const STEP = {
  host: "checkHost",
  app: "checkApp",
  version: "checkVersion",
  vault: "checkVault",
  paired: "checkPaired",
};

let action = null;
let last = "connecting";
let timer = 0;

function show(state) {
  clearTimeout(timer);
  const s = state ?? { kind: "disconnected" };
  last = s.kind;
  $("checks").replaceChildren(
    ...checksFor(s.kind).map(({ step, result }) => {
      const li = document.createElement("li");
      li.dataset.step = step;
      li.dataset.result = result;
      for (const key of [STEP[step], RESULT[result]]) {
        const span = document.createElement("span");
        span.textContent = t(key);
        li.append(span);
      }
      return li;
    }),
  );
  const [message, button] = MESSAGES[s.kind] ?? ["checkAllGood", null];
  const waiting = s.kind === "pairing" && s.confirmed;
  setText($("advice"), t(waiting ? "popupWaitingForApp" : message));
  action = button;
  $("action").hidden = !button || waiting;
  $("action").textContent = button ? t(button) : "";
  $("cancel").hidden = $("code").hidden = s.kind !== "pairing";
  if (s.kind === "pairing") setText($("code"), `${s.code.slice(0, 3)} ${s.code.slice(3)}`);
  // Follow along while the user works in the app.
  if (s.kind !== "ready") timer = setTimeout(refresh, s.kind === "pairing" ? 700 : 3000);
}

const ask = async (type) => show(await send({ type }));
function refresh() {
  if (document.hidden) timer = setTimeout(refresh, 3000);
  else void ask("SV_DESKTOP_STATUS");
}

async function click(type) {
  clearTimeout(timer);
  $("action").disabled = $("cancel").disabled = true;
  await ask(type);
  $("action").disabled = $("cancel").disabled = false;
}

localize();
$("action").addEventListener("click", () => click(ACTIONS[action] ?? "SV_DESKTOP_STATUS"));
$("cancel").addEventListener("click", async () => {
  await click("SV_DESKTOP_CANCEL");
  $("advice").textContent = t("popupCancelled");
});
$("copy").addEventListener("click", async () => {
  const report = [
    `Vaultkin extension ${chrome.runtime.getManifest().version}`,
    navigator.userAgent,
    `state: ${last}`,
    ...checksFor(last).map((c) => `${c.step}: ${c.result}`),
  ].join("\n");
  const ok = await navigator.clipboard.writeText(report).then(
    () => true,
    () => false,
  );
  $("copied").textContent = t(ok ? "checkCopied" : "copyFailed");
});
void ask("SV_DESKTOP_STATUS");
