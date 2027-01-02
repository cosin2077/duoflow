import "@testing-library/jest-dom/vitest";
import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  CanonicalMessageSchema,
  type ConversationId,
  ConversationSchema,
  createId,
  QueuedInstructionSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSource } from "../agent/source";
import { createMemoryArtifactSource } from "../artifacts/source";
import type { ConversationPermissionProps } from "../chat/ConversationPermission";
import { createMemoryConversationDraftSource } from "../chat/draft-source";
import { projectPublicSettings } from "../settings/public";
import { chromeExtensionSource } from "../shell/source";
import type { ActiveTabSource, FollowedTab } from "./active-tab";
import { SidePanelChat, type SidePanelChatProps } from "./SidePanelChat";

const permissionView = vi.hoisted(() => ({
  props: undefined as ConversationPermissionProps | undefined,
}));

vi.mock("../chat/ConversationPermission", async (importOriginal) => {
  const original = await importOriginal<typeof import("../chat/ConversationPermission")>();
  return {
    ConversationPermission(props: ConversationPermissionProps) {
      permissionView.props = props;
      useEffect(
        () => () => {
          if (permissionView.props === props) permissionView.props = undefined;
        },
        [props],
      );
      return <original.ConversationPermission {...props} />;
    },
  };
});

afterEach(() => {
  cleanup();
  permissionView.props = undefined;
});

function snapshot(
  tabId: number,
  status: "created" | "running" | "completed" | "failed" | "aborted",
  texts: string[],
  conversationId: ConversationId = createId("conversation"),
): AgentSessionSnapshot {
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
    create: vi.fn(async (conversationId) => snapshot(1, "created", [], conversationId)),
    list: vi.fn(async () => []),
    get: vi.fn(async () => undefined),
    start: vi.fn(async () => snapshot(1, "running", ["hi"])),
    stop: vi.fn(async () => undefined),
    steer: vi.fn(async () => undefined),
    subscribe: () => () => undefined,
  };
  return { ...base, ...overrides } as unknown as AgentSource;
}

function enqueueSpy(run: AgentSessionSnapshot) {
  return vi.fn<AgentSource["enqueue"]>(async (_runId, content) =>
    QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: run.conversation.id,
      content,
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

const STARTER_RESTYLE_PROMPT =
  "帮我精炼总结当前页面：第一句先给出一句话核心结论，随后用不超过 3 条精炼要点概括关键信息，避免冗长分节，方便首屏速览。";

async function summaryShortcut() {
  const buttons = await screen.findAllByRole("button", { name: "精炼总结当前页面" });
  const shortcut = buttons.find((button) => button.closest(".wa-r9-template-list"));
  if (!shortcut) throw new Error("Missing empty-state starter shortcut");
  return shortcut;
}

function tabs(
  initial: FollowedTab = { id: 1, title: "Example 页面", url: "https://example.test/" },
): ActiveTabSource & { emit(tab: FollowedTab | undefined): void } {
  let listener: (tab: FollowedTab | undefined) => void = () => undefined;
  return {
    follow(next) {
      listener = next;
      next(initial);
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
  it("reads assistant messages aloud and persists both expansion and collapse", async () => {
    const user = userEvent.setup();
    const content = "需要测量折叠高度的回复。".repeat(80);
    const original = snapshot(1, "completed", ["请回答", content]);
    const setMessageCollapsed = vi.fn<AgentSource["setMessageCollapsed"]>(
      async (_runId, messageId, collapsed) => ({
        ...original,
        messages: original.messages.map((message) =>
          message.id === messageId ? { ...message, collapsed } : message,
        ),
      }),
    );
    const controls = { pause: vi.fn(), resume: vi.fn(), stop: vi.fn() };
    const start = vi.fn<NonNullable<SidePanelChatProps["ttsSource"]>>((_text, handlers) => {
      handlers.onStart();
      controls.pause.mockImplementation(() => handlers.onPauseChange(true));
      controls.resume.mockImplementation(() => handlers.onPauseChange(false));
      return controls;
    });
    const scrollHeight = vi
      .spyOn(Element.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: Element) {
        return this.classList.contains("wa-message-content-inner") && this.textContent === content
          ? 520
          : 0;
      });
    try {
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({ current: async () => original, setMessageCollapsed })}
          tabSource={tabs()}
          ttsSource={start}
        />,
      );
      await user.click(await screen.findByRole("button", { name: "朗读这条消息" }));
      expect(start.mock.calls[0]?.[0]).toBe(content);
      await user.click(screen.getByRole("button", { name: "暂停朗读" }));
      expect(controls.pause).toHaveBeenCalledOnce();
      await user.click(screen.getByRole("button", { name: "继续朗读" }));
      expect(controls.resume).toHaveBeenCalledOnce();
      await user.click(screen.getByRole("button", { name: "停止朗读" }));
      expect(controls.stop).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: "朗读这条消息" })).toHaveFocus();

      await user.click(screen.getByRole("button", { name: "展开全文" }));
      const collapse = await screen.findByRole("button", { name: "收起" });
      expect(collapse).toHaveAttribute("aria-expanded", "true");
      await user.click(collapse);
      expect(await screen.findByRole("button", { name: "展开全文" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      const messageId = original.messages[1]?.id;
      expect(setMessageCollapsed).toHaveBeenNthCalledWith(1, original.run.id, messageId, false);
      expect(setMessageCollapsed).toHaveBeenNthCalledWith(2, original.run.id, messageId, true);
    } finally {
      scrollHeight.mockRestore();
    }
  });

  it("shows the Agent usage summary with the readiness context limit", async () => {
    const original = snapshot(1, "completed", ["请回答", "已回答"]);
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => original })}
        tabSource={tabs()}
        readinessSource={{
          load: async () => ({
            status: { providerConfigured: true },
            showUsageStats: true,
            maxTurns: 32,
            contextWindow: 64_000,
          }),
        }}
      />,
    );
    const usage = await screen.findByRole("status", { name: "Agent 用量" });
    expect(usage).toHaveClass("wa-usage-summary");
    expect(usage).toHaveTextContent("/64.0k");
  });

  it("offers recovery and applies the resolved session", async () => {
    const user = userEvent.setup();
    const original = snapshot(1, "running", ["恢复这项任务"]);
    const resumed = snapshot(
      1,
      "completed",
      ["恢复这项任务", "已从检查点继续"],
      original.conversation.id,
    );
    const resolved = { ...resumed, run: { ...resumed.run, id: original.run.id, revision: 2 } };
    const recoveryPending = vi.fn<AgentSource["recoveryPending"]>(async () => true);
    const resolveRecovery = vi.fn<AgentSource["resolveRecovery"]>(async () => {
      recoveryPending.mockResolvedValue(false);
      return resolved;
    });
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => original, recoveryPending, resolveRecovery })}
        tabSource={tabs()}
      />,
    );
    expect(await screen.findByText("检测到未完成任务")).toBeVisible();
    expect(recoveryPending).toHaveBeenCalledWith(original.run.id);
    await user.click(screen.getByRole("button", { name: "继续任务" }));
    expect(resolveRecovery).toHaveBeenCalledExactlyOnceWith(original.run.id, "resume");
    expect(await screen.findByText("已从检查点继续")).toBeVisible();
    expect(screen.queryByText("检测到未完成任务")).toBeNull();
  });

  it("shows only the summary after super compaction unless full history is selected", async () => {
    const user = userEvent.setup();
    const original = snapshot(1, "completed", ["旧指令", "旧回复", "压缩前最后一条"]);
    const summary = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: original.conversation.id,
      role: "system",
      content: "压缩后的上下文",
      contextSummary: {
        mode: "super",
        throughMessageId: original.messages.at(-1)?.id,
        originalMessageCount: original.messages.length,
        estimatedTokens: 20,
      },
      createdAt: 5,
      updatedAt: 5,
    });
    const compacted = { ...original, messages: [...original.messages, summary] };
    const compact = vi.fn<AgentSource["compact"]>(async () => compacted);
    const agent = source({ current: async () => original, compact });
    const dependencies = { ...props(), agentSource: agent, tabSource: tabs() };
    const view = render(<SidePanelChat {...dependencies} />);
    expect(await screen.findByText("旧回复")).toBeVisible();
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "/super-compact{Enter}");
    await waitFor(() => expect(compact).toHaveBeenCalledExactlyOnceWith(original.run.id, "super"));
    expect(await screen.findByText("较早对话摘要")).toBeVisible();
    expect(screen.queryByText("旧回复")).not.toBeInTheDocument();
    expect(screen.queryByText("压缩前最后一条")).not.toBeInTheDocument();

    view.rerender(
      <SidePanelChat
        {...dependencies}
        readinessSource={{
          load: async () => ({ status: { providerConfigured: true }, historyDisplayMode: "full" }),
        }}
      />,
    );
    expect(await screen.findByText("旧回复")).toBeVisible();
    expect(screen.getByText("较早对话摘要")).toBeVisible();
  });

  it("disables conversation permission and explains the missing model connection", async () => {
    const agent = source({});
    render(
      <SidePanelChat
        {...props()}
        agentSource={agent}
        tabSource={tabs()}
        readinessSource={{ load: async () => ({ status: { providerConfigured: false } }) }}
      />,
    );
    expect(await screen.findByText("连接一个模型")).toBeVisible();
    expect(permissionView.props).toBeUndefined();
    expect(screen.queryByRole("button", { name: /会话运行权限/u })).not.toBeInTheDocument();
  });

  it("drops a compaction receipt that arrives after the panel switched tasks", async () => {
    const user = userEvent.setup();
    const original = snapshot(1, "completed", ["旧指令", "旧回复", "压缩前最后一条"]);
    const other = snapshot(2, "completed", ["另一个任务", "已切换后的回复"]);
    other.run.target = {
      tabId: 2,
      frameId: 0,
      documentId: "doc-2",
      url: "https://example.test/",
    };
    const pending = Promise.withResolvers<AgentSessionSnapshot>();
    const compact = vi.fn<AgentSource["compact"]>(() => pending.promise);
    const agent = source({
      current: async () => original,
      get: vi.fn(async () => other),
      compact,
    });
    const dependencies = { ...props(), agentSource: agent, tabSource: tabs() };
    const view = render(<SidePanelChat {...dependencies} />);
    await screen.findByText("旧回复");
    await user.type(
      await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
      "/compact{Enter}",
    );
    await waitFor(() => expect(compact).toHaveBeenCalledOnce());

    view.rerender(
      <SidePanelChat {...dependencies} request={{ kind: "open", requestId: 7, run: other.run }} />,
    );
    expect(await screen.findByText("已切换后的回复")).toBeVisible();

    const compacted = {
      ...original,
      conversation: {
        ...original.conversation,
        revision: original.conversation.revision + 1,
        updatedAt: 9,
      },
    };
    await act(async () => pending.resolve(compacted));

    // The late receipt refreshes the library entry but must not steal the transcript back.
    expect(screen.getByText("已切换后的回复")).toBeVisible();
    expect(screen.queryByText("旧回复")).not.toBeInTheDocument();
  });

  it("surfaces compaction failure through the shared retry feedback", async () => {
    const user = userEvent.setup();
    const original = snapshot(1, "completed", ["旧指令", "旧回复", "压缩前最后一条"]);
    const compact = vi.fn<AgentSource["compact"]>(async () => {
      throw new Error("压缩服务不可用");
    });
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => original, compact })}
        tabSource={tabs()}
      />,
    );
    await screen.findByText("旧回复");
    await user.type(
      await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
      "/compact{Enter}",
    );
    expect(await screen.findByText("压缩服务不可用")).toBeVisible();
    expect(await screen.findByRole("button", { name: "重试" })).toBeVisible();
    // The original transcript stays visible after a failed compaction.
    expect(screen.getByText("旧回复")).toBeVisible();
  });

  it("drops a model receipt that arrives after the panel switched tasks", async () => {
    const user = userEvent.setup();
    const original = snapshot(1, "completed", ["原任务", "原有回复"]);
    const other = snapshot(2, "completed", ["另一个任务", "已切换后的回复"]);
    other.run.target = {
      tabId: 2,
      frameId: 0,
      documentId: "doc-2",
      url: "https://example.test/",
    };
    const pending = Promise.withResolvers<AgentSessionSnapshot>();
    const setConversationModel = vi.fn<NonNullable<AgentSource["setConversationModel"]>>(
      () => pending.promise,
    );
    const agent = source({
      current: async () => original,
      get: vi.fn(async () => other),
      setConversationModel,
    });
    const dependencies = { ...props(), agentSource: agent, tabSource: tabs() };
    const view = render(<SidePanelChat {...dependencies} />);
    await screen.findByText("原有回复");
    await user.type(
      await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
      "/model fast-model{Enter}",
    );
    await waitFor(() => expect(setConversationModel).toHaveBeenCalledOnce());

    view.rerender(
      <SidePanelChat {...dependencies} request={{ kind: "open", requestId: 8, run: other.run }} />,
    );
    expect(await screen.findByText("已切换后的回复")).toBeVisible();

    await act(async () =>
      pending.resolve({
        ...original,
        conversation: { ...original.conversation, revision: original.conversation.revision + 1 },
      }),
    );
    expect(screen.getByText("已切换后的回复")).toBeVisible();
    expect(screen.queryByText("原有回复")).not.toBeInTheDocument();
  });

  it("routes model and Auto Steering slash commands to the active side-panel conversation", async () => {
    const completed = snapshot(1, "completed", ["当前会话"]);
    const setConversationModel = vi.fn(async () => completed);
    const setAutoSteeringPrompt = vi.fn(async () => completed);
    const agent = source({
      current: async () => completed,
      getConversationModel: async () => ({
        model: "default-model",
        defaultModel: "default-model",
        source: "default",
      }),
      setConversationModel,
      getAutoSteeringPrompt: async () => ({ text: "", source: "builtin" }),
      setAutoSteeringPrompt,
    });
    const user = userEvent.setup();
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    await screen.findAllByText("当前会话");
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });

    await user.type(input, "/model fast-model");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(setConversationModel).toHaveBeenCalledWith(completed.run.id, "fast-model"),
    );
    await waitFor(() => expect(input).toHaveValue(""));

    await user.type(input, "/auto-steering-prompt 继续检查未完成项");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(setAutoSteeringPrompt).toHaveBeenCalledWith(completed.run.id, "继续检查未完成项"),
    );
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("auto-creates a draft session when running /model before sending the first message", async () => {
    const draftSession = snapshot(1, "created", []);
    const create = vi.fn(async () => draftSession);
    const setConversationModel = vi.fn(async () => ({
      ...draftSession,
      conversation: { ...draftSession.conversation, modelOverride: "dsv4" },
    }));
    const agent = source({
      current: async () => undefined,
      create,
      setConversationModel,
    });
    const user = userEvent.setup();
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });

    await user.type(input, "/model dsv4");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(setConversationModel).toHaveBeenCalledWith(draftSession.run.id, "dsv4"),
    );
    expect(screen.queryByText("请先打开一个 Agent 会话，再设置模型")).not.toBeInTheDocument();
  });

  it.each(["failed", "aborted"] as const)(
    "dispatches the queue head after %s only when Send next is clicked",
    async (status) => {
      const stopped = snapshot(1, status, ["已停止的任务"]);
      const head = QueuedInstructionSchema.parse({
        id: createId("queue"),
        conversationId: stopped.conversation.id,
        content: "手动发送队首",
        position: 0,
        createdAt: 1,
        updatedAt: 1,
      });
      let items = [head];
      const continued = snapshot(
        1,
        "completed",
        [head.content, "队首已完成"],
        stopped.conversation.id,
      );
      const runQueued = vi.fn<AgentSource["runQueued"]>(async () => {
        items = [];
        return continued;
      });
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({
            current: async () => stopped,
            listQueue: async () => items,
            runQueued,
          })}
          tabSource={tabs()}
        />,
      );
      const sendNext = await screen.findByRole("button", { name: "发送下一条" });
      expect(runQueued).not.toHaveBeenCalled();
      await userEvent.click(sendNext);
      await waitFor(() => expect(runQueued).toHaveBeenCalledExactlyOnceWith(stopped.run.id));
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "排队中的指令" })).not.toBeInTheDocument(),
      );
      expect(
        await screen.findByText("队首已完成", { selector: ".wa-message-content" }),
      ).toBeVisible();
    },
  );

  it("ignores duplicate rapid clicks on 发送下一条 while the first dispatch is in flight", async () => {
    const stopped = snapshot(1, "aborted", ["已停止的任务"]);
    const first = {
      id: createId("queue"),
      conversationId: stopped.conversation.id,
      content: "排队第一条",
      artifactIds: [],
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    const second = {
      id: createId("queue"),
      conversationId: stopped.conversation.id,
      content: "排队第二条",
      artifactIds: [],
      position: 1,
      createdAt: 2,
      updatedAt: 2,
    };
    let items = [first, second];
    const deferred = Promise.withResolvers<AgentSessionSnapshot>();
    const runQueued = vi.fn<AgentSource["runQueued"]>(() => deferred.promise);
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => stopped,
          listQueue: async () => items,
          runQueued,
        })}
        tabSource={tabs()}
      />,
    );
    const sendNext = await screen.findByRole("button", { name: "发送下一条" });
    fireEvent.click(sendNext);
    fireEvent.click(sendNext);
    expect(runQueued).toHaveBeenCalledTimes(1);
    items = [second];
    deferred.resolve(
      snapshot(1, "running", ["已停止的任务", first.content], stopped.conversation.id),
    );
    await waitFor(() => {
      const queue = screen.getByRole("region", { name: "排队中的指令" });
      expect(within(queue).queryByText("排队第一条")).not.toBeInTheDocument();
      expect(within(queue).getByText("排队第二条")).toBeVisible();
    });
    expect(
      await screen.findByText("排队第一条", { selector: ".wa-message-content" }),
    ).toBeVisible();
  });

  it("offers inline recovery actions when running a queued instruction hits a closed tab", async () => {
    const stopped = snapshot(1, "failed", ["上次任务", "失败了"]);
    const head = {
      id: createId("queue"),
      conversationId: stopped.conversation.id,
      content: "继续执行下一步",
      artifactIds: [],
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    const continued = snapshot(
      1,
      "completed",
      [head.content, "纯对话已完成"],
      stopped.conversation.id,
    );
    let firstCall = true;
    const runQueued = vi.fn<AgentSource["runQueued"]>(async () => {
      if (firstCall) {
        firstCall = false;
        throw new Error("The followed tab is not available");
      }
      return continued;
    });
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => stopped,
          listQueue: async () => (firstCall ? [head] : []),
          runQueued,
        })}
        tabSource={tabs({ id: 2, url: "https://other.test/", title: "Other" })}
      />,
    );
    const sendNext = await screen.findByRole("button", { name: "发送下一条" });
    await userEvent.click(sendNext);
    expect(await screen.findByText("原任务页面已关闭，请选择继续方式：")).toBeVisible();
    expect(screen.getByRole("button", { name: "在当前页面继续" })).toBeVisible();
    const unboundButton = screen.getByRole("button", { name: "以纯对话继续" });
    await userEvent.click(unboundButton);
    await waitFor(() => expect(runQueued).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("原任务页面已关闭，请选择继续方式：")).not.toBeInTheDocument();
  });

  it.each([true, false])(
    "reports steering acceptance %s in the side panel toast and preserves rejected text",
    async (accepted) => {
      const running = snapshot(1, "running", ["检查表单"]);
      const steer = vi.fn(async () => accepted);
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({ current: async () => running, steer })}
          tabSource={tabs()}
        />,
      );
      const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
      await userEvent.type(input, "只看校验");
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      const title = accepted ? "已插话，下一步生效" : "插话失败：任务已结束";
      await waitFor(() => expect(screen.getAllByText(title)).toHaveLength(1));
      if (accepted) await waitFor(() => expect(input).toHaveValue(""));
      else {
        expect(input).toHaveValue("只看校验");
        expect(screen.getByRole("button", { name: "改为发送" })).toBeInTheDocument();
      }
    },
  );

  it("keeps the last completion update while saving before a failed task switch", async () => {
    const running = snapshot(1, "running", ["运行中的任务"]);
    const completed = snapshot(
      1,
      "completed",
      ["运行中的任务", "最终结果已到达"],
      running.conversation.id,
    );
    completed.run.id = running.run.id;
    const other = snapshot(1, "completed", ["已删除的任务"]);
    let update: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    const agent = source({
      current: async () => running,
      get: async (id) => (id === running.run.id ? completed : undefined),
      subscribe(listener) {
        update = listener;
        return () => undefined;
      },
    });
    const dependencies = props();
    const tabSource = tabs();
    const view = render(
      <SidePanelChat {...dependencies} agentSource={agent} tabSource={tabSource} />,
    );
    await waitFor(() =>
      expect(screen.getByText("运行中的任务", { selector: ".wa-message-content" })).toBeVisible(),
    );
    const composer = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.change(composer, { target: { value: "未保存的草稿" } });
    let release: (() => void) | undefined;
    const updateDraft = dependencies.draftSource.update.bind(dependencies.draftSource);
    vi.spyOn(dependencies.draftSource, "update").mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return updateDraft(...args);
    });
    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{ kind: "open", requestId: 1, run: other.run }}
      />,
    );
    await waitFor(() => expect(release).toBeDefined());
    act(() => update(completed.run));
    // Cross the stream's coalescing window while the draft save is still pending.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 180));
    });
    await act(async () => release?.());
    expect(await screen.findByText("找不到这个会话")).toBeVisible();
    expect(await screen.findByText("最终结果已到达")).toBeVisible();
  });

  it("keeps a new task isolated from a delayed old stream receipt and later old events", async () => {
    const old = snapshot(1, "completed", ["旧任务", "迟到的旧回复"]);
    let update: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    let finish: ((value: AgentSessionSnapshot) => void) | undefined;
    const get = vi
      .fn<AgentSource["get"]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(old);
    const start = vi.fn<AgentSource["start"]>(async (_text, _runId, _ids, _mode, conversationId) =>
      snapshot(1, "running", ["新任务"], conversationId),
    );
    const agent = source({
      current: async () => old,
      get,
      start,
      subscribe(listener) {
        update = listener;
        return () => undefined;
      },
    });
    const dependencies = props();
    const tabSource = tabs();
    const view = render(
      <SidePanelChat {...dependencies} agentSource={agent} tabSource={tabSource} />,
    );
    expect(await screen.findByText("迟到的旧回复")).toBeVisible();
    act(() => update(old.run));
    await waitFor(() => expect(finish).toBeDefined());
    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{ kind: "new", requestId: 1 }}
      />,
    );
    await waitFor(() => expect(screen.queryByText("迟到的旧回复")).not.toBeInTheDocument());
    const user = userEvent.setup();
    await user.type(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), "新任务");
    await act(async () => finish?.(old));
    expect(screen.queryByText("迟到的旧回复")).not.toBeInTheDocument();
    act(() => update(old.run));
    expect(screen.queryByText("迟到的旧回复")).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[4]).not.toBe(old.conversation.id);
  });

  it("keeps the open session while browsing and shows only the single active page chip", async () => {
    const first = snapshot(1, "completed", ["总结页面", "这是摘要"]);
    const second = snapshot(2, "completed", ["第二个标签页", "另一段回复"]);
    const tabSource = tabs();
    let current = first;
    const agent = source({ current: vi.fn(async () => current) });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabSource} />);
    expect(await screen.findByText("这是摘要")).toBeInTheDocument();
    current = second;
    act(() => tabSource.emit({ id: 2, title: "Tab 2", url: "https://second.test/" }));
    expect(await screen.findByText("这是摘要")).toBeInTheDocument();
    expect(screen.queryByText("另一段回复")).toBeNull();
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：Tab 2/u,
    );
    expect(screen.queryByTestId("switch-to-browsed-tab-chip")).toBeNull();
    expect(screen.queryByTestId("completed-task-origin-chip")).toBeNull();
    expect(agent.current).toHaveBeenCalledTimes(1);
    act(() => tabSource.emit({ id: 1, title: "Example 页面", url: "https://example.test/" }));
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：Example 页面/u,
    );
    expect(screen.getByText("这是摘要")).toBeInTheDocument();
  });

  it("shows a minimal jump-to-reply-tab pill with tooltip before the current page chip when browsing another tab", async () => {
    const user = userEvent.setup();
    const first = snapshot(1, "completed", ["总结页面", "这是摘要"]);
    const tabSource = tabs();
    const updateTab = vi.fn(async () => ({ id: 1, windowId: 1, active: true }));
    const getTab = vi.fn(async () => ({
      id: 1,
      windowId: 1,
      url: "https://example.test/page",
    }));
    const updateWindow = vi.fn(async () => ({ id: 1, focused: true }));
    vi.stubGlobal("chrome", {
      tabs: { get: getTab, update: updateTab },
      windows: { update: updateWindow },
    });

    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: vi.fn(async () => first) })}
        tabSource={tabSource}
      />,
    );
    expect(await screen.findByText("这是摘要")).toBeInTheDocument();
    // On the same tab as the reply, the reply-tab pill stays hidden.
    expect(screen.queryByRole("button", { name: /跳转到本轮回复页/u })).toBeNull();

    // Switch to another tab: minimal reply-tab pill appears immediately before the current page chip.
    act(() => tabSource.emit({ id: 2, title: "Tab 2", url: "https://second.test/" }));
    const replyPill = screen.getByRole("button", { name: "跳转到本轮回复页 · example.test" });
    expect(replyPill).toBeVisible();
    expect(replyPill).toHaveAttribute("data-tip", "跳转到本轮回复页 · example.test");
    expect(replyPill).toHaveTextContent("回复页");

    const currentChip = screen.getByRole("button", { name: "回到该页" });
    expect(
      replyPill.compareDocumentPosition(currentChip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(replyPill);
    await waitFor(() => expect(updateTab).toHaveBeenCalledWith(1, { active: true }));

    // Switching back to tab 1 hides the pill again.
    act(() => tabSource.emit({ id: 1, title: "Example 页面", url: "https://example.test/page" }));
    expect(screen.queryByRole("button", { name: /跳转到本轮回复页/u })).toBeNull();
  });

  it("hides the reply-tab pill when already viewing the same URL or a reopened reply tab", async () => {
    const user = userEvent.setup();
    const first = snapshot(1, "completed", ["总结页面", "这是摘要"]);
    const tabSource = tabs();
    const createTab = vi.fn(async () => ({ id: 99, windowId: 1, active: true }));
    vi.stubGlobal("chrome", {
      tabs: {
        get: vi.fn(async () => {
          throw new Error("No tab with id: 1");
        }),
        query: vi.fn(async () => []),
        update: vi.fn(async () => ({ id: 99, windowId: 1, active: true })),
        create: createTab,
      },
      windows: { update: vi.fn(async () => ({ id: 1, focused: true })) },
    });

    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: vi.fn(async () => first) })}
        tabSource={tabSource}
      />,
    );
    expect(await screen.findByText("这是摘要")).toBeInTheDocument();

    // Another tab with the exact same URL as the reply target hides the pill.
    act(() => tabSource.emit({ id: 42, title: "Example 页面", url: "https://example.test/" }));
    expect(screen.queryByRole("button", { name: /跳转到本轮回复页/u })).toBeNull();

    // Switching to a different page shows the pill.
    act(() => tabSource.emit({ id: 2, title: "Tab 2", url: "https://second.test/" }));
    const replyPill = screen.getByRole("button", { name: "跳转到本轮回复页 · example.test" });
    expect(replyPill).toBeVisible();

    // Clicking the pill reopens the URL in tab 99; even if the page adjusts query params on load,
    // being on the reopened same-origin tab hides the pill.
    await user.click(replyPill);
    await waitFor(() =>
      expect(createTab).toHaveBeenCalledWith({ url: "https://example.test/", active: true }),
    );
    act(() =>
      tabSource.emit({
        id: 99,
        title: "Example 页面",
        url: "https://example.test/?ref=reopened",
      }),
    );
    expect(screen.queryByRole("button", { name: /跳转到本轮回复页/u })).toBeNull();
  });

  it("sends directly on the current page without blocking when the previous tab was closed", async () => {
    const user = userEvent.setup();
    const previous = snapshot(1, "completed", ["后台任务", "第一轮已完成"]);
    const start = vi.fn<AgentSource["start"]>(async () =>
      snapshot(2, "running", ["后台任务", "第一轮已完成", "继续执行"], previous.conversation.id),
    );
    const tabSource = tabs();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => previous, start })}
        tabSource={tabSource}
      />,
    );
    expect(await screen.findByText("第一轮已完成")).toBeVisible();
    act(() => tabSource.emit({ id: 2, title: "新浏览页", url: "https://second.test/" }));

    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "继续执行{Enter}");
    expect(screen.queryByText(/原绑定标签页已关闭/u)).toBeNull();
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith(
        "继续执行",
        previous.run.id,
        [],
        undefined,
        previous.conversation.id,
        { url: "https://second.test/", previousTabId: 1 },
      ),
    );
  });

  it("patches only the streaming run's history entry instead of re-listing the library", async () => {
    const running = snapshot(1, "running", ["正在运行的会话"]);
    const other = snapshot(1, "completed", ["另一个会话"]);
    const updated = snapshot(1, "running", ["正在运行的会话", "流式片段"], running.conversation.id);
    updated.run.id = running.run.id;
    updated.run.revision = 2;
    let update: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    const get = vi.fn(async () => updated);
    const list = vi.fn(async () => [running, other]);
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => running,
          get,
          list,
          subscribe(listener) {
            update = listener;
            return () => undefined;
          },
        })}
        tabSource={tabs()}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "打开历史会话" }));
    await waitFor(() => expect(list).toHaveBeenCalled());
    const before = list.mock.calls.length;

    await act(async () => {
      update(updated.run);
      // Cross the 120ms coalescing window of the stream flush.
      await new Promise((resolve) => setTimeout(resolve, 180));
    });

    expect(get).toHaveBeenCalled();
    // `list()` returns every snapshot with every message; a per-delta call was the real cost.
    expect(list.mock.calls.length).toBe(before);
  });

  it("queues on the pinned run without asking again when browsing another tab", async () => {
    const user = userEvent.setup();
    const running = snapshot(1, "running", ["正在运行"]);
    const enqueue = enqueueSpy(running);
    const tabSource = tabs();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => running, enqueue })}
        tabSource={tabSource}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    act(() => tabSource.emit({ id: 2, title: "百科", url: "https://wiki.test/" }));
    expect(
      await screen.findByRole("button", { name: "回到该页", description: /Example 页面/u }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "回到该页" })).toBeVisible();
    await user.type(input, "补充问题{Enter}");
    await waitFor(() =>
      expect(enqueue).toHaveBeenCalledWith(running.run.id, "补充问题", undefined, []),
    );
    expect(screen.queryByRole("button", { name: "在此页继续" })).not.toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("retains an idle draft until the new active tab is available", async () => {
    const user = userEvent.setup();
    const tabSource = tabs();
    const start = vi.fn<AgentSource["start"]>(async () => snapshot(2, "running", ["草稿"]));
    render(<SidePanelChat {...props()} tabSource={tabSource} agentSource={source({ start })} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "草稿");

    act(() => tabSource.emit(undefined));
    await user.keyboard("{Enter}");
    expect(await screen.findByText("当前页面尚未就绪，请稍后重试。输入已保留。")).toBeVisible();
    expect(input).toHaveValue("草稿");
    expect(start).not.toHaveBeenCalled();

    act(() => tabSource.emit({ id: 2, title: "新页面", url: "https://next.test/" }));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[5]).toEqual({ url: "https://next.test/" });
  });

  it("keeps queueing on the bound run while the browsed tab resolves", async () => {
    const user = userEvent.setup();
    const running = snapshot(1, "running", ["正在运行"]);
    const enqueue = enqueueSpy(running);
    const tabSource = tabs();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => running, enqueue })}
        tabSource={tabSource}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    act(() => tabSource.emit(undefined));
    await user.type(input, "等待网页确认{Enter}");
    await waitFor(() =>
      expect(enqueue).toHaveBeenCalledWith(running.run.id, "等待网页确认", undefined, []),
    );
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("returns to the running target and shows the active page after the run finishes", async () => {
    const user = userEvent.setup();
    const running = snapshot(1, "running", ["正在运行"]);
    const completed = snapshot(1, "completed", ["正在运行", "已完成"], running.conversation.id);
    completed.run.id = running.run.id;
    const second = snapshot(2, "completed", ["第二个任务"]);
    const tabSource = tabs({ id: 1, windowId: 7, title: "原页面", url: "https://example.test/" });
    let update: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    let current = running;
    const focusWindow = vi.fn(async () => undefined);
    const focusTab = vi.fn(async () => undefined);
    vi.stubGlobal("chrome", { tabs: { update: focusTab }, windows: { update: focusWindow } });
    try {
      render(
        <SidePanelChat
          {...props()}
          tabSource={tabSource}
          readinessSource={{ load: async () => ({ status: { providerConfigured: true } }) }}
          agentSource={source({
            current: async () => current,
            get: async () => completed,
            subscribe(listener) {
              update = listener;
              return () => undefined;
            },
          })}
        />,
      );
      await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
      current = second;
      act(() => tabSource.emit({ id: 2, title: "第二页", url: "https://second.test/" }));
      await user.click(await screen.findByRole("button", { name: "回到该页" }));
      await waitFor(() => expect(focusTab).toHaveBeenCalledWith(1, { active: true }));
      expect(focusWindow).toHaveBeenCalledWith(7, { focused: true });
      act(() => update(completed.run));
      expect(await screen.findByText("已完成")).toBeVisible();
      expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
        /当前页面：第二页/u,
      );
      expect(screen.queryByTestId("switch-to-browsed-tab-chip")).toBeNull();
      expect(screen.queryByRole("heading", { name: "第二个任务" })).toBeNull();
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("keeps a starting request bound until the start response arrives", async () => {
    const user = userEvent.setup();
    const tabSource = tabs();
    let completeStart: ((value: AgentSessionSnapshot) => void) | undefined;
    const start = vi.fn<AgentSource["start"]>(
      () =>
        new Promise((resolve) => {
          completeStart = resolve;
        }),
    );
    render(<SidePanelChat {...props()} tabSource={tabSource} agentSource={source({ start })} />);
    await user.type(
      await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
      "开始任务{Enter}",
    );
    await waitFor(() => expect(completeStart).toBeDefined());
    act(() => tabSource.emit({ id: 2, title: "第二页", url: "https://second.test/" }));
    expect(
      await screen.findByRole("button", {
        name: "回到该页",
        description: /任务页面：Example 页面/u,
      }),
    ).toBeVisible();
    expect(
      await screen.findByRole("button", { name: "回到该页", description: /Example 页面/u }),
    ).toBeVisible();
    await act(async () => completeStart?.(snapshot(1, "running", ["开始任务"])));
    expect(
      screen.getByRole("button", {
        name: "回到该页",
        description: /任务页面：Example 页面/u,
      }),
    ).toBeVisible();
  });

  it("continues directly on the currently browsed page without requiring a manual switch click", async () => {
    const user = userEvent.setup();
    const previous = snapshot(1, "completed", ["旧会话", "原有回复"]);
    const start = vi.fn<AgentSource["start"]>(async (_text, _runId, _a, _e, convId, binding) =>
      snapshot(
        binding?.url === "https://third.test/" ? 3 : 1,
        "running",
        ["旧会话", "原有回复", "最新草稿"],
        convId ?? previous.conversation.id,
      ),
    );
    const tabSource = tabs();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => previous, start })}
        tabSource={tabSource}
      />,
    );
    expect(await screen.findByText("原有回复")).toBeVisible();
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "最新草稿");
    act(() => tabSource.emit({ id: 2, title: "百科", url: "https://wiki.test/" }));
    expect(input).toHaveValue("最新草稿");
    expect(start).not.toHaveBeenCalled();
    act(() => tabSource.emit({ id: 3, title: "第三页", url: "https://third.test/" }));

    await user.click(input);
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith(
        "最新草稿",
        previous.run.id,
        [],
        undefined,
        previous.conversation.id,
        { url: "https://third.test/", previousTabId: 1 },
      ),
    );
    expect(screen.getByText("原有回复")).toBeVisible();
  });

  it("shows a body search snippet and opens trajectory settings for the matching conversation", async () => {
    const user = userEvent.setup();
    const body = "助手在正文记录了独特线索。";
    const saved = snapshot(1, "completed", ["历史会话标题", body]);
    const openSettings = vi.spyOn(chromeExtensionSource, "openSettings").mockResolvedValue();
    vi.stubGlobal("chrome", {});
    try {
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({ listHistory: async () => [saved] })}
          tabSource={tabs()}
          readinessSource={{ load: async () => ({ status: { providerConfigured: true } }) }}
        />,
      );
      await user.click(await screen.findByRole("button", { name: "打开历史会话" }));
      await user.type(screen.getByRole("searchbox", { name: "搜索会话" }), "独特线索");
      const drawer = screen.getByRole("dialog", { name: "历史会话" });
      const snippet = await within(drawer).findByText(
        (_content, element) =>
          element?.matches(".wa-conversation-snippet") === true && element.textContent === body,
      );
      expect(snippet).toBeVisible();
      expect(snippet.querySelector("mark")).toHaveTextContent("独特线索");

      await user.click(within(drawer).getByRole("button", { name: "会话操作：历史会话标题" }));
      await user.click(screen.getByRole("menuitem", { name: "查看执行轨迹" }));
      expect(openSettings).toHaveBeenCalledExactlyOnceWith({
        focus: "trajectory",
        conversationId: saved.conversation.id,
      });
    } finally {
      cleanup();
      openSettings.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("uses the current page when the original tab has navigated before opening history", async () => {
    const user = userEvent.setup();
    const saved = snapshot(1, "completed", ["早先的会话", "早先的回复"]);
    const start = vi.fn<AgentSource["start"]>(async () =>
      snapshot(1, "running", ["早先的会话", "早先的回复"], saved.conversation.id),
    );
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          listHistory: async () => [saved],
          getHistory: async () => saved,
          start,
        })}
        tabSource={tabs({ id: 1, title: "后来打开的网页", url: "https://example.test/new" })}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "打开历史会话" }));
    expect(screen.queryByRole("tablist", { hidden: true })).toBeNull();
    expect(screen.queryByRole("tabpanel", { hidden: true })).toBeNull();
    await user.click(await screen.findByRole("menuitem", { name: "切换到 早先的会话" }));
    expect(await screen.findByText("早先的回复")).toBeVisible();

    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "继续命令{Enter}");
    await waitFor(() =>
      expect(start).toHaveBeenCalledExactlyOnceWith(
        "继续命令",
        saved.run.id,
        [],
        undefined,
        saved.conversation.id,
        { url: "https://example.test/new" },
      ),
    );
  });

  it("steers the pinned run rather than the browsed tab", async () => {
    const user = userEvent.setup();
    const running = snapshot(1, "running", ["正在运行"]);
    const steer = vi.fn(async () => undefined);
    const tabSource = tabs();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => running, steer })}
        tabSource={tabSource}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    act(() => tabSource.emit({ id: 2, title: "百科", url: "https://wiki.test/" }));
    await user.type(input, "调整方向");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(steer).toHaveBeenCalledWith(running.run.id, "调整方向", []));
    await waitFor(() => expect(input).toHaveValue(""));
    await waitFor(() => expect(screen.getAllByText("已插话，下一步生效")).toHaveLength(1));
  });

  it("forwards attached images when steering or queueing during an active run", async () => {
    const user = userEvent.setup();
    const running = snapshot(1, "running", ["正在运行"]);
    const steer = vi.fn<AgentSource["steer"]>(async () => true);
    const enqueue = vi.fn<AgentSource["enqueue"]>(async (_runId, content, _mode, artifactIds) =>
      QueuedInstructionSchema.parse({
        id: createId("queue"),
        conversationId: running.conversation.id,
        content,
        artifactIds: artifactIds ?? [],
        position: 0,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const { container } = render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => running, steer, enqueue })}
        tabSource={tabs()}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!fileInput) throw new Error("Missing file input");

    // 1. Steer with an attached image
    const steerImage = new File([new Uint8Array([137, 80, 78, 71])], "steer.png", {
      type: "image/png",
    });
    await user.upload(fileInput, steerImage);
    expect(await screen.findByText("steer.png")).toBeVisible();
    await user.type(input, "结合这张截图改一下");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(steer).toHaveBeenCalledOnce());
    const steerArtifacts = steer.mock.calls[0]?.[2];
    expect(steer.mock.calls[0]?.[0]).toBe(running.run.id);
    expect(steer.mock.calls[0]?.[1]).toBe("结合这张截图改一下");
    expect(steerArtifacts).toHaveLength(1);
    expect(await screen.findByText(/结合这张截图改一下 · 附 1 个文件/u)).toBeVisible();

    // 2. Queue with an attached image
    const queueImage = new File([new Uint8Array([137, 80, 78, 71])], "queue.png", {
      type: "image/png",
    });
    await user.upload(fileInput, queueImage);
    expect(await screen.findByText("queue.png")).toBeVisible();
    await user.type(input, "下一轮看这张图{Enter}");
    await waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
    expect(enqueue.mock.calls[0]?.[0]).toBe(running.run.id);
    expect(enqueue.mock.calls[0]?.[1]).toBe("下一轮看这张图");
    expect(enqueue.mock.calls[0]?.[3]).toHaveLength(1);
  });

  it("shows a side-panel error toast when queueing a follow-up fails", async () => {
    const user = userEvent.setup();
    const running = snapshot(1, "running", ["正在运行"]);
    const enqueue = vi.fn(async () => {
      throw new Error("队列暂不可用");
    });
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => running, enqueue })}
        tabSource={tabs()}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    await user.type(input, "失败的补充指令{Enter}");
    const toast = await screen.findByText("队列暂不可用", { selector: ".wa-page-toast strong" });
    expect(toast.closest(".wa-page-toast")).toHaveClass("is-error");
  });

  it("keeps the target and draft when the active page is no longer available", async () => {
    const user = userEvent.setup();
    const previous = snapshot(1, "completed", ["保留会话", "之前的回复"]);
    const start = vi.fn<AgentSource["start"]>(async () => {
      throw new Error("STALE_TARGET: page changed");
    });
    const tabSource = tabs();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => previous, start })}
        tabSource={tabSource}
      />,
    );
    expect(await screen.findByText("之前的回复")).toBeVisible();
    act(() => tabSource.emit({ id: 2, title: "百科", url: "https://wiki.test/" }));
    const input = screen.getByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "保留草稿{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(await screen.findByText(/页面连接已失效/u)).toBeVisible();
    expect(input).toHaveValue("保留草稿");
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：百科/u,
    );
    expect(screen.getByText("之前的回复")).toBeVisible();
  });

  it("does not let an unrelated restricted tab block the pinned task", async () => {
    const user = userEvent.setup();
    const running = snapshot(1, "running", ["HN 任务"]);
    const enqueue = enqueueSpy(running);
    const tabSource = tabs({ id: 1, title: "Hacker News", url: "https://news.ycombinator.com/" });
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => running, enqueue })}
        tabSource={tabSource}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    act(() =>
      tabSource.emit({
        id: 2,
        title: "扩展商店",
        url: "https://chromewebstore.google.com/detail/example",
      }),
    );
    await user.type(input, "尝试发送{Enter}");
    await waitFor(() =>
      expect(enqueue).toHaveBeenCalledWith(running.run.id, "尝试发送", undefined, []),
    );
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /任务页面：Hacker News/u,
    );
  });

  it("continues an explicitly opened conversation directly on the currently browsed page", async () => {
    const user = userEvent.setup();
    const previous = snapshot(1, "completed", ["旧会话", "结果"]);
    const start = vi.fn(async () => snapshot(2, "running", ["新指令"], previous.conversation.id));
    const agent = source({ get: async () => previous, start });
    const tabSource = tabs({ id: 2, title: "百科", url: "https://wiki.test/" });
    const dependencies = props();
    const view = render(
      <SidePanelChat {...dependencies} agentSource={agent} tabSource={tabSource} />,
    );
    await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{ kind: "open", requestId: 1, run: previous.run }}
      />,
    );
    expect(await screen.findByText("结果")).toBeVisible();
    expect(screen.queryByTestId("switch-to-browsed-tab-chip")).toBeNull();
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    expect(screen.queryByRole("region", { name: "任务上下文" })).toBeNull();
    await user.type(input, "继续之前的任务{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start).toHaveBeenCalledWith(
      "继续之前的任务",
      previous.run.id,
      [],
      undefined,
      previous.conversation.id,
      { url: "https://wiki.test/", previousTabId: 1 },
    );
  });

  it("shows the live page title when opening another tab's running task", async () => {
    const previous = snapshot(1, "running", ["旧会话", "结果"]);
    const tabSource = tabs({ id: 2, title: "百科", url: "https://wiki.test/" });
    const getTab = vi.fn(async () => ({
      id: 1,
      windowId: 7,
      title: "原网页的标题",
      url: "https://example.test/",
    }));
    vi.stubGlobal("chrome", { tabs: { get: getTab } });
    try {
      const agent = source({ get: async () => previous });
      const dependencies = props();
      const view = render(
        <SidePanelChat
          {...dependencies}
          agentSource={agent}
          tabSource={tabSource}
          readinessSource={{ load: async () => ({ status: { providerConfigured: true } }) }}
        />,
      );
      await screen.findByRole("combobox", { name: "给 Agent 的指令" });
      view.rerender(
        <SidePanelChat
          {...dependencies}
          agentSource={agent}
          tabSource={tabSource}
          readinessSource={{ load: async () => ({ status: { providerConfigured: true } }) }}
          request={{ kind: "open", requestId: 1, run: previous.run }}
        />,
      );
      expect(
        await screen.findByRole("button", {
          name: "回到该页",
          description: /任务页面：原网页的标题/u,
        }),
      ).toBeVisible();
      expect(getTab).toHaveBeenCalledWith(1);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("sends a configured starter shortcut directly", async () => {
    const user = userEvent.setup();
    const start = vi.fn(async (_prompt: string) =>
      snapshot(1, "running", [STARTER_RESTYLE_PROMPT]),
    );
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabs()}
        readinessSource={{ load: async () => ({ status: { providerConfigured: true } }) }}
      />,
    );
    await user.click(await summaryShortcut());
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[0]).toBe(STARTER_RESTYLE_PROMPT);
  });

  it("starts a task from the side panel composer", async () => {
    const user = userEvent.setup();
    const start = vi.fn(async (_prompt: string) => snapshot(1, "running", ["帮我总结"]));
    render(<SidePanelChat {...props()} agentSource={source({ start })} tabSource={tabs()} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "帮我总结{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(start.mock.calls[0]?.[0]).toBe("帮我总结");
  });

  it("guides an unconfigured user to connect a model while retaining the instruction", async () => {
    const user = userEvent.setup();
    const start = vi.fn();
    const openSettings = vi.fn();
    const readinessSource = {
      load: async () =>
        projectPublicSettings(SettingsSnapshotSchema.parse({ providers: { profiles: [] } })),
    };
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabs()}
        readinessSource={readinessSource}
        onOpenSettings={openSettings}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "连接模型" }));
    expect(openSettings).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "给 Agent 的指令" })).not.toBeInTheDocument();
  });

  it("routes empty-conversation chips to settings while unconfigured and keeps them drafting while loading", async () => {
    const user = userEvent.setup();
    const start = vi.fn();
    const openSettings = vi.fn();
    const readinessSource = {
      load: async () =>
        projectPublicSettings(SettingsSnapshotSchema.parse({ providers: { profiles: [] } })),
    };
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabs()}
        readinessSource={readinessSource}
        onOpenSettings={openSettings}
      />,
    );

    // 未配置：空状态只留连接按钮，点击打开设置，不发送。
    await user.click(await screen.findByRole("button", { name: "连接模型" }));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();

    // undefined（加载中/未返回）：快捷项直接发送，不路由到设置。
    // start 用挂起 promise，草稿在收据到达前不会被 consume 清空。
    cleanup();
    const pendingStart = vi.fn(() => new Promise<AgentSessionSnapshot>(() => undefined));
    const loadingReadiness = {
      load: () => new Promise<{ status: { providerConfigured: boolean } }>(() => undefined),
    };
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start: pendingStart })}
        tabSource={tabs()}
        readinessSource={loadingReadiness}
        onOpenSettings={openSettings}
      />,
    );
    const draftInput = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.click(await summaryShortcut());
    await waitFor(() => expect(draftInput).toHaveValue(STARTER_RESTYLE_PROMPT));
    await waitFor(() => expect(pendingStart).toHaveBeenCalledOnce());
  });

  it("uses extension readiness for a tab-less native panel rather than content-only settings", async () => {
    const defaults = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
    const sendMessage = vi.fn(async (request: { id: string; method: string }) => ({
      version: 1,
      id: request.id,
      ok: request.method === "system.readiness",
      ...(request.method === "system.readiness"
        ? {
            value: {
              providerConfigured: false,
              historyDisplayMode: "context",
              uiMode: "full",
              showUsageStats: false,
              maxTurns: 2000,
              contextWindow: 128000,
              shortcuts: defaults.shortcuts,
            },
          }
        : {
            error: {
              code: "PERMISSION_DENIED",
              message: "Content document required",
              retryable: false,
            },
          }),
    }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    try {
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({})}
          tabSource={tabs()}
          onOpenSettings={vi.fn()}
        />,
      );
      expect(await screen.findByRole("button", { name: "连接模型" })).toBeVisible();
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ method: "system.readiness" }),
      );
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("does not reload an empty panel when the active tab changes", async () => {
    const tabSource = tabs();
    const current = vi.fn(async () => undefined);
    render(<SidePanelChat {...props()} agentSource={source({ current })} tabSource={tabSource} />);
    await waitFor(() => expect(current).toHaveBeenCalledTimes(1));
    act(() => tabSource.emit({ id: 2, title: "第二页", url: "https://second.test/" }));
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：第二页/u,
    );
    expect(current).toHaveBeenCalledTimes(1);
  });

  it("keeps the live input and unsent draft in place while browsing", async () => {
    const user = userEvent.setup();
    const tabSource = tabs();
    const create = vi.fn<AgentSource["create"]>(async () => snapshot(1, "created", []));
    render(<SidePanelChat {...props()} agentSource={source({ create })} tabSource={tabSource} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "A页的草稿");
    act(() => tabSource.emit(undefined));
    act(() => tabSource.emit({ id: 2, title: "Tab 2", url: "https://second.test/" }));
    expect(input).toHaveValue("A页的草稿");
    expect(input).toHaveFocus();
    expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toBe(input);
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps unsent text when browsing to a supported page and back", async () => {
    const user = userEvent.setup();
    const internal = {
      id: 1,
      title: "DuoFlow 设置",
      url: "chrome-extension://webassist/options.html",
    };
    const tabSource = tabs(internal);
    const create = vi.fn<AgentSource["create"]>(async () => {
      throw new Error("STALE_TARGET: sender document is not registered");
    });
    const dependencies = props();
    render(
      <SidePanelChat {...dependencies} agentSource={source({ create })} tabSource={tabSource} />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "请总结当前扩展设置页面。");
    // Extension pages get a friendly label instead of the 32-char extension ID.
    expect(await screen.findByTitle(/扩展页面不支持/u)).toBeVisible();
    expect(input).toHaveValue("请总结当前扩展设置页面。");
    expect(create).not.toHaveBeenCalled();

    act(() => tabSource.emit({ id: 2, title: "普通网页", url: "https://example.test/" }));
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：普通网页/u,
    );
    expect(input).toHaveValue("请总结当前扩展设置页面。");
    act(() => tabSource.emit(internal));
    expect(input).toHaveValue("请总结当前扩展设置页面。");
    expect(create).not.toHaveBeenCalled();
  });

  it("starts an independent draft on an unsupported page without creating a backend task", async () => {
    const user = userEvent.setup();
    const dependencies = props();
    const create = vi.fn<AgentSource["create"]>(async (conversationId) =>
      snapshot(1, "created", [], conversationId),
    );
    render(
      <SidePanelChat
        {...dependencies}
        agentSource={source({ create })}
        tabSource={tabs({
          id: 1,
          title: "DuoFlow 设置",
          url: "chrome-extension://webassist/options.html",
        })}
      />,
    );
    const update = vi.spyOn(dependencies.draftSource, "update");
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "保留在内部页的草稿");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 550)));
    await waitFor(() => expect(update).toHaveBeenCalled());
    const originalDraftId = update.mock.calls[0]?.[0];
    if (originalDraftId === undefined) throw new Error("草稿 ID 未生成");

    await user.click(screen.getByRole("button", { name: "新建会话" }));

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue(""),
    );
    expect(create).not.toHaveBeenCalled();
    expect(await dependencies.draftSource.get(originalDraftId)).toMatchObject({
      text: "保留在内部页的草稿",
    });
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "新草稿");
    await waitFor(() =>
      expect(
        vi
          .mocked(dependencies.draftSource.update)
          .mock.calls.some(([id]) => id !== originalDraftId),
      ).toBe(true),
    );
  });

  it("opens a requested history task without creating a task for an unsupported old target", async () => {
    const oldTarget = {
      id: 1,
      title: "DuoFlow 设置",
      url: "chrome-extension://webassist/options.html",
    };
    const opened = snapshot(2, "completed", ["历史任务", "历史会话已打开"]);
    opened.run.target = {
      tabId: 2,
      frameId: 0,
      documentId: "doc-2",
      url: "https://example.test/",
    };
    const create = vi.fn<AgentSource["create"]>(async (conversationId) =>
      snapshot(1, "created", [], conversationId),
    );
    const get = vi.fn<AgentSource["get"]>(async () => opened);
    const agent = source({ create, get });
    const dependencies = props();
    const tabSource = tabs(oldTarget);
    const view = render(
      <SidePanelChat {...dependencies} agentSource={agent} tabSource={tabSource} />,
    );
    await userEvent.type(
      await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
      "内部页草稿",
    );
    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{ kind: "open", requestId: 41, run: opened.run }}
      />,
    );

    expect(await screen.findByText("历史会话已打开")).toBeVisible();
    expect(get).toHaveBeenCalledWith(opened.run.id);
    expect(create).not.toHaveBeenCalled();
  });

  it("handles a new-task request on an unsupported page as an independent draft", async () => {
    const tab = {
      id: 1,
      title: "DuoFlow 设置",
      url: "chrome-extension://webassist/options.html",
    };
    const dependencies = props();
    const create = vi.fn<AgentSource["create"]>(async (conversationId) =>
      snapshot(1, "created", [], conversationId),
    );
    const agent = source({ create });
    const tabSource = tabs(tab);
    const view = render(
      <SidePanelChat {...dependencies} agentSource={agent} tabSource={tabSource} />,
    );
    const update = vi.spyOn(dependencies.draftSource, "update");
    await userEvent.type(
      await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
      "内部页当前草稿",
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 550)));
    const originalDraftId = update.mock.calls[0]?.[0];
    if (originalDraftId === undefined) throw new Error("草稿 ID 未生成");

    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{ kind: "new", requestId: 42 }}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue(""),
    );
    expect(create).not.toHaveBeenCalled();
    expect(await dependencies.draftSource.get(originalDraftId)).toMatchObject({
      text: "内部页当前草稿",
    });
  });

  it("blocks a switch after a normal-page task creation failure and says the draft was saved", async () => {
    const user = userEvent.setup();
    const tabSource = tabs();
    const create = vi.fn<AgentSource["create"]>(async () => {
      throw new Error("当前页面任务创建失败");
    });
    render(<SidePanelChat {...props()} agentSource={source({ create })} tabSource={tabSource} />);
    await user.type(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), "普通页草稿");
    act(() => tabSource.emit({ id: 2, title: "下一页", url: "https://next.test/" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "新建会话" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("草稿已保存");
    expect(screen.getByRole("alert")).toHaveTextContent("创建任务失败");
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：下一页/u,
    );
    expect(create).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue("普通页草稿");
  });

  it("blocks a normal-page switch when flushing the draft fails with a distinct message", async () => {
    const dependencies = props();
    vi.spyOn(dependencies.draftSource, "update").mockRejectedValue(new Error("local write failed"));
    const tabSource = tabs();
    render(<SidePanelChat {...dependencies} agentSource={source({})} tabSource={tabSource} />);
    await userEvent
      .setup()
      .type(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), "未能落盘的草稿");
    act(() => tabSource.emit({ id: 2, title: "下一页", url: "https://next.test/" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "新建会话" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("草稿保存失败");
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：下一页/u,
    );
    expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue("未能落盘的草稿");
  });

  it.each([
    "The sender document is not registered",
    "STALE_TARGET: page changed",
    "STALE_TARGET: approval view closed",
  ])("explains lost page context without assuming installation: %s", async (message) => {
    const user = userEvent.setup();
    const start = vi.fn(async () => {
      throw new Error(message);
    });
    render(<SidePanelChat {...props()} agentSource={source({ start })} tabSource={tabs()} />);
    await user.type(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), "hi{Enter}");
    expect(await screen.findByText(/页面连接已失效.*回到目标网页/u)).toBeInTheDocument();
    expect(screen.queryByText(/安装或更新前/u)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue("hi");
  });

  it.each([
    ["chrome://extensions/", "浏览器内部页"],
    ["https://chromewebstore.google.com/detail/example", "扩展商店"],
    ["https://chrome.google.com/webstore/detail/example", "扩展商店"],
  ])("explains restricted page %s and sends in unbound pure-chat mode", async (url, label) => {
    const unboundSnapshot = (promptText: string, conversationId = createId("conversation")) => {
      const msg = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: promptText,
        createdAt: 1,
        updatedAt: 1,
      });
      return {
        run: AgentRunSchema.parse({
          id: createId("run"),
          sessionId: createId("session"),
          conversationId,
          mode: "guarded",
          status: "running",
          contextScope: "unbound",
          revision: 1,
          eventSequence: 1,
          createdAt: 1,
          updatedAt: 1,
        }),
        conversation: ConversationSchema.parse({
          id: conversationId,
          title: promptText,
          messageIds: [msg.id],
          createdAt: 1,
          updatedAt: 1,
          revision: 1,
        }),
        messages: [msg],
      } as AgentSessionSnapshot;
    };
    const start = vi.fn<AgentSource["start"]>(async (promptText, _runId, _a, _env, convId) =>
      unboundSnapshot(promptText, convId),
    );
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabs({ id: 1, url })}
      />,
    );
    const chip = await screen.findByTitle(new RegExp(`${label}.*纯对话`, "u"));
    expect(chip).toBeVisible();
    expect(chip).toHaveClass("is-restricted");
    expect(chip.title).toContain("点击可切回该标签页");
    await userEvent
      .setup()
      .type(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), "帮我总结{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    // Pure chat passes no pageBinding (6th arg is undefined).
    expect(start.mock.calls[0]?.[0]).toBe("帮我总结");
    expect(start.mock.calls[0]?.[5]).toBeUndefined();
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /纯对话：纯对话任务/u,
    );
  });

  it.each([
    [
      "https://web.ics.purdue.edu/~drkelly/ClarkChalmersTheExtendedMind1998.pdf?utm_source=chatgpt.com#page=1",
      "The Extended Mind",
    ],
    ["https://example.test/manual.PDF?download=1", "manual.PDF"],
    ["chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html", "index.html"],
  ])("treats PDF tab %s as a native readable PDF target", async (url, title) => {
    const start = vi.fn<AgentSource["start"]>(async () => snapshot(1, "running", ["总结这篇 PDF"]));
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabs({ id: 1, title, url })}
      />,
    );
    const chip = await screen.findByTitle(/已支持原生 PDF 文本读取与截图/u);
    expect(chip).toBeVisible();
    expect(chip).toHaveClass("is-pdf");
    expect(chip).not.toHaveClass("is-restricted");
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      new RegExp(`PDF：${title}`, "u"),
    );
    await userEvent
      .setup()
      .type(
        await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
        "总结这篇 PDF{Enter}",
      );
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[5]).toEqual({ url });
  });

  it("allows tasks on file URLs when Chrome has granted file access", async () => {
    const start = vi.fn(async () => snapshot(1, "running", ["本地文件摘要"]));
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabs({ id: 1, url: "file:///tmp/article.html" })}
      />,
    );
    await userEvent
      .setup()
      .type(
        await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
        "本地文件摘要{Enter}",
      );
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(screen.queryByText(/浏览器内部页不支持/u)).not.toBeInTheDocument();
  });

  it("persists the selected permission on a draft before starting its first task", async () => {
    const calls: string[] = [];
    let saved: AgentSessionSnapshot | undefined;
    const create = vi.fn<AgentSource["create"]>(async (conversationId) => {
      calls.push("create");
      saved = snapshot(1, "created", [], conversationId);
      return saved;
    });
    const setConversationPermission = vi.fn<NonNullable<AgentSource["setConversationPermission"]>>(
      async (runId, mode) => {
        calls.push("permission");
        if (!saved || saved.run.id !== runId || saved.run.status !== "created")
          throw new Error("请在当前任务结束后修改会话权限");
        saved = { ...saved, conversation: { ...saved.conversation, executionMode: mode } };
        return saved;
      },
    );
    const start = vi.fn<AgentSource["start"]>(async (_prompt, runId) => {
      calls.push("start");
      if (!saved || saved.run.id !== runId) throw new Error("没有已保存的草稿会话");
      saved = {
        ...saved,
        run: {
          ...saved.run,
          mode: saved.conversation.executionMode ?? "autonomous",
          status: "running",
        },
      };
      return saved;
    });
    const agent = source({ create, setConversationPermission, start });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    await screen.findByRole("combobox", { name: "给 Agent 的指令" });

    // Exercise the public callback; the native-event trust guard is a browser concern.
    await act(async () => permissionView.props?.onChange("read_only"));
    expect(calls).toEqual(["create", "permission"]);
    expect(start).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "会话运行权限：只读" })).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "只读取页面{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(calls).toEqual(["create", "permission", "start"]);
    expect(start).toHaveBeenCalledWith(
      "只读取页面",
      saved?.run.id,
      [],
      undefined,
      saved?.conversation.id,
      { url: "https://example.test/" },
    );
    expect(saved?.run.mode).toBe("read_only");
  });

  it("propagates a permission failure and refreshes a partially committed draft", async () => {
    let draft: AgentSessionSnapshot | undefined;
    const failure = new Error("当前会话权限已保存，但新会话默认权限保存失败，请重试");
    const agent = source({
      create: vi.fn(async (conversationId) => {
        draft = snapshot(1, "created", [], conversationId);
        return draft;
      }),
      get: vi.fn(
        async () =>
          draft && {
            ...draft,
            conversation: { ...draft.conversation, executionMode: "read_only" as const },
          },
      ),
      setConversationPermission: vi.fn(async () => {
        throw failure;
      }),
    });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    await screen.findByRole("combobox", { name: "给 Agent 的指令" });

    await act(async () => {
      await expect(permissionView.props?.onChange("read_only")).rejects.toThrow(failure.message);
    });
    expect(agent.start).not.toHaveBeenCalled();
    expect(agent.get).toHaveBeenCalledWith(draft?.run.id);
    expect(screen.getByRole("button", { name: "会话运行权限：只读" })).toBeInTheDocument();
    expect(await screen.findByText("会话权限保存失败，请重试")).toBeInTheDocument();
  });

  it("keeps a saved permission draft when the earlier current read returns late", async () => {
    let finishCurrent: (value: undefined) => void = () => undefined;
    const pendingCurrent = new Promise<undefined>((resolve) => {
      finishCurrent = resolve;
    });
    let draft: AgentSessionSnapshot | undefined;
    const start = vi.fn<AgentSource["start"]>(async () => {
      if (!draft) throw new Error("draft is missing");
      return { ...draft, run: { ...draft.run, status: "running" } };
    });
    const agent = source({
      current: vi.fn(() => pendingCurrent),
      create: vi.fn(async (conversationId) => {
        draft = snapshot(1, "created", [], conversationId);
        return draft;
      }),
      setConversationPermission: vi.fn(async (_runId, mode) => {
        if (!draft) throw new Error("draft is missing");
        draft = { ...draft, conversation: { ...draft.conversation, executionMode: mode } };
        return draft;
      }),
      start,
    });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await act(async () => {
      await permissionView.props?.onChange("read_only");
    });
    expect(draft).toBeDefined();
    await act(async () => {
      finishCurrent(undefined);
    });
    await userEvent
      .setup()
      .type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "读取页面{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[1]).toBe(draft?.run.id);
  });

  it("does not replace a new conversation with the initial current read", async () => {
    const old = snapshot(1, "completed", ["旧会话", "旧回复"]);
    let finishCurrent: (value: AgentSessionSnapshot) => void = () => undefined;
    const pendingCurrent = new Promise<AgentSessionSnapshot>((resolve) => {
      finishCurrent = resolve;
    });
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: vi.fn(() => pendingCurrent) })}
        tabSource={tabs()}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "新建会话" }));
    await act(async () => {
      finishCurrent(old);
    });
    expect(screen.queryByText("旧回复")).not.toBeInTheDocument();
  });

  it("alerts with a retry when reading the tab's conversations fails", async () => {
    const user = userEvent.setup();
    let currentImpl: () => Promise<AgentSessionSnapshot | undefined> = async () => {
      throw new Error("boom");
    };
    const current = vi.fn(() => currentImpl());
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current })}
        tabSource={tabs()}
        readinessSource={{
          load: async () =>
            projectPublicSettings(SettingsSnapshotSchema.parse({ providers: { profiles: [] } })),
        }}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("读不到这个标签页的会话");
    expect(screen.getByRole("button", { name: "重试" })).toBeVisible();

    // 重试重跑读取；这次 current 返回空，恢复空会话并让连接引导回来。
    currentImpl = async () => undefined;
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "连接模型" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(current).toHaveBeenCalledTimes(2);
  });

  it("alerts with a retry when a stored active run cannot be loaded", async () => {
    const user = userEvent.setup();
    const stored = snapshot(1, "completed", ["已选会话"]);
    let getImpl: (id: string) => Promise<AgentSessionSnapshot | undefined> = async () => {
      throw new Error("boom");
    };
    const agent = source({
      get: vi.fn((id: string) => getImpl(id)),
      current: vi.fn(async () => undefined),
    });
    vi.stubGlobal("chrome", {
      storage: { session: { get: async () => ({ "wa-active-run:1": stored.run.id }) } },
    });
    try {
      render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
      expect(await screen.findByRole("alert")).toHaveTextContent("读不到这个标签页的会话");
      expect(agent.current).not.toHaveBeenCalled();

      // 重试重跑 getActiveRun + source.get；这次 get 成功，恢复会话并移除 alert。
      getImpl = async (id) => (id === stored.run.id ? stored : undefined);
      await user.click(screen.getByRole("button", { name: "重试" }));
      expect(
        await screen.findByText("已选会话", { selector: ".wa-message-content" }),
      ).toBeVisible();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(agent.get).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the empty conversation without a load alert when the tab has none", async () => {
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ current: async () => undefined })}
        tabSource={tabs()}
      />,
    );
    await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("self-heals a stale NOT_FOUND active run pointer and lets the user dismiss inline load alerts", async () => {
    const user = userEvent.setup();
    const fallback = snapshot(1, "completed", ["已恢复的会话"]);
    const remove = vi.fn(async () => undefined);
    const set = vi.fn(async () => undefined);
    const agent = source({
      get: vi.fn(async () => {
        throw Object.assign(new Error("Run not found"), { code: "NOT_FOUND" });
      }),
      current: vi.fn(async () => fallback),
    });
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async () => ({ "wa-active-run:1": createId("run") }),
          set,
          remove,
        },
      },
    });
    try {
      render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
      expect(
        await screen.findByText("已恢复的会话", { selector: ".wa-message-content" }),
      ).toBeVisible();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(agent.current).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }

    // Transient load errors can be dismissed directly without blocking the header.
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => {
            throw new Error("boom");
          },
        })}
        tabSource={tabs()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("读不到这个标签页的会话");
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("uses the current page after same-tab navigation", async () => {
    const user = userEvent.setup();
    const start = vi.fn<AgentSource["start"]>(async () => snapshot(1, "running", ["继续总结"]));
    const tabSource = tabs();
    render(<SidePanelChat {...props()} agentSource={source({ start })} tabSource={tabSource} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    act(() => tabSource.emit({ id: 1, title: "第二页", url: "https://example.test/next" }));
    await user.type(input, "继续总结{Enter}");

    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[0]).toBe("继续总结");
    expect(start.mock.calls[0]?.[5]).toEqual({ url: "https://example.test/next" });
    expect(
      await screen.findByRole("button", {
        name: "回到该页",
        description: /任务页面：第二页/u,
      }),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: "确认新的执行页面" })).not.toBeInTheDocument();
  });

  it("does not ask again for a hash change or a refresh of the same page", async () => {
    const user = userEvent.setup();
    const start = vi.fn(async (_prompt: string) => snapshot(1, "running", ["总结页面"]));
    const tabSource = tabs();
    render(<SidePanelChat {...props()} agentSource={source({ start })} tabSource={tabSource} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    act(() =>
      tabSource.emit({ id: 1, title: "Example 页面", url: "https://example.test/#section" }),
    );
    act(() => tabSource.emit({ id: 1, title: "Example 页面", url: "https://example.test/" }));
    await user.type(input, "总结{Enter}");

    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(screen.queryByRole("region", { name: "确认新的执行页面" })).not.toBeInTheDocument();
  });

  it("uses the current page for a starter shortcut after the tab navigates", async () => {
    const user = userEvent.setup();
    const start = vi.fn(async (_prompt: string) =>
      snapshot(1, "running", [STARTER_RESTYLE_PROMPT]),
    );
    const tabSource = tabs();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabSource}
        readinessSource={{ load: async () => ({ status: { providerConfigured: true } }) }}
      />,
    );
    await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    act(() => tabSource.emit({ id: 1, title: "第二页", url: "https://example.test/next" }));
    await user.click(await summaryShortcut());

    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[0]).toBe(STARTER_RESTYLE_PROMPT);
  });
});

it("opens the tab's selected run and follows another surface without clearing a failed selection", async () => {
  const selected = snapshot(1, "completed", ["selected conversation"]);
  const latest = snapshot(1, "completed", ["latest conversation"]);
  const listeners = new Set<(message: unknown) => void>();
  const set = vi.fn();
  const remove = vi.fn();
  vi.stubGlobal("chrome", {
    storage: {
      session: { get: async () => ({ "wa-active-run:1": selected.run.id }), set, remove },
    },
    runtime: {
      onMessage: {
        addListener: (listener: (message: unknown) => void) => listeners.add(listener),
        removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
      },
    },
  });
  const agent = source({
    current: vi.fn(async () => latest),
    get: vi.fn(async (id) => {
      if (id === "missing") throw new Error("unavailable");
      return id === selected.run.id ? selected : latest;
    }),
  });
  try {
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    await screen.findAllByText("selected conversation");
    expect(agent.current).not.toHaveBeenCalled();
    await act(async () => {
      for (const listener of listeners)
        listener({ type: "wa.active-run.changed", tabId: 1, runId: latest.run.id });
    });
    await screen.findAllByText("latest conversation");
    await act(async () => {
      for (const listener of listeners)
        listener({ type: "wa.active-run.changed", tabId: 1, runId: "missing" });
    });
    await screen.findByText("无法打开当前会话");
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getAllByText("latest conversation").length).toBeGreaterThan(0);
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

describe("SidePanelChat edit and regenerate wiring", () => {
  /** The reported bug: "保存并重新生成" closed the editor with zero provider requests. */
  it("edits through source.restart and replaces the transcript with the returned snapshot", async () => {
    const original = snapshot(1, "completed", [
      "第一轮问题",
      "第一轮回答",
      "第二轮问题",
      "第二轮回答",
    ]);
    const restarted = snapshot(1, "running", ["改过的问题", "新的回答"], original.conversation.id);
    restarted.run.id = createId("run");
    const restart = vi.fn<AgentSource["restart"]>(async () => restarted);
    const agent = source({
      current: vi.fn(async () => original),
      get: vi.fn(async () => original),
      restart,
    });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    const user = userEvent.setup();
    await screen.findAllByText("第一轮问题");
    await user.click(screen.getAllByRole("button", { name: "编辑这条消息" })[0]!);
    const editor = screen.getByRole("textbox", { name: "编辑消息" });
    await user.clear(editor);
    await user.type(editor, "改过的问题");
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));

    await waitFor(() => expect(restart).toHaveBeenCalledOnce());
    expect(restart).toHaveBeenCalledWith(original.run.id, original.messages[0]!.id, {
      action: "edit",
      prompt: "改过的问题",
    });
    // The returned snapshot wins: the messages after the edited one are gone.
    expect(
      await screen.findByText("改过的问题", { selector: ".wa-message-content" }),
    ).toBeVisible();
    expect(screen.queryByText("第二轮问题")).not.toBeInTheDocument();
    expect(screen.queryByText("第二轮回答")).not.toBeInTheDocument();
  });

  it("keeps the editor open and reports the error when restart rejects", async () => {
    const original = snapshot(1, "completed", ["第一轮问题", "第一轮回答"]);
    const restart = vi.fn<AgentSource["restart"]>(async () => {
      throw new Error("任务属于其他标签页，无法编辑");
    });
    const agent = source({
      current: vi.fn(async () => original),
      get: vi.fn(async () => original),
      restart,
    });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    const user = userEvent.setup();
    await screen.findAllByText("第一轮问题");
    await user.click(screen.getAllByRole("button", { name: "编辑这条消息" })[0]!);
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));

    await waitFor(() => expect(restart).toHaveBeenCalledOnce());
    // Editor stays open with the text still editable and reports the failure inline.
    expect(screen.getByRole("textbox", { name: "编辑消息" })).toHaveValue("第一轮问题");
    expect(await screen.findByText("保存失败，请查看错误提示后重试")).toBeVisible();
    expect(document.querySelector(".wa-agent-error") as HTMLElement).toHaveTextContent(
      "任务属于其他标签页，无法编辑",
    );
  });

  it("regenerates from a user message through source.restart", async () => {
    const original = snapshot(1, "completed", [
      "第一轮问题",
      "第一轮回答",
      "第二轮问题",
      "第二轮回答",
    ]);
    const restarted = snapshot(
      1,
      "running",
      ["第一轮问题", "重写的回答"],
      original.conversation.id,
    );
    restarted.run.id = createId("run");
    const restart = vi.fn<AgentSource["restart"]>(async () => restarted);
    const agent = source({
      current: vi.fn(async () => original),
      get: vi.fn(async () => original),
      restart,
    });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabs()} />);
    const user = userEvent.setup();
    await screen.findAllByText("第一轮问题");
    await user.click(screen.getAllByRole("button", { name: "重新生成这条回复" })[0]!);

    await waitFor(() => expect(restart).toHaveBeenCalledOnce());
    expect(restart).toHaveBeenCalledWith(original.run.id, original.messages[0]!.id, {
      action: "regenerate",
    });
    expect(
      await screen.findByText("重写的回答", { selector: ".wa-message-content" }),
    ).toBeVisible();
    expect(screen.queryByText("第二轮回答")).not.toBeInTheDocument();
  });
});

describe("SidePanelChat on extension pages", () => {
  it("labels its own options page instead of showing the 32-char extension ID", async () => {
    const extensionId = "cabddeonkaifnggblignemmdbgcddnbb";
    vi.stubGlobal("chrome", { runtime: { id: extensionId } });
    try {
      const current = vi.fn(async () => {
        throw new Error("sender document is not registered");
      });
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({ current })}
          tabSource={tabs({
            id: 1,
            title: "DuoFlow 设置",
            url: `chrome-extension://${extensionId}/options.html`,
          })}
        />,
      );

      expect(
        await screen.findByText("DuoFlow 设置", { selector: ".wa-target-label" }),
      ).toBeVisible();
      expect(screen.queryByText(extensionId)).toBeNull();
      // No red banner: the page could never register an executor in the first place.
      expect(screen.queryByText("读不到这个标签页的会话")).toBeNull();
      expect(current).not.toHaveBeenCalled();
      // The soft hint still explains why nothing can run here.
      expect(await screen.findByTitle(/DuoFlow 设置不支持/u)).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to a generic label for another extension's page", async () => {
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({})}
        tabSource={tabs({
          id: 1,
          url: "chrome-extension://someotherextensionidhereabcd/panel.html",
        })}
      />,
    );
    expect(await screen.findByText("扩展页面", { selector: ".wa-target-label" })).toBeVisible();
    expect(screen.queryByText("someotherextensionidhereabcd")).toBeNull();
  });
});

describe("SidePanelChat P1 agent-centric flows", () => {
  it("shows running task tab alongside live browsed tab without manual attach/detach and clears task pill on completion", async () => {
    const running = snapshot(1, "running", ["开始任务"]);
    const completed = {
      ...running,
      run: { ...running.run, status: "completed" as const },
    };
    let update: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    const tabSource = tabs({ id: 1, title: "任务原页", url: "https://task.example.test/" });
    const agent = source({
      current: async () => running,
      get: async () => completed,
      subscribe(listener) {
        update = listener;
        return () => undefined;
      },
    });

    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabSource} />);
    const taskChip = await screen.findByRole("button", {
      name: "回到该页",
      description: /任务页面：任务原页/u,
    });
    expect(taskChip).toHaveClass("wa-target-chip", "is-task-pill", "is-running");
    expect(taskChip.querySelector(".wa-target-run-indicator.is-spinning")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "取消附带当前页" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重新附带当前页" })).toBeNull();

    act(() => tabSource.emit({ id: 2, title: "最新浏览页", url: "https://live.example.test/" }));
    expect(screen.queryByRole("button", { name: "当前浏览页面" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "回到该页", description: /任务页面：任务原页/u }),
    ).toBeVisible();

    act(() => update(completed.run));
    const idleChip = await screen.findByRole("button", {
      name: "回到该页",
      description: /当前页面：最新浏览页/u,
    });
    expect(idleChip).not.toHaveClass("is-task-pill");
    expect(idleChip.querySelector(".wa-target-run-indicator")).toBeNull();
    expect(screen.queryByTestId("switch-to-browsed-tab-chip")).toBeNull();
  });

  it("appends compose_context reference chips without overwriting draft text, focuses input, and sends structured references", async () => {
    const user = userEvent.setup();
    const start = vi.fn<AgentSource["start"]>(async (promptText, _runId, _a, _env, convId) =>
      snapshot(1, "completed", [promptText], convId),
    );
    const dependencies = props();
    const tabSource = tabs();
    const agent = source({ start });
    const view = render(
      <SidePanelChat {...dependencies} agentSource={agent} tabSource={tabSource} />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "帮我分析一下");

    const composeIntent = {
      view: "chat" as const,
      action: "compose_context" as const,
      intentId: "intent-selection-1",
      createdAt: Date.now(),
      sourceTabId: 1,
      sourceUrl: "https://example.test/post",
      sourceTitle: "架构笔记",
      context: { kind: "selection" as const, text: "Side Panel 作为主形态" },
    };
    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{ kind: "compose_context", requestId: 101, intent: composeIntent }}
      />,
    );

    expect(await screen.findByText(/选中：Side Panel 作为主形态/u)).toBeVisible();
    expect(input).toHaveValue("帮我分析一下");
    expect(input).toHaveFocus();

    // Same intentId is deduplicated if re-delivered.
    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{ kind: "compose_context", requestId: 102, intent: composeIntent }}
      />,
    );
    expect(screen.getAllByText(/选中：Side Panel 作为主形态/u)).toHaveLength(1);

    // Append a second reference chip, then remove it.
    view.rerender(
      <SidePanelChat
        {...dependencies}
        agentSource={agent}
        tabSource={tabSource}
        request={{
          kind: "compose_context",
          requestId: 103,
          intent: {
            ...composeIntent,
            intentId: "intent-link-2",
            context: { kind: "link", url: "https://docs.example.test/api" },
          },
        }}
      />,
    );
    expect(await screen.findByText(/链接：docs\.example\.test/u)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: /移除引用上下文：链接：docs\.example\.test/u }),
    );
    expect(screen.queryByText(/链接：docs\.example\.test/u)).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[0]).toBe("帮我分析一下");
    expect(start.mock.calls[0]?.[3]).toMatchObject({
      selection: {
        text: "Side Panel 作为主形态",
        sourceHost: "example.test",
        sourcePath: "/post",
      },
      references: [
        expect.objectContaining({
          kind: "selection",
          text: "Side Panel 作为主形态",
          sourceTitle: "架构笔记",
          sourceUrl: "https://example.test/post",
        }),
      ],
    });
    expect(screen.queryByText(/选中：Side Panel 作为主形态/u)).not.toBeInTheDocument();
  });

  it("restores the persisted Side Panel session across close/reopen even on a restricted page", async () => {
    const conversationId = createId("conversation");
    const msg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "assistant",
      content: "重开后恢复的纯对话回复",
      createdAt: 1,
      updatedAt: 1,
    });
    const saved: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "completed",
        contextScope: "unbound",
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
      conversation: ConversationSchema.parse({
        id: conversationId,
        title: "恢复的会话",
        messageIds: [msg.id],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      messages: [msg],
    };

    const sessionStore: Record<string, unknown> = {
      "wa-sidepanel-active-session:7": {
        runId: saved.run.id,
        conversationId: saved.conversation.id,
      },
    };
    vi.stubGlobal("chrome", {
      runtime: { id: "ext-id" },
      windows: { getCurrent: vi.fn(async () => ({ id: 7 })) },
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(sessionStore, items);
          }),
          remove: vi.fn(async (key: string) => {
            delete sessionStore[key];
          }),
        },
      },
    });
    try {
      const getHistory = vi.fn(async (runId: string) =>
        runId === saved.run.id ? saved : undefined,
      );
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({ getHistory })}
          tabSource={tabs({ id: 9, url: "chrome://settings/" })}
        />,
      );
      expect(await screen.findByText("重开后恢复的纯对话回复")).toBeVisible();
      expect(getHistory).toHaveBeenCalledWith(saved.run.id);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a green unread dot when an unfocused background conversation completes and clears it on click", async () => {
    const user = userEvent.setup();
    globalThis.localStorage?.removeItem("wa.unreadCompletedConversations.v1");
    const focused = snapshot(1, "completed", ["当前聚焦会话", "已完成回复"]);
    const backgroundRunning = snapshot(2, "running", ["后台运行中会话"]);
    const backgroundCompleted = snapshot(
      2,
      "completed",
      ["后台运行中会话", "后台已跑完"],
      backgroundRunning.conversation.id,
    );
    backgroundCompleted.run.id = backgroundRunning.run.id;
    backgroundCompleted.run.revision = 2;

    let currentList = [focused, backgroundRunning];
    let emitRun: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => focused,
          list: async () => currentList,
          listHistory: async () => currentList,
          get: async (id) => (id === backgroundCompleted.run.id ? backgroundCompleted : focused),
          getHistory: async (id) =>
            id === backgroundCompleted.run.id ? backgroundCompleted : focused,
          subscribe(listener) {
            emitRun = listener;
            return () => undefined;
          },
        })}
        tabSource={tabs()}
      />,
    );

    await screen.findByText("已完成回复");
    await user.click(await screen.findByRole("button", { name: "打开历史会话" }));
    const drawer = await screen.findByRole("dialog", { name: "历史会话" });
    expect(within(drawer).getByRole("img", { name: "运行中" })).toBeInTheDocument();
    expect(within(drawer).queryByRole("img", { name: "已完成（未读）" })).not.toBeInTheDocument();

    // Background conversation finishes while user is still focused on `focused`.
    currentList = [focused, backgroundCompleted];
    act(() => {
      emitRun(backgroundCompleted.run);
    });

    await waitFor(() => {
      expect(within(drawer).queryByRole("img", { name: "运行中" })).not.toBeInTheDocument();
      expect(within(drawer).getByRole("img", { name: "已完成（未读）" })).toBeInTheDocument();
    });

    // Clicking into the background conversation clears the green unread dot.
    await user.click(within(drawer).getByText("后台运行中会话"));
    await screen.findByText("后台已跑完");

    await user.click(await screen.findByRole("button", { name: "打开历史会话" }));
    const reopenedDrawer = await screen.findByRole("dialog", { name: "历史会话" });
    expect(
      within(reopenedDrawer).queryByRole("img", { name: "已完成（未读）" }),
    ).not.toBeInTheDocument();
  });

  it("does NOT show a green unread dot when an already-completed old conversation receives a stray completed event", async () => {
    const user = userEvent.setup();
    globalThis.localStorage?.removeItem("wa.unreadCompletedConversations.v1");
    const focused = snapshot(1, "completed", ["当前聚焦会话", "已完成回复"]);
    const alreadyCompleted = snapshot(3, "completed", ["旧的已完成会话", "历史回复"]);
    let emitRun: Parameters<AgentSource["subscribe"]>[0] = () => undefined;

    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => focused,
          list: async () => [focused, alreadyCompleted],
          listHistory: async () => [focused, alreadyCompleted],
          get: async () => focused,
          getHistory: async () => focused,
          subscribe(listener) {
            emitRun = listener;
            return () => undefined;
          },
        })}
        tabSource={tabs()}
      />,
    );

    await screen.findByText("已完成回复");
    // Simulate a late background metadata/title broadcast for an already-completed old conversation.
    act(() => {
      emitRun({ ...alreadyCompleted.run, updatedAt: Date.now() });
    });

    await user.click(await screen.findByRole("button", { name: "打开历史会话" }));
    const drawer = await screen.findByRole("dialog", { name: "历史会话" });
    expect(within(drawer).getByText("旧的已完成会话")).toBeInTheDocument();
    expect(within(drawer).queryByRole("img", { name: "已完成（未读）" })).not.toBeInTheDocument();
  });

  it("renders only a single quiet target chip even when browsing away from a completed task", async () => {
    const completed = {
      ...snapshot(10, "completed", ["帮我查一下", "已查好"]),
      run: {
        ...snapshot(10, "completed", ["帮我查一下", "已查好"]).run,
        target: {
          tabId: 10,
          windowId: 7,
          frameId: 0,
          url: "https://www.google.com/search?q=duoflow",
        },
      },
    };
    const tabSource = tabs({
      id: 10,
      title: "Google",
      url: "https://www.google.com/search?q=duoflow",
    });
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => completed,
          get: async () => completed,
        })}
        tabSource={tabSource}
      />,
    );

    await screen.findByText("已查好");
    act(() => tabSource.emit({ id: 20, title: "Linux.do", url: "https://linux.do/" }));

    const row = document.querySelector(".wa-target-chips-row");
    expect(row?.querySelectorAll(".wa-target-chip")).toHaveLength(1);
    expect(screen.queryByTestId("completed-task-origin-chip")).toBeNull();
    expect(screen.queryByTestId("switch-to-browsed-tab-chip")).toBeNull();
    expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
      /当前页面：Linux\.do/u,
    );
    expect(screen.getByTestId("message-task-origin-link")).toHaveTextContent("www.google.com");
  });

  it("shows a completion toast with jump-back action and message footer link when a background task finishes while browsing another tab", async () => {
    const user = userEvent.setup();
    const running = snapshot(10, "running", ["帮我整理页面"]);
    running.run.target = {
      tabId: 10,
      windowId: 7,
      frameId: 0,
      url: "https://linux.do/t/topic/123",
    };
    const completed = {
      ...snapshot(10, "completed", ["帮我整理页面", "已整理完成！"], running.conversation.id),
      run: {
        ...running.run,
        status: "completed" as const,
        revision: running.run.revision + 1,
      },
    };
    let update: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    const tabsGet = vi.fn(async () => ({
      id: 10,
      windowId: 7,
      url: "https://linux.do/t/topic/123",
    }));
    const tabsUpdate = vi.fn(async () => ({ id: 10 }));
    const windowsUpdate = vi.fn(async () => ({ id: 7 }));
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { get: tabsGet, update: tabsUpdate },
      windows: { update: windowsUpdate },
    };

    try {
      const tabSource = tabs({ id: 10, title: "Linux.do", url: "https://linux.do/t/topic/123" });
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({
            current: async () => running,
            get: async () => completed,
            subscribe(listener) {
              update = listener;
              return () => undefined;
            },
          })}
          tabSource={tabSource}
        />,
      );
      await screen.findAllByText("帮我整理页面");

      // User browses away to another tab while task is running
      act(() => tabSource.emit({ id: 20, title: "GitHub", url: "https://github.com/trending" }));
      expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
        /任务页面：Linux\.do/u,
      );

      // Background task finishes while user is on GitHub
      act(() => update(completed.run));

      // 1. Composer switches cleanly to single current-page chip
      expect(await screen.findByText("已整理完成！")).toBeVisible();
      expect(screen.getByRole("button", { name: "回到该页" })).toHaveAccessibleDescription(
        /当前页面：GitHub/u,
      );
      expect(document.querySelectorAll(".wa-target-chips-row .wa-target-chip")).toHaveLength(1);

      // 2. Friendly completion toast with "去查看" appears
      expect(await screen.findByText("后台任务已完成")).toBeVisible();
      const jumpBtn = screen.getByRole("button", { name: "去查看" });
      await user.click(jumpBtn);
      await waitFor(() => expect(tabsUpdate).toHaveBeenCalledWith(10, { active: true }));

      // 3. Subtle origin link in assistant message footer also focuses Tab 10
      const footerLink = screen.getByTestId("message-task-origin-link");
      expect(footerLink).toHaveTextContent("linux.do");
      await user.click(footerLink);
      await waitFor(() => expect(tabsUpdate).toHaveBeenCalledTimes(2));
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it("coalesces repeated cross-tab background task completion toasts on the same host into one counted toast", async () => {
    const active = snapshot(20, "completed", []);
    const bgRun1 = snapshot(10, "running", ["后台任务 1"], createId("conversation"));
    bgRun1.run.id = createId("run");
    bgRun1.run.target = { tabId: 10, windowId: 7, frameId: 0, url: "https://t3.1002047.xyz/a" };
    const bgRun2 = snapshot(10, "running", ["后台任务 2"], createId("conversation"));
    bgRun2.run.id = createId("run");
    bgRun2.run.target = { tabId: 10, windowId: 7, frameId: 0, url: "https://t3.1002047.xyz/b" };
    const bgRunOtherHost = snapshot(11, "running", ["后台任务 3"], createId("conversation"));
    bgRunOtherHost.run.id = createId("run");
    bgRunOtherHost.run.target = {
      tabId: 11,
      windowId: 7,
      frameId: 0,
      url: "https://github.com/org",
    };

    let update: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    const tabSource = tabs({ id: 20, title: "Active Tab", url: "https://example.test/work" });

    render(
      <SidePanelChat
        {...props()}
        agentSource={source({
          current: async () => active,
          subscribe(listener) {
            update = listener;
            return () => undefined;
          },
        })}
        tabSource={tabSource}
      />,
    );
    await screen.findByRole("combobox", { name: "给 Agent 的指令" });

    act(() => {
      update(bgRun1.run);
      update(bgRun2.run);
      update(bgRunOtherHost.run);
    });
    act(() => {
      update({ ...bgRun1.run, status: "completed", revision: bgRun1.run.revision + 1 });
      update({ ...bgRun2.run, status: "completed", revision: bgRun2.run.revision + 1 });
      update({
        ...bgRunOtherHost.run,
        status: "completed",
        revision: bgRunOtherHost.run.revision + 1,
      });
    });

    await waitFor(() => {
      expect(document.querySelectorAll(".wa-page-toast")).toHaveLength(2);
    });
    expect(screen.getByText("×2")).toBeVisible();
    expect(screen.getByText("t3.1002047.xyz")).toBeVisible();
    expect(screen.getByText("github.com")).toBeVisible();
  });

  it("syncs live webpage text selections to Side Panel, supports dismissing, and attaches selection on send", async () => {
    const user = userEvent.setup();
    const start = vi.fn<AgentSource["start"]>(async () => snapshot(1, "running", ["解释这段"]));
    let listener:
      | ((selection: { tabId: number; url: string; title?: string; text: string }) => void)
      | undefined;
    const pageSelectionSource = {
      read: vi.fn(async () => ({
        text: "Parametric Memory",
        url: "https://example.test/memory",
        title: "Memory Paper",
      })),
      subscribe: vi.fn((cb) => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      }),
    };
    const tabSource = tabs({ id: 1, title: "Memory Paper", url: "https://example.test/memory" });

    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabSource}
        pageSelectionSource={pageSelectionSource}
      />,
    );

    // 1. Initial read renders inside Composer context chips (matching Ask Agent), with no top banner
    expect(await screen.findByText("选中：Parametric Memory")).toBeVisible();
    expect(document.querySelector(".wa-selection-context-bar")).toBeNull();

    // 2. User can dismiss the selection chip with ×
    await user.click(
      screen.getByRole("button", { name: "移除引用上下文：选中：Parametric Memory" }),
    );
    expect(screen.queryByText("选中：Parametric Memory")).not.toBeInTheDocument();

    // 3. Selecting new text on the page updates the Composer chip live
    act(() => {
      listener?.({
        tabId: 1,
        url: "https://example.test/memory",
        title: "Memory Paper",
        text: "Active externalism in cognitive science",
      });
    });
    expect(await screen.findByText(/选中：Active externalism in cognitive s/u)).toBeVisible();

    // 4. Sending attaches the live selection as environment.selection and clears the chip once consumed
    await user.type(
      await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
      "解释这段{Enter}",
    );
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[3]?.selection).toEqual({
      text: "Active externalism in cognitive science",
      sourceHost: "example.test",
      sourcePath: "/memory",
    });
    expect(screen.queryByText(/选中：Active externalism/u)).not.toBeInTheDocument();
  });

  it("renders compact user quote tags with locate actions and supports quoting selected assistant reply text", async () => {
    const user = userEvent.setup();
    const conversationId = createId("conversation");
    const firstUserId = createId("message");
    const firstAssistantId = createId("message");
    const secondUserId = createId("message");
    const messages = [
      CanonicalMessageSchema.parse({
        id: firstUserId,
        conversationId,
        role: "user",
        content: "解释这段选文",
        references: [
          {
            kind: "selection",
            label: "选中：Context Caching on Disk",
            text: "Context Caching on Disk reduces prefill latency across sessions",
            sourceTitle: "Agent Context Engineering",
            sourceUrl: "https://example.test/context-caching",
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: firstAssistantId,
        conversationId,
        role: "assistant",
        content: "上下文管理可以分为持久记忆、会话摘要和即时工作区三层策略。",
        createdAt: 2,
        updatedAt: 2,
      }),
      CanonicalMessageSchema.parse({
        id: secondUserId,
        conversationId,
        role: "user",
        content: "能展开说说第三层吗？",
        references: [
          {
            kind: "reply",
            label: "回复：即时工作区三层策略",
            text: "即时工作区三层策略",
            sourceMessageId: firstAssistantId,
          },
        ],
        createdAt: 3,
        updatedAt: 3,
      }),
    ];
    const currentSnapshot: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "completed",
        target: {
          tabId: 7,
          frameId: 0,
          documentId: "doc-7",
          url: "https://example.test/context-caching",
        },
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 3,
      }),
      conversation: ConversationSchema.parse({
        id: conversationId,
        title: "解释这段选文",
        messageIds: messages.map(({ id }) => id),
        createdAt: 1,
        updatedAt: 3,
        revision: 1,
      }),
      messages,
    } as AgentSessionSnapshot;

    const start = vi.fn<AgentSource["start"]>(async () => currentSnapshot);
    const tabsQuery = vi.fn(async () => [
      { id: 7, windowId: 2, url: "https://example.test/context-caching" },
    ]);
    const tabsUpdate = vi.fn(async () => undefined);
    const tabsSendMessage = vi.fn(async () => ({ found: true }));
    const windowsUpdate = vi.fn(async () => undefined);
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: { query: tabsQuery, update: tabsUpdate, sendMessage: tabsSendMessage },
      windows: { update: windowsUpdate },
    };

    try {
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({
            current: vi.fn(async () => currentSnapshot),
            start,
          })}
          tabSource={tabs({
            id: 7,
            title: "Agent Context Engineering",
            url: "https://example.test/context-caching",
          })}
        />,
      );

      // 1. Both compact single-line user quote tags render above their user bubbles with full text tooltip
      const webTag = await screen.findByText(
        "Context Caching on Disk reduces prefill latency across sessions",
      );
      expect(webTag.closest(".wa-user-quote-tag")).toHaveAttribute(
        "title",
        expect.stringContaining("Context Caching on Disk reduces prefill latency across sessions"),
      );
      const replyTag = screen.getByText("即时工作区三层策略");
      expect(replyTag.closest(".wa-user-quote-tag")).toHaveClass("is-reply");

      // 2. Clicking locate on the reply quote tag highlights the original assistant message
      await user.click(screen.getByRole("button", { name: "定位到原回复" }));
      const assistantItem = document.querySelector<HTMLElement>(
        `li.wa-message-assistant[data-message-id="${firstAssistantId}"]`,
      );
      expect(assistantItem).toHaveClass("wa-search-hit");

      // 3. Clicking locate on the webpage quote tag activates the source tab and triggers reveal-text
      await user.click(screen.getByRole("button", { name: "定位到来源网页" }));
      await waitFor(() => expect(tabsUpdate).toHaveBeenCalledWith(7, { active: true }));
      expect(windowsUpdate).toHaveBeenCalledWith(2, { focused: true });
      expect(tabsSendMessage).toHaveBeenCalledWith(
        7,
        {
          type: "duoflow.shell.reveal-text",
          text: "Context Caching on Disk reduces prefill latency across sessions",
        },
        { frameId: 0 },
      );

      // 4. Selecting text inside an assistant reply opens the floating toolbar and quotes it into Composer
      const assistantParagraph = within(assistantItem!).getByText(/持久记忆/u);
      const textNode = assistantParagraph.firstChild;
      if (!textNode) throw new Error("Expected assistant reply text node");
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 13);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      fireEvent.pointerUp(assistantParagraph);

      const quoteReplyBtn = await screen.findByRole("button", { name: "引用回复" });
      expect(screen.getByRole("button", { name: "复制" })).toBeVisible();
      await user.click(quoteReplyBtn);

      expect(await screen.findByText(/回复：上下文管理可以分为持久记忆/u)).toBeVisible();

      await user.type(
        await screen.findByRole("combobox", { name: "给 Agent 的指令" }),
        "再举例说明{Enter}",
      );
      await waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(start.mock.calls[0]?.[3]?.references).toEqual([
        expect.objectContaining({
          kind: "reply",
          text: "上下文管理可以分为持久记忆",
          sourceMessageId: firstAssistantId,
        }),
      ]);
    } finally {
      window.getSelection()?.removeAllRanges();
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it("falls back to iframes, shows a toast when quoted text is missing, and opens closed tabs with a text fragment", async () => {
    const user = userEvent.setup();
    const conversationId = createId("conversation");
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "检查 iframe 和已关闭标签页定位",
        references: [
          {
            kind: "selection",
            label: "选中：Embedded frame quote",
            text: "Embedded frame quote",
            prefix: "Before frame",
            suffix: "After frame",
            sourceUrl: "https://example.test/open-tab",
          },
          {
            kind: "selection",
            label: "选中：Closed tab quote",
            text: "Closed tab quote",
            sourceUrl: "https://example.test/closed-tab#intro",
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      }),
    ];
    const currentSnapshot: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "completed",
        target: {
          tabId: 11,
          frameId: 0,
          documentId: "doc-11",
          url: "https://example.test/open-tab",
        },
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
      conversation: ConversationSchema.parse({
        id: conversationId,
        title: "检查定位",
        messageIds: messages.map(({ id }) => id),
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
      messages,
    } as AgentSessionSnapshot;

    const tabsQuery = vi.fn(async () => [
      { id: 11, windowId: 3, url: "https://example.test/open-tab" },
    ]);
    const tabsUpdate = vi.fn(async () => undefined);
    const tabsCreate = vi.fn(async () => undefined);
    const tabsSendMessage = vi.fn(async () => ({ found: false }));
    const getAllFrames = vi.fn(async () => [{ frameId: 0 }, { frameId: 42 }]);
    const windowsUpdate = vi.fn(async () => undefined);
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      tabs: {
        query: tabsQuery,
        update: tabsUpdate,
        create: tabsCreate,
        sendMessage: tabsSendMessage,
      },
      webNavigation: { getAllFrames },
      windows: { update: windowsUpdate },
    };

    try {
      render(
        <SidePanelChat
          {...props()}
          agentSource={source({ current: vi.fn(async () => currentSnapshot) })}
          tabSource={tabs({ id: 11, title: "Open Tab", url: "https://example.test/open-tab" })}
        />,
      );

      const locateButtons = await screen.findAllByRole("button", { name: "定位到来源网页" });
      expect(locateButtons).toHaveLength(2);

      // 1. Open tab misses in frame 0, probes frame 42 with prefix/suffix, then shows gentle not-found toast
      await user.click(locateButtons[0]!);
      await waitFor(() => expect(tabsSendMessage).toHaveBeenCalledTimes(2));
      expect(tabsSendMessage).toHaveBeenNthCalledWith(
        1,
        11,
        {
          type: "duoflow.shell.reveal-text",
          text: "Embedded frame quote",
          prefix: "Before frame",
          suffix: "After frame",
        },
        { frameId: 0 },
      );
      expect(tabsSendMessage).toHaveBeenNthCalledWith(
        2,
        11,
        {
          type: "duoflow.shell.reveal-text",
          text: "Embedded frame quote",
          prefix: "Before frame",
          suffix: "After frame",
        },
        { frameId: 42 },
      );
      expect(await screen.findByText("已切回来源页，但当前页面未找到该引用原文")).toBeVisible();

      // 2. Closed tab opens with WICG Scroll-To-Text-Fragment preserving the existing hash
      await user.click(locateButtons[1]!);
      await waitFor(() => expect(tabsCreate).toHaveBeenCalledOnce());
      expect(tabsCreate).toHaveBeenCalledWith({
        url: "https://example.test/closed-tab#intro:~:text=Closed%20tab%20quote",
        active: true,
      });
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it("prompts immediately with Live settings shortcut without connecting when Live API key is not configured", async () => {
    const user = userEvent.setup();
    const sharedProps = props();
    const startLive = vi.fn();
    const sharedAgentSource = source({ startLive });
    const onOpenSettings = vi.fn();
    let configured = false;
    const readinessSource = {
      async load() {
        return {
          status: { providerConfigured: true },
          liveVideoEnabled: true,
          liveConfigured: configured,
          liveReadinessReason: configured ? undefined : ("missing_api_key" as const),
        };
      },
    };
    const { rerender } = render(
      <SidePanelChat
        {...sharedProps}
        agentSource={sharedAgentSource}
        onOpenSettings={onOpenSettings}
        readinessRevision={0}
        readinessSource={readinessSource}
      />,
    );

    const liveButton = await screen.findByRole("button", {
      name: "开启 Live（需先配置 Google Gemini API Key）",
    });
    expect(liveButton).toHaveClass("is-unconfigured");
    expect(liveButton).toHaveAttribute("data-live-configured", "false");
    expect(liveButton).not.toHaveAttribute("aria-pressed");
    expect(liveButton.querySelector(".wa-composer-live-setup-dot")).not.toBeNull();

    await user.click(liveButton);

    expect(startLive).not.toHaveBeenCalled();
    expect(liveButton).toHaveAttribute("data-live-status", "idle");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveClass("is-setup-guide");
    expect(alert).toHaveTextContent("Live 模式尚未配置 Google Gemini API Key");
    expect(alert).not.toHaveTextContent("尚未配置模型");

    const openLiveBtn = within(alert).getByRole("button", { name: "打开 Live 设置" });
    expect(openLiveBtn).toHaveClass("wa-error-action-primary");
    await user.click(openLiveBtn);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Clicking the unconfigured Live button while the setup guide is open toggles it closed cleanly
    await user.click(liveButton);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

    // Clicking again re-opens the prompt; dismissing via close button also allows re-showing
    await user.click(liveButton);
    const reopened = await screen.findByRole("alert");
    await user.click(within(reopened).getByRole("button", { name: "关闭错误提示" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await user.click(liveButton);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Live 模式尚未配置 Google Gemini API Key",
    );
    expect(startLive).not.toHaveBeenCalled();

    // Once Live becomes configured, the stale setup prompt auto-dismisses and the dot disappears
    configured = true;
    rerender(
      <SidePanelChat
        {...sharedProps}
        agentSource={sharedAgentSource}
        onOpenSettings={onOpenSettings}
        readinessRevision={1}
        readinessSource={readinessSource}
      />,
    );
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    const readyLiveButton = await screen.findByRole("button", {
      name: "手动开启 Gemini Live 实时看屏会话（默认关麦）",
    });
    expect(readyLiveButton).not.toHaveClass("is-unconfigured");
    expect(readyLiveButton).toHaveAttribute("data-live-configured", "true");
    expect(readyLiveButton.querySelector(".wa-composer-live-setup-dot")).toBeNull();
  });

  it("resets configured Live after connect failure, retries exactly once on click, and keeps unbound Live enabled on restricted pages", async () => {
    const user = userEvent.setup();
    const sharedProps = props();
    const liveConversationId = createId("conversation");
    const activeSnapshot = snapshot(1, "running", ["Live 会话"], liveConversationId);
    const liveRunId = activeSnapshot.run.id;
    const startLive = vi
      .fn()
      .mockRejectedValueOnce(new Error("Live 握手超时"))
      .mockResolvedValueOnce({
        live: {
          status: "active" as const,
          conversationId: liveConversationId,
          runId: liveRunId,
          screenMode: "sharing" as const,
          framesSent: 0,
          turnsCompleted: 0,
          toolCallsExecuted: 0,
          duplicateToolCallsSkipped: 0,
          microphoneEnabled: false,
        },
        snapshot: activeSnapshot,
      });
    const sharedAgentSource = source({ startLive });
    const readinessSource = {
      async load() {
        return {
          status: { providerConfigured: true },
          liveVideoEnabled: true,
          liveConfigured: true,
        };
      },
    };

    const { unmount } = render(
      <SidePanelChat
        {...sharedProps}
        tabSource={tabs({ id: 1, title: "Example 页面", url: "https://example.test/" })}
        agentSource={sharedAgentSource}
        readinessSource={readinessSource}
      />,
    );

    const liveButton = await screen.findByRole("button", {
      name: "手动开启 Gemini Live 实时看屏会话（默认关麦）",
    });
    expect(liveButton).toBeEnabled();

    await user.click(liveButton);
    expect(startLive).toHaveBeenCalledTimes(1);

    // Connect failure resets status back to idle and exposes a single-click Retry button.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Live 握手超时");
    expect(liveButton).toHaveAttribute("data-live-status", "idle");

    const retryBtn = within(alert).getByRole("button", { name: "重试" });
    await user.click(retryBtn);

    // Retry triggers startLive exactly once (total 2 calls) and transitions cleanly to active.
    await waitFor(() => expect(startLive).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "结束 Live" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    unmount();

    // Unbound Live on a restricted chrome:// page must remain enabled and invoke startLive cleanly.
    const baseUnbound = snapshot(99, "running", ["无页面 Live 会话"], createId("conversation"));
    const unboundSnapshot: AgentSessionSnapshot = {
      ...baseUnbound,
      run: {
        ...baseUnbound.run,
        target: undefined,
      },
    };
    const unboundStartLive = vi.fn().mockResolvedValueOnce({
      live: {
        status: "active" as const,
        conversationId: unboundSnapshot.conversation.id,
        runId: unboundSnapshot.run.id,
        screenMode: "unbound" as const,
        framesSent: 0,
        turnsCompleted: 0,
        toolCallsExecuted: 0,
        duplicateToolCallsSkipped: 0,
        microphoneEnabled: false,
      },
      snapshot: unboundSnapshot,
    });
    render(
      <SidePanelChat
        {...props()}
        tabSource={tabs({ id: 99, title: "扩展程序", url: "chrome://extensions/" })}
        agentSource={source({ startLive: unboundStartLive })}
        readinessSource={readinessSource}
      />,
    );

    const unboundLiveBtn = await screen.findByRole("button", {
      name: "手动开启 Gemini Live 实时看屏会话（默认关麦）",
    });
    expect(unboundLiveBtn).toBeEnabled();
    await user.click(unboundLiveBtn);
    await waitFor(() => expect(unboundStartLive).toHaveBeenCalledTimes(1));
    expect(unboundStartLive).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: expect.any(String) }),
    );
    expect(unboundStartLive.mock.calls[0]?.[0]).not.toHaveProperty("runId");
    expect(await screen.findByRole("button", { name: "结束 Live" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("flushes debounced unsent draft on unmount and restores it across Side Panel reopen and extension disable/enable", async () => {
    const sharedProps = props();
    const sessionStore: Record<string, unknown> = {};
    const localStore: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      runtime: { id: "ext-id" },
      windows: { getCurrent: vi.fn(async () => ({ id: 12 })) },
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: structuredClone(sessionStore[key]) })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(sessionStore, structuredClone(items));
          }),
          remove: vi.fn(async (key: string) => {
            delete sessionStore[key];
          }),
        },
        local: {
          get: vi.fn(async (key: string) => ({ [key]: structuredClone(localStore[key]) })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localStore, structuredClone(items));
          }),
          remove: vi.fn(async (key: string) => {
            delete localStore[key];
          }),
        },
      },
    });
    try {
      const firstMount = render(
        <SidePanelChat
          {...sharedProps}
          agentSource={source({})}
          tabSource={tabs({ id: 5, url: "https://docs.example/spec" })}
        />,
      );
      const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
      fireEvent.change(input, { target: { value: "切换侧栏和重开插件后也不能丢的草稿" } });

      // Unmount immediately (before the 250ms debounce timer fires) to simulate closing/switching Side Panel.
      firstMount.unmount();

      // Simulate extension disable/enable or reload: chrome.storage.session is wiped while local + IndexedDB persist.
      for (const key of Object.keys(sessionStore)) delete sessionStore[key];

      render(
        <SidePanelChat
          {...sharedProps}
          agentSource={source({})}
          tabSource={tabs({ id: 5, url: "https://docs.example/spec" })}
        />,
      );

      await waitFor(() => {
        expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue(
          "切换侧栏和重开插件后也不能丢的草稿",
        );
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("mounts the interactive composer immediately on a fresh restricted tab without a draft loading flash", () => {
    const draftSource = createMemoryConversationDraftSource();
    const getSpy = vi.spyOn(draftSource, "get");
    render(
      <SidePanelChat
        {...props()}
        draftSource={draftSource}
        tabSource={tabs({ id: 99, url: "chrome://extensions/" })}
      />,
    );
    expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toBeEnabled();
    expect(screen.queryByText("正在读取草稿…")).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
  });
});
