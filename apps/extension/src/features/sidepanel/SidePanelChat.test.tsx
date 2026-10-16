import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSource } from "../agent/source";
import { createMemoryArtifactSource } from "../artifacts/source";
import { createMemoryConversationDraftSource } from "../chat/draft-source";
import type { ActiveTabSource, FollowedTab } from "./active-tab";
import { SidePanelChat } from "./SidePanelChat";

afterEach(cleanup);

function snapshot(
  tabId: number,
  status: "running" | "completed",
  texts: string[],
): AgentSessionSnapshot {
  const conversationId = createId("conversation");
  const messages = texts.map((content, index) =>
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: index === 0 ? "user" : "assistant",
      content,
      createdAt: index + 1,
      updatedAt: index + 1,
    }),
  );
  return {
    run: AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status,
      target: { tabId, frameId: 0, documentId: `doc-${tabId}`, url: "https://example.test/" },
      revision: 1,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 1,
    }),
    conversation: ConversationSchema.parse({
      id: conversationId,
      title: texts[0] ?? "会话",
      messageIds: messages.map(({ id }) => id),
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    }),
    messages,
  } as AgentSessionSnapshot;
}

function source(overrides: Partial<AgentSource>): AgentSource {
  const base = {
    current: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    get: vi.fn(async () => undefined),
    start: vi.fn(async () => snapshot(1, "running", ["hi"])),
    stop: vi.fn(async () => undefined),
    steer: vi.fn(async () => undefined),
    subscribe: () => () => undefined,
  };
  return { ...base, ...overrides } as unknown as AgentSource;
}

function tabs(): ActiveTabSource & { emit(tab: FollowedTab | undefined): void } {
  let listener: (tab: FollowedTab | undefined) => void = () => undefined;
  return {
    follow(next) {
      listener = next;
      next({ id: 1, title: "Example 页面", url: "https://example.test/" });
      return () => undefined;
    },
    emit: (tab) => listener(tab),
  };
}

const props = () => ({
  draftSource: createMemoryConversationDraftSource(),
  artifactSource: createMemoryArtifactSource(),
});

describe("SidePanelChat", () => {
  it("shows the followed tab's current conversation and switches with the active tab", async () => {
    const first = snapshot(1, "completed", ["总结页面", "这是摘要"]);
    const second = snapshot(2, "completed", ["第二个标签页", "另一段回复"]);
    const tabSource = tabs();
    let current = first;
    const agent = source({ current: vi.fn(async () => current) });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabSource} />);
    expect(await screen.findByText("这是摘要")).toBeInTheDocument();
    current = second;
    tabSource.emit({ id: 2, title: "Tab 2" });
    expect(await screen.findByText("另一段回复")).toBeInTheDocument();
    expect(screen.queryByText("这是摘要")).not.toBeInTheDocument();
  });

  it("starts a task from the side panel composer", async () => {
    const user = userEvent.setup();
    const start = vi.fn(async (_prompt: string) => snapshot(1, "running", ["帮我总结"]));
    render(<SidePanelChat {...props()} agentSource={source({ start })} tabSource={tabs()} />);
    const input = await screen.findByRole("textbox", { name: "给 Agent 的指令" });
    await user.type(input, "帮我总结{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(start.mock.calls[0]?.[0]).toBe("帮我总结");
  });

  it("explains when the followed tab cannot host the agent", async () => {
    const user = userEvent.setup();
    const start = vi.fn(async () => {
      throw new Error("The sender document is not registered");
    });
    render(<SidePanelChat {...props()} agentSource={source({ start })} tabSource={tabs()} />);
    await user.type(await screen.findByRole("textbox", { name: "给 Agent 的指令" }), "hi{Enter}");
    expect(await screen.findByText(/当前标签页无法运行 Agent/u)).toBeInTheDocument();
  });
});
