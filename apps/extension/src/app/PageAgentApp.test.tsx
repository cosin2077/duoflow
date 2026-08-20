import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentSource } from "../features/agent/source";
import { PageAgentApp } from "./PageAgentApp";

afterEach(cleanup);

function session(status: "running" | "completed", contents: string[]): AgentSessionSnapshot {
  const conversationId = createId("conversation");
  const messages = contents.map((content, index) =>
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
      mode: "autonomous",
      status,
      target: {
        tabId: 1,
        frameId: 0,
        documentId: "document-1",
        url: "https://example.test/",
      },
      revision: status === "running" ? 2 : 3,
      eventSequence: status === "running" ? 2 : 3,
      createdAt: 1,
      updatedAt: status === "running" ? 2 : 3,
    }),
    conversation: ConversationSchema.parse({
      id: conversationId,
      title: contents[0] ?? "会话",
      messageIds: messages.map(({ id }) => id),
      createdAt: 1,
      updatedAt: messages.length,
      revision: messages.length,
    }),
    messages,
  };
}

describe("PageAgentApp agent workflow", () => {
  it("starts a background run and refreshes its transcript from live run snapshots", async () => {
    const running = session("running", ["读取标题"]);
    const assistant = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: running.conversation.id,
      role: "assistant",
      content: "页面标题是 Example",
      createdAt: 3,
      updatedAt: 3,
    });
    const completed: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: 3,
        eventSequence: 3,
      }),
      conversation: ConversationSchema.parse({
        ...running.conversation,
        messageIds: [...running.conversation.messageIds, assistant.id],
        revision: 2,
      }),
      messages: [...running.messages, assistant],
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source: AgentSource = {
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => running),
      get: vi.fn(async () => completed),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    };
    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(screen.getByRole("textbox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(await screen.findByText("读取标题")).toBeInTheDocument();
    publish(completed.run);
    expect(await screen.findByText("页面标题是 Example")).toBeInTheDocument();
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(running.run.id));
  });

  it("shows a start failure instead of silently dropping the instruction", async () => {
    const source: AgentSource = {
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => {
        throw new Error("请先配置活动模型服务");
      }),
      get: vi.fn(async () => undefined),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    };
    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(screen.getByRole("textbox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("请先配置活动模型服务");
  });

  it("keeps the draft and opens settings instead of creating a run when no model is configured", async () => {
    const source: AgentSource = {
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => session("running", ["不应启动"])),
      get: vi.fn(async () => undefined),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ providerConfigured: false })),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    const composer = screen.getByRole("textbox", { name: "给 Agent 的指令" });
    await waitFor(() =>
      expect(screen.getByText("配置模型后即可开始使用 Web Assist")).toBeInTheDocument(),
    );
    fireEvent.change(composer, { target: { value: "读取标题" } });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(composer).toHaveValue("读取标题");
    expect(source.start).not.toHaveBeenCalled();
    expect(extensionSource.openSettings).toHaveBeenCalledOnce();
  });
});
