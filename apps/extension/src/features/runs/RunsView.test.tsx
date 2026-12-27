import "@testing-library/jest-dom/vitest";
import {
  type AgentRun,
  AgentRunSchema,
  type AgentSessionSnapshot,
  ConversationSchema,
  createId,
  ToolCallSchema,
} from "@duoflow/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeTaskSource } from "../runtime/RuntimeTasksView";
import { RunsView } from "./RunsView";
import type { BrowserRunSource } from "./source";

afterEach(cleanup);

function makeRun(input: {
  status: "completed" | "paused";
  updatedAt: number;
  url?: string;
}): AgentRun {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: input.status,
    revision: 1,
    eventSequence: 1,
    createdAt: input.updatedAt - 1000,
    updatedAt: input.updatedAt,
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "doc-1",
      url: input.url ?? "https://app.example/form",
    },
  });
}

describe("RunsView pending approval visibility in long task lists", () => {
  it("renders the pending-approval detail and approval actions ahead of a long task list and scrolls into view", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const pendingRun = makeRun({
      status: "paused",
      updatedAt: 5000,
      url: "https://expense.example/submit",
    });
    const completedRuns = Array.from({ length: 12 }, (_, idx) =>
      makeRun({ status: "completed", updatedAt: 20_000 - idx * 100 }),
    );
    const allRuns = [...completedRuns, pendingRun];
    const titlesByRun = new Map<string, string>(
      completedRuns.map((run, idx) => [run.id, `历史完成任务 #${idx + 1}`]),
    );
    titlesByRun.set(pendingRun.id, "提交高风险报销单");

    const pendingToolCall = ToolCallSchema.parse({
      id: createId("tool"),
      runId: pendingRun.id,
      name: "browser_click",
      idempotencyKey: "call_approve_1",
      arguments: { selector: "#submit-expense" },
      capability: {
        scope: "page",
        effect: "external-write",
        risk: "high",
        executor: "content",
        replay: "never",
        permissions: [],
      },
      definitionDigest: "a".repeat(64),
      status: "planned",
      createdAt: 5000,
      updatedAt: 5000,
    });

    const runSource: BrowserRunSource = {
      list: vi.fn(async () => allRuns),
      subscribe: vi.fn(() => () => undefined),
    };
    const runtimeTaskSource: RuntimeTaskSource = {
      list: vi.fn(async () => []),
      cancel: vi.fn(async () => true),
      setEnabled: vi.fn(async () => undefined),
    };
    const agentSource = {
      get: vi.fn(async (runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined> => {
        const run = allRuns.find((entry) => entry.id === runId);
        if (!run) return undefined;
        return {
          run,
          conversation: ConversationSchema.parse({
            id: run.conversationId,
            title: titlesByRun.get(run.id) ?? "任务",
            titleSource: "manual",
            messageIds: [],
            revision: 1,
            createdAt: run.createdAt,
            updatedAt: run.updatedAt,
          }),
          messages: [],
        };
      }),
      getPendingApproval: vi.fn(async (runId: AgentRun["id"]) =>
        runId === pendingRun.id ? pendingToolCall : undefined,
      ),
      resolveApproval: vi.fn(async () => undefined),
      reportApprovalView: vi.fn(async () => undefined),
    };

    const { container } = render(
      <RunsView
        initialRuns={allRuns}
        runSource={runSource}
        agentSource={agentSource}
        runtimeTaskSource={runtimeTaskSource}
      />,
    );

    const pendingBtn = await screen.findByRole("button", { name: /expense\.example\/submit/u });
    fireEvent.click(pendingBtn);

    await waitFor(() => expect(screen.getByRole("button", { name: "批准并继续" })).toBeVisible());
    expect(screen.getByRole("button", { name: "拒绝" })).toBeVisible();

    const detail = container.querySelector(".wa-run-detail");
    const nav = container.querySelector('nav[aria-label="运行列表"]');
    if (!detail || !nav) {
      throw new Error("Expected both .wa-run-detail and run list nav to be rendered");
    }
    // Detail appears BEFORE nav in DOM so at 390x860 users see approval actions immediately above the long list.
    expect((detail.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(
      true,
    );
    expect(scrollIntoView).toHaveBeenCalled();
  });
});
