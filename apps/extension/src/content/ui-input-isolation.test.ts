import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ISOLATED_PASTE_EVENT,
  type IsolatedPasteDetail,
  installUiInputIsolation,
} from "./ui-input-isolation";

afterEach(() => {
  document.body.replaceChildren();
});

function shadowInput() {
  const host = document.createElement("div");
  host.dataset.webAssistRoot = "";
  const shadow = host.attachShadow({ mode: "open" });
  const input = document.createElement("textarea");
  shadow.append(input);
  document.body.append(host);
  return input;
}

describe("Web Assist input isolation", () => {
  it("keeps page capture handlers away from editing shortcuts without cancelling their defaults", () => {
    const input = shadowInput();
    const pageKeyDown = vi.fn();
    document.addEventListener("keydown", pageKeyDown, true);
    const dispose = installUiInputIsolation(window);

    const shortcut = new KeyboardEvent("keydown", {
      key: "a",
      ctrlKey: true,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    input.dispatchEvent(shortcut);
    expect(pageKeyDown).not.toHaveBeenCalled();
    expect(shortcut.defaultPrevented).toBe(false);

    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    input.dispatchEvent(enter);
    expect(pageKeyDown).toHaveBeenCalledOnce();

    dispose();
    input.dispatchEvent(shortcut);
    expect(pageKeyDown).toHaveBeenCalledTimes(2);
  });

  it("forwards clipboard files internally and prevents only handled pastes", () => {
    const input = shadowInput();
    const pagePaste = vi.fn();
    document.addEventListener("paste", pagePaste);
    const dispose = installUiInputIsolation(window);
    const clipboardData = { items: [], getData: () => "" } as unknown as DataTransfer;
    let forwarded: DataTransfer | null = null;
    input.addEventListener(ISOLATED_PASTE_EVENT, (event) => {
      forwarded = (event as CustomEvent<IsolatedPasteDetail>).detail.clipboardData;
      event.preventDefault();
    });
    const paste = new Event("paste", { bubbles: true, composed: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboardData });

    input.dispatchEvent(paste);
    expect(forwarded).toBe(clipboardData);
    expect(paste.defaultPrevented).toBe(true);
    expect(pagePaste).not.toHaveBeenCalled();

    dispose();
  });
});
