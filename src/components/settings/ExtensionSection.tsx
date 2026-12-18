import { useTranslation } from "react-i18next";
import React, { useEffect, useState } from "react";
import { Copy, Trash2, Unplug, X } from "lucide-react";
import { useUIStore } from "../../store/ui.store";
import { useVaultStore } from "../../store/vault.store";
import { ClipboardService } from "../../services/clipboard.service";
import { BridgeService } from "../../services/bridge.service";
import { setGenerated, setNeverSave } from "../../services/login-capture.service";
import { EXTENSION_ID_STORAGE_KEY } from "../../constants";
import { Button } from "../ui/Button";
import { describeExtensionOrigin } from "../../lib/browser-origin";
import { SettingsSection } from "./shared";
import type { BrowserStatus } from "../../types/electron-bridge";

const EXT_ID = /^[a-p]{32}$/;
const NO_PAIRINGS: never[] = [];

export function ExtensionSection() {
  const { t, i18n } = useTranslation();
  const { toastError, toastSuccess } = useUIStore();
  // Stable fallback: a fresh [] per render would make the store selector loop.
  const paired = useVaultStore((s) => s.vault?.bridge?.paired) ?? NO_PAIRINGS;
  const neverSave = useVaultStore((s) => s.vault?.bridge?.neverSave) ?? NO_PAIRINGS;
  const generated = useVaultStore((s) => s.vault?.bridge?.generated) ?? NO_PAIRINGS;
  // Desktop app: native-messaging bridge (ADR 0007).
  const desktopBridge = typeof window !== "undefined" ? window.electron?.bridge : undefined;
  const [extId, setExtId] = useState(
    () =>
      (typeof localStorage !== "undefined" && localStorage.getItem(EXTENSION_ID_STORAGE_KEY)) || "",
  );
  const [browsers, setBrowsers] = useState<BrowserStatus[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const when = (iso?: string) =>
    iso
      ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
          new Date(iso),
        )
      : "—";

  useEffect(() => {
    desktopBridge?.browsers().then(setBrowsers, () => setBrowsers([]));
  }, [desktopBridge]);

  const toggle = async (b: BrowserStatus, on: boolean) => {
    const id = extId.trim();
    if (on && b.needsId && !EXT_ID.test(id))
      return toastError(t("settings.extension.noId"), t("settings.extension.noIdBody"));
    if (b.needsId && on) localStorage.setItem(EXTENSION_ID_STORAGE_KEY, id);
    setBusy(b.id);
    try {
      setBrowsers(await desktopBridge!.setBrowser(b.id, on, b.needsId ? id : undefined));
    } catch (e) {
      toastError(t("bridge.settings.installFailed"), e instanceof Error ? e.message : "");
    } finally {
      setBusy(null);
    }
  };

  const idField = (
    <>
      <label className="sv-label" htmlFor="ext-id">
        {t("settings.extension.id")}
      </label>
      <input
        id="ext-id"
        dir="ltr"
        className="sv-input w-full font-mono text-sm mb-1"
        placeholder="abcdefghijklmnopabcdefghijklmnop"
        value={extId}
        onChange={(e) => setExtId(e.target.value)}
        aria-describedby="ext-id-hint"
      />
      <p id="ext-id-hint" className="sv-hint mb-3">
        {t("settings.extension.findId")}
      </p>
    </>
  );

  return (
    <SettingsSection
      id="extension"
      title={t("settings.extension.title")}
      description={t("settings.extension.description")}
    >
      {desktopBridge ? (
        <>
          {browsers?.some((b) => b.needsId) && idField}
          <p className="sv-hint mb-2">{t("bridge.settings.connectHint")}</p>
          {browsers?.length === 0 && <p className="sv-hint">{t("bridge.settings.noBrowsers")}</p>}
          <ul className="flex flex-col gap-2">
            {browsers?.map((b) => (
              <li
                key={b.id}
                className="flex items-center gap-3 p-3 rounded-xl border border-(--border-subtle)"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{b.name}</p>
                  <p className="text-xs text-(--text-tertiary)">
                    {t(
                      b.ok
                        ? "bridge.settings.on"
                        : b.enabled
                          ? "bridge.settings.broken"
                          : "bridge.settings.off",
                    )}
                  </p>
                </div>
                {b.enabled && !b.ok && (
                  <Button
                    variant="primary"
                    className="text-xs"
                    busy={busy === b.id}
                    aria-label={t("bridge.settings.repairNamed", { name: b.name })}
                    onClick={() => toggle(b, true)}
                  >
                    {t("bridge.settings.repair")}
                  </Button>
                )}
                <Button
                  variant={b.enabled ? "ghost" : "primary"}
                  className="text-xs"
                  busy={busy === b.id}
                  aria-label={t(
                    b.enabled ? "bridge.settings.turnOffNamed" : "bridge.settings.turnOnNamed",
                    { name: b.name },
                  )}
                  onClick={() => toggle(b, !b.enabled)}
                >
                  {t(b.enabled ? "bridge.settings.turnOff" : "bridge.settings.turnOn")}
                </Button>
              </li>
            ))}
          </ul>

          <h3 className="text-sm font-medium mt-6 mb-2">{t("bridge.settings.title")}</h3>
          {paired.length === 0 ? (
            <p className="sv-hint">{t("bridge.settings.none")}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {paired.map((p) => (
                <li
                  key={`${p.origin} ${p.publicKey}`}
                  className="flex items-center gap-3 p-3 rounded-xl border border-(--border-subtle)"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-mono truncate" dir="ltr">
                      {describeExtensionOrigin(p.origin)}
                    </p>
                    <p className="text-xs text-(--text-tertiary)">
                      {t("bridge.settings.pairedOn", { when: when(p.pairedAt) })}
                      {p.lastSeenAt
                        ? ` · ${t("bridge.settings.lastSeen", { when: when(p.lastSeenAt) })}`
                        : ""}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    className="text-xs"
                    icon={<Unplug className="w-3.5 h-3.5" />}
                    onClick={() => {
                      BridgeService.unpair(p);
                      toastSuccess(t("bridge.settings.disconnected"), "");
                    }}
                  >
                    {t("bridge.settings.disconnect")}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {generated.length > 0 && (
            <>
              <h3 className="text-sm font-medium mt-6 mb-2">{t("bridge.settings.generated")}</h3>
              <p className="sv-hint mb-2">{t("bridge.settings.generatedHint")}</p>
              <ul className="flex flex-col gap-2">
                {generated.map((g) => (
                  <li
                    key={g.at + g.password}
                    className="flex items-center gap-3 p-3 rounded-xl border border-(--border-subtle)"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm truncate">
                        <bdi dir="ltr">{g.site}</bdi>
                      </p>
                      <p className="text-xs text-(--text-tertiary)">{when(g.at)}</p>
                    </div>
                    <Button
                      variant="ghost"
                      className="text-xs"
                      icon={<Copy className="w-3.5 h-3.5" />}
                      aria-label={t("bridge.settings.generatedCopy", { site: g.site })}
                      onClick={async () => {
                        if (await ClipboardService.copy(g.password))
                          toastSuccess(t("bridge.settings.generatedCopied"), "");
                        else toastError(t("bridge.settings.generatedCopyFailed"), "");
                      }}
                    />
                    <Button
                      variant="ghost"
                      className="text-xs"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      aria-label={t("bridge.settings.generatedRemove", { site: g.site })}
                      onClick={() => setGenerated((old) => old.filter((x) => x !== g))}
                    />
                  </li>
                ))}
              </ul>
            </>
          )}

          {neverSave.length > 0 && (
            <>
              <h3 className="text-sm font-medium mt-6 mb-2">{t("bridge.settings.neverSave")}</h3>
              <ul className="flex flex-wrap gap-2">
                {neverSave.map((site) => (
                  <li key={site}>
                    <Button
                      variant="ghost"
                      className="text-xs"
                      icon={<X className="w-3.5 h-3.5" />}
                      aria-label={t("bridge.settings.neverSaveRemove", { site })}
                      onClick={() => setNeverSave(neverSave.filter((s) => s !== site))}
                    >
                      <bdi dir="ltr">{site}</bdi>
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p className="sv-hint">{t("settings.extension.unavailable")}</p>
      )}
    </SettingsSection>
  );
}
