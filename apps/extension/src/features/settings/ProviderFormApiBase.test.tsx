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

afterEach(cleanup);

const profile: ProviderProfile = ProviderProfileSchema.parse({
  id: "primary",
  name: "主模型",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "test-model",
  apiKey: "provider-secret",
});

function renderForm(onSave: (profile: ProviderProfile) => unknown) {
  render(
    <ProviderForm
      profile={profile}
      agent={AgentBehaviorSettingsSchema.parse({})}
      onSave={onSave}
      onTest={vi.fn(async () => ({ latencyMs: 12 }))}
      onAgentChange={vi.fn()}
      search={{ provider: "tavily", apiKey: "", endpoint: "" }}
      onSearchSave={vi.fn()}
      onConversationCount={vi.fn(async () => 0)}
    />,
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
});
