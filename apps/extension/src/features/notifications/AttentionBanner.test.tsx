import "@testing-library/jest-dom/vitest";
import { createId } from "@duoflow/contracts";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../platform/i18n/I18nContext";
import { AttentionBanner } from "./AttentionBanner";
import type { BadgeAttentionItem } from "./run-notifications";

function makeItem(overrides: Partial<BadgeAttentionItem> = {}): BadgeAttentionItem {
  return {
    runId: createId("run"),
    conversationId: createId("conversation"),
    status: "failed",
    revision: 2,
    updatedAt: Date.now(),
    title: "检查 UoPeople 费用减免状态",
    summary: "工具调用超时",
    targetLabel: "portal.uopeople.edu",
    ...overrides,
  };
}

describe("AttentionBanner", () => {
  it("renders nothing when there are no unacknowledged attention items", () => {
    const { container } = render(
      <I18nProvider preference="zh-CN">
        <AttentionBanner items={[]} onInspect={vi.fn()} onDismiss={vi.fn()} />
      </I18nProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows single failed task title, detail, and wires View and Dismiss actions", () => {
    const item = makeItem();
    const onInspect = vi.fn();
    const onDismiss = vi.fn();
    render(
      <I18nProvider preference="zh-CN">
        <AttentionBanner items={[item]} onInspect={onInspect} onDismiss={onDismiss} />
      </I18nProvider>,
    );

    expect(screen.getByText("任务失败")).toBeInTheDocument();
    expect(screen.getByText("检查 UoPeople 费用减免状态")).toBeInTheDocument();
    expect(screen.getByText("工具调用超时 · portal.uopeople.edu")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "去查看" }));
    expect(onInspect).toHaveBeenCalledWith(item);

    fireEvent.click(screen.getByRole("button", { name: "忽略" }));
    expect(onDismiss).toHaveBeenCalledWith(item);
  });

  it("shows multi-item summary with View All and Dismiss All controls", () => {
    const first = makeItem({ status: "uncertain", title: "提交表单确认" });
    const second = makeItem({ status: "failed", title: "抓取报价" });
    const onViewAll = vi.fn();
    const onDismissAll = vi.fn();
    render(
      <I18nProvider preference="zh-CN">
        <AttentionBanner
          items={[first, second]}
          onInspect={vi.fn()}
          onViewAll={onViewAll}
          onDismiss={vi.fn()}
          onDismissAll={onDismissAll}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("2 个任务需要查看")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全部 (2)" }));
    expect(onViewAll).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "全部忽略" }));
    expect(onDismissAll).toHaveBeenCalledOnce();
  });
});
