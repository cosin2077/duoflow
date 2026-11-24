import { PRODUCT_NAME } from "@web-assist/brand";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageAgentFab } from "./PageAgentFab";
import { derivePageAgentLauncherState } from "./page-agent-launcher";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function pointer(target: Element | Window, type: string, x: number, y: number, id = 1) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: id });
  fireEvent(target, event);
}
function harness() {
  const onPositionChange = vi.fn();
  const onToggle = vi.fn();
  const onTools = vi.fn();
  const view = render(
    <PageAgentFab
      position={{ x: 24, y: 32 }}
      status={derivePageAgentLauncherState([])}
      expanded={false}
      hiddenTab={false}
      holdReady={false}
      onPositionChange={onPositionChange}
      onToggle={onToggle}
      onTools={onTools}
    />,
  );
  const button = screen.getByRole("button", { name: `打开 ${PRODUCT_NAME}` });
  return { ...view, onPositionChange, onToggle, onTools, button };
}

describe("native agent FAB", () => {
  it("anchors the status pill to the FAB and flags a near-top FAB so it cannot cover the heading band", () => {
    const view = render(
      <PageAgentFab
        position={{ x: 900, y: 700 }}
        status={derivePageAgentLauncherState([], undefined, {})}
        expanded={false}
        hiddenTab={false}
        holdReady={false}
        onPositionChange={vi.fn()}
        onToggle={vi.fn()}
        onTools={vi.fn()}
      />,
    );
    const anchor = view.container.querySelector(".wa-fab-anchor");
    // The pill lives inside the anchor: its coordinates are relative to the FAB, not the viewport.
    expect(anchor?.querySelector(".af-pill")).not.toBeNull();
    expect(anchor).not.toHaveAttribute("data-near-top");

    view.rerender(
      <PageAgentFab
        position={{ x: 900, y: 24 }}
        status={derivePageAgentLauncherState([], undefined, {})}
        expanded={false}
        hiddenTab={false}
        holdReady={false}
        onPositionChange={vi.fn()}
        onToggle={vi.fn()}
        onTools={vi.fn()}
      />,
    );
    const nearTop = view.container.querySelector(".wa-fab-anchor");
    expect(nearTop).toHaveAttribute("data-near-top");
    expect(nearTop?.querySelector(".af-pill")).not.toBeNull();
  });

  it("hides the pill while the panel is expanded", () => {
    const view = render(
      <PageAgentFab
        position={{ x: 900, y: 700 }}
        status={derivePageAgentLauncherState([], undefined, {})}
        expanded
        hiddenTab={false}
        holdReady={false}
        onPositionChange={vi.fn()}
        onToggle={vi.fn()}
        onTools={vi.fn()}
      />,
    );
    const pill = view.container.querySelector<HTMLElement>(".af-pill");
    expect(pill?.hidden).toBe(true);
  });

  it("keeps the visible pill inside the FAB anchor while a background task runs with the panel closed", () => {
    // Panel closed (expanded=false) and a non-empty label: the pill must render inside the anchor,
    // so its coordinates follow the FAB — never the viewport's top-left corner.
    const view = render(
      <PageAgentFab
        position={{ x: 900, y: 760 }}
        status={derivePageAgentLauncherState([], undefined, { pending: true })}
        expanded={false}
        hiddenTab={false}
        holdReady={false}
        onPositionChange={vi.fn()}
        onToggle={vi.fn()}
        onTools={vi.fn()}
      />,
    );
    const anchor = view.container.querySelector(".wa-fab-anchor");
    const pill = anchor?.querySelector<HTMLElement>(".af-pill");
    expect(pill).not.toBeNull();
    expect(pill?.hidden).toBe(false);
    expect(pill?.textContent).toContain("有任务被打断");
    // Anchor carries the FAB coordinates; the pill is a child, so it inherits that origin.
    expect(anchor).toHaveStyle({ left: "900px", top: "760px" });
    expect(anchor).not.toHaveAttribute("data-snapping");
    expect(anchor?.contains(pill ?? null)).toBe(true);
  });

  it("uses native keyboard activation and keeps the tools button independent", async () => {
    const { button, onToggle, onTools } = harness();
    const user = userEvent.setup();
    button.focus();
    await user.keyboard("{Enter}");
    expect(onToggle).toHaveBeenCalledOnce();
    await user.tab();
    expect(screen.getByRole("button", { name: "打开自定义工具设置" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onTools).toHaveBeenCalledOnce();
    expect(onToggle).toHaveBeenCalledOnce();
    expect(button).toHaveAttribute("aria-busy", "false");
  });

  it("ignores other pointers, snaps only after a completed drag and suppresses its residual click", () => {
    const { button, onPositionChange, onToggle } = harness();
    pointer(button, "pointerdown", 30, 40);
    pointer(window, "pointermove", 300, 500, 2);
    pointer(window, "pointerup", 300, 500, 2);
    expect(onPositionChange).not.toHaveBeenCalled();
    pointer(window, "pointermove", 70, 90);
    expect(button.parentElement).toHaveStyle({ left: "64px", top: "82px" });
    pointer(window, "pointerup", 70, 90);
    expect(onPositionChange).toHaveBeenCalledExactlyOnceWith({ x: 24, y: 82 });
    expect(button.parentElement).toHaveAttribute("data-snapping");
    fireEvent.click(button);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it.each(["pointercancel", "lostpointercapture", "blur"])(
    "rolls back %s without persisting or clicking",
    (type) => {
      const { button, onPositionChange, onToggle } = harness();
      pointer(button, "pointerdown", 30, 40);
      pointer(window, "pointermove", 300, 150);
      if (type === "blur") fireEvent(window, new Event("blur"));
      else pointer(type === "lostpointercapture" ? button : window, type, 300, 150);
      expect(button.parentElement).toHaveStyle({ left: "24px", top: "32px" });
      fireEvent.click(button);
      expect(onPositionChange).not.toHaveBeenCalled();
      expect(onToggle).not.toHaveBeenCalled();
    },
  );

  it("preserves a small native click and removes drag handlers on unmount", () => {
    const { button, onPositionChange, onToggle, unmount } = harness();
    pointer(button, "pointerdown", 30, 40);
    pointer(window, "pointermove", 31, 41);
    pointer(window, "pointerup", 31, 41);
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onPositionChange).not.toHaveBeenCalled();
    pointer(button, "pointerdown", 30, 40);
    pointer(window, "pointermove", 300, 150);
    unmount();
    pointer(window, "pointerup", 300, 150);
    expect(onPositionChange).not.toHaveBeenCalled();
  });
});
