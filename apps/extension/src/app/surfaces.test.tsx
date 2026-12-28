import { selectOption } from "../../tests/select-option";
import "@testing-library/jest-dom/vitest";

import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  domainError,
  ProviderProfileSchema,
  SettingsSnapshotSchema,
  ToolCallSchema,
} from "@duoflow/contracts";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompanionView } from "../features/settings/CompanionView";
import { DataSettingsView } from "../features/settings/DataSettingsView";
import { ProviderForm } from "../features/settings/ProviderForm";
import { OptionsApp } from "./OptionsApp";
import { RunsView, SidePanelApp } from "./SidePanelApp";

afterEach(cleanup);

function run(status: "running" | "paused" | "uncertain" | "failed" | "completed", tabId: number) {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    target: {
      tabId,
      frameId: 0,
      ...(status === "running" ? { documentId: `document-${tabId}` } : {}),
      url: `https://example.test/task-${tabId}`,
    },
    revision: 1,
    eventSequence: 0,
    createdAt: tabId,
    updatedAt: tabId,
  });
}

describe("side panel task list", () => {
  it("titles tasks by first user message, keeps one row per conversation, hides empty drafts", async () => {
    const { snapshotTaskTitle, visibleTaskRuns } = await import("./SidePanelApp");
    const base = run("completed", 21);
    const conversation = {
      id: base.conversationId,
      title: "新对话",
      titleSource: "default" as const,
    };
    expect(
      snapshotTaskTitle({
        conversation,
        messages: [{ role: "user", content: "  总结  这个页面 " }],
      } as never),
    ).toBe("总结 这个页面");
    expect(
      snapshotTaskTitle({
        conversation: { ...conversation, titleSource: "auto", title: "页面摘要" },
        messages: [],
      } as never),
    ).toBe("页面摘要");
    const older = AgentRunSchema.parse({
      ...run("running", 21),
      conversationId: base.conversationId,
      updatedAt: 1,
    });
    const draft = AgentRunSchema.parse({
      ...run("completed", 22),
      status: "created",
      target: undefined,
    });
    const visible = visibleTaskRuns([older, base, draft], new Map());
    expect(visible.map((item) => item.id)).toEqual([base.id]);
  });
});

describe("SidePanelApp", () => {
  it("opens the browser task view by default", () => {
    render(<SidePanelApp />);

    expect(screen.getByRole("heading", { name: "浏览器任务" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "模型" })).not.toBeInTheDocument();
  });

  it("returns from Side Panel settings to chat and reaches the task view", async () => {
    const user = userEvent.setup();
    render(<SidePanelApp chatProps={{}} />);

    await user.click(screen.getByRole("button", { name: "更多对话操作" }));
    await user.click(screen.getByRole("menuitem", { name: "设置" }));
    expect(screen.getByRole("region", { name: "模型" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回工作台" }));
    await user.click(screen.getByRole("button", { name: "确认关闭" }));
    await user.click(screen.getByRole("button", { name: "更多对话操作" }));
    await user.click(screen.getByRole("menuitem", { name: "任务" }));

    expect(screen.getByRole("heading", { name: "浏览器任务" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "模型" })).not.toBeInTheDocument();
  });

  it("opens the page source workspace from the overflow menu", async () => {
    const user = userEvent.setup();
    render(<SidePanelApp chatProps={{}} />);

    await user.click(screen.getByRole("button", { name: "更多对话操作" }));
    await user.click(screen.getByRole("menuitem", { name: "页面源码" }));

    expect(screen.getByRole("heading", { name: "页面源码" })).toBeInTheDocument();
  });

  it("switches an existing Side Panel to the view requested by a browser intent", async () => {
    let publish: (intent: { view: "settings" | "runs" }) => void = () => undefined;
    const intentSource = {
      consume: vi.fn(async () => undefined),
      subscribe(listener: typeof publish) {
        publish = listener;
        return () => undefined;
      },
    };
    render(<SidePanelApp intentSource={intentSource} />);

    act(() => publish({ view: "runs" }));

    expect(await screen.findByRole("heading", { name: "浏览器任务" })).toBeInTheDocument();
  });

  it("consumes a pending view intent when the Side Panel mounts", async () => {
    const intentSource = {
      consume: vi.fn(async () => ({ view: "runs" as const })),
      subscribe: vi.fn(() => () => undefined),
    };

    render(<SidePanelApp intentSource={intentSource} />);

    expect(await screen.findByRole("heading", { name: "浏览器任务" })).toBeInTheDocument();
    expect(intentSource.consume).toHaveBeenCalledOnce();
  });

  it("groups browser-level runs and switches the selected target", async () => {
    const user = userEvent.setup();
    const runs = [run("running", 1), run("paused", 2), run("uncertain", 3), run("completed", 4)];
    render(<RunsView initialRuns={runs} />);

    expect(screen.getByRole("heading", { name: "浏览器任务" })).toBeInTheDocument();
    expect(screen.getByText("运行中 1")).toBeInTheDocument();
    await user.click(screen.getByLabelText("更多任务操作与筛选"));
    await user.click(screen.getByText("更多筛选"));
    expect(screen.getByRole("button", { name: "需确认 1" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /task-3/ }));

    const selectedRow = screen.getByRole("button", { name: /task-3/ });
    expect(selectedRow).toHaveClass("is-selected");
    expect(within(selectedRow).getByText(/^example\.test/)).toBeVisible();
    expect(within(selectedRow).getByText("等待恢复")).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "未命名任务" })).toHaveTextContent(
      "需要确认 · 未命名任务",
    );
    expect(screen.getByText("https://example.test/task-3", { selector: "dd" })).toBeVisible();
    expect(
      screen.getByText(/^按需确认 · 已运行 (?:不到 1 秒|\d+ 秒|\d+ 分 \d+ 秒)$/, {
        selector: "dd",
      }),
    ).toBeVisible();
  });

  it("lists tasks across all sites and filters by site", async () => {
    const user = userEvent.setup();
    const a = run("completed", 31);
    const b = AgentRunSchema.parse({
      ...run("completed", 32),
      target: { tabId: 32, frameId: 0, url: "https://news.ycombinator.com/" },
    });
    render(<RunsView initialRuns={[a, b]} />);
    expect(screen.getAllByRole("button", { name: /打开任务/ })).toHaveLength(2);
    await user.click(screen.getByLabelText("更多任务操作与筛选"));
    expect(screen.getByLabelText("按站点筛选任务")).toBeVisible();
    await selectOption(user, screen.getByLabelText("按站点筛选任务"), "news.ycombinator.com");
    expect(screen.getAllByRole("button", { name: /打开任务/ })).toHaveLength(1);
  });

  it("runs the new-task and target-focus commands from the Supervisor", async () => {
    const selected = run("paused", 6);
    const onNewTask = vi.fn();
    const onFocusTarget = vi.fn();
    const user = userEvent.setup();
    render(
      <RunsView initialRuns={[selected]} onNewTask={onNewTask} onFocusTarget={onFocusTarget} />,
    );

    expect(screen.getByLabelText("新建浏览器任务")).not.toBeVisible();
    await user.click(screen.getByLabelText("更多任务操作与筛选"));
    expect(screen.getByRole("button", { name: "新建浏览器任务" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "新建浏览器任务" }));
    expect(screen.getByRole("button", { name: "聚焦目标网页" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "聚焦目标网页" }));

    expect(onNewTask).toHaveBeenCalledOnce();
    expect(onFocusTarget).toHaveBeenCalledWith(selected);
  });

  it("shows a visible error when a Supervisor command fails", async () => {
    const selected = run("paused", 7);
    const user = userEvent.setup();
    render(
      <RunsView
        initialRuns={[selected]}
        onNewTask={async () => {
          throw new Error("当前网页不允许注入 Agent");
        }}
      />,
    );

    expect(screen.getByLabelText("新建浏览器任务")).not.toBeVisible();
    await user.click(screen.getByLabelText("更多任务操作与筛选"));
    expect(screen.getByRole("button", { name: "新建浏览器任务" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "新建浏览器任务" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("当前网页不允许注入 Agent");
  });

  it("selects the run requested by an external Side Panel intent", () => {
    const first = run("paused", 11);
    const requested = run("failed", 12);

    render(<RunsView initialRuns={[first, requested]} requestedRunId={requested.id} />);

    const selectedRow = screen.getByRole("button", { name: /task-12/ });
    expect(selectedRow).toHaveClass("is-selected");
    expect(within(selectedRow).getByText(/^example\.test/)).toBeVisible();
    expect(within(selectedRow).getByText("失败")).toBeVisible();
    expect(screen.getByRole("button", { name: /task-11/ })).not.toHaveClass("is-selected");
    expect(screen.getByRole("heading", { level: 2, name: "未命名任务" })).toHaveTextContent(
      "失败 · 未命名任务",
    );
    expect(screen.getByText("https://example.test/task-12", { selector: "dd" })).toBeVisible();
  });

  it("applies only newer live snapshots and disconnects the feed on unmount", async () => {
    const initial = run("paused", 8);
    const completed = AgentRunSchema.parse({
      ...initial,
      status: "completed",
      revision: 2,
      eventSequence: 1,
      updatedAt: 20,
    });
    let publish: (snapshot: typeof initial) => void = () => undefined;
    const unsubscribe = vi.fn();
    const runSource = {
      list: vi.fn(async () => [initial]),
      subscribe(listener: typeof publish) {
        publish = listener;
        return unsubscribe;
      },
    };

    const view = render(<RunsView runSource={runSource} />);
    const selectedRow = await screen.findByRole("button", { name: /task-8/ });
    expect(within(selectedRow).getByText(/^example\.test/)).toBeVisible();
    expect(within(selectedRow).getByText("已暂停")).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "未命名任务" })).toHaveTextContent(
      "已暂停 · 未命名任务",
    );
    act(() => publish(completed));
    expect(selectedRow).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("button", { name: /task-8/ })).getByText(/^example\.test/),
    ).toBeVisible();
    expect(
      within(screen.getByRole("button", { name: /task-8/ })).getByText("已完成"),
    ).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "未命名任务" })).toHaveTextContent(
      "已完成 · 未命名任务",
    );
    act(() => publish(initial));
    expect(
      within(screen.getByRole("button", { name: /task-8/ })).getByText(/^example\.test/),
    ).toBeVisible();
    expect(
      within(screen.getByRole("button", { name: /task-8/ })).getByText("已完成"),
    ).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "未命名任务" })).toHaveTextContent(
      "已完成 · 未命名任务",
    );

    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("loads the selected run transcript in the browser-level detail", async () => {
    const selected = run("completed", 9);
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: selected.conversationId,
      role: "assistant",
      content: "跨页面任务已完成",
      createdAt: 2,
      updatedAt: 2,
    });
    const snapshot = AgentSessionSnapshotSchema.parse({
      run: selected,
      conversation: ConversationSchema.parse({
        id: selected.conversationId,
        title: "任务",
        messageIds: [message.id],
        createdAt: 1,
        updatedAt: 2,
        revision: 1,
      }),
      messages: [message],
    });
    const agentSource = { get: vi.fn(async () => snapshot) };

    render(<RunsView initialRuns={[selected]} agentSource={agentSource} />);

    expect(await screen.findByText("跨页面任务已完成")).not.toBeVisible();
    await userEvent.click(screen.getByLabelText("更多任务操作与筛选"));
    expect(screen.getByText("跨页面任务已完成")).not.toBeVisible();
    await userEvent.click(screen.getByText("结果摘要"));
    expect(await screen.findByText("跨页面任务已完成")).toBeVisible();
    expect(agentSource.get).toHaveBeenCalledWith(selected.id);
  });

  it("shows the approval prompt and rejects synthetic approval clicks", async () => {
    const selected = run("paused", 10);
    const agentSource = {
      get: vi.fn(async () => undefined),
      getPendingApproval: vi.fn(async () =>
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: selected.id,
          name: "run_js",
          arguments: { world: "MAIN", code: "document.title" },
          capability: {
            scope: "page" as const,
            effect: "external-write" as const,
            risk: "critical" as const,
            executor: "user-script" as const,
            replay: "never" as const,
            permissions: ["userScripts"],
          },
          definitionDigest: "0".repeat(64),
          status: "planned" as const,
          idempotencyKey: "approval-1",
          artifactIds: [],
          createdAt: 1,
          updatedAt: 1,
        }),
      ),
      resolveApproval: vi.fn(async () => undefined),
    };
    const user = userEvent.setup();

    render(<RunsView initialRuns={[selected]} agentSource={agentSource} />);

    expect(await screen.findByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
    expect(screen.getByText("运行页面脚本")).toBeVisible();
    expect(screen.getByText(/工具：run_js/u)).not.toBeVisible();
    await user.click(screen.getByText("技术信息"));
    expect(screen.getByText(/工具：run_js/u)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "批准并继续" }));
    expect(agentSource.resolveApproval).not.toHaveBeenCalled();
  });
});

describe("ProviderForm", () => {
  const profile = ProviderProfileSchema.parse({
    id: "primary",
    name: "主模型",
    kind: "openai-compatible",
    baseUrl: "https://provider.example/v1",
    model: "agent-model",
    apiKey: "stored-secret-value",
  });

  it("never renders a stored API key as a plain-text field value", () => {
    render(
      <ProviderForm
        profile={profile}
        agent={
          SettingsSnapshotSchema.parse({
            providers: { profiles: [] },
          }).agent
        }
        search={{ provider: "anysearch", apiKey: "", endpoint: "" }}
        onAgentChange={() => undefined}
        onSearchSave={() => undefined}
        onConversationCount={async () => 0}
        onSave={() => undefined}
        onTest={async () => ({ latencyMs: 1 })}
      />,
    );

    expect(screen.queryByDisplayValue("stored-secret-value")).not.toBeInTheDocument();
    expect(screen.getByLabelText("API Key")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
  });

  it("validates a provider profile before testing the connection", async () => {
    const onSave = vi.fn();
    const onTest = vi.fn(async () => ({ latencyMs: 1 }));
    const user = userEvent.setup();
    render(
      <ProviderForm
        profile={profile}
        agent={
          SettingsSnapshotSchema.parse({
            providers: { profiles: [] },
          }).agent
        }
        search={{ provider: "anysearch", apiKey: "", endpoint: "" }}
        onAgentChange={() => undefined}
        onSearchSave={() => undefined}
        onConversationCount={async () => 0}
        onSave={onSave}
        onTest={onTest}
      />,
    );
    const baseUrl = screen.getByLabelText("API Base");
    await user.clear(baseUrl);
    await user.type(baseUrl, "not-a-url");

    await user.click(screen.getByRole("button", { name: "测试连接" }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onTest).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("API Base 需要是完整的 URL");
  });
});

describe("OptionsApp", () => {
  it("enables Enhanced Page Control only after acknowledgement is persisted", async () => {
    const user = userEvent.setup();
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      agent: { showAdvancedSettings: true },
    });
    const settingsSource = {
      countConversations: vi.fn(async () => 0),
      load: vi.fn(async () => snapshot),
      loadContext: vi.fn(async () => ({})),
      testProvider: vi.fn(async () => ({ latencyMs: 1 })),
      saveProvider: vi.fn(async () => snapshot),
      savePermissions: vi.fn(async (permissions) =>
        SettingsSnapshotSchema.parse({ ...snapshot, permissions }),
      ),
      saveAgent: vi.fn(async () => snapshot),
      saveCapabilities: vi.fn(async () => snapshot),
      saveShortcuts: vi.fn(async () => snapshot),
      saveExtensions: vi.fn(async () => snapshot),
      saveServices: vi.fn(async () => snapshot),
    };
    render(<OptionsApp settingsSource={settingsSource} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    const enable = await screen.findByRole("switch", { name: "启用 run_js 工具" });
    await user.click(enable);
    await waitFor(() =>
      expect(settingsSource.savePermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          enhancedControl: { enabled: true, acknowledgedAt: expect.any(Number) },
        }),
      ),
    );
  });

  it("offers complete provider, data, and Companion settings sections", async () => {
    const user = userEvent.setup();
    let snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
    });
    const settingsSource = {
      countConversations: vi.fn(async () => 0),
      load: vi.fn(async () => snapshot),
      loadContext: vi.fn(async () => ({})),
      testProvider: vi.fn(async () => ({ latencyMs: 1 })),
      saveProvider: vi.fn(async () => snapshot),
      savePermissions: vi.fn(async () => snapshot),
      saveAgent: vi.fn(async (agent) => {
        snapshot = SettingsSnapshotSchema.parse({ ...snapshot, agent });
        return snapshot;
      }),
      saveCapabilities: vi.fn(async () => snapshot),
      saveShortcuts: vi.fn(async () => snapshot),
      saveExtensions: vi.fn(async () => snapshot),
      saveServices: vi.fn(async () => snapshot),
    };
    render(<OptionsApp settingsSource={settingsSource} />);

    await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));
    expect(screen.getByRole("heading", { name: "模型与 API 推理引擎" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    expect(screen.getByRole("heading", { name: "通用偏好与数据备份" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "服务与集成" }));
    expect(await screen.findByRole("region", { name: "Native Companion" })).toBeInTheDocument();
  });

  it("loads and persists trusted settings through the background source", async () => {
    const user = userEvent.setup();
    const snapshot = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [
          {
            id: "saved",
            name: "已加载模型",
            kind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            model: "claude-model",
            apiKey: "stored-secret",
          },
        ],
        activeProfileId: "saved",
      },
      agent: { showAdvancedSettings: true },
    });
    const settingsSource = {
      countConversations: vi.fn(async () => 0),
      load: vi.fn(async () => snapshot),
      loadContext: vi.fn(async () => ({})),
      testProvider: vi.fn(async () => ({ latencyMs: 1 })),
      saveProvider: vi.fn(async () => snapshot),
      savePermissions: vi.fn(async (permissions: unknown) =>
        SettingsSnapshotSchema.parse({ ...snapshot, permissions }),
      ),
      saveAgent: vi.fn(async () => snapshot),
      saveCapabilities: vi.fn(async () => snapshot),
      saveShortcuts: vi.fn(async () => snapshot),
      saveExtensions: vi.fn(async () => snapshot),
      saveServices: vi.fn(async () => snapshot),
    };
    render(<OptionsApp settingsSource={settingsSource} />);

    await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));
    expect(await screen.findByDisplayValue("已加载模型")).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Provider 协议" })).getByRole("radio", {
        name: /Anthropic/u,
      }),
    ).toBeChecked();
    expect(screen.queryByDisplayValue("stored-secret")).not.toBeInTheDocument();
    const profileName = screen.getByLabelText("配置名称");
    await user.clear(profileName);
    await user.type(profileName, "新模型配置");
    await waitFor(() =>
      expect(settingsSource.saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({ id: "saved", name: "新模型配置" }),
        undefined,
      ),
    );

    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    await user.click(await screen.findByRole("switch", { name: "启用 run_js 工具" }));

    await waitFor(() =>
      expect(settingsSource.savePermissions).toHaveBeenLastCalledWith(
        expect.objectContaining({
          enhancedControl: { enabled: true, acknowledgedAt: expect.any(Number) },
        }),
      ),
    );
  });

  it("rolls back Enhanced Page Control and reports when Chrome User Scripts are unavailable", async () => {
    const user = userEvent.setup();
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      agent: { showAdvancedSettings: true },
    });
    const settingsSource = {
      countConversations: vi.fn(async () => 0),
      load: vi.fn(async () => snapshot),
      loadContext: vi.fn(async () => ({})),
      testProvider: vi.fn(async () => ({ latencyMs: 1 })),
      saveProvider: vi.fn(async () => snapshot),
      savePermissions: vi.fn(async (permissions) => {
        if (permissions.enhancedControl.enabled) {
          throw new Error("请在 Chrome 扩展详情中启用 User Scripts");
        }
        return SettingsSnapshotSchema.parse({ ...snapshot, permissions });
      }),
      saveAgent: vi.fn(async () => snapshot),
      saveCapabilities: vi.fn(async () => snapshot),
      saveShortcuts: vi.fn(async () => snapshot),
      saveExtensions: vi.fn(async () => snapshot),
      saveServices: vi.fn(async () => snapshot),
    };
    render(<OptionsApp settingsSource={settingsSource} />);

    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    const enable = await screen.findByRole("switch", { name: "启用 run_js 工具" });
    await user.click(enable);

    expect(await screen.findByText("请在 Chrome 扩展详情中启用 User Scripts")).toHaveAttribute(
      "role",
      "alert",
    );
    expect(enable).not.toBeChecked();
  });
});

describe("CompanionView", () => {
  it("requests access and displays discovered native capabilities", async () => {
    const user = userEvent.setup();
    const source = {
      connect: vi.fn(async () => ({
        protocolVersion: 1 as const,
        hostVersion: "0.1.0",
        capabilities: { filesystem: 1, tts: 1, backup: 1 },
      })),
      backup: vi.fn(async () => ({ bytes: 128 })),
      restore: vi.fn(async () => ({ restored: true as const })),
    };
    render(<CompanionView source={source} />);

    await user.click(screen.getByRole("button", { name: "连接 Companion" }));

    expect(await screen.findByText("已连接 · 0.1.0")).toBeInTheDocument();
    expect(screen.getByText("文件系统 v1 · TTS v1 · 备份 v1")).toBeInTheDocument();
    expect(source.connect).toHaveBeenCalledOnce();

    await user.type(screen.getByLabelText("Companion 备份密码"), "long-passphrase");
    await user.click(screen.getByRole("button", { name: "备份到 Companion" }));
    expect(await screen.findByRole("status")).toHaveTextContent("已加密备份 128 字节");
    expect(source.backup).toHaveBeenCalledWith("long-passphrase");
  });

  it("keeps extension features available when the native host is absent", async () => {
    const user = userEvent.setup();
    const source = {
      connect: vi.fn(async () => {
        throw new Error("Native Companion is unavailable");
      }),
      backup: vi.fn(),
      restore: vi.fn(),
    };
    render(<CompanionView source={source} />);

    await user.click(screen.getByRole("button", { name: "连接 Companion" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "无法连接 Native Companion，请确认已在本机安装并注册 Native Messaging Host 清单（install-companion.mjs）",
    );
    expect(screen.getByText("浏览器功能独立可用")).toBeInTheDocument();
  });

  it("disables connect when authorization is off and surfaces host-not-found guidance", async () => {
    const user = userEvent.setup();
    const source = {
      connect: vi.fn(async () => {
        throw new Error("Specified native messaging host not found.");
      }),
      backup: vi.fn(),
      restore: vi.fn(),
    };
    const { rerender } = render(
      <CompanionView source={source} hostName="com.duoflow.companion" enabled={false} />,
    );
    expect(screen.getByRole("button", { name: "连接 Companion" })).toBeDisabled();
    expect(screen.getByText("请先开启上方授权开关后再测试连接")).toBeInTheDocument();

    rerender(<CompanionView source={source} hostName="com.duoflow.companion" enabled={true} />);
    await user.click(screen.getByRole("button", { name: "连接 Companion" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "本机未找到 Native Messaging Host（com.duoflow.companion），请先运行 install-companion.mjs 注册清单并确认扩展 ID 一致",
    );
  });
});

describe("DataSettingsView", () => {
  it("exports, imports, and reports storage through the encrypted backup source", async () => {
    const user = userEvent.setup();
    const source = {
      exportBackup: vi.fn(async () => ({ fileName: "web-assist.duoflow", bytes: 128 })),
      importBackup: vi.fn(async () => undefined),
      estimateStorage: vi.fn(async () => ({ usage: 1_048_576, quota: 10_485_760 })),
    };
    render(<DataSettingsView source={source} />);
    await user.type(screen.getByLabelText("备份密码"), "secure passphrase");

    await user.click(screen.getByRole("button", { name: "导出加密备份" }));
    expect(await screen.findByRole("status")).toHaveTextContent("已导出 128 B");
    expect(source.exportBackup).toHaveBeenCalledWith("secure passphrase");

    await user.upload(
      screen.getByLabelText("选择加密备份文件"),
      new File(["encrypted"], "backup.duoflow", { type: "application/json" }),
    );
    await user.click(screen.getByRole("button", { name: "导入备份" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("备份已导入"));
    expect(source.importBackup).toHaveBeenCalledWith(expect.any(File), "secure passphrase");

    await user.click(screen.getByRole("button", { name: "查看存储占用" }));
    expect(await screen.findByRole("status")).toHaveTextContent("1.0 MB / 10.0 MB");
  });

  it("downloads a redacted diagnostic report", async () => {
    const diagnosticsSource = {
      exportDiagnostics: vi.fn(async () => ({
        fileName: "duoflow-diagnostics.json",
        bytes: 96,
      })),
    };
    const user = userEvent.setup();
    render(<DataSettingsView diagnosticsSource={diagnosticsSource} />);

    await user.click(screen.getByRole("button", { name: "导出脱敏诊断" }));

    expect(await screen.findByRole("status")).toHaveTextContent("已导出诊断 96 B");
    expect(diagnosticsSource.exportDiagnostics).toHaveBeenCalledOnce();
  });
});

describe("DataSettingsView error surfacing", () => {
  it("shows the DomainError message instead of a generic failure", async () => {
    const user = userEvent.setup();
    const source = {
      exportBackup: vi.fn(async () => ({ fileName: "x", bytes: 1 })),
      importBackup: vi.fn(async () => {
        // domainError() returns a plain object, not an Error instance.
        throw domainError("INVALID_CONFIGURATION", "无法解密备份：请核对备份密码");
      }),
      estimateStorage: vi.fn(async () => ({ usage: 0, quota: 1 })),
    };
    render(<DataSettingsView source={source} />);
    await user.type(screen.getByLabelText("备份密码"), "secure passphrase");
    await user.upload(
      screen.getByLabelText("选择加密备份文件"),
      new File(["encrypted"], "backup.duoflow", { type: "application/json" }),
    );
    await user.click(screen.getByRole("button", { name: "导入备份" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("无法解密备份：请核对备份密码");
    expect(screen.queryByText("数据操作失败")).toBeNull();
  });

  it("falls back to a generic message for non-describing failures", async () => {
    const user = userEvent.setup();
    const source = {
      exportBackup: vi.fn(async () => ({ fileName: "x", bytes: 1 })),
      importBackup: vi.fn(async () => {
        throw { code: "INTERNAL" };
      }),
      estimateStorage: vi.fn(async () => ({ usage: 0, quota: 1 })),
    };
    render(<DataSettingsView source={source} />);
    await user.type(screen.getByLabelText("备份密码"), "secure passphrase");
    await user.upload(
      screen.getByLabelText("选择加密备份文件"),
      new File(["encrypted"], "backup.duoflow", { type: "application/json" }),
    );
    await user.click(screen.getByRole("button", { name: "导入备份" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("数据操作失败");
  });
});
