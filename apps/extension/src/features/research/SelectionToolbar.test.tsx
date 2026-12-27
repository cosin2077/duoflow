import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { SelectionToolbar } from "./selection-toolbar";

const NativePointerEvent = globalThis.PointerEvent;

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: TestPointerEvent,
  });
});

afterAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: NativePointerEvent,
  });
});

afterEach(cleanup);

const renderToolbar = (text: string, speakEnabled = false) =>
  render(
    <SelectionToolbar
      text={text}
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      {...(speakEnabled ? { speakEnabled } : {})}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
    />,
  );

it("matches the userscript selection bar: icon plus label, speak hidden until enabled", () => {
  const { rerender } = render(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
    />,
  );

  for (const label of ["高亮", "注释", "翻译", "问 Agent"]) {
    expect(screen.getByText(label)).toBeVisible();
  }
  expect(screen.queryByText("朗读")).not.toBeInTheDocument();
  const highlight = screen.getByRole("button", { name: "高亮" });
  expect(highlight).not.toHaveAttribute("title");
  expect(highlight).not.toHaveAttribute("data-tip");
  expect(screen.getByRole("toolbar")).toHaveClass("wa-sel-bar");

  rerender(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      speakEnabled
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: "朗读" })).toBeVisible();
});

it("labels the Chinese selection action as 解释 rather than 翻译", () => {
  renderToolbar("选中的是一段中文，翻译工具只会给出释义。");

  expect(screen.getByText("解释")).toBeVisible();
  expect(screen.queryByText("翻译")).not.toBeInTheDocument();
  const action = screen.getByRole("button", { name: "解释" });
  expect(action).not.toHaveAttribute("title");
  expect(action).not.toHaveAttribute("data-tip");
});

it("gives every toolbar button an accessible name", () => {
  renderToolbar("Plain English selection", true);

  // The visible text is the accessible name; labeled controls do not need tooltip attributes.
  for (const name of ["高亮", "注释", "翻译", "问 Agent", "朗读"]) {
    const button = screen.getByRole("button", { name });
    expect(button.textContent?.trim()).toBe(name);
    expect(button).not.toHaveAttribute("title");
    expect(button).not.toHaveAttribute("data-tip");
  }
  expect(screen.queryByRole("button", { name: "关闭划词操作面板" })).not.toBeInTheDocument();
});

it("renders the hover-revealed disable button when onRequestDisable is provided", async () => {
  const onRequestDisable = vi.fn();
  render(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onRequestDisable={onRequestDisable}
    />,
  );

  const disableBtn = screen.getByRole("button", { name: "关闭划词操作面板" });
  expect(disableBtn).toHaveClass("wa-sel-bar-disable");
  disableBtn.click();
  expect(onRequestDisable).toHaveBeenCalledTimes(1);
});

it("drags via the top-left handle to emit a relative offset and double-clicks to reset", () => {
  const onOffsetChange = vi.fn();
  const range = {
    commonAncestorContainer: document.body,
    startContainer: document.body,
    getClientRects: () => [{ left: 200, top: 300, bottom: 324, width: 180, height: 24 }],
    getBoundingClientRect: () => ({ left: 200, top: 300, bottom: 324, width: 180, height: 24 }),
  } as unknown as Range;

  const { rerender } = render(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 200, y: 262, placement: "top", alignment: "left" }}
      range={range}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onOffsetChange={onOffsetChange}
    />,
  );

  const toolbar = screen.getByRole("toolbar");
  vi.spyOn(toolbar, "getBoundingClientRect").mockReturnValue({
    left: 200,
    top: 262,
    right: 520,
    bottom: 292,
    width: 320,
    height: 30,
    x: 200,
    y: 262,
    toJSON: () => ({}),
  } as DOMRect);

  const dragBtn = screen.getByRole("button", { name: "移动划词操作面板" });
  expect(dragBtn).toHaveClass("wa-sel-bar-drag");

  fireEvent.pointerDown(dragBtn, { button: 0, pointerId: 1, clientX: 200, clientY: 262 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 310, clientY: 210 });
  expect(toolbar).toHaveClass("is-dragging");
  expect(toolbar.style.left).toBe("310px");
  expect(toolbar.style.top).toBe("210px");

  fireEvent.pointerUp(window, { pointerId: 1, clientX: 310, clientY: 210 });
  expect(toolbar).not.toHaveClass("is-dragging");
  expect(onOffsetChange).toHaveBeenCalledWith({ anchor: "top", dx: 110, dy: -52 });

  rerender(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 200, y: 262, placement: "top", alignment: "left" }}
      range={range}
      offset={{ anchor: "top", dx: 110, dy: -52 }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onOffsetChange={onOffsetChange}
    />,
  );
  expect(toolbar).toHaveAttribute("data-custom-offset", "true");

  fireEvent.doubleClick(dragBtn);
  expect(onOffsetChange).toHaveBeenLastCalledWith(null);
});

it("suspends from Top Layer when modal is open and guards Escape against bleeding behind modals", () => {
  const onDismiss = vi.fn();
  const { rerender } = render(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onDismiss={onDismiss}
    />,
  );

  // Without a modal open, Escape calls onDismiss.
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onDismiss).toHaveBeenCalledTimes(1);

  // When a modal dialog is open, Escape must not bleed through to dismiss the selection bar.
  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  document.body.append(modal);
  try {
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  } finally {
    modal.remove();
  }

  // When suspended, the toolbar is hidden from the Top Layer.
  rerender(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      suspended
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onDismiss={onDismiss}
    />,
  );
  expect(screen.queryByRole("toolbar")).toBeNull();
});

it("keeps DOM and Arrow keyboard order aligned with visual order (drag -> actions -> disable)", () => {
  render(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      speakEnabled
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onOffsetChange={vi.fn()}
      onRequestDisable={vi.fn()}
    />,
  );

  const toolbar = screen.getByRole("toolbar");
  const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button"));
  const labels = buttons.map((btn) => btn.getAttribute("aria-label") || btn.textContent?.trim());
  expect(labels).toEqual([
    "移动划词操作面板",
    "高亮",
    "注释",
    "翻译",
    "问 Agent",
    "朗读",
    "关闭划词操作面板",
  ]);

  // ArrowRight traverses sequentially through drag -> actions -> disable without visual jumps.
  buttons[0]?.focus();
  expect(document.activeElement).toBe(buttons[0]);
  fireEvent.keyDown(buttons[0]!, { key: "ArrowRight" });
  expect(document.activeElement).toBe(buttons[1]);
  fireEvent.keyDown(buttons[1]!, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(buttons[0]);
});

it("ignores hidden or closed aria-modal elements while still deferring to active visible modals", () => {
  const onDismiss = vi.fn();
  render(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onDismiss={onDismiss}
    />,
  );

  const hiddenAttr = document.createElement("div");
  hiddenAttr.setAttribute("aria-modal", "true");
  hiddenAttr.hidden = true;

  const displayNone = document.createElement("div");
  displayNone.setAttribute("aria-modal", "true");
  displayNone.style.display = "none";

  const ariaHidden = document.createElement("div");
  ariaHidden.setAttribute("aria-modal", "true");
  ariaHidden.setAttribute("aria-hidden", "true");

  const closedDialog = document.createElement("dialog");
  closedDialog.setAttribute("aria-modal", "true");

  document.body.append(hiddenAttr, displayNone, ariaHidden, closedDialog);
  try {
    // Hidden/inactive modals must NOT swallow Escape.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Opening the dialog makes it an active modal, which MUST take priority over Escape.
    closedDialog.setAttribute("open", "");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  } finally {
    hiddenAttr.remove();
    displayNone.remove();
    ariaHidden.remove();
    closedDialog.remove();
  }
});
