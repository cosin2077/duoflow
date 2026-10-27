import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  CanonicalMessageSchema,
  type ConversationId,
  ConversationSchema,
  createId,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSource } from "../agent/source";
import { createMemoryArtifactSource } from "../artifacts/source";
import type { ConversationPermissionProps } from "../chat/ConversationPermission";
import { createMemoryConversationDraftSource } from "../chat/draft-source";
import { projectPublicSettings } from "../settings/public";
import type { ActiveTabSource, FollowedTab } from "./active-tab";
import { SidePanelChat } from "./SidePanelChat";

const permissionView = vi.hoisted(() => ({
  props: undefined as ConversationPermissionProps | undefined,
}));

vi.mock("../chat/ConversationPermission", async (importOriginal) => {
  const original = await importOriginal<typeof import("../chat/ConversationPermission")>();
  return {
    ConversationPermission(props: ConversationPermissionProps) {
      permissionView.props = props;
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
  status: "created" | "running" | "completed",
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
    let release: (() => void) | undefined;
    const get = dependencies.draftSource.get.bind(dependencies.draftSource);
    vi.spyOn(dependencies.draftSource, "get").mockImplementationOnce(async (id) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return get(id);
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
    await user.type(await screen.findByRole("textbox", { name: "给 Agent 的指令" }), "新任务");
    await act(async () => finish?.(old));
    expect(screen.queryByText("迟到的旧回复")).not.toBeInTheDocument();
    act(() => update(old.run));
    expect(screen.queryByText("迟到的旧回复")).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[4]).not.toBe(old.conversation.id);
  });

  it("keeps a selected result when browsing another tab until the user switches tasks", async () => {
    const first = snapshot(1, "completed", ["总结页面", "这是摘要"]);
    const second = snapshot(2, "completed", ["第二个标签页", "另一段回复"]);
    const tabSource = tabs();
    let current = first;
    const agent = source({ current: vi.fn(async () => current) });
    render(<SidePanelChat {...props()} agentSource={agent} tabSource={tabSource} />);
    expect(await screen.findByText("这是摘要")).toBeInTheDocument();
    current = second;
    act(() => tabSource.emit({ id: 2, title: "Tab 2" }));
    expect(screen.getByText("这是摘要")).toBeInTheDocument();
    expect(screen.getByText(/正在浏览：Tab 2/u)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "切换到当前网页" }));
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
    const input = await screen.findByRole("textbox", { name: "给 Agent 的指令" });
    await user.type(input, "先保留这个任务{Enter}");
    await user.click(await screen.findByRole("button", { name: "连接模型" }));
    expect(openSettings).toHaveBeenCalledOnce();
    expect(input).toHaveValue("先保留这个任务");
    expect(start).not.toHaveBeenCalled();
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

    // 未配置：快捷项打开设置，不发送。
    await user.click(await screen.findByRole("button", { name: "总结当前页" }));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();

    // undefined（加载中/未返回）：快捷项保持原有填充草稿行为，不路由到设置。
    // start 用挂起 promise，草稿填充后不会被 consume 清空。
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
    const draftInput = await screen.findByRole("textbox", { name: "给 Agent 的指令" });
    await user.click(screen.getByRole("button", { name: "总结当前页" }));
    await waitFor(() => expect(draftInput).toHaveValue("总结当前页面"));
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

  it("keeps an unsent draft with its target and restores it after an explicit page switch", async () => {
    const user = userEvent.setup();
    const tabSource = tabs();
    render(<SidePanelChat {...props()} agentSource={source({})} tabSource={tabSource} />);
    await user.type(await screen.findByRole("textbox", { name: "给 Agent 的指令" }), "A页的草稿");
    act(() => tabSource.emit({ id: 2, title: "Tab 2" }));
    expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveValue("A页的草稿");
    await user.click(screen.getByRole("button", { name: "切换到当前网页" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveValue(""),
    );
    act(() => tabSource.emit({ id: 1, title: "Example 页面" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveValue("A页的草稿"),
    );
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
    await user.type(await screen.findByRole("textbox", { name: "给 Agent 的指令" }), "hi{Enter}");
    expect(await screen.findByText(/页面连接已失效.*回到目标网页/u)).toBeInTheDocument();
    expect(screen.queryByText(/安装或更新前/u)).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveValue("hi");
  });

  it.each([
    ["chrome://extensions/", "浏览器内部页"],
    ["https://chromewebstore.google.com/detail/example", "扩展商店"],
    ["https://chrome.google.com/webstore/detail/example", "扩展商店"],
    ["https://example.test/manual.PDF?download=1", "PDF"],
    ["chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html", "PDF"],
  ])("explains unavailable page %s before a task starts", async (url, label) => {
    const start = vi.fn();
    render(
      <SidePanelChat
        {...props()}
        agentSource={source({ start })}
        tabSource={tabs({ id: 1, url })}
      />,
    );
    const notice = await screen.findByTitle(new RegExp(`${label}.*复制.*粘贴`, "u"));
    expect(notice).toBeVisible();
    await userEvent
      .setup()
      .type(await screen.findByRole("textbox", { name: "给 Agent 的指令" }), "帮我总结{Enter}");
    expect(start).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveValue("帮我总结");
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
      .type(await screen.findByRole("textbox", { name: "给 Agent 的指令" }), "本地文件摘要{Enter}");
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
    await screen.findByRole("textbox", { name: "给 Agent 的指令" });

    // Exercise the public callback; the native-event trust guard is a browser concern.
    await act(async () => permissionView.props?.onChange("read_only"));
    expect(calls).toEqual(["create", "permission"]);
    expect(start).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "会话运行权限：只读" })).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "只读取页面{Enter}");
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(calls).toEqual(["create", "permission", "start"]);
    expect(start).toHaveBeenCalledWith(
      "只读取页面",
      saved?.run.id,
      [],
      undefined,
      saved?.conversation.id,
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
    await screen.findByRole("textbox", { name: "给 Agent 的指令" });

    await act(async () => {
      await expect(permissionView.props?.onChange("read_only")).rejects.toThrow(failure.message);
    });
    expect(agent.start).not.toHaveBeenCalled();
    expect(agent.get).toHaveBeenCalledWith(draft?.run.id);
    expect(screen.getByRole("button", { name: "会话运行权限：只读" })).toBeInTheDocument();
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
    await screen.findByRole("textbox", { name: "给 Agent 的指令" });
    await act(async () => {
      await permissionView.props?.onChange("read_only");
    });
    expect(draft).toBeDefined();
    await act(async () => {
      finishCurrent(undefined);
    });
    await userEvent
      .setup()
      .type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "读取页面{Enter}");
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
    expect(screen.queryByText("连接模型，开始第一个任务")).not.toBeInTheDocument();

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
    await screen.findByRole("textbox", { name: "给 Agent 的指令" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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
