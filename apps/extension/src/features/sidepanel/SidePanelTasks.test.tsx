import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
} from "@web-assist/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { RunsView, snapshotTaskTitle } from "../../app/SidePanelApp";
import type { AgentSource } from "../agent/source";

function task(tabId: number | undefined, message = "", goal = "") {
  const conversationId = createId("conversation");
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId,
    mode: "guarded",
    status: "completed",
    ...(tabId === undefined ? {} : { target: { tabId, url: `https://example.test/${tabId}` } }),
    revision: 1,
    eventSequence: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  const messages = message
    ? [
        CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId,
          role: "user",
          content: message,
          createdAt: 1,
          updatedAt: 1,
        }),
      ]
    : [];
  const conversation = ConversationSchema.parse({
    id: conversationId,
    title: "新对话",
    titleSource: "default",
    messageIds: messages.map((item) => item.id),
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    ...(goal
      ? {
          agentStatus: {
            revision: 1,
            focus: "",
            todo: [],
            recent: [],
            counters: {},
            goal,
            updatedAt: 1,
          },
        }
      : {}),
  });
  return AgentSessionSnapshotSchema.parse({ run, conversation, messages });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows the goal, first twenty characters, current page title, and final fallback in the task list", async () => {
  const snapshots = [
    task(1, "被任务目标覆盖", "整理新闻"),
    task(2, "12345678901234567890后面不应展示"),
    task(3),
    task(undefined),
  ];
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: vi.fn(async (request: { id: string }) => ({
        version: 1,
        id: request.id,
        ok: true,
        value: undefined,
      })),
    },
    tabs: {
      get: vi.fn(async (id: number) => ({
        url: `https://example.test/${id}`,
        title: `网页标题 ${id}`,
      })),
    },
  });
  const agent = {
    get: async () => undefined,
    list: async () => snapshots,
  } as unknown as AgentSource;
  render(<RunsView initialRuns={snapshots.map(({ run }) => run)} agentSource={agent} />);
  const list = screen.getByRole("navigation", { name: "运行列表" });
  expect(await within(list).findByText("整理新闻")).toBeVisible();
  expect(await within(list).findByText("12345678901234567890…")).toBeVisible();
  expect(await within(list).findByText("网页标题 3")).toBeVisible();
  expect(within(list).getByText("未命名任务")).toBeVisible();
});

it("preserves explicit manual and auto titles while falling back to goal or first instruction", () => {
  const withGoal = task(1, "最初的指令", "任务目标");
  withGoal.conversation.title = "默认标题";
  withGoal.conversation.titleSource = "default";
  expect(snapshotTaskTitle(withGoal)).toBe("任务目标");

  withGoal.conversation.title = "自动标题";
  withGoal.conversation.titleSource = "auto";
  expect(snapshotTaskTitle(withGoal)).toBe("自动标题");

  const withInstruction = task(2, "第一条用户指令");
  withInstruction.conversation.title = "默认标题";
  withInstruction.conversation.titleSource = "default";
  expect(snapshotTaskTitle(withInstruction)).toBe("第一条用户指令");

  withGoal.conversation.title = "用户手动名称";
  withGoal.conversation.titleSource = "manual";
  expect(snapshotTaskTitle(withGoal)).toBe("用户手动名称");
});

it("does not use a different page's title or the target URL as a task title", async () => {
  const snapshot = task(4);
  let finishTab: ((tab: { url: string; title: string }) => void) | undefined;
  const getTab = vi.fn(
    () =>
      new Promise<{ url: string; title: string }>((resolve) => {
        finishTab = resolve;
      }),
  );
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: vi.fn(async (request: { id: string }) => ({
        version: 1,
        id: request.id,
        ok: true,
        value: undefined,
      })),
    },
    tabs: {
      get: getTab,
    },
  });
  const agent = {
    get: async () => undefined,
    list: async () => [snapshot],
  } as unknown as AgentSource;
  render(<RunsView initialRuns={[snapshot.run]} agentSource={agent} />);
  const list = screen.getByRole("navigation", { name: "运行列表" });
  await waitFor(() => expect(finishTab).toBeDefined());
  await act(async () => finishTab?.({ url: "https://other.test/", title: "无关页面" }));
  expect(within(list).getByText("未命名任务")).toBeVisible();
  expect(within(list).queryByText("无关页面")).not.toBeInTheDocument();
});
