import "@testing-library/jest-dom/vitest";

import { SettingsSnapshotSchema } from "@duoflow/contracts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chromeSettingsSource } from "../../src/features/settings/source";
import { chromeExtensionSource } from "../../src/features/shell/source";
import { WelcomeApp } from "./App";

vi.mock("../../src/features/settings/source", () => ({
  chromeSettingsSource: {
    load: vi.fn(async () => ({})),
    loadPermissionAvailability: vi.fn(async () => ({
      remoteControl: { available: true },
      browserControl: { available: true },
      pageSource: { available: true },
      enhancedControl: { available: false },
      pageExtensions: { available: false },
      companion: { available: true },
    })),
    savePermissions: vi.fn(async (permissions) =>
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        permissions,
      }),
    ),
    saveProvider: vi.fn(async () => ({})),
    testProvider: vi.fn(async () => ({ latencyMs: 21 })),
  },
}));

const source = vi.mocked(chromeSettingsSource);

const snapshotWithProvider = SettingsSnapshotSchema.parse({
  providers: {
    profiles: [
      {
        id: "primary",
        name: "主模型",
        kind: "openai-compatible",
        baseUrl: "https://provider.example/v1",
        model: "test-model",
        apiKey: "provider-secret",
      },
    ],
    activeProfileId: "primary",
  },
});

function installChrome(tabs?: Record<string, unknown>, sidePanelOpen?: () => Promise<void>) {
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      id: "duoflow-test-ext-id",
      getURL: (path: string) => `chrome-extension://test/${path}`,
    },
    storage: {
      session: {
        set: vi.fn(async () => undefined),
        get: vi.fn(async () => ({})),
        remove: vi.fn(async () => undefined),
      },
    },
    sidePanel: { open: sidePanelOpen ?? vi.fn(async () => undefined) },
    tabs,
  };
}

function stubClipboard() {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
}

beforeEach(() => {
  installChrome();
  stubClipboard();
  source.load.mockResolvedValue(snapshotWithProvider);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe("WelcomeApp [WP7 WA-043]", () => {
  it("renders the positioning line, example tasks and the debug bar note", async () => {
    render(<WelcomeApp />);

    expect(screen.getByText(/在网页旁边对话的浏览器助手/u)).toBeInTheDocument();
    expect(await screen.findByText(/模型已配置/u)).toBeInTheDocument();
    for (const task of [
      "一句话改造当前页面",
      "跨标签页对比看板",
      "自动翻页导出 CSV",
      "深度可溯源调研",
    ]) {
      expect(screen.getByRole("heading", { name: task })).toBeInTheDocument();
    }
    expect(screen.getByText(/黄色提示条/u)).toBeInTheDocument();
  });

  it("copies the example prompt and opens the side panel on a normal tab", async () => {
    const sidePanelOpen = vi.fn(async () => undefined);
    installChrome(
      {
        query: vi.fn(async () => [{ id: 8, url: "https://example.test/" }]),
        update: vi.fn(async () => ({})),
      },
      sidePanelOpen,
    );
    const user = userEvent.setup();
    render(<WelcomeApp />);

    const taskButtons = await screen.findAllByRole("button", { name: "填入试一试" });
    expect(taskButtons).toHaveLength(4);
    await user.click(taskButtons[0] as HTMLElement);

    // 「已复制」状态只在 navigator.clipboard.writeText 成功解析后出现。
    await waitFor(() => expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 8 }));
    expect(await screen.findByRole("button", { name: "已填入并打开侧栏" })).toBeInTheDocument();
  });

  it("opens an example page when no normal tab is available", async () => {
    const tabsCreate = vi.fn(async () => ({ id: 9 }));
    const sidePanelOpen = vi.fn(async () => undefined);
    installChrome(
      {
        query: vi.fn(async () => [{ id: 7, url: "chrome://newtab/" }]),
        create: tabsCreate,
        update: vi.fn(async () => ({})),
      },
      sidePanelOpen,
    );
    const user = userEvent.setup();
    render(<WelcomeApp />);

    const taskButtons = await screen.findAllByRole("button", { name: "填入试一试" });
    expect(taskButtons).toHaveLength(4);
    await user.click(taskButtons[0] as HTMLElement);

    await waitFor(() =>
      expect(tabsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://example.com", active: true }),
      ),
    );
    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 9 });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("tells the user when the side panel cannot be opened", async () => {
    installChrome(
      {
        query: vi.fn(async () => [{ id: 8, url: "https://example.test/" }]),
        update: vi.fn(async () => ({})),
      },
      vi.fn(async () => {
        throw new Error("side panel unavailable");
      }),
    );
    const user = userEvent.setup();
    render(<WelcomeApp />);

    const taskButtons = await screen.findAllByRole("button", { name: "填入试一试" });
    await user.click(taskButtons[0] as HTMLElement);

    expect(await screen.findByRole("alert")).toHaveTextContent("没能打开侧栏");
    expect(screen.getByRole("button", { name: "已填入并打开侧栏" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "填入试一试" })).toHaveLength(3);
  });

  it("guides the user to Chrome Allow User Scripts details and enables recommended permissions in one click", async () => {
    const tabsCreate = vi.fn(async () => ({ id: 42 }));
    installChrome({ create: tabsCreate });
    const user = userEvent.setup();
    render(<WelcomeApp />);

    // Expand optional advanced capabilities accordion first
    await user.click(screen.getByText("进阶能力（可选，可随时在设置中开启）"));

    // Open extension details directly to enable Allow User Scripts
    const openDetailsBtn = await screen.findByRole("button", { name: "前往扩展详情" });
    await user.click(openDetailsBtn);
    await waitFor(() =>
      expect(tabsCreate).toHaveBeenCalledWith({
        url: "chrome://extensions/?id=duoflow-test-ext-id",
        active: true,
      }),
    );

    // One-click enable recommended permissions saves browserControl & pageSource
    const enableBtn = await screen.findByRole("button", { name: "一键开启推荐权限" });
    await user.click(enableBtn);
    await waitFor(() =>
      expect(source.savePermissions).toHaveBeenCalledWith(
        expect.objectContaining({
          browserControl: expect.objectContaining({ enabled: true }),
          pageSource: expect.objectContaining({ enabled: true }),
        }),
      ),
    );

    expect(
      screen.getByRole("heading", { name: "长期认知记忆与自动整理（默认开启）" }),
    ).toBeInTheDocument();
  });

  it("deep-links 管理记忆 and 配置搜索 directly to the memory and search Options targets", async () => {
    const openSettingsSpy = vi
      .spyOn(chromeExtensionSource, "openSettings")
      .mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<WelcomeApp />);

    await user.click(screen.getByText("进阶能力（可选，可随时在设置中开启）"));
    await user.click(await screen.findByRole("button", { name: "去配置搜索" }));
    await user.click(await screen.findByRole("button", { name: "管理记忆" }));

    expect(openSettingsSpy).toHaveBeenNthCalledWith(1, { focus: "search" });
    expect(openSettingsSpy).toHaveBeenNthCalledWith(2, { focus: "memory" });
    openSettingsSpy.mockRestore();
  });
});
