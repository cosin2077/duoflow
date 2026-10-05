import "@testing-library/jest-dom/vitest";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deepActiveElement } from "./ui-root";
import { useManagedDialog } from "./use-managed-dialog";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function DialogHarness() {
  const [open, setOpen] = useState(false);
  const dialogRef = useManagedDialog<HTMLDivElement>(() => setOpen(false), "input", open);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开对话框
      </button>
      {open ? (
        <div ref={dialogRef} role="dialog" aria-label="测试对话框">
          <input aria-label="第一个控件" />
          <button type="button">最后一个控件</button>
        </div>
      ) : null}
    </>
  );
}

function NestedDialogHarness() {
  const [outerOpen, setOuterOpen] = useState(false);
  const [innerOpen, setInnerOpen] = useState(false);
  const outerRef = useManagedDialog<HTMLDivElement>(
    () => {
      setInnerOpen(false);
      setOuterOpen(false);
    },
    '[aria-label="打开内层对话框"]',
    outerOpen,
  );
  const innerRef = useManagedDialog<HTMLDivElement>(
    () => setInnerOpen(false),
    '[aria-label="关闭内层对话框"]',
    innerOpen,
  );

  return (
    <>
      <button type="button" onClick={() => setOuterOpen(true)}>
        打开外层对话框
      </button>
      <button type="button">背景控件</button>
      {outerOpen ? (
        <div ref={outerRef} role="dialog" aria-label="外层对话框" aria-modal="true">
          <button type="button" aria-label="打开内层对话框" onClick={() => setInnerOpen(true)}>
            打开内层
          </button>
          <button type="button" aria-label="关闭外层对话框" onClick={() => setOuterOpen(false)}>
            关闭外层
          </button>
          {innerOpen ? (
            <div ref={innerRef} role="dialog" aria-label="内层对话框" aria-modal="true">
              <button type="button" aria-label="关闭内层对话框" onClick={() => setInnerOpen(false)}>
                关闭内层
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

describe("useManagedDialog", () => {
  it("traps focus and restores the trigger inside an open ShadowRoot", async () => {
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const mount = document.createElement("div");
    shadowRoot.append(mount);
    document.body.append(host);
    render(<DialogHarness />, { container: mount });

    const view = within(mount);
    const trigger = view.getByRole("button", { name: "打开对话框" });
    trigger.focus();
    await userEvent.click(trigger);

    const first = view.getByRole("textbox", { name: "第一个控件" });
    const last = view.getByRole("button", { name: "最后一个控件" });
    const dialog = view.getByRole("dialog", { name: "测试对话框" });
    await waitFor(() => expect(deepActiveElement(document)).toBe(first));

    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(deepActiveElement(document)).toBe(first);

    first.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(deepActiveElement(document)).toBe(last);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(view.queryByRole("dialog")).not.toBeInTheDocument());
    expect(deepActiveElement(document)).toBe(trigger);
  });

  it("keeps nested modal background inert and restores each trigger", async () => {
    const user = userEvent.setup();
    render(<NestedDialogHarness />);

    const outerTrigger = screen.getByRole("button", { name: "打开外层对话框" });
    const background = screen.getByRole("button", { name: "背景控件" });
    await user.click(outerTrigger);
    expect(screen.getByRole("dialog", { name: "外层对话框" })).toBeInTheDocument();
    const innerTrigger = screen.getByRole("button", { name: "打开内层对话框" });
    const outerClose = screen.getByRole("button", { name: "关闭外层对话框" });
    expect(background.inert).toBe(true);

    await user.click(innerTrigger);
    const inner = screen.getByRole("dialog", { name: "内层对话框" });
    expect(outerClose.inert).toBe(true);

    await user.click(screen.getByRole("button", { name: "关闭内层对话框" }));
    await waitFor(() => expect(inner).not.toBeInTheDocument());
    expect(outerClose.inert).toBeFalsy();
    expect(background.inert).toBe(true);
    expect(innerTrigger).toHaveFocus();

    await user.click(outerClose);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "外层对话框" })).not.toBeInTheDocument(),
    );
    expect(background.inert).toBeFalsy();
    expect(outerTrigger).toHaveFocus();
  });

  it("does not replace a user-selected control when the opening focus frame runs", async () => {
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frame = callback;
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    render(<DialogHarness />);
    fireEvent.click(screen.getByRole("button", { name: "打开对话框" }));
    const chosen = screen.getByRole("button", { name: "最后一个控件" });
    chosen.focus();
    act(() => frame?.(0));
    expect(chosen).toHaveFocus();
  });

  it("routes one Escape to the newest dialog across separate Shadow roots", async () => {
    const mounts = Array.from({ length: 2 }, () => {
      const host = document.createElement("div");
      const shadow = host.attachShadow({ mode: "open" });
      const mount = document.createElement("div");
      shadow.append(mount);
      document.body.append(host);
      return mount;
    });
    for (const mount of mounts) render(<DialogHarness />, { container: mount });
    for (const mount of mounts)
      fireEvent.click(within(mount).getByRole("button", { name: "打开对话框" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(within(mounts[1] as HTMLElement).queryByRole("dialog")).toBeNull();
    expect(within(mounts[0] as HTMLElement).getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(within(mounts[0] as HTMLElement).queryByRole("dialog")).toBeNull();
  });

  it("lets the top dialog handle Escape before close and ignores IME Escape", () => {
    const close = vi.fn();
    const escapeHandler = vi.fn();
    function Custom() {
      const ref = useManagedDialog<HTMLDivElement>(close, "input", { onEscape: escapeHandler });
      return (
        <div ref={ref} role="dialog">
          <input aria-label="editor" />
        </div>
      );
    }
    render(<Custom />);
    const editor = screen.getByLabelText("editor");
    fireEvent.keyDown(editor, { key: "Escape", isComposing: true });
    expect(escapeHandler).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(escapeHandler).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it("cancels an outer pending focus frame when a nested modal opens", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      nextFrame += 1;
      frames.set(nextFrame, callback);
      return nextFrame;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((frame) => {
      frames.delete(frame);
    });
    const user = userEvent.setup();
    render(<NestedDialogHarness />);

    await user.click(screen.getByRole("button", { name: "打开外层对话框" }));
    const innerTrigger = screen.getByRole("button", { name: "打开内层对话框" });
    await user.click(innerTrigger);
    await user.click(screen.getByRole("button", { name: "关闭内层对话框" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "内层对话框" })).toBeNull());

    act(() => {
      for (const [frame, callback] of frames) {
        frames.delete(frame);
        callback(0);
      }
    });
    expect(innerTrigger).toHaveFocus();
  });
});
