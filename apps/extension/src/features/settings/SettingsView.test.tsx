import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type SettingsSnapshot, SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OptionsApp } from "../../app/OptionsApp";
import type { SettingsSource } from "./source";

afterEach(cleanup);

function snapshot(input: Partial<SettingsSnapshot> = {}): SettingsSnapshot {
  const base = SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    enhancedControl: { enabled: false },
  });
  return SettingsSnapshotSchema.parse({ ...base, ...input });
}

function sourceFor(initial: SettingsSnapshot): SettingsSource {
  return {
    load: vi.fn(async () => initial),
    loadContext: vi.fn(async () => ({ siteKey: "docs.example.com" })),
    testProvider: vi.fn(async () => ({ latencyMs: 42 })),
    saveProvider: vi.fn(async (profile) =>
      snapshot({
        ...initial,
        providers: { profiles: [profile], activeProfileId: profile.id },
      }),
    ),
    saveEnhanced: vi.fn(async (enhancedControl) => snapshot({ ...initial, enhancedControl })),
    saveCapabilities: vi.fn(async (capabilities) => snapshot({ ...initial, capabilities })),
    saveShortcuts: vi.fn(async (shortcuts) => snapshot({ ...initial, shortcuts })),
    saveExtensions: vi.fn(async (extensions) => snapshot({ ...initial, extensions })),
    saveServices: vi.fn(async (services) => snapshot({ ...initial, services })),
  };
}

describe("SettingsView", () => {
  it("renders the approved settings sections in one stable document order", async () => {
    const initial = snapshot();
    render(<OptionsApp settingsSource={sourceFor(initial)} />);

    expect(await screen.findByText("未配置模型")).toBeInTheDocument();
    const sections = screen
      .getAllByRole("region")
      .map((element) => element.getAttribute("data-settings-section"));
    expect(sections).toEqual([
      "status",
      "provider",
      "capabilities",
      "shortcuts",
      "extensions",
      "services",
    ]);
    expect(screen.getByRole("heading", { name: "Web Assist" })).toBeInTheDocument();
    expect(screen.queryByDisplayValue("https://api.example.com/v1")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("agent-model")).not.toBeInTheDocument();
  });

  it("shows every provider field and saves a complete profile", async () => {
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
    expect(screen.getByLabelText("最大轮次")).toBeInTheDocument();

    await user.type(screen.getByLabelText("API Base"), "https://provider.example/v1");
    await user.type(screen.getByLabelText("API Key"), "secret-value");
    await user.type(screen.getByLabelText("主模型"), "agent-model");
    await user.click(screen.getByRole("button", { name: "保存模型配置" }));

    await waitFor(() =>
      expect(source.saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: "https://provider.example/v1",
          model: "agent-model",
          translationModel: "",
          visionModel: "",
          contextWindow: 1_000_000,
          maxTurns: 2_000,
        }),
      ),
    );
    expect(screen.getByRole("button", { name: "测试连接" })).toBeInTheDocument();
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
    expect(screen.getByRole("status")).toHaveTextContent("连接成功（耗时 42ms）");
  });

  it("loads the active web page domain for site-scoped settings", async () => {
    const source = sourceFor(snapshot());
    render(<OptionsApp settingsSource={source} />);

    expect(await screen.findByText("站点配置 · docs.example.com")).toBeInTheDocument();
    expect(source.loadContext).toHaveBeenCalledOnce();
  });

  it("persists capability and shortcut settings from their visible controls", async () => {
    const initial = snapshot();
    const source = sourceFor(initial);
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={source} />);

    const domTools = await screen.findByRole("switch", { name: "启用 DOM 编辑工具组" });
    await user.click(domTools);
    await waitFor(() =>
      expect(source.saveCapabilities).toHaveBeenCalledWith(
        expect.objectContaining({ domToolsEnabled: false }),
      ),
    );

    const panelShortcut = screen.getByLabelText("面板快捷键");
    await user.clear(panelShortcut);
    await user.type(panelShortcut, "alt+x");
    await user.tab();
    await waitFor(() =>
      expect(source.saveShortcuts).toHaveBeenCalledWith(
        expect.objectContaining({ panel: "alt+x" }),
      ),
    );
  });

  it("switches custom extension tabs without hiding the section", async () => {
    const user = userEvent.setup();
    render(<OptionsApp settingsSource={sourceFor(snapshot())} />);

    const extensions = await screen.findByRole("region", { name: "自定义扩展" });
    expect(within(extensions).getByRole("tab", { name: "Prompt" })).toBeInTheDocument();
    await user.click(within(extensions).getByRole("tab", { name: "工具" }));
    expect(within(extensions).getByLabelText("全局工具 JSON")).toBeInTheDocument();
    await user.click(within(extensions).getByRole("tab", { name: "记忆" }));
    expect(within(extensions).getByLabelText("全局长期记忆")).toBeInTheDocument();
  });
});
