import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageToastViewport } from "./page-toasts";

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
});
