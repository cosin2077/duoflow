import "@testing-library/jest-dom/vitest";
import { createId } from "@duoflow/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationMenu } from "./ConversationMenu";

afterEach(cleanup);
it("renders the full cleaned history title while preserving stored title", () => {
  const stored = "## **这是超过九个字的完整历史会话名称";
  render(
    <ConversationMenu
      conversations={[{ runId: createId("run"), title: stored, status: "completed", updatedAt: 1 }]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "工作台" }));
  const title = screen.getByText("这是超过九个字的完整历史会话名称");
  expect(title).toHaveAttribute("title", "这是超过九个字的完整历史会话名称");
  expect(screen.getByRole("menuitem", { name: `切换到 ${stored}` })).toContainElement(title);
});

it("keeps the side panel running marker and prioritizes unsaved status", () => {
  const runningId = createId("run");
  const unsavedId = createId("run");
  render(
    <ConversationMenu
      sidepanel
      triggerLabel="打开历史会话"
      conversations={[
        { runId: runningId, title: "运行中的会话", status: "running", updatedAt: 2 },
        {
          runId: unsavedId,
          title: "待保存会话",
          status: "completed",
          storageStatus: "dirty",
          updatedAt: 1,
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "打开历史会话" }));
  expect(screen.getByRole("img", { name: "运行中" })).toBeInTheDocument();
  expect(screen.getByText("· 未保存")).toBeInTheDocument();
});

it("groups side panel history into one sticky band per calendar day", () => {
  const today = Date.now();
  const yesterday = today - 86_400_000;
  const first = createId("run");
  const second = createId("run");
  const third = createId("run");
  const { container } = render(
    <ConversationMenu
      sidepanel
      triggerLabel="打开历史会话"
      conversations={[
        { runId: first, title: "今天的会话", status: "completed", updatedAt: today },
        { runId: second, title: "昨天晚些时候", status: "completed", updatedAt: yesterday },
        { runId: third, title: "昨天早上", status: "completed", updatedAt: yesterday - 3_600_000 },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "打开历史会话" }));

  // Each day owns a group so one day's sticky header cannot park on top of the next day's.
  const groups = [...container.querySelectorAll(".wa-r9-history-group")];
  expect(groups).toHaveLength(2);
  for (const group of groups) {
    expect(group.querySelector(".wa-r9-history-day")).not.toBeNull();
  }
  expect(groups[0]?.querySelectorAll(".wa-conversation-row")).toHaveLength(1);
  expect(groups[1]?.querySelectorAll(".wa-conversation-row")).toHaveLength(2);

  // The per-row clock survives hover: it used to be hidden on purpose, which is what left rows
  // with no time cue at all once the date band scrolled away.
  const clock = container.querySelector(".wa-conversation-time");
  expect(clock?.textContent).toMatch(/^\d{2}:\d{2}$/);
});

it("renders a dedicated pinned group and disables pinning beyond 5 conversations", () => {
  const today = Date.now();
  const onPin = vi.fn();
  const pinnedIds = Array.from({ length: 5 }, () => createId("run"));
  const unpinnedId = createId("run");
  const { container } = render(
    <ConversationMenu
      sidepanel
      triggerLabel="打开历史会话"
      onPin={onPin}
      conversations={[
        ...pinnedIds.map((runId, index) => ({
          runId,
          title: `置顶会话 ${index + 1}`,
          status: "completed" as const,
          updatedAt: today - index * 1_000,
          pinnedAt: today + (5 - index) * 1_000,
        })),
        {
          runId: unpinnedId,
          title: "普通会话",
          status: "completed",
          updatedAt: today,
        },
      ]}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "打开历史会话" }));
  const groups = [...container.querySelectorAll(".wa-r9-history-group")];
  expect(groups).toHaveLength(2);
  expect(groups[0]?.querySelector(".wa-r9-history-day")?.textContent).toContain("置顶 · 5/5");
  expect(groups[0]?.querySelectorAll(".wa-conversation-row")).toHaveLength(5);
  expect(groups[1]?.querySelectorAll(".wa-conversation-row")).toHaveLength(1);

  // Unpinned 6th conversation shows disabled limit state in ActionMenu.
  fireEvent.click(screen.getByRole("button", { name: "会话操作：普通会话" }));
  const disabledPinButton = screen.getByRole("menuitem", { name: "最多置顶 5 个会话" });
  expect(disabledPinButton).toBeDisabled();

  // Pinned conversation allows unpinning.
  fireEvent.click(screen.getByRole("button", { name: "会话操作：置顶会话 1" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "取消置顶" }));
  expect(onPin).toHaveBeenCalledWith(pinnedIds[0], false);
});

it("keeps row action labels concise with icons and places high-frequency actions first", () => {
  const longTitle = "搜索和调研一下在线教育平台哪个大学提供比较简单容易申请的本科项目";
  render(
    <ConversationMenu
      sidepanel
      triggerLabel="打开历史会话"
      onSelect={() => undefined}
      onPin={() => undefined}
      onManageTrajectory={() => undefined}
      onPreviewLatestRequest={async () => ({ record: {} })}
      onExportLatestRequest={async () => ({ messageCount: 1 })}
      conversations={[
        {
          runId: createId("run"),
          conversationId: "conv-long",
          title: longTitle,
          status: "completed",
          updatedAt: Date.now(),
        },
      ]}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "打开历史会话" }));
  fireEvent.click(screen.getByRole("button", { name: `会话操作：${longTitle}` }));

  const menu = screen.getByRole("menu", { name: `会话操作：${longTitle}` });
  const items = within(menu).getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "置顶会话",
    "重命名",
    "查看执行轨迹",
    "查看最新请求",
    "导出最新请求",
    "删除会话",
  ]);
  // Every row menu item has a leading icon and keeps accessible context without leaking the long title visibly.
  for (const item of items) {
    expect(item.querySelector("svg")).not.toBeNull();
    expect(item.textContent).not.toContain(longTitle);
  }
  expect(items[1]).toHaveAttribute("aria-label", `重命名 ${longTitle}`);
  expect(items[3]).toHaveAttribute("aria-label", `查看会话 ${longTitle} 的最新请求`);
  expect(items[5]).toHaveAttribute("aria-label", `删除 ${longTitle}`);
  expect(items[2]).toHaveClass("wa-r9-secondary-action-first");
  expect(items[5]).toHaveClass("wa-conversation-delete");
});
