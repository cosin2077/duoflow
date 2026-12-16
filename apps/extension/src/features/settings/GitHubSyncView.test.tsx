import "@testing-library/jest-dom/vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChromeI18nProvider } from "../../platform/i18n/I18nContext";
import { ConfirmDialogProvider } from "../../platform/ui/Dialog";
import type { GitHubSyncSource } from "../github-sync/source";
import { GitHubSyncView } from "./GitHubSyncView";

function renderWithProviders(source: GitHubSyncSource, onRestore?: () => void) {
  return render(
    <ChromeI18nProvider initialPreference="zh-CN">
      <ConfirmDialogProvider>
        <GitHubSyncView source={source} {...(onRestore ? { onRestore } : {})} />
      </ConfirmDialogProvider>
    </ChromeI18nProvider>,
  );
}

describe("GitHubSyncView", () => {
  it("starts GitHub Device Flow on 1-click connect and displays the one-time user code", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      const source: GitHubSyncSource = {
        status: vi.fn(async () => ({ auth: { state: "disconnected" as const } })),
        startDeviceFlow: vi.fn(async () => ({
          userCode: "WXYZ-5678",
          verificationUri: "https://github.com/login/device",
          expiresAt: Date.now() + 900_000,
          intervalSec: 5,
        })),
        pollDeviceFlow: vi.fn(async () => ({ status: "pending" as const, intervalSec: 5 })),
        cancelDeviceFlow: vi.fn(async () => ({ cancelled: true as const })),
        connectWithToken: vi.fn(),
        disconnect: vi.fn(),
        clearSavedPassphrase: vi.fn(),
        push: vi.fn(),
        pull: vi.fn(),
        deleteBackup: vi.fn(),
      };

      const user = userEvent.setup();
      renderWithProviders(source);

      await user.click(await screen.findByRole("button", { name: "一键连接 GitHub" }));
      expect(await screen.findByText("WXYZ-5678")).toBeVisible();
      expect(openSpy).toHaveBeenCalledWith(
        "https://github.com/login/device",
        "_blank",
        "noopener,noreferrer",
      );
      expect(screen.getByRole("link", { name: "打开授权页" })).toHaveAttribute(
        "href",
        "https://github.com/login/device",
      );
    } finally {
      openSpy.mockRestore();
    }
  });

  it("uploads and pulls encrypted backups when connected with a saved passphrase", async () => {
    const onRestore = vi.fn();
    const source: GitHubSyncSource = {
      status: vi.fn(async () => ({
        auth: {
          state: "connected" as const,
          login: "octocat",
          authMethod: "device_flow" as const,
          gistId: "gist_1",
          hasSavedPassphrase: true,
        },
        sync: {
          found: true as const,
          id: "1765871400000-abcdef12",
          updatedAt: Date.now() - 60_000,
          sizeBytes: 4096,
          summary: {
            providerCount: 2,
            memoryCount: 5,
            skillGuideCount: 3,
            hookCount: 1,
            automationCount: 0,
          },
          history: [
            {
              id: "1765871400000-abcdef12",
              updatedAt: Date.now() - 60_000,
              sizeBytes: 4096,
              summary: {
                providerCount: 2,
                memoryCount: 5,
                skillGuideCount: 3,
                hookCount: 1,
                automationCount: 0,
              },
            },
            {
              id: "1765860000000-98765432",
              updatedAt: Date.now() - 3_600_000,
              sizeBytes: 3900,
              summary: {
                providerCount: 1,
                memoryCount: 4,
                skillGuideCount: 2,
                hookCount: 1,
                automationCount: 0,
              },
            },
          ],
          localSummary: {
            providerCount: 2,
            memoryCount: 5,
            skillGuideCount: 3,
            hookCount: 1,
            automationCount: 0,
          },
        },
      })),
      startDeviceFlow: vi.fn(),
      pollDeviceFlow: vi.fn(),
      cancelDeviceFlow: vi.fn(),
      connectWithToken: vi.fn(),
      disconnect: vi.fn(async () => ({ disconnected: true as const })),
      clearSavedPassphrase: vi.fn(),
      push: vi.fn(async () => ({
        ok: true as const,
        gistId: "gist_1",
        updatedAt: Date.now(),
        sizeBytes: 4200,
        summary: {
          providerCount: 2,
          memoryCount: 5,
          skillGuideCount: 3,
          hookCount: 1,
          automationCount: 0,
        },
        historyCount: 2,
      })),
      pull: vi.fn(async () => ({
        found: true as const,
        id: "abcdef1234567890",
        updatedAt: Date.now(),
        sizeBytes: 4096,
        summary: {
          providerCount: 2,
          memoryCount: 5,
          skillGuideCount: 3,
          hookCount: 1,
          automationCount: 0,
        },
        history: [],
        settings: {} as never,
      })),
      deleteBackup: vi.fn(async () => ({ ok: true as const, deleted: true })),
    };

    const user = userEvent.setup();
    renderWithProviders(source, onRestore);

    expect(await screen.findByText("已连接 @octocat")).toBeVisible();
    expect(screen.getByText(/已记住本机同步口令/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "一键上传" }));
    await waitFor(() => expect(source.push).toHaveBeenCalledOnce());
    expect(await screen.findByText(/已加密上传至私有 Gist/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "更换口令" }));
    expect(screen.getByLabelText("GitHub 同步口令")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "取消修改" }));
    expect(screen.getByText(/已记住本机同步口令/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: /历史版本/ }));
    expect(screen.getByText("GitHub 云端快照管理")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "还原此版" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "合并此版" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "清理旧备份" })).toBeVisible();
    expect(screen.getByRole("button", { name: "删除快照 #98765432" })).toBeVisible();
  });
});
