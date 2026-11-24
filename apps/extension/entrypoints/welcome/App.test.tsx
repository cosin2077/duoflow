import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chromeSettingsSource } from "../../src/features/settings/source";
import { WelcomeApp } from "./App";

vi.mock("../../src/features/settings/source", () => ({
  chromeSettingsSource: {
    load: vi.fn(async () => ({})),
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
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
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
      "教我做一遍",
      "一句话改造当前页面",
      "跨标签页生成对比看板",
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
    expect(taskButtons).toHaveLength(5);
    await user.click(taskButtons[0] as HTMLElement);

    // 「已复制」状态只在 navigator.clipboard.writeText 成功解析后出现。
    await waitFor(() => expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 8 }));
    expect(await screen.findByRole("button", { name: "已复制并打开侧栏" })).toBeInTheDocument();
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
    expect(taskButtons).toHaveLength(5);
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
    expect(screen.queryByRole("button", { name: "已复制并打开侧栏" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "填入试一试" })).toHaveLength(5);
  });
});
