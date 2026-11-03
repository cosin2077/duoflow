import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chromeSettingsSource } from "../../src/features/settings/source";
import { ModelSetupCard } from "./ModelSetupCard";

vi.mock("../../src/features/settings/source", () => ({
  chromeSettingsSource: {
    load: vi.fn(async () => ({})),
    saveProvider: vi.fn(async () => ({})),
    testProvider: vi.fn(async () => ({ latencyMs: 21 })),
  },
}));

const source = vi.mocked(chromeSettingsSource);

function installChrome(tabs?: Record<string, unknown>) {
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
    tabs,
  };
}

beforeEach(() => {
  installChrome();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe("ModelSetupCard [WP7 WA-043]", () => {
  it("shows a loading placeholder before settings are read", () => {
    render(<ModelSetupCard providerConfigured={undefined} onConfigured={vi.fn()} />);

    expect(screen.getByText("正在读取模型配置…")).toBeInTheDocument();
  });

  it("links to full settings when the provider is already configured", async () => {
    const tabsCreate = vi.fn(async () => ({ id: 3 }));
    installChrome({ create: tabsCreate });
    const user = userEvent.setup();
    render(<ModelSetupCard providerConfigured={true} onConfigured={vi.fn()} />);

    expect(screen.getByText(/模型已配置/u)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "完整设置" }));
    expect(tabsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ url: "chrome-extension://test/options.html" }),
    );
  });

  it("saves and tests an inline provider configuration", async () => {
    const onConfigured = vi.fn();
    const user = userEvent.setup();
    render(<ModelSetupCard providerConfigured={false} onConfigured={onConfigured} />);

    await user.type(
      screen.getByLabelText("API Base", { exact: false }),
      "https://api.example.com/v1",
    );
    await user.type(screen.getByLabelText("API Key"), "provider-secret");
    await user.type(screen.getByLabelText("主模型"), "test-model");
    await user.click(screen.getByRole("button", { name: "保存并测试" }));

    await waitFor(() => expect(source.saveProvider).toHaveBeenCalled());
    expect(source.testProvider).toHaveBeenCalled();
    const saved = source.saveProvider.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved).toMatchObject({
      id: "primary",
      name: "主模型",
      baseUrl: "https://api.example.com/v1",
      model: "test-model",
    });
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("已保存并连接成功（21ms）"),
    );
    expect(onConfigured).toHaveBeenCalled();
  });

  it("says the configuration was saved when only the connection test fails", async () => {
    source.testProvider.mockRejectedValueOnce(new Error("无法连接"));
    const onConfigured = vi.fn();
    const user = userEvent.setup();
    render(<ModelSetupCard providerConfigured={false} onConfigured={onConfigured} />);

    await user.type(
      screen.getByLabelText("API Base", { exact: false }),
      "https://api.example.com/v1",
    );
    await user.type(screen.getByLabelText("API Key"), "provider-secret");
    await user.type(screen.getByLabelText("主模型"), "test-model");
    await user.click(screen.getByRole("button", { name: "保存并测试" }));

    await waitFor(() => expect(source.saveProvider).toHaveBeenCalled());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "配置已保存，但连接测试失败：无法连接",
    );
    expect(onConfigured).not.toHaveBeenCalled();
  });

  it("surfaces save or connection failures as an alert", async () => {
    source.saveProvider.mockRejectedValueOnce(new Error("无法连接"));
    const user = userEvent.setup();
    render(<ModelSetupCard providerConfigured={false} onConfigured={vi.fn()} />);

    await user.type(
      screen.getByLabelText("API Base", { exact: false }),
      "https://api.example.com/v1",
    );
    await user.type(screen.getByLabelText("主模型"), "test-model");
    await user.click(screen.getByRole("button", { name: "保存并测试" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("保存或连接失败：无法连接");
  });
});
