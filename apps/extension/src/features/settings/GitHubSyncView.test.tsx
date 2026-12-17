import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChromeI18nProvider } from "../../platform/i18n/I18nContext";
import { ConfirmDialogProvider } from "../../platform/ui/Dialog";
import type { GitHubSyncSource } from "../github-sync/source";
import { SettingsToastContext, type ToastInput } from "../notifications/page-toasts";
import { GitHubSyncView } from "./GitHubSyncView";

afterEach(cleanup);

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

    const statusCallsBeforeModal = vi.mocked(source.status).mock.calls.length;
    await user.click(screen.getByRole("button", { name: /管理备份/ }));
    await waitFor(() =>
      expect(vi.mocked(source.status).mock.calls.length).toBeGreaterThan(statusCallsBeforeModal),
    );
    const dialog = await screen.findByRole("dialog", { name: "管理云端备份" });
    expect(dialog).toBeVisible();
    expect(screen.getByText("GitHub 云端配置备份")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "还原" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "合并" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "清理旧备份" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "删除此备份" })).toHaveLength(2);
  });

  it("warns before overwriting a larger cloud backup with an empty local device", async () => {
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
            providerCount: 3,
            memoryCount: 5,
            skillGuideCount: 3,
            hookCount: 1,
            automationCount: 0,
          },
          history: [],
          localSummary: {
            providerCount: 0,
            memoryCount: 0,
            skillGuideCount: 0,
            hookCount: 0,
            automationCount: 0,
          },
        },
      })),
      startDeviceFlow: vi.fn(),
      pollDeviceFlow: vi.fn(),
      cancelDeviceFlow: vi.fn(),
      connectWithToken: vi.fn(),
      disconnect: vi.fn(),
      clearSavedPassphrase: vi.fn(),
      push: vi.fn(),
      pull: vi.fn(),
      deleteBackup: vi.fn(),
    };
    const user = userEvent.setup();
    renderWithProviders(source);
    expect(await screen.findByText("已连接 @octocat")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "一键上传" }));
    const alertDialog = await screen.findByRole("alertdialog");
    expect(alertDialog).toHaveTextContent(/本机尚未配置任何模型/);
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(source.push).not.toHaveBeenCalled();
  });

  it("routes action success and failure to SettingsToastContext instead of inline flow", async () => {
    const pushToast = vi.fn<(toast: ToastInput) => void>();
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
            providerCount: 1,
            memoryCount: 1,
            skillGuideCount: 1,
            hookCount: 0,
            automationCount: 0,
          },
          history: [
            {
              id: "1765871400000-abcdef12",
              updatedAt: Date.now() - 60_000,
              sizeBytes: 4096,
              summary: {
                providerCount: 1,
                memoryCount: 1,
                skillGuideCount: 1,
                hookCount: 0,
                automationCount: 0,
              },
            },
          ],
          localSummary: {
            providerCount: 1,
            memoryCount: 1,
            skillGuideCount: 1,
            hookCount: 0,
            automationCount: 0,
          },
        },
      })),
      startDeviceFlow: vi.fn(),
      pollDeviceFlow: vi.fn(),
      cancelDeviceFlow: vi.fn(),
      connectWithToken: vi.fn(),
      disconnect: vi.fn(),
      clearSavedPassphrase: vi.fn(),
      push: vi.fn(async () => ({
        ok: true as const,
        gistId: "gist_1",
        updatedAt: Date.now(),
        sizeBytes: 4200,
        summary: {
          providerCount: 1,
          memoryCount: 1,
          skillGuideCount: 1,
          hookCount: 0,
          automationCount: 0,
        },
        historyCount: 1,
      })),
      pull: vi.fn(),
      deleteBackup: vi.fn(async () => {
        throw new Error("GitHub API 500");
      }),
    };

    const user = userEvent.setup();
    render(
      <ChromeI18nProvider initialPreference="zh-CN">
        <ConfirmDialogProvider>
          <SettingsToastContext.Provider value={pushToast}>
            <GitHubSyncView source={source} />
          </SettingsToastContext.Provider>
        </ConfirmDialogProvider>
      </ChromeI18nProvider>,
    );

    expect(await screen.findByText("已连接 @octocat")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "一键上传" }));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "success",
          title: expect.stringContaining("已加密上传至私有 Gist"),
        }),
      ),
    );
    expect(document.querySelector(".wa-sync-feedback")).toBeNull();

    // Open modal and trigger a failing delete: error should go to toast (visible over modal)
    await user.click(screen.getByRole("button", { name: /管理备份/ }));
    await screen.findByRole("dialog", { name: "管理云端备份" });
    await user.click(screen.getByRole("button", { name: "删除此备份" }));
    await user.click(await screen.findByRole("button", { name: "确认" }));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "error",
          title: "GitHub API 500",
        }),
      ),
    );
    expect(document.querySelector(".wa-sync-error")).toBeNull();
  });

  it("surfaces 401 auth_expired status inline instead of spinning forever and offers one-click re-auth", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      const source: GitHubSyncSource = {
        status: vi.fn(async () => ({
          auth: {
            state: "connected" as const,
            login: "cosin2077",
            authMethod: "device_flow" as const,
            hasSavedPassphrase: true,
          },
          syncError:
            "GitHub 授权已失效或被撤销（Token 可能已过期、在 GitHub 端取消授权，或多次重新授权超出上限），请重新授权",
          syncErrorCode: "auth_expired" as const,
        })),
        startDeviceFlow: vi.fn(async () => ({
          userCode: "REAUTH-99",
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

      expect(await screen.findByText("授权已失效 @cosin2077")).toBeVisible();
      expect(screen.queryByText("正在检查云端同步状态…")).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent(/GitHub 授权已失效或被撤销/);
      expect(screen.getByRole("button", { name: "一键上传" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "合并拉取" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "拉取覆盖" })).toBeDisabled();

      // Re-authenticating directly keeps the saved passphrase and opens the Device Flow card inline.
      await user.click(screen.getByRole("button", { name: "重新授权 GitHub" }));
      expect(await screen.findByText("REAUTH-99")).toBeVisible();
      expect(screen.getByText("已记住本机同步口令")).toBeVisible();
    } finally {
      openSpy.mockRestore();
    }
  });

  it("shows an inline retry error banner when silent status check fails with a network error", async () => {
    const statusMock = vi
      .fn<GitHubSyncSource["status"]>()
      .mockResolvedValueOnce({
        auth: {
          state: "connected",
          login: "cosin2077",
          authMethod: "pat",
          hasSavedPassphrase: true,
        },
        syncError: "查找 GitHub 同步 Gist：无法连接 GitHub，请检查网络",
        syncErrorCode: "network",
      })
      .mockResolvedValueOnce({
        auth: {
          state: "connected",
          login: "cosin2077",
          authMethod: "pat",
          hasSavedPassphrase: true,
        },
        sync: {
          found: false,
          history: [],
          localSummary: {
            providerCount: 1,
            memoryCount: 0,
            skillGuideCount: 0,
            hookCount: 0,
            automationCount: 0,
          },
        },
      });

    const source: GitHubSyncSource = {
      status: statusMock,
      startDeviceFlow: vi.fn(),
      pollDeviceFlow: vi.fn(),
      cancelDeviceFlow: vi.fn(),
      connectWithToken: vi.fn(),
      disconnect: vi.fn(),
      clearSavedPassphrase: vi.fn(),
      push: vi.fn(),
      pull: vi.fn(),
      deleteBackup: vi.fn(),
    };

    const user = userEvent.setup();
    renderWithProviders(source);

    expect(await screen.findByRole("alert")).toHaveTextContent(/无法连接 GitHub/);
    expect(screen.queryByText("正在检查云端同步状态…")).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("云端尚无配置备份")).toBeVisible();
  });
});
