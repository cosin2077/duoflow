import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleHookToolApprovalOverlay } from "./LifecycleHookToolApprovalOverlay";
import type { LifecycleHookToolApprovalRequestMessage } from "./lifecycle-hook-tool-approval";
import type { LifecycleHookToolApprovalSource } from "./lifecycle-hook-tool-approval-client";

const request: LifecycleHookToolApprovalRequestMessage = {
  type: "web-assist.lifecycle-hook-tool-approval.request",
  requestId: "lifecycle-hook-tool-approval:overlay-test",
  hookName: "测试 Hook",
  toolName: "get_page_text",
  toolDescription: "读取当前页面正文",
  origin: "https://example.test",
  arguments: { scope: "main" },
};

afterEach(cleanup);

describe("LifecycleHookToolApprovalOverlay", () => {
  it("keeps pending requests without rendering or focusing them after page dismissal", async () => {
    const decide = vi.fn(async () => true);
    const source: LifecycleHookToolApprovalSource = {
      subscribe(listener) {
        listener([request]);
        return () => undefined;
      },
      decide,
    };
    const onVisibilityChange = vi.fn();
    const view = render(
      <LifecycleHookToolApprovalOverlay source={source} onVisibilityChange={onVisibilityChange} />,
    );
    expect(screen.getByRole("alertdialog")).toBeVisible();
    view.rerender(
      <LifecycleHookToolApprovalOverlay
        source={source}
        enabled={false}
        onVisibilityChange={onVisibilityChange}
      />,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onVisibilityChange).toHaveBeenLastCalledWith(false);
    expect(decide).not.toHaveBeenCalled();
  });
  it("requires a browser-trusted input event before submitting a decision", () => {
    const decide = vi.fn(async () => true);
    const source: LifecycleHookToolApprovalSource = {
      subscribe(listener) {
        listener([request]);
        return () => undefined;
      },
      decide,
    };
    render(<LifecycleHookToolApprovalOverlay source={source} />);
    expect(screen.getByRole("alertdialog", { name: "页面脚本请求调用工具" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "允许这一次" }));
    expect(decide).not.toHaveBeenCalled();
  });
});
