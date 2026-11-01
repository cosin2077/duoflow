import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentBehaviorSettingsSchema,
  type ProviderProfile,
  ProviderProfileSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isPlausibleBaseUrl, ProviderForm } from "./ProviderForm";
import { SettingsDesignContext } from "./SettingsDesign";

afterEach(cleanup);

const profile: ProviderProfile = ProviderProfileSchema.parse({
  id: "primary",
  name: "主模型",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "test-model",
  apiKey: "provider-secret",
});

function renderForm(
  onSave: (profile: ProviderProfile) => unknown,
  onTest: (profile: ProviderProfile) => Promise<{ latencyMs: number }> = vi.fn(async () => ({
    latencyMs: 12,
  })),
  sidepanel = false,
) {
  render(
    <SettingsDesignContext.Provider value={sidepanel}>
      <ProviderForm
        profile={profile}
        agent={AgentBehaviorSettingsSchema.parse({})}
        onSave={onSave}
        onTest={onTest}
        onAgentChange={vi.fn()}
        search={{ provider: "tavily", apiKey: "", endpoint: "" }}
        onSearchSave={vi.fn()}
        onConversationCount={vi.fn(async () => 0)}
      />
    </SettingsDesignContext.Provider>,
  );
}

describe("ProviderForm API Base persistence [WA-022]", () => {
  it("treats real service hosts as plausible", () => {
    expect(isPlausibleBaseUrl("https://api.example.com/v1")).toBe(true);
    expect(isPlausibleBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isPlausibleBaseUrl("https://[::1]:8000")).toBe(true);
    expect(isPlausibleBaseUrl("https://r")).toBe(false);
    expect(isPlausibleBaseUrl("https://")).toBe(false);
    expect(isPlausibleBaseUrl("not a url")).toBe(false);
  });

  it("does not persist intermediate API Base input before it validates", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    renderForm(onSave);

    const input = screen.getByLabelText("API Base");
    await user.clear(input);
    await user.type(input, "https://r");
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(onSave).not.toHaveBeenCalled();
    expect(input).not.toHaveAttribute("aria-invalid", "true");

    await user.tab();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(onSave).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "https://api.example.com/v1");
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(onSave).toHaveBeenCalled();
    const saved = onSave.mock.calls.at(-1)?.[0] as ProviderProfile;
    expect(saved.baseUrl).toBe("https://api.example.com/v1");
    expect(input).not.toHaveAttribute("aria-invalid", "true");
  });

  it.each([false, true])(
    "summarizes provider errors and folds redacted gateway details on sidepanel=%s",
    async (sidepanel) => {
      const rawError =
        "连接测试失败，请检查 API 地址、密钥和模型（HTTP 503: no available provider · no_available_provider · 0 · 0 · 9999 · 10000 · provider-secret）";
      const onTest = vi.fn(async () => {
        throw new Error(rawError);
      });
      const user = userEvent.setup();
      renderForm(vi.fn(), onTest, sidepanel);

      await user.click(screen.getByRole("button", { name: "测试连接" }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("网关没有该模型的可用服务，请检查模型名称或网关配置");
      expect(alert).not.toHaveTextContent(/503|no_available_provider|9999|10000|provider-secret/u);

      const details = screen.getByText("诊断详情").closest("details");
      expect(details).not.toBeNull();
      expect(details).not.toHaveAttribute("open");
      await user.click(screen.getByText("诊断详情"));
      expect(details).toHaveAttribute("open");
      expect(details).toHaveTextContent("9999");
      expect(details).toHaveTextContent("[redacted]");
      expect(details).not.toHaveTextContent("provider-secret");
    },
  );

  it("keeps a successful connection result visible when saving that profile fails", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("storage unavailable"));
    const user = userEvent.setup();
    renderForm(
      onSave,
      vi.fn(async () => ({ latencyMs: 12 })),
      true,
    );

    await user.click(screen.getByRole("button", { name: "测试连接" }));

    expect(await screen.findByRole("status")).toHaveTextContent("连接成功，但配置保存失败，请重试");
  });
});
