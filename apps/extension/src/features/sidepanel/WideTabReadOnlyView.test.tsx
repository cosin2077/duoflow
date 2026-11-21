import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSource } from "../agent/source";
import { WideTabReadOnlyView } from "./WideTabReadOnlyView";

afterEach(cleanup);

describe("WideTabReadOnlyView", () => {
  it("renders the requested conversation transcript read-only without a composer", async () => {
    const conversationId = createId("conversation");
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "completed",
      contextScope: "unbound",
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "帮我整理一份架构对比表",
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "这是宽屏只读视图展示的完整架构分析结论。",
        createdAt: 2,
        updatedAt: 2,
      }),
    ];
    const snapshot = AgentSessionSnapshotSchema.parse({
      run,
      conversation: ConversationSchema.parse({
        id: conversationId,
        title: "架构对比分析",
        messageIds: messages.map((m) => m.id),
        revision: 1,
        createdAt: 1,
        updatedAt: 2,
      }),
      messages,
    });
    const source = {
      listHistory: vi.fn(async () => [snapshot]),
      getHistory: vi.fn(async () => snapshot),
    } as unknown as AgentSource;

    const { container } = render(
      <WideTabReadOnlyView initialRunId={run.id} agentSource={source} />,
    );

    expect(await screen.findByText("这是宽屏只读视图展示的完整架构分析结论。")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("宽屏只读视图");
    expect(container.querySelector("main")).toHaveClass(
      "wa-root",
      "wa-chat-shell",
      "is-sidepanel",
      "wa-wide-readonly-root",
    );
    expect(screen.queryByRole("combobox", { name: "给 Agent 的指令" })).not.toBeInTheDocument();
  });
});
