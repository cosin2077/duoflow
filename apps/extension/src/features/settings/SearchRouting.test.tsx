// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchSettings } from "../search/config";
import { SearchRouting } from "./SearchRouting";

vi.mock("../search/router", async () => {
  const actual = await vi.importActual<typeof import("../search/router")>("../search/router");
  return {
    ...actual,
    readHealth: vi.fn(async () => undefined),
    probeSearch: vi.fn(async () => ({ latencyMs: 120, lastSuccess: Date.now() })),
  };
});

afterEach(() => {
  cleanup();
});

function baseSearch(overrides: Partial<SearchSettings> = {}): SearchSettings {
  return {
    provider: "deepseek",
    endpoint: "https://api.deepseek.com/v1/tools/search",
    apiKey: "ds-key",
    apiKeys: {
      deepseek: "ds-key",
      anysearch: "as-key",
    },
    endpoints: {
      deepseek: "https://api.deepseek.com/v1/tools/search",
    },
    fallbackEnabled: true,
    fallbackProviders: ["anysearch"],
    ...overrides,
  };
}

describe("SearchRouting", () => {
  it("allows setting any non-primary search provider as primary while preserving credentials", async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    render(<SearchRouting search={baseSearch()} save={save} zh />);

    // Primary provider does not show a "set primary" button, while every other provider does
    expect(screen.queryByRole("button", { name: "设为主服务 DeepSeek" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设为主服务 AnySearch" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "设为主服务 Tavily" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "设为主服务 Brave" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "设为主服务 SearXNG" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "设为主服务 AnySearch" }));

    expect(save).toHaveBeenCalledTimes(1);
    const saved = save.mock.calls[0]?.[0] as SearchSettings;
    expect(saved.provider).toBe("anysearch");
    expect(saved.apiKey).toBe("as-key");
    expect(saved.apiKeys?.deepseek).toBe("ds-key");
    expect(saved.fallbackProviders).toEqual([]);
  });

  it("can promote an unconfigured provider to primary so the user can configure it directly", async () => {
    const user = userEvent.setup();
    const onSelectPrimary = vi.fn();
    render(
      <SearchRouting search={baseSearch()} save={vi.fn()} onSelectPrimary={onSelectPrimary} zh />,
    );

    await user.click(screen.getByRole("button", { name: "设为主服务 Tavily" }));
    expect(onSelectPrimary).toHaveBeenCalledWith("tavily");
  });
});
