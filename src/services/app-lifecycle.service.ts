/**
 * @file src/services/app-lifecycle.service.ts
 * Orchestrates start-of-session (after unlock) and end-of-session (lock) work.
 * Adding a new in-memory cache that holds plaintext-derived data? Wire its
 * clear-on-lock here (see invariant #4 in CLAUDE.md).
 */
import type { VaultData } from "../core/vault/schema";
import type { SessionKeys } from "../core/vault/vault-types";
import { AutosaveService } from "./autosave.service";
import { ClipboardService } from "./clipboard.service";
import { AttachmentStore } from "./attachment-store";
import { SshAgentService } from "./ssh-agent.service";
import { BreachService } from "./breach.service";
import { HistoryService } from "./history.service";
import { BridgeService } from "./bridge.service";
import { useSessionStore } from "../store/session.store";

export const AppLifecycle = {
  async onUnlock(vault: VaultData, _keys: SessionKeys, autoLockMs: number): Promise<void> {
    useSessionStore.getState().setAutoLockMs(autoLockMs);
    useSessionStore.getState().bumpActivity();
    AutosaveService.start();
    // Drop attachment blobs no entry references any more (deleted entries or
    // removed files). Background, best effort.
    const referenced = new Set(
      vault.entries.flatMap((e) => (e.attachments ?? []).map((a) => a.id)),
    );
    void AttachmentStore.collectGarbage(referenced).catch(() => 0);
  },
  async onLock(): Promise<void> {
    // First, without waiting: close every extension session (ADR 0007).
    BridgeService.onLock();
    try {
      await AutosaveService.flushNow();
    } catch {
      /* best effort */
    }
    AutosaveService.stop();
    // Don't leave a copied secret behind after locking.
    void ClipboardService.clearNow();
    BreachService.clearCache();
    HistoryService.clear();
    // SSH agent: forget remembered approvals, refuse a pending one.
    SshAgentService.onLock();
  },
};
