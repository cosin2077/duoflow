import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  type RunStatus,
  RuntimeTaskSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { selectOption } from "../../tests/select-option";
import type { AgentSource } from "../features/agent/source";
import { createMemoryArtifactSource } from "../features/artifacts/source";
import { createMemoryConversationDraftSource } from "../features/chat/draft-source";
import type { SettingsSource } from "../features/settings/source";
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
  it("cleans Markdown prefixes in both task list and detail without rewriting the stored title", async () => {
    const task = createMockTask(1, "aborted", "短摘要");
    task.snapshot.conversation.title = "## **一个完整的任务标题";
    const agent = {
      get: vi.fn(async () => task.snapshot),
      list: vi.fn(async () => [task.snapshot]),
    } as unknown as AgentSource;
    render(<RunsView initialRuns={[task.run]} agentSource={agent} />);
    expect(await screen.findByRole("heading", { name: "一个完整的任务标题" })).toBeVisible();
    expect(
      within(screen.getByRole("navigation", { name: "运行列表" })).getByText(
        "一个完整的任务标题",
        {},
      ),
    ).toBeVisible();
    expect(task.snapshot.conversation.title).toBe("## **一个完整的任务标题");
  });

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

    await userEvent.click(screen.getByLabelText("更多任务操作与筛选"));
    await userEvent.click(screen.getByText("更多筛选"));
    // Additional status filters remain available.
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
    await userEvent.click(screen.getByLabelText("更多任务操作与筛选"));
    expect(screen.getByText("结果摘要")).toBeVisible();
    await userEvent.click(screen.getByText("结果摘要"));
    expect(await screen.findByText("输出总结前六行文本")).toBeVisible();
    expect(screen.queryByRole("button", { name: "展开全文" })).not.toBeInTheDocument();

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
    await userEvent.click(screen.getByLabelText("更多任务操作与筛选"));
    await userEvent.click(screen.getByText("结果摘要"));
    expect(await screen.findByText("这个任务还没有输出。")).toBeVisible();
  });
});

describe("SidePanelApp paused header state", () => {
  it("keeps the paused state and shows a failure toast when saving the resume fails", async () => {
    const activeTabSource: ActiveTabSource = {
      follow: vi.fn((cb) => {
        cb({ id: 1, url: "https://example.com" });
        return () => {};
      }),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ extensionEnabled: false })),
      openSettings: vi.fn(async () => {}),
    } as unknown as ExtensionSource;
    const settingsSource = {
      load: vi.fn(async () => ({ agent: { extensionEnabled: false } })),
      saveAgent: vi.fn(async () => {
        throw new Error("storage unavailable");
      }),
    } as unknown as SettingsSource;
    render(
      <SidePanelApp
        extensionSource={extensionSource}
        settingsSource={settingsSource}
        chatProps={
          {
            activeTabSource,
            draftSource: createMemoryConversationDraftSource(),
            readinessSource: { load: async () => ({ status: { providerConfigured: true } }) },
          } as unknown as SidePanelChatProps
        }
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "恢复 Web Assist" }));
    expect(settingsSource.saveAgent).toHaveBeenCalledOnce();
    expect(
      await screen.findByText("无法开启，请重试", { selector: ".wa-page-toast strong" }),
    ).toBeVisible();
    expect(screen.getByText("已暂停", { selector: ".wa-r9-run-state" })).toBeVisible();
  });

  it("shows paused status and a manually dismissible enabled notification", async () => {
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
    const snapshot = {
      agent: { extensionEnabled: false },
    } as Awaited<ReturnType<SettingsSource["load"]>>;
    const settingsSource = {
      load: vi.fn(async () => snapshot),
      saveAgent: vi.fn(async (agent: typeof snapshot.agent) => ({
        ...snapshot,
        agent,
      })),
    } as unknown as SettingsSource;

    render(
      <SidePanelApp
        intentSource={{
          consume: async () => undefined,
          subscribe: () => () => {},
        }}
        extensionSource={mockExtensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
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

    const resume = await screen.findByRole("button", { name: "恢复 Web Assist" });
    expect(resume).toBeVisible();
    expect(screen.getByText("已暂停", { selector: ".wa-r9-run-state" })).toBeVisible();
    expect(screen.queryByText("Web Assist 已关闭")).not.toBeInTheDocument();
    expect(document.querySelector(".wa-extension-disabled-banner")).toBeNull();

    await userEvent.click(resume);
    await waitFor(() =>
      expect(settingsSource.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({ extensionEnabled: true }),
      ),
    );
    expect(await screen.findByText("Web Assist 已开启")).toBeVisible();
    expect(screen.queryByRole("button", { name: "恢复 Web Assist" })).not.toBeInTheDocument();
    const toast = screen.getByText("Web Assist 已开启").closest(".wa-page-toast");
    expect(toast).not.toBeNull();
    expect(toast?.querySelector(".wa-page-toast-progress")).toBeNull();
    expect(toast?.querySelector(".wa-page-toast-action")).toBeNull();
    expect(
      within(toast as HTMLElement).getByRole("button", { name: "关闭通知：Web Assist 已开启" }),
    ).toBeVisible();
    await userEvent.click(
      within(toast as HTMLElement).getByRole("button", { name: "关闭通知：Web Assist 已开启" }),
    );
    await waitFor(() => expect(screen.queryByText("Web Assist 已开启")).not.toBeInTheDocument());
    expect(settingsSource.saveAgent).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "恢复 Web Assist" })).not.toBeInTheDocument();
  });

  it("routes a compose_context intent into SidePanelChat, attaches the reference chip, and focuses the composer", async () => {
    const tabSource: ActiveTabSource = {
      follow: (listener) => {
        listener({ id: 1, title: "Docs", url: "https://example.test/docs" });
        return () => {};
      },
    };
    const mockExtensionSource = {
      readiness: vi.fn(async () => ({ extensionEnabled: true })),
      openSettings: vi.fn(async () => undefined),
      openPageSource: vi.fn(async () => undefined),
      subscribeExtensionEnabled: () => () => {},
    };
    const settingsSource = {
      load: vi.fn(async () => ({ agent: { extensionEnabled: true } })),
      saveAgent: vi.fn(),
    } as unknown as SettingsSource;

    render(
      <SidePanelApp
        intentSource={{
          consume: async () => ({
            view: "chat" as const,
            action: "compose_context" as const,
            intentId: "intent-app-1",
            createdAt: Date.now(),
            sourceTabId: 1,
            sourceUrl: "https://example.test/docs",
            sourceTitle: "Docs",
            context: { kind: "image" as const, srcUrl: "https://cdn.example.test/arch.png" },
          }),
          subscribe: () => () => {},
        }}
        extensionSource={mockExtensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
        chatProps={{
          tabSource,
          artifactSource: createMemoryArtifactSource(),
          draftSource: createMemoryConversationDraftSource(),
          readinessSource: {
            load: async () => ({
              status: { providerConfigured: true },
              starterTemplates: [],
            }),
          },
        }}
      />,
    );

    expect(await screen.findByText(/图片：arch\.png/u)).toBeVisible();
    expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveFocus();
  });
});

describe("filter state and selection synchronization", () => {
  it("synchronizes selected detail with filtered list across status and site filters", async () => {
    const taskCompleted = createMockTask(1, "completed", "已完成任务输出");
    const taskRunningSite1 = createMockTask(2, "running", "站点1运行任务输出");
    // Assign different host to taskRunningSite2
    const taskRunningSite2 = createMockTask(3, "running", "站点2运行任务输出");
    taskRunningSite2.run.target = {
      tabId: 3,
      frameId: 0,
      url: "https://other.test/3",
      documentId: "doc-3",
    };

    const agent = {
      get: vi.fn(async (id: string) => {
        if (id === taskCompleted.run.id) return taskCompleted.snapshot;
        if (id === taskRunningSite1.run.id) return taskRunningSite1.snapshot;
        if (id === taskRunningSite2.run.id) return taskRunningSite2.snapshot;
        return undefined;
      }),
      list: vi.fn(async () => [
        taskCompleted.snapshot,
        taskRunningSite1.snapshot,
        taskRunningSite2.snapshot,
      ]),
    } as unknown as AgentSource;

    const { container } = render(
      <RunsView
        initialRuns={[taskCompleted.run, taskRunningSite1.run, taskRunningSite2.run]}
        agentSource={agent}
      />,
    );

    // Initial state: first run in all visible runs is selected
    const initialDetail = container.querySelector(".wa-run-detail");
    expect(initialDetail).toBeInTheDocument();

    // 1. Filter by status: click "运行中 2"
    const runningChip = screen.getByRole("button", { name: /运行中 2/ });
    await userEvent.click(runningChip);

    // Detail must now be one of the running tasks, NOT the completed task
    expect(within(initialDetail as HTMLElement).queryByText("测试任务 1")).not.toBeInTheDocument();
    expect(within(initialDetail as HTMLElement).getByText(/测试任务 [23]/)).toBeInTheDocument();

    // 2. Filter by site: select "other.test"
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("更多任务操作与筛选"));
    const siteSelect = screen.getByLabelText("按站点筛选任务");
    await selectOption(user, siteSelect, "other.test");

    // Detail must now strictly display task 3
    expect(within(initialDetail as HTMLElement).getByText("测试任务 3")).toBeInTheDocument();
    await user.click(screen.getByText("结果摘要"));
    expect(
      await within(initialDetail as HTMLElement).findByText("站点2运行任务输出"),
    ).toBeVisible();

    // 3. New task icon button geometry: scrollWidth <= clientWidth
    const newBtn = container.querySelector(".wa-run-icon-button") as HTMLElement;
    expect(newBtn).toBeInTheDocument();
    expect(newBtn.scrollWidth).toBeLessThanOrEqual(newBtn.clientWidth);
  });

  it("prioritizes uncertain tasks at the top of the task list", async () => {
    const normalTask = createMockTask(1, "completed");
    normalTask.run.updatedAt = 2000;
    const uncertainTask = createMockTask(2, "uncertain");
    uncertainTask.run.updatedAt = 1000; // older timestamp, but uncertain

    const agent = {
      get: vi.fn(async () => undefined),
      list: vi.fn(async () => [normalTask.snapshot, uncertainTask.snapshot]),
    } as unknown as AgentSource;

    const { container } = render(
      <RunsView initialRuns={[normalTask.run, uncertainTask.run]} agentSource={agent} />,
    );

    await screen.findByText("测试任务 2");
    const runButtons = container.querySelectorAll(".wa-run-list button");
    expect(runButtons.length).toBe(2);
    // Uncertain task must be first item in the list
    expect(runButtons[0]).toHaveTextContent("测试任务 2");
    expect(runButtons[1]).toHaveTextContent("测试任务 1");
  });
});

it("shares one runtime task snapshot between the persistent filter count and card", async () => {
  const task = RuntimeTaskSchema.parse({
    id: "daily",
    schedule: { type: "interval", intervalMs: 86400000 },
    action: { type: "agent", instruction: "每日汇总" },
    nextRunAt: 100,
    createdAt: 1,
    updatedAt: 1,
  });
  const source = {
    list: vi.fn(async () => [task]),
    cancel: vi.fn(async () => true),
    setEnabled: vi.fn(async () => undefined),
  };
  render(<RunsView initialRuns={[createMockTask(1, "running").run]} runtimeTaskSource={source} />);
  await screen.findByRole("button", { name: "持久 1" });
  expect(await screen.findByRole("button", { name: /每日汇总/ })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "持久 1" }));
  expect(screen.getByRole("button", { name: /每日汇总/ })).toBeInTheDocument();
  expect(source.list).toHaveBeenCalledTimes(1);
});
