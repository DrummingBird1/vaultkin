/**
 * @file src/hooks/useCopy.ts
 * Copy through ClipboardService and show an error toast if it failed.
 */
import { useCallback } from "react";
import { ClipboardService } from "../services/clipboard.service";
import { useUIStore } from "../store/ui.store";
import i18n from "../i18n";

export function useCopy() {
  const toastError = useUIStore((s) => s.toastError);
  return useCallback(
    async (value: string, label?: string): Promise<boolean> => {
      const ok = await ClipboardService.copy(value, label);
      if (!ok) toastError(i18n.t("palette.copyFailed"), ClipboardService.failureMessage());
      return ok;
    },
    [toastError],
  );
}
