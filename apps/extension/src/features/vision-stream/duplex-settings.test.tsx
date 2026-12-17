import "@testing-library/jest-dom/vitest";
import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  PermissionSettingsSchema,
  ProviderProfileSchema,
} from "@duoflow/contracts";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../platform/i18n/I18nContext";
import { ConfirmDialogProvider } from "../../platform/ui/Dialog";
import { PermissionsView } from "../settings/PermissionsView";

describe("PermissionsView — 双工视频流模型配置 (Duplex Video Stream Model)", () => {
  it("renders friendly Gemini-only guidance, validates live config, and supports standalone key or Gemini profile reuse", () => {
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
        mode: "hybrid",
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

    // Exact Chinese naming requirement & friendly Gemini-only disclaimer, no legacy Bidi
    expect(screen.getByText("双工视频流模型配置")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("视觉眼模型");
    expect(document.body.textContent).not.toContain("旧版 Bidi");
    expect(
      screen.getByText(/仅支持 Google Gemini API Key.*不会影响你的主对话模型/),
    ).toBeInTheDocument();
    expect(screen.getByText("未配置")).toBeInTheDocument();

    // Entering standalone Gemini API key transitions live status to Ready and persists on blur
    const apiKeyInput = screen.getByLabelText("Google Gemini API Key");
    fireEvent.change(apiKeyInput, { target: { value: "AIzaSyStandaloneTestKey" } });
    expect(screen.getByText("已就绪")).toBeInTheDocument();
    fireEvent.blur(apiKeyInput);

    expect(onCapabilitiesChange).toHaveBeenCalledWith(
      expect.objectContaining({
        visionStream: expect.objectContaining({
          mode: "hybrid",
          duplexModel: expect.objectContaining({
            source: "standalone",
            apiKey: "AIzaSyStandaloneTestKey",
            model: "gemini-live-1",
          }),
        }),
      }),
    );

    // Re-render with gemini-live-duplex-1 selected -> OpenDive validator flags duplex_text_unsupported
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
    expect(screen.getByText("需调整")).toBeInTheDocument();
    expect(
      screen.getByText(/gemini-live-duplex-1 为纯语音\+视频全双工模型.*gemini-live-1/),
    ).toBeInTheDocument();

    // Mount in English with profile reuse -> displays "Duplex Video Stream Model" and Ready
    unmount();
    render(
      <I18nProvider preference="en">
        <ConfirmDialogProvider>
          <PermissionsView
            capabilities={CapabilitySettingsSchema.parse({
              visionStream: {
                mode: "hybrid",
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
    expect(screen.getByText("Duplex Video Stream Model")).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
  });
});
