import "@testing-library/jest-dom/vitest";
import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  PermissionSettingsSchema,
  ProviderProfileSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../platform/i18n/I18nContext";
import { ConfirmDialogProvider } from "../../platform/ui/Dialog";
import { PermissionsView } from "../settings/PermissionsView";
import { SidePanelQuickSettings } from "../settings/SidePanelQuickSettings";

describe("PermissionsView & SidePanelQuickSettings — Manual-only Live configuration", () => {
  afterEach(() => cleanup());
  it("keeps Gemini Live config always accessible without conflicting hybrid/sidecar/fast-lane switches", () => {
    const onCapabilitiesChange = vi.fn();
    const geminiProfile = ProviderProfileSchema.parse({
      id: "prof_gem_1",
      name: "Work Gemini",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "AIzaSyReusedKey",
    });

    const baseCaps = CapabilitySettingsSchema.parse({
      visionStream: {
        mode: "off",
        provider: "opendive",
        instantActionEnabled: false,
      },
    });

    const { rerender, unmount } = render(
      <I18nProvider preference="zh-CN">
        <ConfirmDialogProvider>
          <PermissionsView
            capabilities={baseCaps}
            permissions={PermissionSettingsSchema.parse({})}
            agent={AgentBehaviorSettingsSchema.parse({})}
            providerProfiles={[geminiProfile]}
            onCapabilitiesChange={onCapabilitiesChange}
            onPermissionChange={vi.fn()}
            onAgentChange={vi.fn()}
          />
        </ConfirmDialogProvider>
      </I18nProvider>,
    );

    // No conflicting hybrid/live mode dropdown or zero-LLM fast-lane switch
    expect(screen.queryByLabelText("视觉流感知插件")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "零模型快车道" })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("混合视觉流");
    expect(document.body.textContent).not.toContain("旧版 Bidi");

    // Manual Live Gemini config is visible and clear
    expect(screen.getByText("实时视频流模型配置（手动 Live）")).toBeInTheDocument();
    expect(
      screen.getByText(/仅支持 Google Gemini API Key.*绝不自动进入 Live.*不会自动开启麦克风/),
    ).toBeInTheDocument();
    expect(screen.getByText("未配置")).toBeInTheDocument();

    // Entering standalone Gemini API key validates Ready and persists with mode: "off" (manual-only)
    const apiKeyInput = screen.getByLabelText("Google Gemini API Key");
    fireEvent.change(apiKeyInput, { target: { value: "AIzaSyStandaloneTestKey" } });
    expect(screen.getByText("已就绪")).toBeInTheDocument();
    fireEvent.blur(apiKeyInput);

    expect(onCapabilitiesChange).toHaveBeenCalledWith(
      expect.objectContaining({
        visionStream: expect.objectContaining({
          mode: "off",
          instantActionEnabled: false,
          duplexModel: expect.objectContaining({
            source: "standalone",
            apiKey: "AIzaSyStandaloneTestKey",
            model: "gemini-live-1",
          }),
        }),
      }),
    );

    // Legacy saved gemini-live-duplex-1 still surfaces validation warning without losing data
    rerender(
      <I18nProvider preference="zh-CN">
        <ConfirmDialogProvider>
          <PermissionsView
            capabilities={CapabilitySettingsSchema.parse({
              visionStream: {
                mode: "hybrid",
                provider: "opendive",
                duplexModel: {
                  source: "standalone",
                  apiKey: "AIzaSyStandaloneTestKey",
                  baseUrl: "",
                  model: "gemini-live-duplex-1",
                },
              },
            })}
            permissions={PermissionSettingsSchema.parse({})}
            agent={AgentBehaviorSettingsSchema.parse({})}
            providerProfiles={[geminiProfile]}
            onCapabilitiesChange={onCapabilitiesChange}
            onPermissionChange={vi.fn()}
            onAgentChange={vi.fn()}
          />
        </ConfirmDialogProvider>
      </I18nProvider>,
    );
    // Selecting gemini-live-duplex-1 with a valid key is Ready and surfaces full-duplex voice guidance
    expect(screen.getByText("已就绪")).toBeInTheDocument();
    expect(screen.getByText(/已选择全双工模式/)).toBeInTheDocument();

    // English locale with Gemini profile reuse
    unmount();
    render(
      <I18nProvider preference="en">
        <ConfirmDialogProvider>
          <PermissionsView
            capabilities={CapabilitySettingsSchema.parse({
              visionStream: {
                mode: "off",
                provider: "opendive",
                duplexModel: {
                  source: "profile",
                  profileId: "prof_gem_1",
                  apiKey: "",
                  baseUrl: "",
                  model: "gemini-live-1",
                },
              },
            })}
            permissions={PermissionSettingsSchema.parse({})}
            agent={AgentBehaviorSettingsSchema.parse({})}
            providerProfiles={[geminiProfile]}
            onCapabilitiesChange={onCapabilitiesChange}
            onPermissionChange={vi.fn()}
            onAgentChange={vi.fn()}
          />
        </ConfirmDialogProvider>
      </I18nProvider>,
    );
    expect(screen.getByText("Live Video Stream Model (Manual Live)")).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
  });

  it("shows non-conflicting Live config status row in SidePanelQuickSettings instead of a mode switch", () => {
    const openAgentSettings = vi.fn();
    const mainProfile = ProviderProfileSchema.parse({
      id: "prof_main",
      name: "Primary",
      kind: "openai-responses",
      baseUrl: "https://api.example.test/v1",
      model: "dsv4",
      apiKey: "sk-main",
    });
    const snapshot = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [mainProfile],
        activeProfileId: mainProfile.id,
      },
      capabilities: {
        visionStream: {
          mode: "hybrid", // legacy saved mode
          provider: "opendive",
          duplexModel: {
            source: "standalone",
            apiKey: "AIzaSyPreservedKey",
            baseUrl: "",
            model: "gemini-live-1",
          },
        },
      },
    });

    const onSaveCapabilityFlag = vi.fn();
    render(
      <I18nProvider preference="zh-CN">
        <ConfirmDialogProvider>
          <SidePanelQuickSettings
            activeCategory="model"
            settings={snapshot}
            settingsLoaded
            profile={mainProfile}
            siteKey={undefined}
            siteOverride={undefined}
            onTestProvider={vi.fn(async () => ({ latencyMs: 120 }))}
            onSwitchProfile={vi.fn()}
            onSaveChatPreference={vi.fn()}
            onSaveCapabilityFlag={onSaveCapabilityFlag}
            openSettingsAt={(focus) => (focus === "live" ? openAgentSettings : vi.fn())}
          />
        </ConfirmDialogProvider>
      </I18nProvider>,
    );

    // Explicit enable/disable switch controls manual Live availability without touching normal Browser Use
    const liveSwitch = screen.getByRole("switch", { name: /实时视频流模型/ });
    expect(liveSwitch).toBeChecked();
    expect(
      screen.getByText(/已就绪 · gemini-live-1（仅在输入框手动点击 Live 开启）/),
    ).toBeInTheDocument();
    fireEvent.click(liveSwitch);
    expect(onSaveCapabilityFlag).toHaveBeenCalledWith(
      expect.objectContaining({
        visionStream: expect.objectContaining({
          mode: "off",
          instantActionEnabled: false,
          duplexModel: expect.objectContaining({
            enabled: false,
            apiKey: "AIzaSyPreservedKey",
          }),
        }),
      }),
    );

    const configRow = screen.getByText("配置 Live 视频流模型与密钥");
    expect(configRow).toBeInTheDocument();
    fireEvent.click(configRow);
    expect(openAgentSettings).toHaveBeenCalledOnce();
  });

  it("allows disabling the unconfigured Live button from SidePanelQuickSettings", () => {
    const mainProfile = ProviderProfileSchema.parse({
      id: "prof_main",
      name: "Primary",
      kind: "openai-responses",
      baseUrl: "https://api.example.test/v1",
      model: "dsv4",
      apiKey: "sk-main",
    });
    const snapshot = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [mainProfile],
        activeProfileId: mainProfile.id,
      },
      capabilities: {
        visionStream: {
          mode: "off",
          provider: "opendive",
        },
      },
    });
    const onSaveCapabilityFlag = vi.fn();
    render(
      <I18nProvider preference="zh-CN">
        <ConfirmDialogProvider>
          <SidePanelQuickSettings
            activeCategory="model"
            settings={snapshot}
            settingsLoaded
            profile={mainProfile}
            siteKey={undefined}
            siteOverride={undefined}
            onTestProvider={vi.fn(async () => ({ latencyMs: 120 }))}
            onSwitchProfile={vi.fn()}
            onSaveChatPreference={vi.fn()}
            onSaveCapabilityFlag={onSaveCapabilityFlag}
            openSettingsAt={() => vi.fn()}
          />
        </ConfirmDialogProvider>
      </I18nProvider>,
    );

    const liveSwitch = screen.getByRole("switch", { name: /实时视频流模型/ });
    expect(liveSwitch).toBeEnabled();
    expect(liveSwitch).toBeChecked();
    expect(screen.getByText(/未配置 · 点击下方配置 Gemini API Key/)).toBeInTheDocument();
    fireEvent.click(liveSwitch);
    expect(onSaveCapabilityFlag).toHaveBeenCalledWith(
      expect.objectContaining({
        visionStream: expect.objectContaining({
          duplexModel: expect.objectContaining({
            enabled: false,
          }),
        }),
      }),
    );
  });
});
