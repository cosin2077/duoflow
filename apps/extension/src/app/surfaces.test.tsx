import "@testing-library/jest-dom/vitest";

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  ProviderProfileSchema,
  SettingsSnapshotSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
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
    mode: "autonomous",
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

describe("SidePanelApp", () => {
  it("opens the complete settings surface by default", () => {
    render(<SidePanelApp />);

    expect(screen.getByRole("heading", { name: "浏览器 Agent 控制台" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "模型服务" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "浏览器任务" })).not.toBeInTheDocument();
  });

  it("groups browser-level runs and switches the selected target", async () => {
    const user = userEvent.setup();
    const runs = [run("running", 1), run("paused", 2), run("uncertain", 3), run("completed", 4)];
    render(<RunsView initialRuns={runs} />);

    expect(screen.getByRole("heading", { name: "浏览器任务" })).toBeInTheDocument();
    expect(screen.getByText("运行中 1")).toBeInTheDocument();
    expect(screen.getByText("需要确认 1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /task-3/ }));

    expect(screen.getByRole("heading", { name: "需要确认" })).toBeInTheDocument();
    expect(screen.getByText("Tab 3")).toBeInTheDocument();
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
    expect(await screen.findByText("已暂停")).toBeInTheDocument();
    act(() => publish(completed));
    expect(screen.getByRole("heading", { name: "已完成" })).toBeInTheDocument();
    act(() => publish(initial));
    expect(screen.getByRole("heading", { name: "已完成" })).toBeInTheDocument();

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

    expect(await screen.findByText("跨页面任务已完成")).toBeInTheDocument();
    expect(agentSource.get).toHaveBeenCalledWith(selected.id);
  });

  it("shows a trusted approval prompt and resolves the exact pending tool", async () => {
    const selected = run("paused", 10);
    const agentSource = {
      get: vi.fn(async () => undefined),
      getPendingApproval: vi.fn(async () =>
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: selected.id,
          name: "enhanced_execute_script",
          arguments: { world: "MAIN", code: "document.title" },
          capability: {
            scope: "page" as const,
            effect: "external-write" as const,
            risk: "critical" as const,
            executor: "user-script" as const,
            replay: "never" as const,
            permissions: ["userScripts"],
          },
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

    expect(await screen.findByRole("heading", { name: "需要批准的操作" })).toBeInTheDocument();
    expect(screen.getByText("enhanced_execute_script")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "批准并继续" }));
    expect(agentSource.resolveApproval).toHaveBeenCalledWith(selected.id, "approve");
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
    render(<ProviderForm profile={profile} onSave={() => undefined} />);

    expect(screen.queryByDisplayValue("stored-secret-value")).not.toBeInTheDocument();
    expect(screen.getByLabelText("API Key")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
  });

  it("validates a provider profile before saving", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<ProviderForm profile={profile} onSave={onSave} />);
    const baseUrl = screen.getByLabelText("API 地址");
    await user.clear(baseUrl);
    await user.type(baseUrl, "not-a-url");

    await user.click(screen.getByRole("button", { name: "保存模型配置" }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("API 地址需要是完整的 HTTPS URL");
  });
});

describe("OptionsApp", () => {
  it("requires risk acknowledgement before Enhanced Page Control can be enabled", async () => {
    const user = userEvent.setup();
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: false },
    });
    const settingsSource = {
      load: vi.fn(async () => snapshot),
      saveProvider: vi.fn(async () => snapshot),
      saveEnhanced: vi.fn(async (enhancedControl) =>
        SettingsSnapshotSchema.parse({ ...snapshot, enhancedControl }),
      ),
      saveCapabilities: vi.fn(async () => snapshot),
      saveShortcuts: vi.fn(async () => snapshot),
      saveExtensions: vi.fn(async () => snapshot),
      saveServices: vi.fn(async () => snapshot),
    };
    render(<OptionsApp settingsSource={settingsSource} />);
    await user.click(screen.getByRole("tab", { name: "权限与控制" }));
    const enable = screen.getByRole("switch", { name: "启用 Enhanced Page Control" });

    expect(enable).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", { name: "我了解此能力可以绕过普通页面脚本限制" }),
    );
    await waitFor(() => expect(enable).toBeEnabled());
    await user.click(enable);
    expect(enable).toBeChecked();
    expect(screen.getByText(/默认注入所有网页/)).toBeInTheDocument();
  });

  it("offers complete provider, data, and Companion settings sections", async () => {
    const user = userEvent.setup();
    render(<OptionsApp />);

    expect(screen.getByRole("tab", { name: "模型服务" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "数据" }));
    expect(screen.getByRole("heading", { name: "数据与备份" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Companion" }));
    expect(screen.getByRole("heading", { name: "Native Companion" })).toBeInTheDocument();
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
      enhancedControl: { enabled: false },
    });
    const settingsSource = {
      load: vi.fn(async () => snapshot),
      saveProvider: vi.fn(async () => snapshot),
      saveEnhanced: vi.fn(async (enhancedControl: unknown) =>
        SettingsSnapshotSchema.parse({ ...snapshot, enhancedControl }),
      ),
      saveCapabilities: vi.fn(async () => snapshot),
      saveShortcuts: vi.fn(async () => snapshot),
      saveExtensions: vi.fn(async () => snapshot),
      saveServices: vi.fn(async () => snapshot),
    };
    render(<OptionsApp settingsSource={settingsSource} />);

    expect(await screen.findByDisplayValue("已加载模型")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("stored-secret")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存模型配置" }));
    expect(settingsSource.saveProvider).toHaveBeenCalledWith(
      expect.objectContaining({ id: "saved", name: "已加载模型" }),
    );

    await user.click(screen.getByRole("tab", { name: "权限与控制" }));
    await user.click(
      screen.getByRole("checkbox", { name: "我了解此能力可以绕过普通页面脚本限制" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "启用 Enhanced Page Control" })).toBeEnabled(),
    );
    await user.click(screen.getByRole("switch", { name: "启用 Enhanced Page Control" }));

    await waitFor(() =>
      expect(settingsSource.saveEnhanced).toHaveBeenLastCalledWith({
        enabled: true,
        acknowledgedAt: expect.any(Number),
      }),
    );
  });

  it("rolls back Enhanced Page Control and reports when Chrome User Scripts are unavailable", async () => {
    const user = userEvent.setup();
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: false },
    });
    const settingsSource = {
      load: vi.fn(async () => snapshot),
      saveProvider: vi.fn(async () => snapshot),
      saveEnhanced: vi.fn(async (enhancedControl) => {
        if (enhancedControl.enabled) {
          throw new Error("请在 Chrome 扩展详情中启用 User Scripts");
        }
        return SettingsSnapshotSchema.parse({ ...snapshot, enhancedControl });
      }),
      saveCapabilities: vi.fn(async () => snapshot),
      saveShortcuts: vi.fn(async () => snapshot),
      saveExtensions: vi.fn(async () => snapshot),
      saveServices: vi.fn(async () => snapshot),
    };
    render(<OptionsApp settingsSource={settingsSource} />);

    await user.click(screen.getByRole("tab", { name: "权限与控制" }));
    await user.click(
      screen.getByRole("checkbox", { name: "我了解此能力可以绕过普通页面脚本限制" }),
    );
    const enable = screen.getByRole("switch", { name: "启用 Enhanced Page Control" });
    await waitFor(() => expect(enable).toBeEnabled());
    await user.click(enable);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请在 Chrome 扩展详情中启用 User Scripts",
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
    };
    render(<CompanionView source={source} />);

    await user.click(screen.getByRole("button", { name: "连接 Companion" }));

    expect(await screen.findByText("已连接 · 0.1.0")).toBeInTheDocument();
    expect(screen.getByText("文件系统 v1 · TTS v1 · 备份 v1")).toBeInTheDocument();
    expect(source.connect).toHaveBeenCalledOnce();
  });

  it("keeps extension features available when the native host is absent", async () => {
    const user = userEvent.setup();
    const source = {
      connect: vi.fn(async () => {
        throw new Error("Native Companion is unavailable");
      }),
    };
    render(<CompanionView source={source} />);

    await user.click(screen.getByRole("button", { name: "连接 Companion" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Native Companion is unavailable");
    expect(screen.getByText("扩展功能仍可独立使用")).toBeInTheDocument();
  });
});

describe("DataSettingsView", () => {
  it("exports, imports, and reports storage through the encrypted backup source", async () => {
    const user = userEvent.setup();
    const source = {
      exportBackup: vi.fn(async () => ({ fileName: "web-assist.webassist", bytes: 128 })),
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
      new File(["encrypted"], "backup.webassist", { type: "application/json" }),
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
        fileName: "web-assist-diagnostics.json",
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
