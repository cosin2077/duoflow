import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dismissToast, type Toast, ToastViewport, upsertToast } from "./page-toasts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ToastViewport", () => {
  it("limits visible notifications to three and can clear the collapsed stack with Escape", () => {
    const onClear = vi.fn();
    const items = [1, 2, 3, 4, 5].map((n) => ({
      id: String(n),
      kind: "info" as const,
      title: `通知 ${n}`,
    }));
    const { container } = render(
      <ToastViewport toasts={items} onDismiss={vi.fn()} onClear={onClear} />,
    );
    expect(container.querySelectorAll(".wa-page-toast")).toHaveLength(3);
    expect(screen.getByText("还有 2 条通知")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClear).toHaveBeenCalledOnce();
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

  it("uses alert for errors and keeps them persistent", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <ToastViewport toasts={[{ id: "e", kind: "error", title: "失败" }]} onDismiss={onDismiss} />,
    );
    expect(screen.getByRole("alert")).toHaveAttribute("aria-live", "assertive");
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
    vi.advanceTimersByTime(3_100);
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
    fireEvent.keyDown(document, { key: "Escape" });
    vi.advanceTimersByTime(120);
    expect(onDismiss).toHaveBeenCalledWith("b");
    expect(dismissToast([{ id: "a", key: "k", kind: "info", title: "A" }], "k")).toEqual([]);
  });
});
