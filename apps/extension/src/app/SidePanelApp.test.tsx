import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  type RunStatus,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSource } from "../features/agent/source";
import { createMemoryConversationDraftSource } from "../features/chat/draft-source";
import type { ExtensionSource } from "../features/shell/source";
import type { ActiveTabSource } from "../features/sidepanel/active-tab";
import type { SidePanelChatProps } from "../features/sidepanel/SidePanelChat";
import { RunsView, SidePanelApp } from "./SidePanelApp";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function createMockTask(
  tabId: number | undefined,
  status: RunStatus = "completed",
  assistantReply = "这是任务的回复摘要内容第一行\n第二行\n第三行",
) {
  const conversationId = createId("conversation");
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId,
    mode: "guarded",
    status,
    ...(tabId === undefined
      ? {}
      : {
          target: {
            tabId,
            url: `https://example.test/${tabId}`,
            documentId: "doc-123",
          },
        }),
    revision: 1,
    eventSequence: 0,
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
  });
  const messages = [
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "请帮我提取要点",
      createdAt: Date.now() - 120_000,
      updatedAt: Date.now() - 120_000,
    }),
    ...(assistantReply
      ? [
          CanonicalMessageSchema.parse({
            id: createId("message"),
            conversationId,
            role: "assistant",
            content: assistantReply,
            createdAt: Date.now() - 60_000,
            updatedAt: Date.now() - 60_000,
          }),
        ]
      : []),
  ];
  const conversation = ConversationSchema.parse({
    id: conversationId,
    title: `测试任务 ${tabId ?? "none"}`,
    titleSource: "manual",
    messageIds: messages.map((m) => m.id),
    revision: 1,
    createdAt: Date.now() - 120_000,
    updatedAt: Date.now() - 60_000,
  });
  return { snapshot: AgentSessionSnapshotSchema.parse({ run, conversation, messages }), run };
}

describe("RunsView", () => {
  it("navigates from list to detail and back via ‹ 全部任务 on narrow screens", async () => {
    const task1 = createMockTask(1, "completed");
    const task2 = createMockTask(2, "running");
    const agent = {
      get: vi.fn(async (runId: string) => {
        if (runId === task1.run.id) return task1.snapshot;
        if (runId === task2.run.id) return task2.snapshot;
        return undefined;
      }),
      list: vi.fn(async () => [task1.snapshot, task2.snapshot]),
    } as unknown as AgentSource;

    const onOpenConv = vi.fn();
    const onFocus = vi.fn();
    const onStop = vi.fn();

    const { container } = render(
      <RunsView
        initialRuns={[task1.run, task2.run]}
        agentSource={agent}
        onOpenConversation={onOpenConv}
        onFocusTarget={onFocus}
        onStop={onStop}
      />,
    );

    const layout = container.querySelector(".wa-task-layout");
    expect(layout).toBeInTheDocument();
    expect(layout).not.toHaveClass("is-detail-view");

    // Click list item to go to detail
    const item = await screen.findByRole("button", { name: /测试任务 1/ });
    await userEvent.click(item);

    expect(layout).toHaveClass("is-detail-view");
    const backButton = screen.getByRole("button", { name: "‹ 全部任务" });
    expect(backButton).toBeVisible();

    // Click back to return to list
    await userEvent.click(backButton);
    expect(layout).not.toHaveClass("is-detail-view");
  });

  it("filters runs by clicking summary status chips and highlights '需确认'", async () => {
    const uncertainTask = createMockTask(1, "uncertain");
    const runningTask = createMockTask(2, "running");
    const completedTask = createMockTask(3, "completed");

    const agent = {
      get: vi.fn(async () => undefined),
      list: vi.fn(async () => [
        uncertainTask.snapshot,
        runningTask.snapshot,
        completedTask.snapshot,
      ]),
    } as unknown as AgentSource;

    render(
      <RunsView
        initialRuns={[uncertainTask.run, runningTask.run, completedTask.run]}
        agentSource={agent}
      />,
    );

    // Summary chips
    const uncertainChip = screen.getByRole("button", { name: /需确认 1/ });
    expect(uncertainChip).toHaveClass("is-highlight");

    // Click "需确认"
    await userEvent.click(uncertainChip);
    expect(uncertainChip).toHaveClass("is-active");

    const list = screen.getByRole("navigation", { name: "运行列表" });
    expect(await within(list).findByText(/测试任务 1/)).toBeVisible();
    expect(within(list).queryByText(/测试任务 2/)).not.toBeInTheDocument();

    // Click "已暂停" (which has 0 items) -> filtered empty state
    const pausedChip = screen.getByRole("button", { name: /已暂停 0/ });
    await userEvent.click(pausedChip);
    expect(screen.getByText("没有『已暂停』的任务")).toBeVisible();
    expect(screen.getByRole("button", { name: "查看全部" })).toBeVisible();

    // Click "查看全部"
    await userEvent.click(screen.getByRole("button", { name: "查看全部" }));
    expect(screen.getByRole("navigation", { name: "运行列表" })).toBeVisible();
  });

  it("does not render full MessageList and provides all main operations", async () => {
    const runningTask = createMockTask(1, "running", "输出总结前六行文本");
    const agent = {
      get: vi.fn(async () => runningTask.snapshot),
      list: vi.fn(async () => [runningTask.snapshot]),
      stop: vi.fn(async () => {}),
    } as unknown as AgentSource;

    const onOpenConv = vi.fn();
    const onFocus = vi.fn();
    const onStop = vi.fn();

    const { container } = render(
      <RunsView
        initialRuns={[runningTask.run]}
        agentSource={agent}
        onOpenConversation={onOpenConv}
        onFocusTarget={onFocus}
        onStop={onStop}
      />,
    );

    // Ensure MessageList is NOT in DOM
    expect(container.querySelector(".wa-message-list")).not.toBeInTheDocument();

    // Ensure result summary is present
    expect(screen.getByText("结果摘要")).toBeVisible();
    expect(await screen.findByText("输出总结前六行文本")).toBeVisible();

    // Main operations: "在对话中打开", "聚焦网页", "停止"
    const openBtn = screen.getByRole("button", { name: "在对话中打开" });
    expect(openBtn).toHaveClass("wa-run-primary");
    await userEvent.click(openBtn);
    expect(onOpenConv).toHaveBeenCalledWith(runningTask.run);

    const focusBtn = screen.getByRole("button", { name: "聚焦目标网页" });
    expect(focusBtn).toHaveClass("wa-run-secondary");
    await userEvent.click(focusBtn);
    expect(onFocus).toHaveBeenCalledWith(runningTask.run);

    const stopBtn = screen.getByRole("button", { name: "停止" });
    expect(stopBtn).toHaveClass("wa-run-secondary", "is-danger");
    await userEvent.click(stopBtn);
    expect(onStop).toHaveBeenCalledWith(runningTask.run);
  });

  it("displays proper empty states for no runs, filtered empty, and task without output", async () => {
    // 1. No runs at all
    render(<RunsView initialRuns={[]} />);
    expect(screen.getByText("还没有浏览器任务")).toBeVisible();
    expect(
      screen.getByText(
        "在任意网页的对话中让 Agent 动手（填表、抓取、监控），进度和结果会出现在这里。",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "在当前网页开始" })).toBeVisible();
    cleanup();

    // 2. Task with no output
    const emptyTask = createMockTask(1, "completed", "");
    const agent = {
      get: vi.fn(async () => emptyTask.snapshot),
      list: vi.fn(async () => [emptyTask.snapshot]),
    } as unknown as AgentSource;

    render(<RunsView initialRuns={[emptyTask.run]} agentSource={agent} />);
    expect(await screen.findByText("这个任务还没有输出。")).toBeVisible();
  });
});

describe("SidePanelApp disabled banner", () => {
  it("renders disabled banner with 去开启 button when extensionEnabled is false", async () => {
    const activeTabSource: ActiveTabSource = {
      follow: vi.fn((cb) => {
        cb({ id: 1, url: "https://example.com" });
        return () => {};
      }),
    };

    const mockExtensionSource = {
      readiness: vi.fn(async () => ({
        providerConfigured: true,
        extensionEnabled: false,
        historyDisplayMode: "full" as const,
        uiMode: "full" as const,
        showUsageStats: true,
        maxTurns: 10,
        contextWindow: 4096,
        shortcuts: {},
      })),
      openSettings: vi.fn(async () => {}),
    };

    render(
      <SidePanelApp
        intentSource={{
          consume: async () => undefined,
          subscribe: () => () => {},
        }}
        extensionSource={mockExtensionSource as unknown as ExtensionSource}
        chatProps={
          {
            activeTabSource,
            draftSource: createMemoryConversationDraftSource(),
            readinessSource: {
              load: async () => ({
                status: { providerConfigured: true },
                starterTemplates: [],
              }),
            },
          } as unknown as SidePanelChatProps
        }
      />,
    );

    const banner = await screen.findByText("Web Assist 已关闭");
    expect(banner).toBeVisible();
    const openBtn = screen.getByRole("button", { name: "去开启" });
    expect(openBtn).toBeVisible();

    // Clicking "去开启" switches view to settings
    await userEvent.click(openBtn);
    expect(screen.getByRole("navigation", { name: "Web Assist 导航" })).toBeVisible();
  });
});
