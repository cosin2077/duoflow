import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dismissToast,
  resolvePageToastPlacement,
  type Toast,
  ToastViewport,
  upsertToast,
} from "./page-toasts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ToastViewport", () => {
  it("routes page placement independently from notification ownership", () => {
    expect(resolvePageToastPlacement(true, false)).toBe("page-panel");
    expect(resolvePageToastPlacement(true, true)).toBe("page-panel");
    expect(resolvePageToastPlacement(false, true)).toBe("page-mini");
    expect(resolvePageToastPlacement(false, false)).toBe("page");
  });

  it.each([
    ["success", 3000],
    ["info", 4000],
    ["warning", 6000],
  ] as const)("expires %s after %i ms without an action", (kind, duration) => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastViewport toasts={[{ id: kind, kind, title: kind }]} onDismiss={onDismiss} />,
    );
    expect(container.querySelector(".wa-page-toast-progress")).not.toBeNull();
    act(() => vi.advanceTimersByTime(duration - 1));
    expect(container.querySelector(".is-leaving")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector(".is-leaving")).not.toBeNull();
    act(() => vi.advanceTimersByTime(300));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith(kind);
  });

  it("keeps a warning that carries an action resident, matching the baseline", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastViewport
        toasts={[
          {
            id: "warning-action",
            kind: "warning",
            title: "需要确认",
            action: { label: "确认", onClick() {} },
          },
        ]}
        onDismiss={onDismiss}
      />,
    );
    expect(container.querySelector(".wa-page-toast-progress")).toBeNull();
    act(() => vi.advanceTimersByTime(60_000));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("stacks concurrent side-panel notifications with countdowns and dismisses them independently or on expiry", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    function Host() {
      const [items, setItems] = useState<Toast[]>(
        [1, 2, 3, 4, 5].map((n) => ({ id: String(n), kind: "success", title: `通知 ${n}` })),
      );
      return (
        <ToastViewport
          toasts={items}
          placement="sidepanel"
          onDismiss={(id) => {
            onDismiss(id);
            setItems((current) => current.filter((toast) => toast.id !== id));
          }}
        />
      );
    }
    const { container } = render(<Host />);
    const stack = container.querySelector(".wa-toast-placement-sidepanel") as HTMLElement;
    expect(stack.querySelectorAll(".wa-page-toast")).toHaveLength(3);
    expect(within(stack).getByText("还有 2 条通知")).toBeInTheDocument();
    expect(stack.querySelectorAll(".wa-page-toast-progress")).toHaveLength(3);
    for (const toast of stack.querySelectorAll(".wa-page-toast")) {
      expect(toast.querySelectorAll(".wa-page-toast-controls button")).toHaveLength(1);
      expect(toast.querySelector(".wa-page-toast-close")).not.toBeNull();
    }

    fireEvent.click(within(stack).getByRole("button", { name: "关闭通知：通知 5" }));
    act(() => vi.advanceTimersByTime(300));

    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("5");
    expect(stack.querySelectorAll(".wa-page-toast")).toHaveLength(3);
    expect(within(stack).getByText("还有 1 条通知")).toBeInTheDocument();
    expect(within(stack).getByText("通知 2")).toBeInTheDocument();
    expect(within(stack).getByText("通知 3")).toBeInTheDocument();
    expect(within(stack).getByText("通知 4")).toBeInTheDocument();
    expect(within(stack).queryByText("通知 5")).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(2700));
    act(() => vi.advanceTimersByTime(300));
    expect(onDismiss).toHaveBeenCalledTimes(5);
    expect(container.querySelector(".wa-page-toasts")).toBeNull();
  });

  it("does not expire loading notifications or focus them on arrival", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastViewport
        toasts={[{ id: "load", kind: "loading", title: "加载中" }]}
        onDismiss={onDismiss}
      />,
    );
    act(() => vi.advanceTimersByTime(60_000));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(container.querySelector(".wa-page-toast-progress")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps a title duplicate newest in the rendered stack", () => {
    const a: Toast = { id: "a", kind: "info", title: "重复" };
    const b: Toast = { id: "b", kind: "error", title: "失败" };
    const { container, rerender } = render(<ToastViewport toasts={[a, b]} onDismiss={vi.fn()} />);
    rerender(<ToastViewport toasts={upsertToast([a, b], a)} onDismiss={vi.fn()} />);
    expect(
      [...container.querySelectorAll(".wa-page-toast")].map((row) =>
        row.getAttribute("data-toast-id"),
      ),
    ).toEqual(["b", "a"]);
  });

  it("preserves the exact countdown when the page placement remounts in the panel", () => {
    vi.useFakeTimers();
    const clock = new WeakMap<Toast, number>();
    const toast: Toast = { id: "move", kind: "success", title: "已保存" };
    const onDismiss = vi.fn();
    const first = render(<ToastViewport toasts={[toast]} onDismiss={onDismiss} clock={clock} />);
    act(() => vi.advanceTimersByTime(2000));
    first.unmount();
    const { container } = render(
      <ToastViewport toasts={[toast]} onDismiss={onDismiss} clock={clock} placement="page-panel" />,
    );
    act(() => vi.advanceTimersByTime(999));
    expect(container.querySelector(".is-leaving")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector(".is-leaving")).not.toBeNull();
    act(() => vi.advanceTimersByTime(300));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("move");
  });

  it("expires hidden overflow entries on schedule and never resurrects them", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    function Host() {
      const [items, setItems] = useState<Toast[]>(
        [1, 2, 3, 4, 5].map((n) => ({ id: String(n), kind: "success", title: `通知 ${n}` })),
      );
      return (
        <ToastViewport
          toasts={items}
          onDismiss={(id) => {
            onDismiss(id);
            setItems((current) => current.filter((toast) => toast.id !== id));
          }}
        />
      );
    }
    const { container } = render(<Host />);
    expect(screen.getByText("还有 2 条通知")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(3000));
    expect(onDismiss).toHaveBeenCalledTimes(5);
    act(() => vi.advanceTimersByTime(300));
    expect(container.querySelector(".wa-page-toasts")).toBeNull();
    act(() => vi.advanceTimersByTime(10_000));
    expect(onDismiss).toHaveBeenCalledTimes(5);
    expect(container.querySelector(".wa-page-toasts")).toBeNull();
  });

  it("accepts a fresh same-key event during the previous notification's exit", () => {
    vi.useFakeTimers();
    function Host() {
      const [items, setItems] = useState<Toast[]>([
        { id: "old", key: "save", kind: "error", title: "旧错误" },
      ]);
      return (
        <>
          <button
            type="button"
            onClick={() =>
              setItems((current) =>
                upsertToast(current, { id: "new", key: "save", kind: "error", title: "新错误" }),
              )
            }
          >
            再次触发
          </button>
          <ToastViewport
            toasts={items}
            onDismiss={(id) => setItems((current) => current.filter((toast) => toast.id !== id))}
          />
        </>
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "关闭通知：旧错误" }));
    fireEvent.click(screen.getByRole("button", { name: "再次触发" }));
    expect(screen.getByText("旧错误").closest(".wa-page-toast")).toHaveClass("is-leaving");
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByText("旧错误")).not.toBeInTheDocument();
    expect(screen.getByText("新错误")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText("新错误")).toBeInTheDocument();
  });

  it("finishes the oldest row's full exit before admitting a fourth row", () => {
    vi.useFakeTimers();
    const items: Toast[] = [1, 2, 3, 4, 5].map((n) => ({
      id: String(n),
      kind: "error",
      title: `通知 ${n}`,
    }));
    const onDismiss = vi.fn();
    const { container, rerender, unmount } = render(
      <ToastViewport toasts={items.slice(0, 3)} onDismiss={onDismiss} />,
    );
    rerender(<ToastViewport toasts={items.slice(0, 4)} onDismiss={onDismiss} />);
    expect(container.querySelectorAll(".wa-page-toast")).toHaveLength(3);
    expect(screen.getByText("通知 1").closest(".wa-page-toast")).toHaveClass("is-leaving");
    act(() => vi.advanceTimersByTime(139));
    expect(container.querySelector(".is-collapsing")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector(".wa-page-toast-row")).toHaveClass("is-collapsing");
    act(() => vi.advanceTimersByTime(160));
    expect(screen.queryByText("通知 1")).not.toBeInTheDocument();
    expect(screen.getByText("通知 4")).toBeInTheDocument();
    expect(screen.getByText("还有 1 条通知")).toBeInTheDocument();
    rerender(<ToastViewport toasts={items} onDismiss={onDismiss} />);
    act(() => vi.advanceTimersByTime(300));
    expect(container.querySelectorAll(".wa-page-toast")).toHaveLength(3);
    expect(screen.getByText("还有 2 条通知")).toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("settles rapid staggered arrivals to the latest three after overlapping exits", () => {
    vi.useFakeTimers();
    const items: Toast[] = [1, 2, 3, 4, 5].map((n) => ({
      id: String(n),
      kind: "error",
      title: `通知 ${n}`,
    }));
    const onDismiss = vi.fn();
    const { container, rerender } = render(<ToastViewport toasts={[]} onDismiss={onDismiss} />);
    for (let count = 1; count <= 5; count++) {
      rerender(<ToastViewport toasts={items.slice(0, count)} onDismiss={onDismiss} />);
      act(() => vi.advanceTimersByTime(90));
    }
    act(() => vi.advanceTimersByTime(1000));
    expect(
      [...container.querySelectorAll(".wa-page-toast")].map((row) =>
        row.getAttribute("data-toast-id"),
      ),
    ).toEqual(["3", "4", "5"]);
    expect(screen.getByText("还有 2 条通知")).toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("retains externally removed notifications until their exit completes without moving unrelated focus", () => {
    vi.useFakeTimers();
    const items: Toast[] = [{ id: "e", kind: "error", title: "失败" }];
    const { rerender } = render(
      <>
        <input aria-label="页面输入" />
        <ToastViewport toasts={items} onDismiss={vi.fn()} />
      </>,
    );
    const input = screen.getByRole("textbox");
    input.focus();
    rerender(
      <>
        <input aria-label="页面输入" />
        <ToastViewport toasts={[]} onDismiss={vi.fn()} />
      </>,
    );
    expect(screen.getByText("失败").closest(".wa-page-toast")).toHaveClass("is-leaving");
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByText("失败")).not.toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it("combines hover, focus and visibility pauses rather than resuming on the first cleared condition", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastViewport
        toasts={[{ id: "w", kind: "warning", title: "警告" }]}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("警告");
    const stack = container.querySelector("section") as HTMLElement;
    act(() => vi.advanceTimersByTime(5500));
    fireEvent.mouseEnter(stack);
    const close = screen.getByRole("button");
    act(() => close.focus());
    fireEvent.mouseLeave(stack);
    act(() => vi.advanceTimersByTime(10_000));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => close.blur());
    act(() => vi.advanceTimersByTime(499));
    expect(container.querySelector(".is-leaving")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector(".is-leaving")).not.toBeNull();
    act(() => vi.advanceTimersByTime(300));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("w");
  });
  it("limits visible notifications to three and Escape closes only the newest notification", () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    const onDismiss = vi.fn();
    const items = [1, 2, 3, 4, 5].map((n) => ({
      id: String(n),
      kind: "info" as const,
      title: `通知 ${n}`,
    }));
    const { container } = render(
      <ToastViewport toasts={items} onDismiss={onDismiss} onClear={onClear} />,
    );
    expect(container.querySelectorAll(".wa-page-toast")).toHaveLength(3);
    expect(screen.getByText("还有 2 条通知")).toBeInTheDocument();
    const clear = screen.getByRole("button", { name: "全部清除" });
    clear.focus();
    fireEvent.keyDown(clear, { key: "Escape" });
    act(() => vi.advanceTimersByTime(300));
    expect(onClear).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("5");
  });

  it("clears the collapsed stack by pointer activation", () => {
    const onClear = vi.fn();
    const items = [1, 2, 3, 4].map((n) => ({
      id: String(n),
      kind: "info" as const,
      title: `通知 ${n}`,
    }));
    render(<ToastViewport toasts={items} onDismiss={vi.fn()} onClear={onClear} />);
    fireEvent.click(screen.getByRole("button", { name: "全部清除" }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it("lets users inspect and dismiss older persistent notifications individually", () => {
    const onDismiss = vi.fn();
    const items = [1, 2, 3, 4, 5].map((n) => ({
      id: String(n),
      kind: "error" as const,
      title: `错误 ${n}`,
    }));
    render(<ToastViewport toasts={items} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button", { name: "查看" }));
    const older = screen.getByRole("list", { name: "较早的通知" });
    expect(older).toHaveTextContent("错误 1");
    expect(older).toHaveTextContent("错误 2");
    fireEvent.click(within(older).getByRole("button", { name: "关闭通知：错误 1" }));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("1");
  });

  it("deduplicates identical kind and title with a count and moves it to the newest position", () => {
    const a: Toast = { id: "a", kind: "success", title: "完成" };
    const b: Toast = { id: "b", kind: "info", title: "信息" };
    const list = upsertToast(upsertToast([a], b), { id: "c", kind: "success", title: "完成" });
    expect(list.map((item) => item.title)).toEqual(["信息", "完成"]);
    expect(list[1]).toMatchObject({ id: "a", count: 2 });
  });

  it("replaces a loading toast with the same key in place", () => {
    const loading: Toast = { id: "load", key: "save", kind: "loading", title: "正在保存…" };
    const updated = upsertToast([loading], {
      id: "done",
      key: "save",
      kind: "success",
      title: "已保存",
    });
    expect(updated).toEqual([{ id: "load", key: "save", kind: "success", title: "已保存" }]);
    render(<ToastViewport toasts={updated} onDismiss={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("已保存");
  });

  it("crossfades a keyed loading result in place", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const loading: Toast = { id: "load", key: "save", kind: "loading", title: "正在保存…" };
    const { rerender, container } = render(
      <ToastViewport toasts={[loading]} onDismiss={onDismiss} />,
    );
    act(() =>
      rerender(
        <ToastViewport
          toasts={[{ ...loading, kind: "success", title: "已保存" }]}
          onDismiss={onDismiss}
        />,
      ),
    );
    expect(container.querySelector(".wa-page-toast-copy")).toHaveClass("is-updating");
    expect(container.querySelector(".wa-page-toast-previous")).toHaveTextContent("正在保存…");
    act(() => vi.advanceTimersByTime(120));
    expect(container.querySelector(".wa-page-toast-copy")).not.toHaveClass("is-updating");
  });

  it("uses alert for errors and keeps them persistent", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <ToastViewport toasts={[{ id: "e", kind: "error", title: "失败" }]} onDismiss={onDismiss} />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("aria-live", "assertive");
    expect(alert).toHaveAttribute("aria-atomic", "true");
    vi.advanceTimersByTime(60_000);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("pauses all timers while the stack is hovered and while the document is hidden", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastViewport
        toasts={[{ id: "t", kind: "success", title: "Done" }]}
        onDismiss={onDismiss}
      />,
    );
    const stack = container.querySelector("section");
    expect(stack).not.toBeNull();
    vi.advanceTimersByTime(2_000);
    fireEvent.mouseEnter(stack as HTMLElement);
    vi.advanceTimersByTime(5_000);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.mouseLeave(stack as HTMLElement);
    act(() => vi.advanceTimersByTime(1000));
    act(() => vi.advanceTimersByTime(300));
    expect(onDismiss).toHaveBeenCalledOnce();

    onDismiss.mockClear();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const second = render(
      <ToastViewport
        toasts={[{ id: "t2", kind: "success", title: "Again" }]}
        onDismiss={onDismiss}
      />,
    );
    fireEvent(document, new Event("visibilitychange"));
    vi.advanceTimersByTime(5_000);
    expect(onDismiss).not.toHaveBeenCalled();
    hidden.mockRestore();
    second.unmount();
  });

  it("keeps the progress animation offset continuous across hover pause and resume", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <ToastViewport
        toasts={[{ id: "continuous", kind: "success", title: "已保存" }]}
        onDismiss={onDismiss}
      />,
    );
    const stack = container.querySelector("section") as HTMLElement;
    const progress = container.querySelector(".wa-page-toast-progress i") as HTMLElement;
    act(() => vi.advanceTimersByTime(800));
    const elapsed = progress.style.getPropertyValue("--wa-toast-elapsed");

    fireEvent.mouseEnter(stack);
    expect(progress.style.animationPlayState).toBe("paused");
    act(() => vi.advanceTimersByTime(1500));
    fireEvent.mouseLeave(stack);

    expect(container.querySelector(".wa-page-toast-progress i")).toBe(progress);
    expect(progress.style.getPropertyValue("--wa-toast-elapsed")).toBe(elapsed);
    expect(progress.style.animationPlayState).toBe("running");
    act(() => vi.advanceTimersByTime(2199));
    expect(container.querySelector(".is-leaving")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector(".is-leaving")).not.toBeNull();
    act(() => vi.advanceTimersByTime(300));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith("continuous");
  });

  it("dismisses the newest toast with Escape", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <ToastViewport
        toasts={[
          { id: "a", kind: "info", title: "A" },
          { id: "b", kind: "info", title: "B" },
        ]}
        onDismiss={onDismiss}
      />,
    );
    const close = screen.getByRole("button", { name: "关闭通知：B" });
    close.focus();
    fireEvent.keyDown(close, { key: "Escape" });
    act(() => vi.advanceTimersByTime(300));
    expect(onDismiss).toHaveBeenCalledWith("b");
    expect(dismissToast([{ id: "a", key: "k", kind: "info", title: "A" }], "k")).toEqual([]);
  });

  it("does not handle Escape from a page input or after another handler prevented it", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const onClear = vi.fn();
    render(
      <>
        <input aria-label="网页搜索" />
        <ToastViewport
          toasts={[
            { id: "a", kind: "info", title: "A" },
            { id: "b", kind: "info", title: "B" },
            { id: "c", kind: "info", title: "C" },
            { id: "d", kind: "info", title: "D" },
          ]}
          onDismiss={onDismiss}
          onClear={onClear}
        />
      </>,
    );
    fireEvent.keyDown(screen.getByRole("textbox", { name: "网页搜索" }), { key: "Escape" });
    const close = screen.getByRole("button", { name: "关闭通知：D" });
    const prevented = createEvent.keyDown(close, { key: "Escape" });
    prevented.preventDefault();
    fireEvent(close, prevented);
    vi.advanceTimersByTime(500);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(onClear).not.toHaveBeenCalled();
  });

  it("moves focus to a neighboring dismiss control when a focused toast closes", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <>
        <input aria-label="触发输入" />
        <ToastViewport
          toasts={[
            { id: "a", kind: "info", title: "A" },
            { id: "b", kind: "info", title: "B" },
          ]}
          onDismiss={onDismiss}
        />
      </>,
    );
    const firstClose = screen.getByRole("button", { name: "关闭通知：A" });
    firstClose.focus();
    fireEvent.click(firstClose);
    act(() => vi.advanceTimersByTime(320));
    expect(onDismiss).toHaveBeenCalledWith("a");
    expect(screen.getByRole("button", { name: "关闭通知：B" })).toHaveFocus();
  });

  it("returns focus to its trigger when the last focused toast closes", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <>
        <input aria-label="打开通知的输入框" />
        <ToastViewport
          toasts={[{ id: "only", kind: "success", title: "完成" }]}
          onDismiss={onDismiss}
        />
      </>,
    );
    const trigger = screen.getByRole("textbox", { name: "打开通知的输入框" });
    trigger.focus();
    const close = screen.getByRole("button", { name: "关闭通知：完成" });
    close.focus();
    fireEvent.click(close);
    act(() => vi.advanceTimersByTime(300));
    expect(trigger).toHaveFocus();
  });

  it("returns focus to the side-panel composer when its last toast closes", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <>
        <textarea id="wa-agent-composer" aria-label="给 Agent 的指令" />
        <ToastViewport
          toasts={[{ id: "only", kind: "info", title: "信息" }]}
          onDismiss={onDismiss}
        />
      </>,
    );
    const close = screen.getByRole("button", { name: "关闭通知：信息" });
    close.focus();
    fireEvent.click(close);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveFocus();
  });

  it("shows a stable-id toast again after it was closed and re-sent", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    function Host() {
      const [items, setItems] = useState<Toast[]>([
        { id: "settings:invalid", kind: "error", title: "设置无效" },
      ]);
      return (
        <>
          <button
            type="button"
            onClick={() =>
              setItems((current) =>
                upsertToast(current, { id: "settings:invalid", kind: "error", title: "设置无效" }),
              )
            }
          >
            重新触发
          </button>
          <ToastViewport
            toasts={items}
            onDismiss={(id) => {
              onDismiss(id);
              setItems((current) => dismissToast(current, id));
            }}
          />
        </>
      );
    }
    render(<Host />);

    fireEvent.click(screen.getByRole("button", { name: "关闭通知：设置无效" }));
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByText("设置无效")).not.toBeInTheDocument();

    // Same id, new event: it must render again rather than stay suppressed.
    fireEvent.click(screen.getByRole("button", { name: "重新触发" }));
    expect(screen.getByText("设置无效")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭通知：设置无效" })).toBeInTheDocument();
  });

  it("keeps suppressing a still-listed toast after its exit finishes", () => {
    vi.useFakeTimers();
    function Host() {
      const [items, setItems] = useState<Toast[]>([
        { id: "stuck", kind: "error", title: "仍然在列表里" },
      ]);
      return <ToastViewport toasts={items} onDismiss={() => setItems((current) => current)} />;
    }
    const { container } = render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "关闭通知：仍然在列表里" }));
    act(() => vi.advanceTimersByTime(300));
    // The data layer never removed it; it must not pop back into the stack.
    expect(container.querySelector(".wa-page-toast")).toBeNull();
  });

  it("coalesces keyless duplicates by kind, title, and description while keeping distinct descriptions separate", () => {
    let items: Toast[] = [];
    items = upsertToast(items, {
      id: "t1",
      kind: "success",
      title: "后台任务已完成",
      description: "t3.1002047.xyz",
    });
    items = upsertToast(items, {
      id: "t2",
      kind: "success",
      title: "后台任务已完成",
      description: "t3.1002047.xyz",
    });
    items = upsertToast(items, {
      id: "t3",
      kind: "success",
      title: "后台任务已完成",
      description: "github.com",
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "t1",
      title: "后台任务已完成",
      description: "t3.1002047.xyz",
      count: 2,
    });
    expect(items[1]).toMatchObject({
      id: "t3",
      title: "后台任务已完成",
      description: "github.com",
    });
    expect(items[1]?.count).toBeUndefined();
  });

  it("renders count badges and descriptions inside the expanded older-notification list", () => {
    const items: Toast[] = [
      {
        id: "1",
        kind: "success",
        title: "后台任务已完成",
        description: "t3.1002047.xyz",
        count: 4,
      },
      { id: "2", kind: "info", title: "通知 2" },
      { id: "3", kind: "info", title: "通知 3" },
      { id: "4", kind: "info", title: "通知 4" },
    ];
    const { container } = render(<ToastViewport toasts={items} onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "查看" }));
    const olderList = screen.getByRole("list", { name: "较早的通知" });
    expect(within(olderList).getByText("后台任务已完成")).toBeInTheDocument();
    expect(within(olderList).getByText("×4")).toBeInTheDocument();
    expect(within(olderList).getByText("t3.1002047.xyz")).toBeInTheDocument();
    expect(container.querySelector(".wa-page-toast-previous")).toBeNull();
  });

  it("does not mask the description with previous-title overlay when only count increments", () => {
    const first: Toast = {
      id: "bg-1",
      kind: "success",
      title: "后台任务已完成",
      description: "t3.1002047.xyz",
    };
    const { container, rerender } = render(<ToastViewport toasts={[first]} onDismiss={vi.fn()} />);
    rerender(
      <ToastViewport
        toasts={upsertToast([first], {
          kind: "success",
          title: "后台任务已完成",
          description: "t3.1002047.xyz",
        })}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText("×2")).toBeInTheDocument();
    expect(screen.getByText("t3.1002047.xyz")).toBeInTheDocument();
    expect(container.querySelector(".wa-page-toast-previous")).toBeNull();
  });
});
