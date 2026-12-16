import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useCopy } from "./useCopy";
import { useQuickCopy } from "./useQuickCopy";
import { ClipboardService } from "../services/clipboard.service";
import { useUIStore } from "../store/ui.store";

const setResult = (ok: boolean) =>
  ((window as { electron?: unknown }).electron = {
    clipboard: {
      writeSecret: vi.fn(async () => ({ ok, excluded: ok })),
      clearSecret: vi.fn(async () => true),
    },
  });

afterEach(() => {
  ClipboardService.cancelClear();
  delete (window as { electron?: unknown }).electron;
  useUIStore.setState({ toasts: [] });
});

describe("copy failure on the desktop", () => {
  it.each([
    ["useCopy", useCopy],
    ["useQuickCopy", useQuickCopy],
  ])("%s tells the user that nothing was copied", async (_name, hook) => {
    setResult(false);
    const { result } = renderHook(() => hook());
    expect(await act(() => result.current("s3cret", "Password"))).toBe(false);
    const toasts = useUIStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      type: "error",
      message: expect.stringMatching(/another program may be using the clipboard/i),
    });
  });

  it("useCopy shows nothing when the copy worked", async () => {
    setResult(true);
    const { result } = renderHook(() => useCopy());
    expect(await act(() => result.current("s3cret"))).toBe(true);
    expect(useUIStore.getState().toasts).toHaveLength(0);
  });
});
