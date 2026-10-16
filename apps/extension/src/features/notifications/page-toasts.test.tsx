import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dismissPageToast,
  type PageToast,
  PageToastViewport,
  upsertPageToast,
} from "./page-toasts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PageToastViewport", () => {
  it("dismisses after three seconds but pauses the countdown while hovered", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <PageToastViewport
        toasts={[{ id: "toast-1", kind: "success", title: "任务完成" }]}
        onDismiss={onDismiss}
      />,
    );
    const toast = screen.getByRole("status");

    vi.advanceTimersByTime(2_000);
    fireEvent.mouseEnter(toast);
    vi.advanceTimersByTime(5_000);
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.mouseLeave(toast);
    vi.advanceTimersByTime(999);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDismiss).toHaveBeenCalledWith("toast-1");
  });

  it("auto-dismisses non-persistent errors so they never block the page", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <PageToastViewport
        toasts={[{ id: "toast-error-2", kind: "error", title: "请求失败" }]}
        onDismiss={onDismiss}
      />,
    );
    vi.advanceTimersByTime(8_100);
    expect(onDismiss).toHaveBeenCalledWith("toast-error-2");
  });

  it("keeps persistent errors until dismissed and exposes one retry action", async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const onRetry = vi.fn(async () => undefined);
    render(
      <PageToastViewport
        toasts={[
          {
            id: "toast-error",
            key: "agent:run-1",
            kind: "error",
            title: "请求失败：连接模型超时",
            persistent: true,
            action: { label: "重试任务", onClick: onRetry },
          },
        ]}
        onDismiss={onDismiss}
      />,
    );

    vi.advanceTimersByTime(60_000);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重试任务" }));
    await vi.runAllTimersAsync();
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith("toast-error");
  });

  it("deduplicates by key, caps persistent notifications, and clears by key", () => {
    let toasts: PageToast[] = [
      { id: "1", key: "agent:1", kind: "error" as const, title: "一" },
      { id: "2", key: "agent:2", kind: "error" as const, title: "二" },
      { id: "3", key: "agent:3", kind: "error" as const, title: "三" },
      { id: "4", key: "agent:4", kind: "error" as const, title: "四" },
    ];
    toasts = upsertPageToast(toasts, {
      id: "2-new",
      key: "agent:2",
      kind: "error",
      title: "二（更新）",
    });
    expect(toasts).toHaveLength(4);
    expect(toasts.map(({ title }) => title)).toEqual(["一", "三", "四", "二（更新）"]);

    toasts = upsertPageToast(toasts, {
      id: "5",
      key: "agent:5",
      kind: "error",
      title: "五",
    });
    expect(toasts.map(({ title }) => title)).toEqual(["三", "四", "二（更新）", "五"]);
    expect(dismissPageToast(toasts, "agent:5")).toHaveLength(3);
  });
});
