import { afterEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "../../i18n";
import { ExtensionSection } from "./ExtensionSection";
import type { BrowserStatus } from "../../types/electron-bridge";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const browser = (over: Partial<BrowserStatus>): BrowserStatus => ({
  id: "chrome",
  name: "Google Chrome",
  enabled: false,
  ok: false,
  needsId: false,
  ...over,
});

function setup(list: BrowserStatus[]) {
  const setBrowser = vi.fn(async (id: string, on: boolean) =>
    list.map((b) => (b.id === id ? { ...b, enabled: on, ok: on } : b)),
  );
  Object.assign(window, { electron: { bridge: { browsers: async () => list, setBrowser } } });
  render(<ExtensionSection />);
  return setBrowser;
}
afterEach(() => {
  delete (window as { electron?: unknown }).electron;
  localStorage.clear();
});

it("turns a browser on and off without asking for an id", async () => {
  const set = setup([browser({})]);
  await userEvent.click(await screen.findByRole("button", { name: "Turn on Google Chrome" }));
  expect(set).toHaveBeenLastCalledWith("chrome", true, undefined);
  expect(screen.queryByLabelText("Extension ID")).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Turn off Google Chrome" }));
  expect(set).toHaveBeenLastCalledWith("chrome", false, undefined);
});

it("needs an id only while there is no published extension", async () => {
  const set = setup([browser({ needsId: true })]);
  const on = await screen.findByRole("button", { name: "Turn on Google Chrome" });
  await userEvent.click(on);
  expect(set).not.toHaveBeenCalled();
  await userEvent.type(screen.getByLabelText("Extension ID"), ID);
  await userEvent.click(on);
  await waitFor(() => expect(set).toHaveBeenCalledWith("chrome", true, ID));
});

it("offers a repair when the connection is damaged", async () => {
  const set = setup([browser({ enabled: true })]);
  await userEvent.click(await screen.findByRole("button", { name: "Repair Google Chrome" }));
  expect(set).toHaveBeenCalledWith("chrome", true, undefined);
});
