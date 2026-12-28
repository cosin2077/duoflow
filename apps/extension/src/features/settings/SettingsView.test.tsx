import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PRODUCT_NAME } from "@duoflow/brand";
import { selectOption } from "../../../tests/select-option";
import "@testing-library/jest-dom/vitest";

import {
  domainError,
  ProviderProfileSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OptionsApp } from "../../app/OptionsApp";
import { RpcClientError } from "../../platform/messaging/client";
import type { ServerSource } from "../server/source";
import type { ServerHealth } from "../server/types";
import { ProviderForm } from "./ProviderForm";
import { SettingsView } from "./SettingsView";
import { resolveOptionsFocus } from "./settings-registry";
import type { SettingsSource } from "./source";

beforeEach(() => {
  window.scrollTo = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function snapshot(input: Partial<SettingsSnapshot> = {}): SettingsSnapshot {
  const base = SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
  });
  return SettingsSnapshotSchema.parse({ ...base, ...input });
}

it("loads saved agent numeric values instead of the initial form defaults", async () => {
  const initial = snapshot();
  initial.agent.compactTimeoutSec = 777;
  initial.agent.autoSteeringMax = 9;
  initial.agent.autoSteeringModel = "saved-steering-model";
  initial.agent.showAdvancedSettings = true;
  const source = sourceFor(initial);
  render(<SettingsView settingsSource={source} />);
  await waitFor(() => expect(screen.getByLabelText("压缩超时（秒）")).toHaveValue(777));
  expect(screen.getByLabelText("Auto Steering 连续上限")).toHaveValue(9);
  expect(screen.getByLabelText("Auto Steering 判断模型（可选）")).toHaveValue(
    "saved-steering-model",
  );
}, 15_000);

it("removes the retired panel opacity and mode controls from the full settings page", async () => {
  const initial = snapshot();
  const source = sourceFor(initial);
  const user = userEvent.setup();
  render(<SettingsView settingsSource={source} />);
  await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
  await screen.findByRole("switch", { name: "显示页内状态浮标" });
  expect(screen.queryByRole("radio", { name: "完整面板" })).toBeNull();
  expect(screen.queryByRole("slider", { name: "面板不透明度" })).toBeNull();
  expect(source.saveAgent).not.toHaveBeenCalled();
});

it("toggles the global Web Assist injection switch from settings", async () => {
  const initial = snapshot();
  initial.agent.extensionEnabled = true;
  const source = sourceFor(initial);
  const user = userEvent.setup();
  render(<SettingsView settingsSource={source} />);
  await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
  const power = await screen.findByRole("switch", { name: `启用 ${PRODUCT_NAME}` });
  expect(power).toBeChecked();
  await user.click(power);
  await waitFor(() =>
    expect(source.saveAgent).toHaveBeenCalledWith(
      expect.objectContaining({ extensionEnabled: false }),
    ),
  );
  expect(await screen.findByRole("switch", { name: `启用 ${PRODUCT_NAME}` })).not.toBeChecked();
  const fabSwitch = screen.getByRole("switch", { name: "显示页内状态浮标" });
  expect(fabSwitch).toBeDisabled();
  expect(fabSwitch).not.toBeChecked();
  const selectionSwitch = screen.getByRole("switch", { name: "显示划词操作面板" });
  expect(selectionSwitch).toBeDisabled();
  expect(selectionSwitch).not.toBeChecked();
});

it("toggles selectionToolbarEnabled in both full settings and side panel quick settings", async () => {
  const initial = snapshot();
  initial.agent.extensionEnabled = true;
  initial.agent.selectionToolbarEnabled = true;
  const source = sourceFor(initial);
  const user = userEvent.setup();

  const view = render(<SettingsView settingsSource={source} surface="sidepanel" />);
  await user.click(screen.getByRole("button", { name: "通用" }));
  const quickSwitch = await screen.findByRole("switch", { name: "显示划词操作面板" });
  expect(quickSwitch).toBeChecked();
  await user.click(quickSwitch);
  await waitFor(() =>
    expect(source.saveAgent).toHaveBeenCalledWith(
      expect.objectContaining({ selectionToolbarEnabled: false }),
    ),
  );
  view.unmount();

  const disabledInitial = snapshot();
  disabledInitial.agent.extensionEnabled = true;
  disabledInitial.agent.selectionToolbarEnabled = false;
  const fullSource = sourceFor(disabledInitial);
  render(<SettingsView settingsSource={fullSource} />);
  await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
  const fullSwitch = await screen.findByRole("switch", { name: "显示划词操作面板" });
  await waitFor(() => expect(fullSwitch).not.toBeChecked());
  await user.click(fullSwitch);
  await waitFor(() =>
    expect(fullSource.saveAgent).toHaveBeenCalledWith(
      expect.objectContaining({ selectionToolbarEnabled: true }),
    ),
  );
});

it("places the global enable switch in general settings", async () => {
  const initial = snapshot();
  initial.agent.extensionEnabled = true;
  const { container } = render(
    <SettingsView settingsSource={sourceFor(initial)} surface="sidepanel" />,
  );
  const top = container.querySelector(".wa-set-top");
  const body = container.querySelector(".wa-set-body:not([hidden])");
  if (!top || !body) throw new Error("Settings layout missing");
  expect(top.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    within(body as HTMLElement).queryByRole("switch", { name: `启用 ${PRODUCT_NAME}` }),
  ).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "通用" }));
  expect(screen.getByRole("switch", { name: `启用 ${PRODUCT_NAME}` })).toBeChecked();
  expect(container.querySelector(".wa-extension-master-card")).toBeNull();
});

it("explains the user-script prerequisite on the run_js switch and still allows revocation", async () => {
  const initial = snapshot();
  initial.agent.showAdvancedSettings = true;
  const source = {
    ...sourceFor(initial),
    loadPermissionAvailability: vi.fn(async () => ({
      remoteControl: { available: true },
      browserControl: { available: true },
      pageSource: { available: true },
      companion: { available: true },
      enhancedControl: { available: false, reason: "请在 Chrome 扩展详情开启允许用户脚本" },
      pageExtensions: { available: false, reason: "请在 Chrome 扩展详情开启允许用户脚本" },
    })),
  };
  const user = userEvent.setup();
  render(<SettingsView settingsSource={source} />);
  await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "启用 run_js 工具" })).toBeDisabled(),
  );
  expect(screen.getAllByText(/请在 Chrome 扩展详情开启允许用户脚本/).length).toBeGreaterThan(0);
  cleanup();
  initial.permissions.enhancedControl = { enabled: true, acknowledgedAt: 10 };
  render(<SettingsView settingsSource={source} />);
  await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "启用 run_js 工具" })).toBeChecked(),
  );
  expect(screen.getByRole("switch", { name: "启用 run_js 工具" })).toBeEnabled();
  await user.click(screen.getByRole("switch", { name: "启用 run_js 工具" }));
  await waitFor(() =>
    expect(source.savePermissions).toHaveBeenCalledWith(
      expect.objectContaining({ enhancedControl: { enabled: false } }),
    ),
  );
});

function sourceFor(initial: SettingsSnapshot): SettingsSource {
  return {
    countConversations: vi.fn(async () => 0),
    load: vi.fn(async () => initial),
    loadContext: vi.fn(async () => ({ siteKey: "docs.example.com" })),
    testProvider: vi.fn(async () => ({ latencyMs: 42 })),
    saveProvider: vi.fn(async (profile, siteConfiguration) => {
      const siteOverrides = { ...initial.providers.siteOverrides };
      if (siteConfiguration !== undefined) {
        if (siteConfiguration.override === undefined)
          delete siteOverrides[siteConfiguration.siteKey];
        else siteOverrides[siteConfiguration.siteKey] = siteConfiguration.override;
      }
      return snapshot({
        ...initial,
        providers: {
          profiles: [profile],
          activeProfileId: profile.id,
          siteOverrides,
        },
      });
    }),
    savePermissions: vi.fn(async (permissions) => snapshot({ ...initial, permissions })),
    saveAgent: vi.fn(async (agent) => snapshot({ ...initial, agent })),
    saveCapabilities: vi.fn(async (capabilities) => snapshot({ ...initial, capabilities })),
    saveShortcuts: vi.fn(async (shortcuts) => snapshot({ ...initial, shortcuts })),
    saveExtensions: vi.fn(async (extensions) => snapshot({ ...initial, extensions })),
    saveServices: vi.fn(async (services) => snapshot({ ...initial, services })),
  };
}

function serverSourceFor(restored?: SettingsSnapshot): ServerSource {
  const health: ServerHealth = {
    ok: true,
    version: "0.5.0",
    capabilities: ["config"],
  };
  return {
    health: vi.fn(async () => health),
    ...(restored
      ? {
          configSyncPush: vi.fn(async () => ({
            ok: true as const,
            id: "1700000000000-abcdef12",
            updatedAt: 1_700_000_000_000,
            sizeBytes: 256,
            historyCount: 0,
            summary: {
              providerCount: restored.providers.profiles.length,
              memoryCount: 0,
              skillGuideCount: 0,
              hookCount: 0,
              automationCount: 0,
            },
          })),
          configSyncPull: vi.fn(async () => ({
            found: true as const,
            id: "1700000000000-abcdef12",
            updatedAt: 1_700_000_000_000,
            sizeBytes: 256,
            summary: {
              providerCount: restored.providers.profiles.length,
              memoryCount: 0,
              skillGuideCount: 0,
              hookCount: 0,
              automationCount: 0,
            },
            history: [],
            settings: restored,
          })),
        }
      : {}),
  };
}

function serverSourceWithDiagnostics(restored: SettingsSnapshot): ServerSource {
  const source = serverSourceFor(restored);
  source.status = vi.fn(async () => ({
    health: { ok: true as const, version: "0.12.0", capabilities: ["vps"] },
    toolCount: 6,
    toolDiagnostics: [{ code: "unsupported_tool" as const, toolName: "server_shell" }],
    generation: 2,
  }));
  return source;
}

describe("SettingsView", () => {
  it("opens advanced Options by default and keeps collapsing local to the page", async () => {
    const initial = snapshot();
    initial.providers = {
      ...initial.providers,
      activeProfileId: "primary",
      profiles: [
        ProviderProfileSchema.parse({
          id: "primary",
          name: "主模型",
          kind: "openai-compatible",
          baseUrl: "https://provider.example/v1",
          model: "main-model",
          contextWindow: 123_456,
          maxOutputTokens: 8192,
          translationModel: "translation-model",
          visionModel: "vision-model",
        }),
      ],
    };
    initial.services.search = { ...initial.services.search, provider: "anysearch", apiKey: "" };
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<SettingsView initialCategory="model" settingsSource={source} />);

    expect(await screen.findByLabelText("API Base")).toBeVisible();
    expect(screen.getByLabelText("API Key")).toBeVisible();
    expect(screen.getByLabelText("主模型")).toBeVisible();
    const advanced = screen.getByRole("checkbox", { name: "显示高级选项" });
    expect(advanced).not.toBeChecked();
    expect(screen.queryByRole("group", { name: "联网搜索" })).not.toBeInTheDocument();
    for (const label of [
      "Context 窗口",
      "压缩超时（秒）",
      "最大会话数",
      "翻译模型（可选）",
      "视觉模型（可选）",
      "Auto Steering 判断模型（可选）",
      "Auto Steering 连续上限",
      "Auto Steering 自定义提示词",
      "LLM 自定义 Headers",
    ]) {
      expect(screen.getByLabelText(label)).not.toBeVisible();
    }

    await user.click(advanced);
    expect(advanced).toBeChecked();
    await waitFor(() => expect(screen.getByLabelText("单轮输出上限")).toHaveValue(8192));
    expect(await screen.findByLabelText("Context 窗口")).toBeVisible();
    expect(screen.getByRole("group", { name: "联网搜索" })).toBeVisible();
    expect(screen.getByLabelText("搜索 API Key")).toBeVisible();
    expect(screen.getByRole("button", { name: "测试搜索" })).toBeVisible();
    expect(screen.getByLabelText("单轮输出上限")).toBeVisible();
    expect(screen.getByLabelText("LLM 自定义 Headers")).toBeVisible();
    await waitFor(() =>
      expect(source.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({ showAdvancedSettings: true }),
      ),
    );

    await user.click(advanced);
    expect(advanced).not.toBeChecked();
    expect(screen.getByLabelText("Context 窗口")).not.toBeVisible();
    await waitFor(() =>
      expect(source.saveAgent).toHaveBeenLastCalledWith(
        expect.objectContaining({ showAdvancedSettings: false }),
      ),
    );
  });

  it("preserves advanced provider values when saving visible basic fields", async () => {
    const initial = snapshot();
    initial.providers = {
      ...initial.providers,
      activeProfileId: "primary",
      profiles: [
        ProviderProfileSchema.parse({
          id: "primary",
          name: "主模型",
          kind: "openai-compatible",
          baseUrl: "https://provider.example/v1",
          model: "original-model",
          contextWindow: 123_456,
          maxOutputTokens: 8192,
          translationModel: "translation-model",
          visionModel: "vision-model",
        }),
      ],
    };
    const source = sourceFor(initial);
    vi.mocked(source.loadContext).mockResolvedValue({});
    const user = userEvent.setup();
    render(<SettingsView initialCategory="model" settingsSource={source} />);
    const model = await screen.findByLabelText("主模型");
    // Desktop Options keeps advanced fields collapsed by default; saving basic fields preserves them.
    expect(screen.getByLabelText("Context 窗口")).not.toBeVisible();
    await user.clear(model);
    await user.type(model, "updated-model");
    await waitFor(() =>
      expect(source.saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "updated-model",
          contextWindow: 123_456,
          maxOutputTokens: 8192,
          translationModel: "translation-model",
          visionModel: "vision-model",
        }),
        undefined,
      ),
    );
  });

  it("does not report saved while another save is pending or after it fails", async () => {
    const source = sourceFor(snapshot());
    const olderSave = Promise.withResolvers<SettingsSnapshot>();
    const newerSave = Promise.withResolvers<SettingsSnapshot>();
    vi.mocked(source.saveAgent)
      .mockImplementationOnce(() => olderSave.promise)
      .mockImplementationOnce(() => newerSave.promise);
    const user = userEvent.setup();
    const { container } = render(<OptionsApp settingsSource={source} />);
    const advanced = await screen.findByRole("checkbox", { name: "显示高级选项" });
    await user.click(advanced);
    await waitFor(() => expect(source.saveAgent).toHaveBeenCalledTimes(1));
    await user.click(advanced);
    await waitFor(() => expect(source.saveAgent).toHaveBeenCalledTimes(2));
    const status = container.querySelector<HTMLElement>(".wa-save-footer");
    if (!status) throw new Error("Options save status is missing");

    await act(async () => newerSave.resolve(snapshot()));
    expect(status).toHaveTextContent("正在保存更改");
    await act(async () => olderSave.reject(new Error("older write failed")));
    await waitFor(() => expect(status).toHaveTextContent("保存失败"));
    expect(status).not.toHaveTextContent("所有更改已保存");

    await user.click(advanced);
    await waitFor(() => expect(status).toHaveTextContent("所有更改已保存"));
  });

  it("renders one short Side Panel save label and treats persisted cleanup errors as failures", async () => {
    const source = sourceFor(snapshot());
    const pending = Promise.withResolvers<SettingsSnapshot>();
    vi.mocked(source.saveAgent).mockImplementationOnce(() => pending.promise);
    const user = userEvent.setup();
    const { container } = render(<SettingsView surface="sidepanel" settingsSource={source} />);
    const status = container.querySelector<HTMLElement>(".wa-save-footer");
    if (!status) throw new Error("Side Panel save status is missing");
    expect(status).toHaveTextContent(/^自动保存$/u);
    expect(status.querySelector(".wa-save-copy-full")).toBeNull();

    await user.click(screen.getByRole("button", { name: "通用" }));
    await user.click(await screen.findByRole("switch", { name: `启用 ${PRODUCT_NAME}` }));
    await waitFor(() => expect(status).toHaveTextContent(/^正在保存$/u));
    await act(async () =>
      pending.reject(
        new RpcClientError(
          domainError("INTERNAL", "配置已保存，但会话清理未完成", false, {
            settingsPersisted: true,
          }),
        ),
      ),
    );
    await waitFor(() => expect(status).toHaveTextContent(/^保存失败$/u));
    expect(status).not.toHaveTextContent(/已保存/u);
    expect(status.querySelector(".wa-save-copy-full")).toBeNull();
    expect(screen.getAllByText("配置已保存，但会话清理未完成").length).toBeGreaterThan(0);
  });

  it("switches side-panel categories with arrow keys and closes directly when clean auto-saved", async () => {
    const user = userEvent.setup();
    const source = sourceFor(snapshot());
    const onClose = vi.fn();
    render(<SettingsView surface="sidepanel" settingsSource={source} onClose={onClose} />);
    await screen.findByRole("region", { name: "模型" });
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    await user.click(within(nav).getByRole("button", { name: "模型" }));
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(within(nav).getByRole("button", { name: "安全" })).toHaveAttribute(
        "aria-current",
        "page",
      ),
    );
    expect(screen.getByRole("region", { name: "安全" })).toBeVisible();
    // Clean auto-saved settings exit immediately without a blocking confirmation modal.
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alertdialog", { name: "确认关闭设置" })).toBeNull();
  });

  it("uses the close confirmation and waits for pending saves before returning to the workbench", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const pending = Promise.withResolvers<SettingsSnapshot>();
    vi.mocked(source.saveAgent).mockImplementationOnce(() => pending.promise);
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsView surface="sidepanel" settingsSource={source} onClose={onClose} />);

    await user.click(screen.getByRole("button", { name: "通用" }));
    await user.click(await screen.findByRole("switch", { name: `启用 ${PRODUCT_NAME}` }));
    await waitFor(() => expect(source.saveAgent).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: "返回工作台" }));
    expect(onClose).not.toHaveBeenCalled();
    const confirmClose = await screen.findByRole("button", { name: /^确认关闭$/u });
    expect(confirmClose).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () =>
      pending.resolve(snapshot({ agent: { ...initial.agent, uiMode: "mini" } })),
    );
    await user.click(confirmClose);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("does not silently clamp and autosave an out-of-range provider number", async () => {
    const initial = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "primary",
        profiles: [
          {
            id: "primary",
            name: "Main",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "test-model",
          },
        ],
      },
    });
    const source = sourceFor(initial);
    render(<OptionsApp settingsSource={source} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "显示高级选项" }));
    const input = screen.getByLabelText("Context 窗口");
    await user.clear(input);
    await user.type(input, "999999999");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(source.saveProvider).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, "65536");
    await user.tab();
    await waitFor(() =>
      expect(vi.mocked(source.saveProvider).mock.lastCall?.[0].contextWindow).toBe(65536),
    );
  });

  it("retains committed settings and warns when follow-up cleanup fails", async () => {
    const initial = snapshot();
    const committed = snapshot({
      ...initial,
      agent: { ...initial.agent, showAdvancedSettings: true, maxConversations: 5 },
    });
    const source = sourceFor(initial);
    vi.mocked(source.load).mockResolvedValueOnce(initial).mockResolvedValue(committed);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(await screen.findByRole("checkbox", { name: "显示高级选项" }));
    await waitFor(() => expect(source.saveAgent).toHaveBeenCalledOnce());
    vi.mocked(source.saveAgent).mockRejectedValue(
      new RpcClientError(
        domainError("INTERNAL", "配置已保存，但会话清理未完成", false, {
          settingsPersisted: true,
        }),
      ),
    );
    const limit = screen.getByLabelText("最大会话数");
    await user.clear(limit);
    await user.type(limit, "5");
    await user.tab();
    await waitFor(() => expect(source.load).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("最大会话数")).toHaveValue(5);
    expect(screen.queryByText("全局配置保存失败，请重试")).toBeNull();
    expect(screen.getAllByText("配置已保存，但会话清理未完成").length).toBeGreaterThan(0);
  });
  it("keeps out-of-range numbers local instead of reporting a global save failure", async () => {
    const source = sourceFor(snapshot());
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(await screen.findByRole("checkbox", { name: "显示高级选项" }));
    vi.mocked(source.saveAgent).mockClear();
    const limit = screen.getByLabelText("Auto Steering 连续上限");
    await user.clear(limit);
    await user.type(limit, "99");
    await user.tab();
    expect(source.saveAgent).not.toHaveBeenCalled();
    expect(limit).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("全局配置保存失败，请重试")).toBeNull();
  });
  it("puts protocol radios before empty model fields and saves the existing provider profile", async () => {
    const source = sourceFor(snapshot());
    const user = userEvent.setup();
    render(<SettingsView settingsSource={source} />);
    const section = await screen.findByRole("region", { name: "推理服务商" });
    const baseUrl = within(section).getByLabelText("API Base");
    for (const name of [/OpenAI 兼容/u, /Anthropic/u, /Gemini/u]) {
      const radio = within(section).getByRole("radio", { name });
      expect(radio).toBeVisible();
      expect(
        radio.compareDocumentPosition(baseUrl) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(baseUrl).toHaveAttribute("placeholder", "https://api.example.com/v1");
    expect(within(section).getByLabelText("主模型")).toHaveAttribute(
      "placeholder",
      "your-model-id",
    );
    await user.click(within(section).getByRole("radio", { name: /Gemini/u }));
    expect(baseUrl).toHaveAttribute(
      "placeholder",
      "https://generativelanguage.googleapis.com/v1beta",
    );
    await user.click(within(section).getByRole("radio", { name: /Anthropic/u }));
    expect(baseUrl).toHaveAttribute("placeholder", "https://api.anthropic.com/v1");
    await user.type(baseUrl, "https://api.anthropic.com/v1");
    await user.type(within(section).getByLabelText("主模型"), "claude-sonnet-4-6");
    await user.click(within(section).getByRole("button", { name: "测试连接" }));
    await waitFor(() =>
      expect(source.saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "anthropic",
          baseUrl: "https://api.anthropic.com/v1",
          model: "claude-sonnet-4-6",
        }),
        undefined,
      ),
    );
    vi.mocked(source.saveProvider).mockClear();
    await user.click(within(section).getByRole("radio", { name: /Gemini/u }));
    await waitFor(() =>
      expect(source.saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "gemini", model: "claude-sonnet-4-6" }),
        undefined,
      ),
    );
  }, 30_000);

  it("starts side-panel settings at model and deep-links each category to the full settings", async () => {
    const user = userEvent.setup();
    const openFullSettings = vi.fn();
    render(
      <SettingsView
        surface="sidepanel"
        settingsSource={sourceFor(snapshot())}
        onOpenFullSettings={openFullSettings}
      />,
    );
    expect(await screen.findByRole("region", { name: "模型" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: PRODUCT_NAME })).not.toBeInTheDocument();
    expect(screen.queryByText("插件设置")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "关闭设置" })).not.toBeInTheDocument();
    expect(screen.queryByText("所有更改已保存")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "紧凑" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "页面源码" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "指令" }));
    expect(screen.getByRole("region", { name: "指令" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "模型" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "通用" }));
    await user.click(screen.getByRole("button", { name: "在新标签页打开完整设置" }));
    await waitFor(() => expect(openFullSettings).toHaveBeenCalledExactlyOnceWith("general"));
  });

  it("opens trajectory settings from a conversation-scoped options URL", async () => {
    const originalUrl = window.location.href;
    window.history.replaceState(
      {},
      "",
      "/options.html?focus=trajectory&conversationId=conversation_example",
    );
    try {
      render(<OptionsApp settingsSource={sourceFor(snapshot())} />);

      const dialog = await screen.findByRole("dialog", { name: "执行轨迹管理" });
      const trajectory = screen.getByRole("searchbox", { name: "筛选执行轨迹" });
      expect(trajectory).toHaveValue("conversation_example");
      expect(trajectory.closest('[data-settings-section="trajectory"]')).toBeVisible();
      expect(
        within(screen.getByRole("navigation", { name: "设置分类" })).getByRole("button", {
          name: "通用与数据管理",
        }),
      ).toHaveAttribute("aria-current", "true");
      expect(dialog).toBeInTheDocument();
      await waitFor(() => expect(trajectory).toHaveFocus());

      const user = userEvent.setup();
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "执行轨迹管理" })).not.toBeInTheDocument(),
      );
      const manage = screen.getByRole("button", { name: "管理记录" });
      await user.click(manage);
      const reopened = screen.getByRole("searchbox", { name: "筛选执行轨迹" });
      await waitFor(() => expect(reopened).toHaveFocus());
      await user.keyboard("{Escape}");
      await waitFor(() => expect(manage).toHaveFocus());
    } finally {
      window.history.replaceState(
        {},
        "",
        new URL(originalUrl).pathname + new URL(originalUrl).search,
      );
    }
  });

  it("persists the opt-in request recording preference", async () => {
    const originalUrl = window.location.href;
    window.history.replaceState({}, "", "/options.html?focus=trajectory");
    try {
      const settingsSource = sourceFor(snapshot());
      render(<OptionsApp settingsSource={settingsSource} />);
      const detailedSse = await screen.findByRole("checkbox", {
        name: "记录每次 LLM 请求 messages",
      });
      expect(detailedSse).not.toBeChecked();
      await userEvent.setup().click(detailedSse);
      await waitFor(() =>
        expect(settingsSource.saveAgent).toHaveBeenCalledWith(
          expect.objectContaining({ llmRequestRecordingEnabled: true }),
        ),
      );
      expect(detailedSse).toBeChecked();
    } finally {
      window.history.replaceState(
        {},
        "",
        new URL(originalUrl).pathname + new URL(originalUrl).search,
      );
    }
  });

  it("uses one consistent settings layout regardless of saved density", async () => {
    const initial = snapshot();
    const settingsSource = sourceFor({
      ...initial,
      agent: { ...initial.agent, settingsDensity: "spacious" },
    });
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={settingsSource} />);

    await screen.findByRole("navigation", { name: "设置分类" });
    expect(screen.queryByRole("group", { name: "设置布局密度" })).not.toBeInTheDocument();
    expect(document.querySelector(".wa-settings-view")).toHaveAttribute(
      "data-settings-density",
      "medium",
    );
    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    expect(screen.getByRole("switch", { name: `启用 ${PRODUCT_NAME}` })).toBeVisible();
  });

  it("requires confirmation before the full-page autonomous preset is saved", async () => {
    const settingsSource = sourceFor(snapshot());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={settingsSource} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    const presets = await screen.findByRole("group", { name: "工具执行模式" });
    const autonomous = within(presets).getByRole("button", { name: "自动执行" });
    expect(autonomous).toHaveAccessibleDescription(
      "免逐项确认执行常规写入与页面提交；Server 命令等高风险操作需配合下方「完全访问权限」。",
    );
    await user.click(autonomous);
    expect(confirm).toHaveBeenCalledOnce();
    expect(autonomous).toHaveAttribute("aria-pressed", "false");
    expect(settingsSource.saveAgent).not.toHaveBeenCalledWith(
      expect.objectContaining({ executionMode: "autonomous" }),
    );
    confirm.mockReturnValue(true);
    await user.click(autonomous);
    await waitFor(() =>
      expect(settingsSource.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({ executionMode: "autonomous" }),
      ),
    );
    expect(autonomous).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps side-panel execution mode editable and links permissions to Options", async () => {
    const settingsSource = sourceFor(snapshot());
    const openFullSettings = vi.fn();
    const user = userEvent.setup();
    render(
      <SettingsView
        settingsSource={settingsSource}
        surface="sidepanel"
        onOpenFullSettings={openFullSettings}
      />,
    );

    await user.click(screen.getByRole("button", { name: "安全" }));
    const region = screen.getByRole("region", { name: "安全" });
    expect(within(region).getByRole("button", { name: "按需确认" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(region).getByRole("button", { name: "自动执行" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await user.click(screen.getByRole("button", { name: /高风险权限概览/u }));
    await waitFor(() => expect(openFullSettings).toHaveBeenCalledExactlyOnceWith("agent"));
    expect(settingsSource.saveAgent).not.toHaveBeenCalled();
  });

  it("supports quick connection test, profile switching, capability toggles, and live external settings sync in sidepanel", async () => {
    const initial = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "p1",
        profiles: [
          {
            id: "p1",
            name: "Primary",
            kind: "openai-compatible",
            baseUrl: "https://api.one.test/v1",
            model: "model-alpha",
            apiKey: "sk-1",
          },
          {
            id: "p2",
            name: "Secondary",
            kind: "openai-responses",
            baseUrl: "https://api.openai.com/v1",
            model: "gpt-5",
            apiKey: "sk-2",
          },
        ],
      },
    });
    let subscriber: ((next: SettingsSnapshot) => void) | undefined;
    const source: SettingsSource = {
      ...sourceFor(initial),
      testProvider: vi.fn(async () => ({ ok: true, latencyMs: 215 })),
      subscribe: (listener) => {
        subscriber = listener;
        return () => {
          subscriber = undefined;
        };
      },
    };
    const onAskAgentConfig = vi.fn();
    const user = userEvent.setup();
    render(
      <SettingsView
        settingsSource={source}
        surface="sidepanel"
        onAskAgentConfig={onAskAgentConfig}
      />,
    );

    // Quick connection test works directly from Model tab.
    await user.click(await screen.findByRole("button", { name: "测试连接" }));
    expect(source.testProvider).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/连接正常 · 215 ms/u)).toBeVisible();

    // Quick profile switch activates the selected provider profile.
    await user.click(screen.getByRole("button", { name: /gpt-5/u }));
    await waitFor(() =>
      expect(source.saveProvider).toHaveBeenCalledWith(expect.objectContaining({ id: "p2" })),
    );

    // Safety tab exposes direct capability switches (pointer / cross-tab / DOM tools).
    await user.click(screen.getByRole("button", { name: "安全" }));
    const pointerSwitch = await screen.findByRole("switch", { name: "显示 Agent 操作指针" });
    expect(pointerSwitch).toBeChecked();
    await user.click(pointerSwitch);
    await waitFor(() =>
      expect(source.saveCapabilities).toHaveBeenCalledWith(
        expect.objectContaining({ agentOperationPointerEnabled: false }),
      ),
    );

    // General tab houses display switches (usage stats + agent pointer + pace) and reflects live external updates.
    await user.click(screen.getByRole("button", { name: "通用" }));
    const usageSwitch = await screen.findByRole("switch", { name: "显示用量总览" });
    expect(usageSwitch).not.toBeChecked();
    await act(async () => {
      subscriber?.(
        SettingsSnapshotSchema.parse({
          ...initial,
          capabilities: { ...initial.capabilities, showUsageStats: true },
        }),
      );
    });
    await waitFor(() => expect(usageSwitch).toBeChecked());

    const generalPointerSwitch = await screen.findByRole("switch", { name: "显示 Agent 操作指针" });
    expect(generalPointerSwitch).toBeChecked();
    const pointerPaceSelect = screen.getByRole("combobox", { name: "操作演示节奏" });
    expect(pointerPaceSelect).toBeEnabled();
    await user.click(pointerPaceSelect);
    await user.click(await screen.findByRole("option", { name: "慢速演示" }));
    await waitFor(() =>
      expect(source.saveCapabilities).toHaveBeenCalledWith(
        expect.objectContaining({ agentOperationPointerPace: "demo" }),
      ),
    );
    await user.click(generalPointerSwitch);
    await waitFor(() =>
      expect(source.saveCapabilities).toHaveBeenCalledWith(
        expect.objectContaining({ agentOperationPointerEnabled: false }),
      ),
    );
    expect(pointerPaceSelect).toBeDisabled();

    // Sleek AI config pill sends instructions to Agent.
    const aiInput = screen.getByPlaceholderText("告诉 Agent 想怎么改配置…");
    await user.type(aiInput, "把最大输出调高{Enter}");
    expect(onAskAgentConfig).toHaveBeenCalledWith("把最大输出调高");
  });

  it("marks invalid shortcuts and model drafts in the save status and recovers after correction", async () => {
    const initial = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "Primary",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "model",
          },
        ],
        activeProfileId: "primary",
      },
    });
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    const shortcut = await screen.findByLabelText("打开侧栏快捷键");
    fireEvent.change(shortcut, { target: { value: "ctrl+" } });
    expect(shortcut).toHaveAttribute("aria-invalid", "true");
    expect(await screen.findByText("请修正标红字段，修改将自动保存")).toBeInTheDocument();
    fireEvent.change(shortcut, { target: { value: "ctrl+a" } });
    await waitFor(() =>
      expect(screen.queryByText("请修正标红字段，修改将自动保存")).not.toBeInTheDocument(),
    );
    await screen.findByText("所有更改已保存");
    const model = screen.getByLabelText("主模型");
    const user = userEvent.setup();
    await user.clear(model);
    expect(model).not.toHaveAttribute("aria-invalid", "true");
    fireEvent.blur(model);
    await waitFor(() => expect(model).toHaveAttribute("aria-invalid", "true"));
    expect(await screen.findByText("请修正标红字段，修改将自动保存")).toBeInTheDocument();
    await user.type(model, "valid-model");
    fireEvent.blur(model);
    await waitFor(() => expect(model).toHaveAttribute("aria-invalid", "false"));
  });

  it("category discovery keeps the global advanced preference unchanged", async () => {
    const source = sourceFor(snapshot());
    render(<OptionsApp settingsSource={source} />);
    const navigation = await screen.findByRole("navigation", { name: "设置分类" });
    fireEvent.click(within(navigation).getByRole("button", { name: "模型与 API 引擎" }));
    const field = screen.getByLabelText("Context 窗口").closest(".wa-field");
    expect(field).not.toBeVisible();
    expect(screen.getByRole("checkbox", { name: "显示高级选项" })).not.toBeChecked();
    expect(source.saveAgent).not.toHaveBeenCalled();
  });

  it("provides the upstream category navigation and advanced disclosure", async () => {
    render(<OptionsApp settingsSource={sourceFor(snapshot())} />);

    const navigation = await screen.findByRole("navigation", { name: "设置分类" });
    expect(
      within(navigation)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Agent 安全护栏",
      "模型与 API 引擎",
      "斜杠指令与技能",
      "通用与数据管理",
      "服务与集成",
    ]);
    fireEvent.click(within(navigation).getByRole("button", { name: "模型与 API 引擎" }));
    const contextWindow = screen.getByLabelText("Context 窗口").closest(".wa-field");
    expect(contextWindow).toHaveAttribute("data-settings-level", "advanced");
    expect(contextWindow).not.toBeVisible();

    fireEvent.click(screen.getByRole("checkbox", { name: "显示高级选项" }));
    expect(contextWindow).toBeVisible();

    fireEvent.click(within(navigation).getByRole("button", { name: "通用与数据管理" }));
    expect(within(navigation).getByRole("button", { name: "通用与数据管理" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    fireEvent.click(screen.getByText("编辑快捷键与标注"));
    const annotationOptions = screen.getByLabelText("高亮引擎").closest(".wa-select-grid");
    expect(annotationOptions).toHaveAttribute("data-settings-level", "advanced");
    expect(annotationOptions).toBeVisible();
  });

  it("shows saving, failure and retry recovery in the sidepanel live status", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const pending = Promise.withResolvers<SettingsSnapshot>();
    vi.mocked(source.saveAgent).mockImplementationOnce(() => pending.promise);
    const { container } = render(<SettingsView settingsSource={source} surface="sidepanel" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "通用" }));
    const enableToggle = await screen.findByRole("switch", { name: `启用 ${PRODUCT_NAME}` });
    const status = container.querySelector<HTMLElement>(".wa-set-heading-actions .wa-save-footer");
    if (!status) throw new Error("Sidepanel save status is missing");
    expect(status).not.toHaveAttribute("hidden");
    expect(enableToggle).toBeChecked();
    await user.click(enableToggle);
    expect(status).toHaveTextContent("正在保存");
    await act(async () => pending.reject(new Error("storage unavailable")));
    await waitFor(() => expect(status).toHaveTextContent("保存失败"));
    expect(enableToggle).toBeChecked();
    expect(screen.getByText("storage unavailable")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(status).toHaveTextContent(/^已保存$/u));
    expect(enableToggle).not.toBeChecked();
    expect(source.saveAgent).toHaveBeenCalledTimes(2);
  });

  it("keeps all four categories reachable in visual order with arrows, Home and End", async () => {
    render(<SettingsView settingsSource={sourceFor(snapshot())} surface="sidepanel" />);
    const navigation = await screen.findByRole("navigation", { name: "设置分类" });
    const user = userEvent.setup();
    expect(within(navigation).getAllByRole("button")).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "向后滚动设置分类" })).not.toBeInTheDocument();
    await user.click(within(navigation).getByRole("button", { name: "模型" }));
    await user.keyboard("{ArrowDown}");
    expect(within(navigation).getByRole("button", { name: "安全" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(within(navigation).getByRole("button", { name: "指令" })).toHaveFocus();
    expect(screen.getByRole("region", { name: "指令" })).toBeVisible();
    await user.keyboard("{End}");
    expect(within(navigation).getByRole("button", { name: "通用" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(within(navigation).getByRole("button", { name: "模型" })).toHaveFocus();
    expect(screen.getByRole("region", { name: "模型" })).toBeVisible();
  });

  it("reveals every sensitive settings field on demand", async () => {
    const base = snapshot();
    const initial = snapshot({
      agent: { ...base.agent, showAdvancedSettings: true },
      services: {
        ...base.services,
        search: { provider: "anysearch", apiKey: "search-secret", endpoint: "" },
        server: { ...base.services.server, url: "https://server.example", token: "token-secret" },
      },
    });
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);

    const search = await screen.findByLabelText("搜索 API Key");
    expect(search).toHaveClass("wa-secret-textarea-masked");
    expect(search).toHaveValue("search-secret");
    await user.click(screen.getByRole("button", { name: "显示 搜索 API Key" }));
    expect(search).not.toHaveClass("wa-secret-textarea-masked");
    expect(search).toHaveValue("search-secret");
    expect(screen.queryByRole("button", { name: "清除 搜索 API Key" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "服务与集成" }));
    const token = await screen.findByLabelText("Server Token");
    const tokenControls = token.closest(".wa-secret-input");
    const showToken = screen.getByRole("button", { name: "显示 Server Token" });
    const clearToken = screen.getByRole("button", { name: "清除 Server Token" });
    expect(token).toHaveAttribute("type", "password");
    expect(token).toHaveValue("");
    expect(tokenControls).toContainElement(showToken);
    expect(tokenControls).toContainElement(clearToken);
    expect(clearToken).toBeEnabled();

    token.focus();
    await user.tab();
    expect(showToken).toHaveFocus();
    await user.tab();
    expect(clearToken).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "显示 Server Token" }));
    expect(token).toHaveAttribute("type", "text");
  });

  it("keeps the Options Server Token clear action disabled when no token is saved", async () => {
    const base = snapshot();
    const initial = snapshot({
      services: {
        ...base.services,
        server: { ...base.services.server, url: "https://server.example", token: "" },
      },
    });
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    const token = await screen.findByLabelText("Server Token");
    const wrapper = token.closest(".wa-secret-input");
    const clear = screen.getByRole("button", { name: "清除 Server Token" });
    expect(wrapper).toContainElement(screen.getByRole("button", { name: "显示 Server Token" }));
    expect(clear).toBeDisabled();
  });

  it("clears saved Search, Server Token, and Server password credentials explicitly", async () => {
    const base = snapshot();
    const initial = snapshot({
      agent: { ...base.agent, showAdvancedSettings: true },
      services: {
        ...base.services,
        search: { provider: "anysearch", apiKey: "search-secret", endpoint: "" },
        server: {
          ...base.services.server,
          url: "https://server.example",
          authMode: "token",
          token: "token-secret",
          username: "server-user",
          password: "password-secret",
        },
      },
    });
    const source = sourceFor(initial);
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<OptionsApp settingsSource={source} />);

    const search = await screen.findByLabelText("搜索 API Key");
    await user.clear(search);
    await user.tab();
    await waitFor(() =>
      expect(source.saveServices).toHaveBeenLastCalledWith(
        expect.objectContaining({
          search: expect.objectContaining({ provider: "anysearch", apiKey: "", endpoint: "" }),
        }),
      ),
    );

    await user.click(screen.getByRole("button", { name: "服务与集成" }));
    await user.click(await screen.findByRole("button", { name: "清除 Server Token" }));
    await waitFor(() =>
      expect(source.saveServices).toHaveBeenLastCalledWith(
        expect.objectContaining({ server: expect.objectContaining({ token: "" }) }),
      ),
    );

    await selectOption(user, screen.getByLabelText("鉴权方式"), "basic");
    const password = await screen.findByLabelText("密码");
    expect(password).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "清除 Server 密码" }));
    await waitFor(() =>
      expect(source.saveServices).toHaveBeenLastCalledWith(
        expect.objectContaining({ server: expect.objectContaining({ password: "" }) }),
      ),
    );
  }, 30_000);

  it("renders the approved settings sections in one stable document order", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    render(<OptionsApp settingsSource={sourceFor(initial)} />);

    await screen.findByRole("region", { name: "推理服务商" });
    const sections = [...document.querySelectorAll<HTMLElement>("[data-settings-section]")].map(
      (element) => element.getAttribute("data-settings-section"),
    );
    expect(sections).toEqual([
      "status",
      "provider",
      "slash-commands",
      "starter-templates",
      "capabilities",
      "extension-state",
      "shortcuts",
      "conversation-export",
      "reflections",
      "runtime",
      "browser-control",
      "page-source-control",
      "page-extensions",
      "trajectory",
      "extensions",
      "services",
      "native-services",
      "local-backup",
      "about",
    ]);

    expect(screen.queryByDisplayValue("https://api.example.com/v1")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("agent-model")).not.toBeInTheDocument();
  });

  it("hides conversation-export instead of an empty card when advanced options are off", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = false;
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    await screen.findByRole("region", { name: "推理服务商" });
    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    expect(screen.queryByRole("region", { name: "对话导出" })).not.toBeInTheDocument();
  });

  it("renders the upstream shortcut and annotation hierarchy without native substitutions", async () => {
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(snapshot())} />);
    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    await user.click(screen.getByText("编辑快捷键与标注"));

    const section = await screen.findByRole("region", { name: "快捷键与标注" });
    expect(within(section).getByText("打开侧栏快捷键")).toBeVisible();
    expect(within(section).getByText("打开侧栏", { exact: true })).toBeVisible();
    expect(within(section).getByText("截图识别")).toBeVisible();
    expect(within(section).getByText("选区截图")).toBeVisible();
    expect(within(section).getByLabelText("截图识别快捷键")).toHaveAttribute(
      "placeholder",
      "alt+s",
    );
    expect(within(section).getByLabelText("截图识别模式")).toHaveTextContent("页面内选区");
    expect(within(section).getByText("选中文本后的快捷操作")).toBeVisible();
    expect(within(section).getByPlaceholderText("alt+t")).toBeVisible();
    expect(within(section).getByPlaceholderText("alt+y")).toBeVisible();
    expect(within(section).getByPlaceholderText("alt+n")).toBeVisible();
    fireEvent.click(screen.getByRole("checkbox", { name: "显示高级选项" }));
    expect(within(section).getByLabelText("高亮引擎")).toHaveTextContent("mark 标记（兼容性最好）");
    expect(within(section).getByLabelText("高亮颜色")).toHaveTextContent("柔黄");
    expect(within(section).getByLabelText("注释默认颜色")).toHaveTextContent("柔蓝");
  });

  it("shows browser control as a separately revoked risky permission", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));

    const browserControl = await screen.findByRole("switch", { name: "浏览器控制" });
    expect(browserControl).not.toBeChecked();
    expect(screen.getByText(/可读取和修改浏览器标签页、分组与窗口状态。/u)).toBeVisible();
    // WA-011：浏览器控制说明包含调试黄条提示。
    expect(screen.getByText(/黄色提示条/u)).toBeVisible();
  });

  it("keeps every high-risk capability in its own revoked setting", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);

    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    for (const name of ["浏览器控制", "启用 run_js 工具"]) {
      expect(await screen.findByRole("switch", { name })).not.toBeChecked();
    }

    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));
    for (const name of ["页面源码", "页面扩展"]) {
      expect(await screen.findByRole("switch", { name })).not.toBeChecked();
    }

    await user.click(screen.getByRole("button", { name: "服务与集成" }));
    expect(
      await screen.findByRole("checkbox", { name: "允许 Server Remote Control" }),
    ).not.toBeChecked();
    await user.click(screen.getByText("本机桌面助手（Native Companion）"));
    expect(
      await screen.findByRole("switch", { name: "启用 Native Companion 连接" }),
    ).not.toBeChecked();
  });

  it("saves a user-defined Remote Control client name with the local authorization", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    const input = await screen.findByLabelText("远程控制客户端名称");
    await user.clear(input);
    await user.type(input, "Research Chrome");
    await user.tab();

    await waitFor(() =>
      expect(source.savePermissions).toHaveBeenLastCalledWith(
        expect.objectContaining({
          remoteControl: expect.objectContaining({
            enabled: false,
            clientName: "Research Chrome",
          }),
        }),
      ),
    );
  }, 30_000);

  it("shows persisted client name even when Remote Control is off and randomizes on demand", async () => {
    const initial = snapshot();
    initial.permissions.remoteControl.enabled = false;
    initial.permissions.remoteControl.clientName = "DuoFlow Browser · Mac-7k3m";
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    const input = (await screen.findByLabelText("远程控制客户端名称")) as HTMLInputElement;
    expect(input.value).toBe("DuoFlow Browser · Mac-7k3m");

    await user.click(screen.getByRole("button", { name: "随机生成客户端名称" }));

    await waitFor(() =>
      expect(source.savePermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          remoteControl: expect.objectContaining({
            enabled: false,
            clientName: expect.stringMatching(/^DuoFlow Browser · /),
          }),
        }),
      ),
    );
    const savedCall = vi.mocked(source.savePermissions).mock.calls.at(-1)?.[0];
    expect(savedCall?.remoteControl.clientName).not.toBe("DuoFlow Browser · Mac-7k3m");
    expect(input.value).toBe(savedCall?.remoteControl.clientName);
  }, 30_000);

  it("disables an unavailable permission and explains why it cannot be enabled", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const source = {
      ...sourceFor(initial),
      loadPermissionAvailability: vi.fn(async () => ({
        remoteControl: { available: true },
        browserControl: { available: false, reason: "当前浏览器未提供标签页控制 API" },
        pageSource: { available: true },
        enhancedControl: { available: true },
        pageExtensions: { available: true },
        companion: { available: true },
      })),
    };
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));

    expect(await screen.findByRole("switch", { name: "浏览器控制" })).toBeDisabled();
    expect(screen.getByText("当前浏览器未提供标签页控制 API")).toBeVisible();
  });

  it("records acknowledgement, restores it after reload, and revokes browser control", async () => {
    let persisted = snapshot({ agent: { ...snapshot().agent, showAdvancedSettings: true } });
    const source = sourceFor(persisted);
    source.load = vi.fn(async () => persisted);
    source.savePermissions = vi.fn(async (permissions) => {
      persisted = snapshot({ ...persisted, permissions });
      return persisted;
    });
    const user = userEvent.setup();
    const view = render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));

    const control = await screen.findByRole("switch", { name: "浏览器控制" });
    await user.click(control);

    await waitFor(() =>
      expect(source.savePermissions).toHaveBeenLastCalledWith(
        expect.objectContaining({
          browserControl: expect.objectContaining({
            enabled: true,
            acknowledgedAt: expect.any(Number),
          }),
        }),
      ),
    );
    expect(await screen.findByText(/已确认于/)).toBeVisible();

    view.unmount();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    const restored = await screen.findByRole("switch", { name: "浏览器控制" });
    expect(restored).toBeChecked();

    await user.click(restored);
    await waitFor(() =>
      expect(source.savePermissions).toHaveBeenLastCalledWith(
        expect.objectContaining({ browserControl: { enabled: false } }),
      ),
    );
  }, 30_000);

  it("shows every provider field and automatically saves a complete profile", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await screen.findByLabelText("API Base");
    expect(screen.getByLabelText("Provider 协议")).toBeInTheDocument();
    expect(screen.getByLabelText("主模型")).toBeInTheDocument();
    expect(screen.getByLabelText("翻译模型（可选）")).toBeInTheDocument();
    expect(screen.getByLabelText("视觉模型（可选）")).toBeInTheDocument();
    expect(screen.getByLabelText("Context 窗口")).toBeInTheDocument();
    expect(screen.queryByLabelText("最大轮次")).toBeNull();
    expect(
      screen.queryByText("用量总览中「轮次 x/上限」的上限，默认 2000。仅显示，不打断运行。"),
    ).toBeNull();
    expect(screen.getByLabelText("API Key")).toHaveAttribute("name", "apiKey");
    expect(screen.getByLabelText("主模型")).toHaveAttribute("name", "model");
    expect(screen.getByLabelText("LLM 自定义 Headers")).toHaveAttribute("name", "customHeaders");
    expect(screen.getByText(/可覆盖默认的 x-session-id（空字符串关闭）/u)).toBeInTheDocument();

    await user.type(screen.getByLabelText("API Base"), "https://provider.example/v1");
    await user.type(screen.getByLabelText("API Key"), "secret-value");
    await user.type(screen.getByLabelText("主模型"), "agent-model");
    await user.type(screen.getByLabelText("视觉模型（可选）"), "vision-model");
    const headers = screen.getByLabelText("LLM 自定义 Headers");
    fireEvent.change(headers, { target: { value: '{"x-api-version":"2024-01-01"}' } });
    await user.tab();

    await waitFor(
      () =>
        expect(vi.mocked(source.saveProvider).mock.lastCall?.[0]).toMatchObject({
          baseUrl: "https://provider.example/v1",
          model: "agent-model",
          translationModel: "",
          visionModel: "vision-model",
          customHeaders: { "x-api-version": "2024-01-01" },
          contextWindow: 1_000_000,
          maxTurns: 2_000,
        }),
      { timeout: 3_000 },
    );
    // A first save creates the global profile; later saves may carry an empty site override deletion.
    expect(vi.mocked(source.saveProvider).mock.lastCall?.[1]?.override).toBeUndefined();
    expect(screen.getByRole("button", { name: "测试连接" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存模型配置" })).not.toBeInTheDocument();
  });

  it("does not backfill a saved Provider API Key and can explicitly clear it", async () => {
    const initial = snapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "agent-model",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2_000,
            apiKey: "provider-secret",
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {},
      },
    });
    const source = sourceFor(initial);
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));

    const apiKey = await screen.findByLabelText("API Key");
    expect(apiKey).toHaveValue("");
    expect(apiKey).toHaveAttribute("placeholder", "已配置");

    await user.click(screen.getByRole("button", { name: "清除 API Key" }));
    await waitFor(
      () =>
        expect(
          vi
            .mocked(source.saveProvider)
            .mock.calls.some(([profile]) => profile.apiKey === undefined),
        ).toBe(true),
      { timeout: 3_000 },
    );
    expect(vi.mocked(source.saveProvider).mock.lastCall?.[2]).toEqual({ clearApiKey: true });
  });

  it("retains explicit API Key clearing when a failed save is retried", async () => {
    const initial = snapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "agent-model",
            apiKey: "synthetic-old-key",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2_000,
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {},
      },
    });
    const source = sourceFor(initial);
    const persist = vi.mocked(source.saveProvider).getMockImplementation();
    vi.mocked(source.saveProvider).mockRejectedValueOnce(new Error("temporary storage failure"));
    vi.mocked(source.saveProvider).mockImplementationOnce(async (profile, site, options) => {
      if (!persist) throw new Error("missing persistence mock");
      // Preserve omitted credentials just as the real storage route does.
      return persist(
        {
          ...profile,
          apiKey: options?.clearApiKey ? undefined : initial.providers.profiles[0]?.apiKey,
        },
        site,
        options,
      );
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));
    await screen.findByLabelText("API Key");
    await user.click(screen.getByRole("button", { name: "清除 API Key" }));
    await waitFor(() => expect(source.saveProvider).toHaveBeenCalledOnce());
    const retry = await screen.findByRole("button", { name: "重试" });
    await user.click(retry);
    await waitFor(() => expect(source.saveProvider).toHaveBeenCalledTimes(2));
    expect(vi.mocked(source.saveProvider).mock.lastCall?.[2]).toEqual({ clearApiKey: true });
    await waitFor(() =>
      expect(screen.getByLabelText("API Key")).toHaveAttribute("placeholder", "未配置"),
    );
  });

  it("clears a site-pinned API Key without clearing the global Provider key", async () => {
    const initial = snapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "agent-model",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2_000,
            apiKey: "global-secret",
          },
        ],
        activeProfileId: "primary",
        siteOverrides: { "docs.example.com": { apiKey: "site-secret" } },
      },
    });
    const onSave = vi.fn();
    const onSiteOverrideChange = vi.fn();
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const primaryProfile = initial.providers.profiles[0];
    if (!primaryProfile) throw new Error("missing primary profile");
    render(
      <ProviderForm
        profile={{ ...primaryProfile, apiKey: "site-secret" }}
        agent={initial.agent}
        search={initial.services.search}
        onSearchSave={vi.fn()}
        siteKey="docs.example.com"
        siteOverride={{ apiKey: "site-secret" }}
        onSave={onSave}
        onSiteOverrideChange={onSiteOverrideChange}
        onAgentChange={vi.fn()}
        onConversationCount={vi.fn(async () => 0)}
        onTest={vi.fn(async () => ({ latencyMs: 10 }))}
      />,
    );

    await screen.findByLabelText("API Key");
    await user.click(screen.getByRole("button", { name: "清除 API Key" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());

    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "agent-model", apiKey: undefined }),
      { clearApiKey: true },
    );
  });

  it("keeps an inactive site-aware provider draft pending until pin selects site scope", async () => {
    const initial = snapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "global-model",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2_000,
            apiKey: "global-secret",
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {},
      },
    });
    const onSave = vi.fn();
    const onSiteOverrideChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ProviderForm
        {...(initial.providers.profiles[0] ? { profile: initial.providers.profiles[0] } : {})}
        agent={initial.agent}
        search={initial.services.search}
        onSearchSave={vi.fn()}
        siteKey="docs.example.com"
        onSave={onSave}
        onSiteOverrideChange={onSiteOverrideChange}
        onAgentChange={vi.fn()}
        onConversationCount={vi.fn(async () => 0)}
        onTest={vi.fn(async () => ({ latencyMs: 10 }))}
      />,
    );

    const model = await screen.findByLabelText("主模型");
    const pin = screen.getByRole("button", { name: "此配置仅本站生效：主模型" });
    await user.clear(model);
    await user.type(model, "site-model");

    await act(() => new Promise((resolve) => window.setTimeout(resolve, 550)));
    expect(onSave).not.toHaveBeenCalled();
    expect(onSiteOverrideChange).not.toHaveBeenCalled();

    await user.click(pin);

    await waitFor(() =>
      expect(onSiteOverrideChange).toHaveBeenLastCalledWith(
        { model: "site-model" },
        expect.objectContaining({ model: "site-model" }),
      ),
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("commits an inactive site-aware provider draft globally on ordinary blur", async () => {
    const initial = snapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "global-model",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2_000,
            apiKey: "global-secret",
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {},
      },
    });
    const onSave = vi.fn();
    render(
      <ProviderForm
        {...(initial.providers.profiles[0] ? { profile: initial.providers.profiles[0] } : {})}
        agent={initial.agent}
        search={initial.services.search}
        onSearchSave={vi.fn()}
        siteKey="docs.example.com"
        onSave={onSave}
        onSiteOverrideChange={vi.fn()}
        onAgentChange={vi.fn()}
        onConversationCount={vi.fn(async () => 0)}
        onTest={vi.fn(async () => ({ latencyMs: 10 }))}
      />,
    );

    const model = await screen.findByLabelText("主模型");
    await waitFor(() => expect(model).toHaveValue("global-model"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "此配置仅本站生效：主模型" })).toBeEnabled(),
    );
    fireEvent.change(model, { target: { value: "new-global-model" } });
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 550)));
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.blur(model);

    await waitFor(() =>
      expect(onSave).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: "new-global-model" }),
        undefined,
      ),
    );
  });

  it("resumes the pending global provider save when pin activation is cancelled", async () => {
    const initial = snapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "global-model",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2_000,
            apiKey: "global-secret",
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {},
      },
    });
    const onSave = vi.fn();
    render(
      <ProviderForm
        {...(initial.providers.profiles[0] ? { profile: initial.providers.profiles[0] } : {})}
        agent={initial.agent}
        search={initial.services.search}
        onSearchSave={vi.fn()}
        siteKey="docs.example.com"
        onSave={onSave}
        onSiteOverrideChange={vi.fn()}
        onAgentChange={vi.fn()}
        onConversationCount={vi.fn(async () => 0)}
        onTest={vi.fn(async () => ({ latencyMs: 10 }))}
      />,
    );
    const model = await screen.findByLabelText("主模型");
    const pin = screen.getByRole("button", { name: "此配置仅本站生效：主模型" });
    fireEvent.focus(model);
    fireEvent.change(model, { target: { value: "cancelled-pin-global-model" } });
    fireEvent.pointerDown(pin, { button: 0, pointerId: 1 });
    fireEvent.blur(model, { relatedTarget: pin });
    fireEvent.pointerCancel(document, { button: 0, pointerId: 1 });

    await waitFor(() =>
      expect(onSave).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: "cancelled-pin-global-model" }),
        undefined,
      ),
    );
    expect(pin).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps site override controls outside provider field labels", async () => {
    const user = userEvent.setup();
    render(
      <OptionsApp
        settingsSource={sourceFor(
          snapshot({
            providers: {
              profiles: [
                {
                  id: "primary",
                  name: "主模型",
                  kind: "openai-compatible",
                  baseUrl: "https://provider.example/v1",
                  model: "global-model",
                  translationModel: "",
                  visionModel: "",
                  contextWindow: 1_000_000,
                  maxTurns: 2_000,
                  apiKey: "global-secret",
                },
              ],
              activeProfileId: "primary",
              siteOverrides: {},
            },
          }),
        )}
      />,
    );
    await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));

    const model = await screen.findByRole("textbox", { name: "主模型" });
    expect(model.closest("label")?.querySelector("button") ?? null).toBeNull();
    expect(
      screen.getByLabelText("API Key").closest("label")?.querySelectorAll("button").length ?? 0,
    ).toBe(0);
  });

  it("tests the complete provider profile through the trusted background route", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.type(await screen.findByLabelText("API Base"), "https://provider.example/v1");
    await user.type(screen.getByLabelText("API Key"), "secret-value");
    await user.type(screen.getByLabelText("主模型"), "agent-model");
    await user.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() =>
      expect(source.testProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: "https://provider.example/v1",
          apiKey: "secret-value",
          model: "agent-model",
        }),
      ),
    );
    expect(screen.getByText("连接成功（耗时 42ms）")).toBeVisible();
  });

  it("reports a successful API probe separately when saving the tested profile fails", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const saveProvider = vi.mocked(source.saveProvider);
    source.testProvider = vi.fn(async () => {
      saveProvider.mockRejectedValueOnce(new Error("storage unavailable"));
      return { latencyMs: 42 };
    });
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.type(await screen.findByLabelText("API Base"), "https://provider.example/v1");
    await user.type(screen.getByLabelText("API Key"), "secret-value");
    await user.type(screen.getByLabelText("主模型"), "agent-model");
    await user.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() => expect(source.testProvider).toHaveBeenCalledOnce());
    await waitFor(() => expect(source.saveProvider).toHaveBeenCalled());
    expect(screen.getByText("连接成功，但配置保存失败，请重试")).toBeVisible();
    expect(screen.getByText("连接成功，但配置保存失败，请重试")).not.toHaveTextContent("已保存");
  });

  it("does not probe the Server with stale credentials when saving the current form fails", async () => {
    const source = sourceFor(snapshot());
    source.saveServices = vi.fn().mockRejectedValue(new Error("storage unavailable"));
    const serverSource = serverSourceFor(snapshot());
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} serverSource={serverSource} />);
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    await user.type(await screen.findByLabelText("Server 地址"), "https://server.example");
    await user.type(screen.getByLabelText("Server Token"), "fresh-token");
    await user.click(screen.getByRole("button", { name: "检测连接" }));

    await waitFor(() => expect(source.saveServices).toHaveBeenCalled());
    expect(
      await screen.findByText("storage unavailable", {
        selector: '.wa-save-error-detail[role="alert"]',
      }),
    ).toBeVisible();
    expect(await screen.findByText("全局配置保存失败，请重试")).toBeVisible();
    expect(serverSource.health).not.toHaveBeenCalled();
  });

  it("loads the active web page domain for site-scoped settings", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));

    await waitFor(() => expect(source.loadContext).toHaveBeenCalledOnce());
    const extensions = await screen.findByRole("region", { name: "自定义扩展" });
    expect(within(extensions).getByText("docs.example.com")).toBeInTheDocument();
  });

  it("keeps restored AnySearch credentials masked and available to reveal", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      const base = snapshot();
      const initial = snapshot({
        agent: { ...base.agent, showAdvancedSettings: true },
        services: {
          ...base.services,
          search: { provider: "anysearch", apiKey: "before-secret", endpoint: "" },
          server: { ...base.services.server, url: "http://127.0.0.1:8787", token: "sync-token" },
        },
      });
      const restored = snapshot({
        agent: { ...base.agent, showAdvancedSettings: true },
        services: {
          ...initial.services,
          search: { provider: "anysearch", apiKey: "restored-secret", endpoint: "" },
        },
      });
      const source = sourceFor(initial);
      const serverSource = serverSourceFor(restored);
      const user = userEvent.setup();
      render(<OptionsApp settingsSource={source} serverSource={serverSource} />);

      const input = await screen.findByLabelText("搜索 API Key");
      expect(input).toHaveValue("before-secret");
      expect(input).toHaveClass("wa-secret-textarea-masked");
      await user.click(screen.getByRole("button", { name: "服务与集成" }));
      await user.click(await screen.findByRole("button", { name: "一键还原" }));
      await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));

      const restoredInput = await screen.findByLabelText("搜索 API Key");
      await waitFor(() => expect(restoredInput).toHaveValue("restored-secret"));
      expect(restoredInput).toHaveClass("wa-secret-textarea-masked");
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it("rolls back AnySearch state when saving fails", async () => {
    const source = sourceFor(snapshot());
    source.saveServices = vi.fn().mockRejectedValue(new Error("storage unavailable"));
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    const input = await screen.findByLabelText("搜索 API Key");
    await user.type(input, "temporary-secret");
    await waitFor(() => expect(source.saveServices).toHaveBeenCalled());
    await waitFor(() => expect(input).toHaveValue(""));
    expect(screen.getAllByText("未配置", { selector: "small" }).length).toBeGreaterThan(0);
  });

  it("persists capability and shortcut settings from their visible controls", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    await user.click(await screen.findByRole("checkbox", { name: "显示高级选项" }));
    const domTools = await screen.findByRole("switch", { name: "启用 DOM 编辑工具组" });
    await user.click(domTools);
    await waitFor(() =>
      expect(source.saveCapabilities).toHaveBeenCalledWith(
        expect.objectContaining({ domToolsEnabled: false }),
      ),
    );

    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    await user.click(screen.getByText("编辑快捷键与标注"));
    const panelShortcut = await screen.findByLabelText("打开侧栏快捷键");
    await user.clear(panelShortcut);
    await user.type(panelShortcut, "alt+x");
    await user.tab();
    await waitFor(() =>
      expect(source.saveShortcuts).toHaveBeenCalledWith(
        expect.objectContaining({ panel: "alt+x" }),
      ),
    );
  }, 30_000);

  it("shows page extensions disabled by default and saves its independent opt-in", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));

    const pageExtensions = await screen.findByRole("switch", { name: "页面扩展" });
    expect(pageExtensions).not.toBeChecked();

    await user.click(pageExtensions);

    await waitFor(() =>
      expect(source.savePermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          pageExtensions: expect.objectContaining({
            enabled: true,
            acknowledgedAt: expect.any(Number),
          }),
        }),
      ),
    );
    expect(pageExtensions).toBeChecked();
  });

  it("persists the complete browser Agent behavior settings", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    await screen.findByRole("region", { name: "能力开关" });
    await user.click(screen.getByRole("checkbox", { name: "显示高级选项" }));
    const executionMode = screen.getByRole("group", { name: "工具执行模式" });
    expect(within(executionMode).getByRole("button", { name: /按需确认/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(executionMode).not.toHaveTextContent("智能保护");
    expect(
      screen.getByText(
        "仅在全局或当前会话处于「自动执行」模式时生效；「只读」或「按需确认」模式下仍按确认规则拦截。",
      ),
    ).toBeVisible();
    const recovery = screen.getByRole("switch", {
      name: "刷新/重开后自动继续上次任务",
    });
    const crossTabAutoRun = screen.getByRole("switch", {
      name: "允许跨 Tab Agent 自动运行",
    });
    const autoSteering = screen.getByRole("switch", { name: "启用 Auto Steering" });
    const autoSteerOnComplete = screen.getByRole("switch", { name: "正常完成也判断" });
    const cognitiveMemory = screen.getByRole("switch", { name: "长期记忆与自动整理" });
    expect(recovery).not.toBeChecked();
    expect(crossTabAutoRun).not.toBeChecked();
    expect(autoSteering).not.toBeChecked();
    expect(autoSteerOnComplete).not.toBeChecked();
    expect(cognitiveMemory).toBeChecked();
    expect(within(executionMode).getByRole("button", { name: /按需确认/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(within(executionMode).getByRole("button", { name: "只读" }));
    await waitFor(() =>
      expect(source.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({ executionMode: "read_only" }),
      ),
    );

    await user.click(autoSteering);
    await user.click(autoSteerOnComplete);
    await user.click(crossTabAutoRun);
    await user.click(cognitiveMemory);
    await waitFor(() =>
      expect(source.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          autoSteering: true,
          autoSteerOnComplete: true,
          crossTabAutoRun: true,
          reasoningBankEnabled: false,
        }),
      ),
    );

    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    expect(await screen.findByRole("switch", { name: "桌面运行通知" })).toBeChecked();

    await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));
    const requestTransport = await screen.findByLabelText("LLM 请求通道");
    expect(requestTransport).toHaveTextContent(/fetch/i);
    const judgeModel = screen.getByLabelText("Auto Steering 判断模型（可选）");
    await user.type(judgeModel, "judge-model");
    await user.tab();
    const judgePrompt = screen.getByLabelText("Auto Steering 自定义提示词");
    await user.type(judgePrompt, "只有完成实现并通过测试后才结束");
    await user.tab();
    const max = screen.getByLabelText("Auto Steering 连续上限");
    await user.clear(max);
    await user.type(max, "5");
    await user.tab();
    const compactTimeout = screen.getByLabelText("压缩超时（秒）");
    await user.clear(compactTimeout);
    await user.type(compactTimeout, "420");
    await user.tab();
    const capacity = screen.getByLabelText("最大会话数");
    await user.clear(capacity);
    await user.type(capacity, "12000");
    await user.tab();
    await selectOption(user, screen.getByLabelText("压缩后的历史显示"), "full");

    await waitFor(() =>
      expect(source.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          autoSteering: true,
          autoSteeringModel: "judge-model",
          autoSteeringMax: 5,
          autoSteerPrompt: "只有完成实现并通过测试后才结束",
          compactTimeoutSec: 420,
          maxConversations: 12_000,
          historyDisplayMode: "full",
        }),
      ),
    );
  }, 30_000);

  it("confirms destructive conversation-limit reductions and restores a cancelled draft", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    vi.mocked(source.countConversations).mockResolvedValue(12);
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    const capacity = await screen.findByLabelText("最大会话数");
    await user.clear(capacity);
    await user.type(capacity, "5");
    await user.tab();

    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(source.saveAgent).not.toHaveBeenCalledWith(
      expect.objectContaining({ maxConversations: 5 }),
    );
    expect(capacity).toHaveValue(initial.agent.maxConversations);

    await user.clear(capacity);
    await user.type(capacity, "5");
    await user.tab();

    await waitFor(() =>
      expect(source.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({ maxConversations: 5 }),
      ),
    );
    expect(source.countConversations).toHaveBeenCalledTimes(2);
  });

  it("persists the screenshot shortcut and capture source", async () => {
    const source = sourceFor(snapshot());
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    const shortcut = await screen.findByLabelText("截图识别快捷键");
    await user.clear(shortcut);
    await user.type(shortcut, "ctrl+shift+s");
    await user.tab();
    await selectOption(user, screen.getByLabelText("截图识别模式"), "screen");

    await waitFor(() =>
      expect(source.saveShortcuts).toHaveBeenCalledWith(
        expect.objectContaining({ screenshot: "ctrl+shift+s", screenshotMode: "screen" }),
      ),
    );
  }, 30_000);

  it("persists the AnySearch API key through the trusted settings route", async () => {
    const source = sourceFor(snapshot());
    render(<OptionsApp settingsSource={source} />);

    const apiKey = await screen.findByLabelText("搜索 API Key");
    fireEvent.change(apiKey, { target: { value: "search-secret" } });

    expect(source.saveServices).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(source.saveServices).toHaveBeenLastCalledWith(
        expect.objectContaining({
          search: expect.objectContaining({
            provider: "anysearch",
            apiKey: "search-secret",
            endpoint: "",
          }),
        }),
      ),
    );
  }, 30_000);

  it("debounces non-site text settings, flushes on blur, and retains invalid shortcut drafts", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));
    const extensions = await screen.findByRole("region", { name: "自定义扩展" });
    fireEvent.click(within(extensions).getByRole("button", { name: "记忆" }));
    const memory = await screen.findByLabelText("全局长期记忆");
    fireEvent.change(memory, { target: { value: "先列出证据" } });
    expect(source.saveExtensions).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(source.saveExtensions).toHaveBeenLastCalledWith(
        expect.objectContaining({ globalMemory: "先列出证据" }),
        expect.any(Object),
      ),
    );

    await user.click(screen.getByRole("button", { name: "服务与集成" }));
    const serverUrl = await screen.findByLabelText("Server 地址");
    fireEvent.change(serverUrl, { target: { value: "https://server.example/remote/assist" } });
    expect(source.saveServices).not.toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({ url: "https://server.example/remote/assist" }),
      }),
    );
    fireEvent.blur(serverUrl);
    await waitFor(() =>
      expect(source.saveServices).toHaveBeenLastCalledWith(
        expect.objectContaining({
          server: expect.objectContaining({ url: "https://server.example/remote/assist" }),
        }),
      ),
    );

    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    await user.click(screen.getByText("编辑快捷键与标注"));
    const shortcut = await screen.findByLabelText("打开侧栏快捷键");
    fireEvent.focus(shortcut);
    fireEvent.change(shortcut, { target: { value: "ctrl+" } });
    fireEvent.blur(shortcut);
    await new Promise((resolve) => window.setTimeout(resolve, 550));
    expect(shortcut).toHaveValue("ctrl+");
    expect(source.saveShortcuts).not.toHaveBeenCalledWith(
      expect.objectContaining({ panel: "ctrl+" }),
    );

    fireEvent.focus(shortcut);
    fireEvent.change(shortcut, { target: { value: "ctrl+x" } });
    fireEvent.blur(shortcut);
    await waitFor(() =>
      expect(source.saveShortcuts).toHaveBeenLastCalledWith(
        expect.objectContaining({ panel: "ctrl+x" }),
      ),
    );
  }, 30_000);

  it("keeps global and site Prompt edits independent", async () => {
    const base = snapshot();
    const initial = snapshot({
      agent: { ...base.agent, showAdvancedSettings: true },
      extensions: {
        ...base.extensions,
        systemPrompt: "全局要求",
        sitePrompts: { "docs.example.com": "本站要求" },
      },
    });
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));
    const extensions = await screen.findByRole("region", { name: "自定义扩展" });
    fireEvent.click(within(extensions).getByRole("button", { name: "System Prompt" }));
    const global = await screen.findByLabelText("全局用户指令");
    expect(global).toHaveValue("全局要求");
    expect(
      screen.queryByRole("button", { name: "此配置仅本站生效：自定义 System Prompt" }),
    ).toBeNull();
    fireEvent.change(global, { target: { value: "新的全局要求" } });
    fireEvent.blur(global);
    await waitFor(() =>
      expect(source.saveExtensions).toHaveBeenLastCalledWith(
        expect.objectContaining({
          systemPrompt: "新的全局要求",
          sitePrompts: { "docs.example.com": "本站要求" },
        }),

        expect.any(Object),
      ),
    );
    const site = screen.getByLabelText("站点配置 · docs.example.com");
    expect(site).toHaveValue("本站要求");
    fireEvent.change(site, { target: { value: "新的本站要求" } });
    fireEvent.blur(site);
    await waitFor(() =>
      expect(source.saveExtensions).toHaveBeenLastCalledWith(
        expect.objectContaining({
          systemPrompt: "新的全局要求",
          sitePrompts: { "docs.example.com": "新的本站要求" },
        }),

        expect.any(Object),
      ),
    );
  }, 30_000);

  it("refreshes idle settings when another extension context saves a snapshot", async () => {
    const base = snapshot();
    const initial = snapshot({
      agent: { ...base.agent, showAdvancedSettings: true },
      extensions: { ...base.extensions, systemPrompt: "原始要求" },
    });
    let publish: ((settings: SettingsSnapshot) => void) | undefined;
    const source = {
      ...sourceFor(initial),
      subscribe(listener: (settings: SettingsSnapshot) => void) {
        publish = listener;
        return () => {
          publish = undefined;
        };
      },
    };
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));
    const extensions = await screen.findByRole("region", { name: "自定义扩展" });
    fireEvent.click(within(extensions).getByRole("button", { name: "System Prompt" }));
    const prompt = await screen.findByLabelText("全局用户指令");
    act(() => {
      publish?.(
        snapshot({
          agent: { ...base.agent, showAdvancedSettings: true },
          extensions: { ...base.extensions, systemPrompt: "其他页面保存的要求" },
        }),
      );
    });

    await waitFor(() => expect(prompt).toHaveValue("其他页面保存的要求"));
  });

  it("does not overwrite a dirty draft with an external settings snapshot", async () => {
    const base = snapshot();
    const initial = snapshot({
      agent: { ...base.agent, showAdvancedSettings: true },
      extensions: { ...base.extensions, systemPrompt: "原始要求" },
    });
    let publish: ((settings: SettingsSnapshot) => void) | undefined;
    const source = {
      ...sourceFor(initial),
      subscribe(listener: (settings: SettingsSnapshot) => void) {
        publish = listener;
        return () => {
          publish = undefined;
        };
      },
    };
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));
    const extensions = await screen.findByRole("region", { name: "自定义扩展" });
    fireEvent.click(within(extensions).getByRole("button", { name: "System Prompt" }));
    const prompt = await screen.findByLabelText("全局用户指令");
    fireEvent.focus(prompt);
    fireEvent.change(prompt, { target: { value: "本地草稿" } });
    act(() => {
      publish?.(
        snapshot({
          agent: { ...base.agent, showAdvancedSettings: true },
          extensions: { ...base.extensions, systemPrompt: "其他页面保存的要求" },
        }),
      );
    });
    expect(prompt).toHaveValue("本地草稿");

    fireEvent.blur(prompt);
    await waitFor(() =>
      expect(source.saveExtensions).toHaveBeenLastCalledWith(
        expect.objectContaining({ systemPrompt: "本地草稿" }),

        expect.any(Object),
      ),
    );
    await waitFor(() => expect(prompt).toHaveValue("本地草稿"));
  });

  it("keeps a dirty editor inside an open ShadowRoot during external sync", async () => {
    const initial = snapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "global-model",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2_000,
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {},
      },
    });
    const initialProfile = initial.providers.profiles[0];
    if (!initialProfile) throw new Error("test profile is missing");
    let publish: ((settings: SettingsSnapshot) => void) | undefined;
    const source = {
      ...sourceFor(initial),
      subscribe(listener: (settings: SettingsSnapshot) => void) {
        publish = listener;
        return () => {
          publish = undefined;
        };
      },
    };
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const mount = document.createElement("div");
    shadowRoot.append(mount);
    document.body.append(host);
    const view = render(<OptionsApp settingsSource={source} />, { container: mount });

    const field = await view.findByLabelText("API Base");
    field.focus();
    fireEvent.change(field, { target: { value: "https://local-draft.example/v1" } });
    act(() => {
      publish?.(
        snapshot({
          ...initial,
          providers: {
            ...initial.providers,
            profiles: [{ ...initialProfile, baseUrl: "https://remote.example/v1" }],
          },
        }),
      );
    });

    expect(field).toHaveValue("https://local-draft.example/v1");
    expect(document.activeElement).toBe(host);
    expect(shadowRoot.activeElement).toBe(field);
    view.unmount();
    host.remove();
  });

  it("keeps incomplete custom tool JSON as a draft and saves only valid executable tools", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const source = sourceFor(snapshot());
    render(<OptionsApp settingsSource={source} />);

    const editor = await screen.findByLabelText("全局工具 JSON");
    fireEvent.change(editor, { target: { value: '[{"name":"broken"' } });
    expect(source.saveExtensions).not.toHaveBeenCalled();
    expect(screen.getByText("工具 JSON 未完成或格式不正确")).toHaveAttribute("role", "alert");

    const valid = JSON.stringify([
      {
        name: "collect_headings",
        description: "收集标题",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        implementation:
          "async () => [...document.querySelectorAll('h1,h2')].map((el) => el.textContent)",
      },
    ]);
    fireEvent.change(editor, { target: { value: valid } });
    await waitFor(() =>
      expect(source.saveExtensions).toHaveBeenLastCalledWith(
        expect.objectContaining({ globalToolsRaw: valid }),

        expect.any(Object),
      ),
    );
  }, 30_000);

  it("does not save changed custom-tool code until its capability manifest is approved", async () => {
    const source = sourceFor(snapshot());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<OptionsApp settingsSource={source} />);
    const editor = await screen.findByLabelText("全局工具 JSON");
    const privileged = JSON.stringify([
      {
        name: "fetch_docs",
        description: "读取文档",
        implementation: "async () => 'ok'",
        runtime: "privileged",
        connectOrigins: ["https://docs.example.com"],
      },
    ]);

    fireEvent.change(editor, { target: { value: privileged } });

    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(confirm.mock.calls[0]?.[0]).toMatch(/内容标识：[0-9a-f]{64}/);
    expect(confirm.mock.calls[0]?.[0]).toContain(`${PRODUCT_NAME} 扩展权限（fetch_docs）`);
    expect(confirm.mock.calls[0]?.[0]).toContain("https://docs.example.com");
    expect(source.saveExtensions).not.toHaveBeenCalledWith(
      expect.objectContaining({ globalToolsRaw: privileged }),
    );
    await waitFor(() => expect(editor).toHaveValue("[]"));
  });

  it("keeps all extension sections visible and exposes scroll navigation without tab semantics", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));

    const extensions = await screen.findByRole("region", { name: "自定义扩展" });
    const navigation = within(extensions).getByRole("navigation", {
      name: "扩展配置导航",
    });
    expect(within(navigation).getByRole("button", { name: "Tools" })).toHaveAttribute(
      "aria-current",
      "location",
    );
    expect(within(extensions).queryByRole("tab")).not.toBeInTheDocument();
    expect(within(extensions).getByLabelText("全局工具 JSON")).toBeVisible();
    await user.click(within(navigation).getByRole("button", { name: "System Prompt" }));
    expect(within(navigation).getByRole("button", { name: "System Prompt" })).toHaveAttribute(
      "aria-current",
      "location",
    );
    expect(within(extensions).getByLabelText("全局用户指令")).toBeVisible();
    await user.click(within(navigation).getByRole("button", { name: "记忆" }));
    expect(within(navigation).getByRole("button", { name: "记忆" })).toHaveAttribute(
      "aria-current",
      "location",
    );
    expect(within(extensions).getByLabelText("全局长期记忆")).toBeVisible();
  });

  it("opens the custom tools deep link on the extension category and tools section", async () => {
    const previousUrl = window.location.href;
    window.history.replaceState({}, "", "/?focus=custom-tools");
    try {
      render(<OptionsApp settingsSource={sourceFor(snapshot())} />);
      const categories = await screen.findByRole("navigation", { name: "设置分类" });
      expect(within(categories).getByRole("button", { name: "斜杠指令与技能" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      const extensions = await screen.findByRole("region", { name: "自定义扩展" });
      const extensionNavigation = within(extensions).getByRole("navigation", {
        name: "扩展配置导航",
      });
      expect(within(extensionNavigation).getByRole("button", { name: "Tools" })).toHaveAttribute(
        "aria-current",
        "location",
      );
    } finally {
      window.history.replaceState({}, "", previousUrl);
    }
  });

  it("groups Agent projection limits with the model configuration", async () => {
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(snapshot())} />);

    const provider = await screen.findByRole("region", { name: "推理服务商" });
    fireEvent.click(screen.getByRole("checkbox", { name: "显示高级选项" }));
    expect(within(provider).getByLabelText("Auto Steering 判断模型（可选）")).toBeVisible();
    expect(within(provider).getByLabelText("Auto Steering 连续上限")).toBeVisible();
    expect(within(provider).getByLabelText("最大会话数")).toBeVisible();
    expect(within(provider).getByLabelText("压缩后的历史显示")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
    const capabilities = await screen.findByRole("region", { name: "能力开关" });
    expect(within(capabilities).queryByLabelText("Auto Steering 连续上限")).toBeNull();
    expect(
      within(capabilities).queryByRole("switch", {
        name: "刷新/重开后自动继续上次任务",
      }),
    ).toBeInTheDocument();
    expect(
      within(capabilities).queryByRole("switch", { name: "启用 Auto Steering" }),
    ).toBeInTheDocument();
    expect(
      within(capabilities).queryByRole("switch", { name: "显示用量总览" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
    expect(await screen.findByRole("switch", { name: "桌面运行通知" })).toBeInTheDocument();
  });

  it("hides upstream advanced capability rows until advanced settings are enabled", async () => {
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(snapshot())} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));

    const capabilities = await screen.findByRole("region", { name: "能力开关" });
    for (const label of ["启用 DOM 编辑工具组", "允许跨 Tab Agent 自动运行", "正常完成也判断"]) {
      expect(within(capabilities).queryByRole("switch", { name: label })).toBeNull();
    }
    expect(within(capabilities).getByRole("switch", { name: "长期记忆与自动整理" })).toBeVisible();
    expect(within(capabilities).getByRole("switch", { name: "启用 run_js 工具" })).toBeVisible();
    expect(
      within(capabilities).getByRole("switch", { name: "刷新/重开后自动继续上次任务" }),
    ).toBeVisible();
    expect(within(capabilities).getByRole("switch", { name: "启用 Auto Steering" })).toBeVisible();
    expect(within(capabilities).getByRole("switch", { name: "显示用量总览" })).toBeVisible();

    await user.click(screen.getByRole("checkbox", { name: "显示高级选项" }));
    expect(within(capabilities).getByRole("switch", { name: "启用 DOM 编辑工具组" })).toBeVisible();
    expect(
      within(capabilities).getByRole("switch", { name: "允许跨 Tab Agent 自动运行" }),
    ).toBeVisible();
    expect(within(capabilities).getByRole("switch", { name: "正常完成也判断" })).toBeVisible();
    expect(within(capabilities).getByRole("switch", { name: "长期记忆与自动整理" })).toBeVisible();
  });

  it("shows the full-power readiness banner with one-click enable and Chrome details shortcut", async () => {
    const user = userEvent.setup();
    const initial = snapshot();
    const source = sourceFor(initial);
    source.loadPermissionAvailability = vi.fn(async () => ({
      remoteControl: { available: true },
      browserControl: { available: true },
      pageSource: { available: true },
      enhancedControl: { available: false, reason: "请在 Chrome 扩展详情开启允许用户脚本" },
      pageExtensions: { available: false, reason: "请在 Chrome 扩展详情开启允许用户脚本" },
      companion: { available: true },
    }));
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));

    const readiness = await screen.findByRole("region", { name: "满血能力就绪检查" });
    expect(within(readiness).getByRole("button", { name: "打开 Chrome 扩展详情页" })).toBeVisible();
    const enableBtn = within(readiness).getByRole("button", { name: "一键开启推荐能力" });
    await user.click(enableBtn);
    await waitFor(() =>
      expect(source.savePermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          browserControl: expect.objectContaining({ enabled: true }),
          pageSource: expect.objectContaining({ enabled: true }),
        }),
      ),
    );
  });

  it("persists the advanced settings preference and restores it when Options reopens", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const user = userEvent.setup();
    const view = render(<OptionsApp settingsSource={source} />);

    await user.click(await screen.findByRole("checkbox", { name: "显示高级选项" }));
    await waitFor(() =>
      expect(source.saveAgent).toHaveBeenLastCalledWith(
        expect.objectContaining({ showAdvancedSettings: true }),
      ),
    );
    expect(screen.getByLabelText("Context 窗口")).toBeVisible();

    view.unmount();
    render(
      <OptionsApp
        settingsSource={sourceFor(
          snapshot({ agent: { ...initial.agent, showAdvancedSettings: true } }),
        )}
      />,
    );
    expect(await screen.findByRole("checkbox", { name: "显示高级选项" })).toBeChecked();
    expect(screen.getByLabelText("Context 窗口")).toBeVisible();
  });

  it("applies cross-tab advanced preference changes without writing settings", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    let notifySettings: ((next: SettingsSnapshot) => void) | undefined;
    source.subscribe = (listener) => {
      notifySettings = listener;
      return () => {
        notifySettings = undefined;
      };
    };
    render(<OptionsApp settingsSource={source} />);

    const toggle = await screen.findByRole("checkbox", { name: "显示高级选项" });
    expect(toggle).not.toBeChecked();
    act(() => {
      notifySettings?.(snapshot({ agent: { ...initial.agent, showAdvancedSettings: true } }));
    });

    expect(toggle).toBeChecked();
    expect(screen.getByLabelText("Context 窗口")).toBeVisible();
    expect(source.saveAgent).not.toHaveBeenCalled();
  });

  it("reverts the advanced preference when its save fails", async () => {
    const initial = snapshot();
    const source: SettingsSource = {
      ...sourceFor(initial),
      saveAgent: vi.fn(async () => {
        throw new Error("storage unavailable");
      }),
    };
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    const toggle = await screen.findByRole("checkbox", { name: "显示高级选项" });
    await user.click(toggle);

    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(screen.getByLabelText("Context 窗口")).not.toBeVisible();
    expect(await screen.findByText("全局配置保存失败，请重试")).toBeVisible();
  });

  it("maps active and completed saves to concise labels without replacing live content", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    let resolveWrite!: (saved: SettingsSnapshot) => void;
    const pendingWrite = new Promise<SettingsSnapshot>((resolve) => {
      resolveWrite = resolve;
    });
    vi.mocked(source.saveAgent).mockReturnValue(pendingWrite);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(await screen.findByRole("checkbox", { name: "显示高级选项" }));
    const status = document.querySelector<HTMLElement>(".wa-save-footer");
    expect(status).not.toBeNull();
    await waitFor(() =>
      expect(status?.querySelector(".wa-save-copy-short")).toHaveTextContent("正在保存"),
    );
    expect(status?.querySelector(".wa-save-copy-short")).toHaveAttribute("aria-hidden", "true");
    expect(status?.querySelector(".wa-save-copy-full")).toHaveTextContent("正在保存更改");

    await act(async () => {
      resolveWrite(snapshot({ agent: { ...initial.agent, showAdvancedSettings: true } }));
      await pendingWrite;
    });
    await waitFor(() =>
      expect(status?.querySelector(".wa-save-copy-short")).toHaveTextContent("已保存"),
    );
    expect(status?.querySelector(".wa-save-copy-full")).toHaveTextContent("所有更改已保存");
  });

  it("keeps the full failure sentence in the save live region and exposes the error detail", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    vi.mocked(source.saveAgent).mockRejectedValueOnce(new Error("synthetic storage write failure"));
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(await screen.findByRole("checkbox", { name: "显示高级选项" }));
    await waitFor(() => expect(document.querySelector(".wa-save-footer")).toHaveClass("is-error"));

    const status = document.querySelector<HTMLElement>(".wa-save-footer");
    expect(status).not.toBeNull();
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("aria-atomic", "true");
    expect(status).not.toHaveAttribute("aria-label");
    expect(status?.querySelector(".wa-save-copy-short")).toHaveAttribute("title", "部分更改未保存");
    expect(status?.querySelector(".wa-save-copy-full")).toHaveTextContent("部分更改未保存");
    expect(status?.querySelector(".wa-save-copy-full")).not.toHaveAttribute("aria-hidden");
    expect(status?.querySelector(".wa-save-copy-short")).toHaveTextContent("保存失败");
    expect(status?.querySelector(".wa-save-copy-short")).toHaveAttribute("aria-hidden", "true");
    const detail = document.querySelector<HTMLElement>(".wa-save-error-detail[role=alert]");
    expect(detail).toBeVisible();
    expect(detail).toHaveTextContent("synthetic storage write failure");
  });

  it("keeps integrations concise with GitHub Sync expanded and optional backends collapsed until opened", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    expect(await screen.findByLabelText("搜索 API Key")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "服务与集成" }));
    const services = await screen.findByRole("region", { name: "跨端同步与云端服务" });
    expect(within(services).getByText("GitHub 加密同步")).toBeVisible();
    expect(within(services).getByRole("button", { name: "一键连接 GitHub" })).toBeVisible();
    expect(within(services).getByText("DuoFlow Server（自部署云端服务）")).toBeVisible();
    expect(within(services).queryByText("Google Drive 网盘备份")).toBeNull();
    expect(within(services).queryByText("Native Companion")).toBeNull();

    const nativeServices = screen.getByRole("region", { name: "Native Companion" });
    expect(within(nativeServices).getByText("本机桌面助手（Native Companion）")).toBeVisible();
    expect(within(nativeServices).queryByText("OAuth Client ID")).toBeNull();
  });

  it("refreshes the complete settings snapshot after restoring from cloud config sync", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      const initial = snapshot({
        services: {
          ...snapshot().services,
          server: {
            ...snapshot().services.server,
            url: "http://127.0.0.1:8787/remote/assist",
            token: "sync-token",
          },
        },
      });
      const restored = snapshot({
        providers: {
          profiles: [
            {
              id: "remote-profile",
              name: "Remote Provider",
              kind: "openai-compatible",
              baseUrl: "https://remote.example/v1",
              apiKey: "remote-key",
              model: "remote-model",
              translationModel: "",
              visionModel: "",
              contextWindow: 80_000,
              maxTurns: 30,
            },
          ],
          activeProfileId: "remote-profile",
          siteOverrides: {},
        },
        shortcuts: { ...initial.shortcuts, panel: "alt+shift+r" },
        services: {
          ...initial.services,
          server: {
            ...initial.services.server,
            url: "http://127.0.0.1:8787/remote/assist",
            token: "sync-token",
          },
        },
      });
      const source = sourceFor(initial);
      const serverSource = serverSourceFor(restored);
      const user = userEvent.setup();
      render(<OptionsApp settingsSource={source} serverSource={serverSource} />);

      await user.click(screen.getByRole("button", { name: "服务与集成" }));
      await user.click(await screen.findByRole("button", { name: "一键还原" }));
      expect(serverSource.configSyncPull).toHaveBeenCalledOnce();
      expect(source.saveServices).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "模型与 API 引擎" }));
      expect(await screen.findByDisplayValue("https://remote.example/v1")).toBeInTheDocument();
      expect(screen.getByDisplayValue("remote-model")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
      await user.click(screen.getByText("编辑快捷键与标注"));
      expect(await screen.findByDisplayValue("alt+shift+r")).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it("cancels pending field drafts when a complete cloud config snapshot is restored", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      const initial = snapshot({
        services: {
          ...snapshot().services,
          server: {
            ...snapshot().services.server,
            url: "http://127.0.0.1:8787/remote/assist",
            token: "sync-token",
          },
        },
      });
      const restored = snapshot({
        shortcuts: { ...initial.shortcuts, panel: "alt+shift+r" },
        services: {
          ...initial.services,
          server: {
            ...initial.services.server,
            url: "http://127.0.0.1:8787/remote/assist",
            token: "sync-token",
          },
        },
      });
      const source = sourceFor(initial);
      const serverSource = serverSourceFor(restored);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<OptionsApp settingsSource={source} serverSource={serverSource} />);

      await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
      await user.click(screen.getByText("编辑快捷键与标注"));
      const shortcut = await screen.findByLabelText("打开侧栏快捷键");
      await user.clear(shortcut);
      await user.type(shortcut, "alt+shift+stale");
      await user.click(screen.getByRole("button", { name: "服务与集成" }));
      await user.click(await screen.findByRole("button", { name: "一键还原" }));
      await vi.advanceTimersByTimeAsync(600);

      await user.click(screen.getByRole("button", { name: "通用与数据管理" }));
      await vi.waitFor(() => expect(screen.getByDisplayValue("alt+shift+r")).toBeInTheDocument(), {
        timeout: 3_000,
      });
      await vi.advanceTimersByTimeAsync(600);
      expect(source.saveShortcuts).not.toHaveBeenCalled();
    } finally {
      confirmSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("shows only the credentials required by the selected Server auth mode", async () => {
    const initial = snapshot({
      services: {
        ...snapshot().services,
        server: {
          ...snapshot().services.server,
          url: "http://127.0.0.1:8787",
        },
      },
    });
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    const authMode = await screen.findByLabelText("鉴权方式");
    expect(screen.getByLabelText("Server Token")).toBeVisible();
    expect(screen.queryByLabelText("用户名")).toBeNull();
    expect(screen.queryByLabelText("密码")).toBeNull();
    expect(within(authMode).queryByRole("option", { name: /无鉴权/ })).toBeNull();

    await selectOption(user, authMode, "basic");
    expect(await screen.findByLabelText("用户名")).toBeVisible();
    expect(screen.getByLabelText("密码")).toBeVisible();
    expect(screen.queryByLabelText("Server Token")).toBeNull();
  });

  it("clears a successful Server health result when the connection settings change", async () => {
    const base = snapshot();
    const initial = snapshot({
      services: {
        ...base.services,
        server: { ...base.services.server, url: "http://127.0.0.1:8787" },
      },
    });
    const source = sourceFor(initial);
    const serverSource = serverSourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} serverSource={serverSource} />);
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    await user.click(await screen.findByRole("button", { name: "检测连接" }));
    expect(
      await screen.findByText("已连接 · 0.5.0", { selector: ".wa-server-test-status" }),
    ).toBeVisible();

    await user.type(screen.getByLabelText("Server 地址"), "/next");
    await waitFor(() =>
      expect(document.querySelector("[data-server-view] .wa-service-status")).toHaveTextContent(
        "未检测",
      ),
    );
  });

  it("keeps the Server connection test available when the URL is empty", async () => {
    const initial = snapshot();
    const user = userEvent.setup();
    render(
      <OptionsApp settingsSource={sourceFor(initial)} serverSource={serverSourceFor(initial)} />,
    );
    await user.click(screen.getByRole("button", { name: "服务与集成" }));
    await user.click(screen.getByText("DuoFlow Server（自部署云端服务）"));

    expect(await screen.findByRole("button", { name: "检测连接" })).toBeEnabled();
  });

  it("shows safe tool negotiation diagnostics while keeping the Server connected", async () => {
    const initial = snapshot({
      services: {
        ...snapshot().services,
        server: { ...snapshot().services.server, url: "https://server.example" },
      },
    });
    const user = userEvent.setup();
    render(
      <OptionsApp
        settingsSource={sourceFor(initial)}
        serverSource={serverSourceWithDiagnostics(initial)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    await user.click(await screen.findByRole("button", { name: "检测连接" }));

    expect(await screen.findByText("已连接 · 0.12.0 · 可用工具 6")).toBeVisible();
    expect(screen.getByText(/Server 工具 server_shell 尚未支持/)).toBeVisible();
    expect(screen.queryByText(/secret|description/i)).toBeNull();
  });
});

it("retains hostname Memory and exact HTTP Script origin in a port site's settings", async () => {
  const base = snapshot();
  const initial = snapshot({
    agent: { ...base.agent, showAdvancedSettings: true },
    extensions: { ...base.extensions, siteMemory: { "example.test": "legacy memory" } },
  });
  const source = {
    ...sourceFor(initial),
    loadContext: vi.fn(async () => ({
      siteKey: "example.test:8443",
      siteOrigin: "http://example.test:8443",
    })),
  };
  const user = userEvent.setup();
  render(<OptionsApp settingsSource={source} />);
  await user.click(screen.getByRole("button", { name: "斜杠指令与技能" }));
  const extensions = await screen.findByRole("region", { name: "自定义扩展" });
  fireEvent.click(within(extensions).getByRole("button", { name: "记忆" }));
  const memory = await screen.findByLabelText("本站长期记忆");
  await waitFor(() => expect(memory).toHaveValue("legacy memory"));
  fireEvent.change(memory, { target: { value: "updated memory" } });
  fireEvent.blur(memory);
  await waitFor(() =>
    expect(source.saveExtensions).toHaveBeenLastCalledWith(
      expect.objectContaining({ siteMemory: { "example.test": "updated memory" } }),

      expect.any(Object),
    ),
  );
});

it("keeps full settings Escape confirmation on a failed don't-remind save and retries against the rolled-back snapshot", async () => {
  const base = snapshot();
  const source = sourceFor(
    snapshot({ agent: { ...base.agent, skipSettingsCloseConfirmation: false } }),
  );
  vi.mocked(source.saveAgent)
    .mockRejectedValueOnce(new Error("save failed"))
    .mockResolvedValueOnce(
      snapshot({ agent: { ...base.agent, skipSettingsCloseConfirmation: true } }),
    );
  const close = vi.fn();
  render(<SettingsView settingsSource={source} onClose={close} />);
  await screen.findByRole("button", { name: "关闭设置" });
  const main = screen.getByRole("main");
  fireEvent.keyDown(main, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "不再提醒" }));
  await screen.findByRole("button", { name: "重试保存并关闭" });
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重试保存并关闭" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(source.saveAgent).toHaveBeenCalledTimes(2);
});

it("waits for an older pending save before closing and preserves its failure despite a newer success", async () => {
  const base = snapshot();
  const source = sourceFor(base);
  let rejectFirst: (reason: unknown) => void = () => undefined;
  let resolveSecond: (value: SettingsSnapshot) => void = () => undefined;
  source.saveCapabilities = vi.fn(
    () =>
      new Promise<SettingsSnapshot>((_resolve, reject) => {
        rejectFirst = reject;
      }),
  );
  source.saveAgent = vi.fn(
    () =>
      new Promise<SettingsSnapshot>((resolve) => {
        resolveSecond = resolve;
      }),
  );
  const close = vi.fn();
  const user = userEvent.setup();
  render(<SettingsView settingsSource={source} onClose={close} />);
  await user.click(screen.getByRole("button", { name: "Agent 安全护栏" }));
  await user.click(await screen.findByRole("switch", { name: "显示用量总览" }));
  await waitFor(() => expect(source.saveCapabilities).toHaveBeenCalledOnce());
  await user.click(screen.getByRole("checkbox", { name: "显示高级选项" }));
  await waitFor(() => expect(source.saveAgent).toHaveBeenCalledOnce());
  fireEvent.keyDown(screen.getByRole("main"), { key: "Escape" });
  const confirmClose = await screen.findByRole("button", { name: /^确认关闭$/u });
  expect(confirmClose).toBeDisabled();
  await act(async () => rejectFirst(new Error("earlier save failed")));
  expect(confirmClose).toBeDisabled();
  await act(async () =>
    resolveSecond(snapshot({ agent: { ...base.agent, showAdvancedSettings: true } })),
  );
  expect(confirmClose).toBeEnabled();
  expect(screen.getByRole("alertdialog")).toHaveTextContent("未保存的更改会在关闭时丢弃");
  expect(screen.getByRole("button", { name: "不再提醒" })).toBeDisabled();
  expect(close).not.toHaveBeenCalled();
  const saveStatus = document.querySelector<HTMLElement>(".wa-save-footer");
  expect(saveStatus).toHaveTextContent("部分更改未保存");
  expect(saveStatus).not.toHaveTextContent("所有更改已保存");
  expect(screen.getByText("earlier save failed")).toBeVisible();
  expect(screen.queryByRole("button", { name: "重试保存并关闭" })).toBeNull();
});

describe("Options overview shortcuts", () => {
  it("turns the configuration status cards into navigation shortcuts", async () => {
    const base = snapshot();
    const initial = snapshot({
      agent: { ...base.agent, showAdvancedSettings: true },
      services: {
        ...base.services,
        server: { ...base.services.server, url: "https://server.example" },
      },
    });
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));

    const modelCard = await screen.findByRole("button", { name: /^模型：/u });
    expect(modelCard).toHaveAccessibleName(/前往设置/u);
    expect(screen.getByRole("button", { name: /^服务：/u })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Google Drive：/u })).toBeNull();

    await user.click(modelCard);
    expect(await screen.findByLabelText("主模型")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模型与 API 引擎" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("navigates the Services status card to the integrations category", async () => {
    const initial = snapshot();
    initial.agent.showAdvancedSettings = true;
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);
    await user.click(screen.getByRole("button", { name: "通用与数据管理" }));

    await user.click(await screen.findByRole("button", { name: /^服务：/u }));
    expect(screen.getByRole("button", { name: "服务与集成" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("renders default compaction thresholds (500,000 / 0.8), live preview, and persists custom overrides", async () => {
    const base = snapshot();
    const initial = snapshot({
      agent: { ...base.agent, showAdvancedSettings: true },
      providers: {
        ...base.providers,
        profiles: [
          {
            id: "primary",
            name: "主模型",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "agent-model",
            translationModel: "",
            visionModel: "",
            contextWindow: 1_000_000,
            maxTurns: 2000,
            apiKey: "secret",
          },
        ],
        activeProfileId: "primary",
      },
    });
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    await user.click(await screen.findByRole("button", { name: "模型与 API 引擎" }));

    const tokensInput = await screen.findByRole("spinbutton", { name: "自动压缩阈值（Tokens）" });
    const ratioInput = screen.getByRole("spinbutton", { name: "自动压缩比例" });
    expect(tokensInput).toHaveValue(500000);
    expect(ratioInput).toHaveValue(0.8);

    const preview = document.querySelector<HTMLElement>(".wa-compact-threshold-preview");
    expect(preview).not.toBeNull();
    expect(preview?.textContent).toContain("500,000");

    await user.clear(tokensInput);
    await user.type(tokensInput, "300000");
    await user.clear(ratioInput);
    await user.type(ratioInput, "0.75");
    fireEvent.blur(ratioInput);

    await waitFor(() => {
      expect(source.saveProvider).toHaveBeenCalled();
      const lastProfile = vi.mocked(source.saveProvider).mock.calls.at(-1)?.[0];
      expect(lastProfile).toMatchObject({
        compactThresholdTokens: 300000,
        compactThresholdRatio: 0.75,
      });
    });

    expect(preview?.textContent).toContain("300,000");

    await user.clear(tokensInput);
    await user.type(tokensInput, "0");
    fireEvent.blur(tokensInput);
    await waitFor(() => {
      const lastProfile = vi.mocked(source.saveProvider).mock.calls.at(-1)?.[0];
      expect(lastProfile).toMatchObject({
        compactThresholdTokens: 0,
        compactThresholdRatio: 0.75,
      });
    });
    expect(preview?.textContent).toContain("750,000");
  });

  it("renders excluded sites in desktop options layout and finds it via settings search", async () => {
    const source = sourceFor(snapshot());
    const user = userEvent.setup();
    render(<SettingsView initialCategory="model" settingsSource={source} />);

    const searchInput = await screen.findByRole("searchbox", { name: "搜索设置" });
    await user.type(searchInput, "排除站点");

    const results = screen.getByRole("region", { name: "搜索设置" });
    const matchButton = within(results).getByRole("button", {
      name: /敏感网站排除名单（不注入页面脚本）/u,
    });
    await user.click(matchButton);

    const excludedInput = await screen.findByLabelText("敏感网站排除名单（不注入页面脚本）");
    expect(excludedInput).toBeVisible();
    await user.type(excludedInput, "exam.example.com");
    await user.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() => {
      expect(source.saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          excludedSitePatterns: expect.arrayContaining(["exam.example.com"]),
        }),
      );
    });
  });

  it("hides the native WebKit search cancel button so the options search box has a single clear button", () => {
    const optionsPageCss = readFileSync(
      resolve(process.cwd(), "src/features/settings/options-page.css"),
      "utf8",
    );
    expect(optionsPageCss).toMatch(
      /\.wa-opt-search-input::-webkit-search-cancel-button[\s\S]*?display:\s*none;/u,
    );
  });

  it("deep-links memory and search targets directly to expanded, visible, and focused controls", async () => {
    const memoryTarget = resolveOptionsFocus("memory");
    expect(memoryTarget).toMatchObject({
      initialCategory: "extensions",
      initialExtensionSection: "memory",
      initialElementId: "wa-cognitive-memory-toggle",
      initialShowAdvanced: true,
    });
    const { unmount } = render(
      <SettingsView {...memoryTarget} settingsSource={sourceFor(snapshot())} />,
    );
    const memoryToggle = await waitFor(() => {
      const node = document.getElementById("wa-cognitive-memory-toggle");
      if (!node) throw new Error("Expected #wa-cognitive-memory-toggle");
      return node;
    });
    expect(memoryToggle).toBeVisible();
    expect(document.activeElement).toBe(memoryToggle);
    unmount();

    const searchTarget = resolveOptionsFocus("search");
    expect(searchTarget).toMatchObject({
      initialCategory: "model",
      initialSection: "provider",
      initialElementId: "wa-provider-search-settings",
      initialShowAdvanced: true,
    });
    render(<SettingsView {...searchTarget} settingsSource={sourceFor(snapshot())} />);
    const searchFieldset = await waitFor(() => {
      const node = document.getElementById("wa-provider-search-settings");
      if (!node) throw new Error("Expected #wa-provider-search-settings");
      return node;
    });
    expect(searchFieldset).toBeVisible();
    const apiKeyInput = searchFieldset.querySelector("input");
    expect(apiKeyInput).not.toBeNull();
    expect(apiKeyInput).toBeVisible();
  });

  it("keeps the outer Server summary pill synchronized with ServerView across URL-only, live probe, and remote control", async () => {
    const base = snapshot();
    const initial = snapshot({
      services: {
        ...base.services,
        server: {
          ...base.services.server,
          url: "http://127.0.0.1:8787",
          authMode: "token",
          token: "",
          username: "stale-user",
          password: "stale-password",
        },
      },
      permissions: {
        ...base.permissions,
        remoteControl: {
          ...base.permissions.remoteControl,
          enabled: true,
          acknowledgedAt: 1_700_000_000_000,
        },
      },
    });
    const user = userEvent.setup();
    render(
      <OptionsApp settingsSource={sourceFor(initial)} serverSource={serverSourceFor(initial)} />,
    );
    await user.click(screen.getByRole("button", { name: "服务与集成" }));

    const summaryPill = document.querySelector(
      '[data-service-disclosure="server"] > summary .wa-status-pill',
    );
    const innerStatus = document.querySelector("[data-server-view] .wa-service-status");
    expect(summaryPill).not.toBeNull();
    expect(innerStatus).not.toBeNull();
    // Token mode with stale basic creds must NOT claim authenticated; both pill and inner status match.
    expect(summaryPill).toHaveTextContent("未鉴权 · 未检测 · 远控已开");
    expect(innerStatus).toHaveTextContent("未鉴权 · 未检测 · 远控已开");

    // Live probe updates BOTH inner status and outer summary pill identically.
    await user.click(await screen.findByRole("button", { name: "检测连接" }));
    await waitFor(() => expect(summaryPill).toHaveTextContent("已连接 · 0.5.0 · 远控已开"));
    expect(innerStatus).toHaveTextContent("已连接 · 0.5.0 · 远控已开");
  });
});
