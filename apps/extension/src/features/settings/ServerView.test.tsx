import { changeSelect } from "../../../tests/select-option";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsToastContext, type ToastInput } from "../notifications/page-toasts";
import type { ServerSource } from "../server/source";
import type { ServerConnectionStatus } from "../server/types";
import { hasActiveServerAuth, resolveServerStatusDisplay, ServerView } from "./ServerView";

afterEach(cleanup);

function setup() {
  let resolve!: (value: ServerConnectionStatus) => void;
  let reject!: (reason: Error) => void;
  const pending = new Promise<ServerConnectionStatus>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  const source: ServerSource = {
    status: vi.fn(() => pending),
    health: vi.fn(async () => ({ ok: true as const, version: "old", capabilities: [] })),
  };
  render(
    <ServerView
      settings={{
        url: "https://old.example",
        authMode: "token",
        token: "",
        username: "",
        password: "",
      }}
      source={source}
      onSave={async () => undefined}
      onRestore={() => undefined}
    />,
  );
  return { resolve, reject, source };
}

describe("ServerView connection lifecycle", () => {
  it("renders readable Options status text for unconfigured and untested servers", async () => {
    const source: ServerSource = {
      health: vi.fn(async () => ({ ok: true as const, version: "0.5.0", capabilities: [] })),
    };
    render(
      <ServerView
        settings={{ url: "", authMode: "token", token: "", username: "", password: "" }}
        source={source}
        onSave={async () => undefined}
      />,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("未配置");
    expect(status.querySelector(".wa-service-status-dot")).toHaveAttribute("aria-hidden", "true");
    fireEvent.change(screen.getByLabelText("Server 地址"), {
      target: { value: "https://server.example" },
    });
    await waitFor(() => expect(status).toHaveTextContent("未检测"));
  });

  it("shows the connected version and tool-diagnostic state as accessible text", async () => {
    const connected: ServerConnectionStatus = {
      health: { ok: true, version: "0.12.0", capabilities: ["vps"] },
      toolCount: 6,
      toolDiagnostics: [{ code: "unsupported_tool", toolName: "server_shell" }],
      generation: 1,
    };
    const source: ServerSource = {
      status: vi.fn(async () => connected),
      health: vi.fn(async () => ({ ok: true as const, version: "0.12.0", capabilities: ["vps"] })),
    };
    render(
      <ServerView
        settings={{
          url: "https://server.example",
          authMode: "token",
          token: "",
          username: "",
          password: "",
        }}
        source={source}
        onSave={async () => undefined}
      />,
    );

    const status = screen.getByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "检测连接" }));
    await waitFor(() => expect(status).toHaveTextContent("已连接 · 0.12.0 · 有工具诊断"));
    expect(status.querySelector(".wa-service-status-dot")).toHaveAttribute("aria-hidden", "true");
  });

  it("ignores a successful probe after the server address changes", async () => {
    const { resolve, source } = setup();
    fireEvent.click(screen.getByRole("button", { name: "检测连接" }));
    await waitFor(() => expect(source.status).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("Server 地址"), {
      target: { value: "https://new.example" },
    });
    await act(async () =>
      resolve({
        health: { ok: true, version: "old-server-version", capabilities: [] },
        toolCount: 6,
        toolDiagnostics: [],
        generation: 1,
      }),
    );
    expect(screen.queryByText(/old-server-version/)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/已连接/)).not.toBeInTheDocument();
  });

  it("ignores a late probe response after switching authMode and resets probe status", async () => {
    const onProbeStatusChange = vi.fn();
    let resolveProbe!: (value: ServerConnectionStatus) => void;
    const pending = new Promise<ServerConnectionStatus>((done) => {
      resolveProbe = done;
    });
    const source: ServerSource = {
      status: vi.fn(() => pending),
      health: vi.fn(async () => ({ ok: true as const, version: "stale-auth", capabilities: [] })),
    };
    render(
      <ServerView
        settings={{
          url: "https://server.example",
          authMode: "token",
          token: "tok-123",
          username: "",
          password: "",
        }}
        source={source}
        onSave={async () => undefined}
        onProbeStatusChange={onProbeStatusChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "检测连接" }));
    await waitFor(() => expect(source.status).toHaveBeenCalledOnce());

    // Switch authMode from token -> basic before the in-flight probe resolves.
    changeSelect(screen.getByLabelText("鉴权方式"), "basic");

    // Late probe response from the old authMode must NOT illuminate 已连接.
    await act(async () =>
      resolveProbe({
        health: { ok: true, version: "0.99.stale", capabilities: [] },
        toolCount: 4,
        toolDiagnostics: [],
        generation: 1,
      }),
    );

    expect(screen.getByRole("status")).toHaveTextContent("未鉴权 · 未检测");
    expect(screen.getByRole("status")).not.toHaveTextContent("已连接");
    expect(screen.queryByText(/0\.99\.stale/)).not.toBeInTheDocument();
    expect(onProbeStatusChange).toHaveBeenLastCalledWith({ state: "idle" });
  });

  it("ignores a failed probe after the server address changes", async () => {
    const { reject, source } = setup();
    fireEvent.click(screen.getByRole("button", { name: "检测连接" }));
    await waitFor(() => expect(source.status).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("Server 地址"), {
      target: { value: "https://new.example" },
    });
    await act(async () => reject(new Error("old connection failed")));
    expect(screen.queryByText("Server 连接失败")).not.toBeInTheDocument();
  });

  it("exposes session auto-archive target and disables automatic backup when the target is cleared", () => {
    const onArchiveChange = vi.fn();
    const source: ServerSource = {
      health: vi.fn(async () => ({ ok: true as const, version: "old", capabilities: [] })),
    };
    render(
      <ServerView
        settings={{
          url: "https://old.example",
          authMode: "token",
          token: "",
          username: "",
          password: "",
        }}
        archive={{ backupProvider: "server", autoBackup: true }}
        onArchiveChange={onArchiveChange}
        source={source}
        onSave={async () => undefined}
      />,
    );

    const provider = screen.getByLabelText("会话全量自动归档");
    expect(provider).toHaveValue("server");
    expect(screen.getByRole("checkbox", { name: "会话变更后自动归档到云端" })).toBeChecked();

    changeSelect(provider, "");
    expect(onArchiveChange).toHaveBeenCalledWith({ backupProvider: "", autoBackup: false });
  });
});

describe("ServerView probe failure", () => {
  it("reports a failed probe instead of falling back to 未检测", async () => {
    const source: ServerSource = {
      health: vi.fn(async () => {
        throw new Error("boom");
      }),
      status: vi.fn(async () => {
        throw new Error("boom");
      }),
    };
    render(
      <ServerView
        settings={{
          url: "https://server.example",
          authMode: "token",
          token: "",
          username: "",
          password: "",
        }}
        source={source}
        onSave={async () => undefined}
      />,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("未检测");
    fireEvent.click(screen.getByRole("button", { name: "检测连接" }));
    await waitFor(() => expect(status).toHaveTextContent("连接失败"));
    expect(screen.getByText("Server 连接失败")).toHaveClass("is-error");
    expect(status).toHaveClass("is-error");
  });

  it("clears a failed probe once the address changes", async () => {
    const source: ServerSource = {
      health: vi.fn(async () => {
        throw new Error("boom");
      }),
      status: vi.fn(async () => {
        throw new Error("boom");
      }),
    };
    render(
      <ServerView
        settings={{
          url: "https://server.example",
          authMode: "token",
          token: "",
          username: "",
          password: "",
        }}
        source={source}
        onSave={async () => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "检测连接" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("连接失败"));
    fireEvent.change(screen.getByLabelText("Server 地址"), {
      target: { value: "https://other.example" },
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("未检测"));
  });

  it("refreshes cloud backup snapshots automatically on open and via the modal refresh button", async () => {
    const baseSummary = {
      providerCount: 1,
      memoryCount: 1,
      skillGuideCount: 4,
      hookCount: 8,
      automationCount: 0,
    };
    const configSyncStatus = vi
      .fn()
      .mockResolvedValueOnce({
        found: true,
        id: "1700000000000-aaaaaaaa",
        updatedAt: 1_700_000_000_000,
        sizeBytes: 2048,
        summary: { ...baseSummary, deviceName: "Device A" },
        history: [],
        localSummary: baseSummary,
      })
      .mockResolvedValueOnce({
        found: true,
        id: "1700000060000-bbbbbbbb",
        updatedAt: 1_700_000_060_000,
        sizeBytes: 2560,
        summary: { ...baseSummary, memoryCount: 2, deviceName: "Device B" },
        history: [
          {
            id: "1700000000000-aaaaaaaa",
            updatedAt: 1_700_000_000_000,
            sizeBytes: 2048,
            summary: { ...baseSummary, deviceName: "Device A" },
          },
        ],
        localSummary: baseSummary,
      })
      .mockResolvedValueOnce({
        found: true,
        id: "1700000120000-cccccccc",
        updatedAt: 1_700_000_120_000,
        sizeBytes: 3072,
        summary: { ...baseSummary, memoryCount: 3, deviceName: "Device C" },
        history: [],
        localSummary: baseSummary,
      });

    const source: ServerSource = {
      health: vi.fn(async () => ({ ok: true as const, version: "0.26.0", capabilities: [] })),
      configSyncStatus,
      configSyncPush: vi.fn(),
      configSyncPull: vi.fn(),
    };

    render(
      <ServerView
        settings={{
          url: "https://server.example",
          authMode: "token",
          token: "secret-token",
          username: "",
          password: "",
        }}
        source={source}
        onSave={async () => undefined}
      />,
    );

    const manageBtn = await screen.findByRole("button", { name: "管理备份 (1)" });
    expect(configSyncStatus).toHaveBeenCalledTimes(1);

    // Opening the modal fetches the latest snapshots from cloud
    fireEvent.click(manageBtn);
    await waitFor(() => expect(configSyncStatus).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Device B/)).toBeInTheDocument();
    expect(screen.getByText(/共 2 份备份/)).toBeInTheDocument();

    // Clicking manual refresh inside the modal fetches again
    fireEvent.click(screen.getByRole("button", { name: "刷新云端备份列表" }));
    await waitFor(() => expect(configSyncStatus).toHaveBeenCalledTimes(3));
    expect(await screen.findByText(/Device C/)).toBeInTheDocument();
    expect(screen.getByText(/共 1 份备份/)).toBeInTheDocument();
  });

  it("keeps the cloud backup modal open and shows errors when initial status fetch failed", async () => {
    const configSyncStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error("The RPC handler failed"))
      .mockRejectedValueOnce(new Error("The RPC handler failed"));
    const source: ServerSource = {
      health: vi.fn(async () => ({ ok: true as const, version: "0.25.18", capabilities: [] })),
      configSyncStatus,
      configSyncPush: vi.fn(),
      configSyncPull: vi.fn(),
    };

    render(
      <ServerView
        settings={{
          url: "https://server.example/duoflow",
          authMode: "token",
          token: "tok-secret-123456",
          username: "",
          password: "",
        }}
        source={source}
        onSave={async () => undefined}
      />,
    );

    const manageBtn = await screen.findByRole("button", { name: "管理备份" });
    fireEvent.click(manageBtn);

    const dialog = await screen.findByRole("dialog", { name: "管理云端备份" });
    expect(dialog).toBeInTheDocument();
    expect(
      await within(dialog).findByText("云端同步服务返回异常，请确认 Server 已更新并重试"),
    ).toBeInTheDocument();
  });

  it("requires confirmation before disconnecting Server and clears credentials only when confirmed", async () => {
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const onSave = vi.fn(async () => undefined);
    const onRemoteControlChange = vi.fn();
    const source: ServerSource = {
      health: vi.fn(async () => ({ ok: true as const, version: "0.26.0", capabilities: [] })),
    };

    try {
      render(
        <ServerView
          settings={{
            url: "https://server.example",
            authMode: "token",
            token: "secret-token",
            username: "",
            password: "",
          }}
          remoteControlEnabled
          onRemoteControlChange={onRemoteControlChange}
          source={source}
          onSave={onSave}
        />,
      );

      // Before probing, remoteControlEnabled with a URL is NOT yet connected -> shows Clear config, not Disconnect
      expect(screen.getByRole("button", { name: "清空配置" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "断开连接" })).not.toBeInTheDocument();

      // After health probe succeeds, header button becomes Disconnect and requires confirmation
      fireEvent.click(screen.getByRole("button", { name: "检测连接" }));
      const disconnectBtn = await screen.findByRole("button", { name: "断开连接" });

      fireEvent.click(disconnectBtn);
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(onSave).not.toHaveBeenCalled();
      expect(onRemoteControlChange).not.toHaveBeenCalled();

      fireEvent.click(disconnectBtn);
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(onSave).toHaveBeenCalledWith({
          url: "",
          authMode: "token",
          token: "",
          username: "",
          password: "",
        }),
      );
      expect(onRemoteControlChange).toHaveBeenCalledWith(false);
      expect(screen.getByText("已断开 DuoFlow Server 连接")).toBeInTheDocument();
    } finally {
      confirm.mockRestore();
    }
  });

  it("routes Server config sync success and failure feedback to SettingsToastContext", async () => {
    const pushToast = vi.fn<(toast: ToastInput) => void>();
    const source: ServerSource = {
      health: vi.fn(async () => ({ ok: true as const, version: "0.26.0", capabilities: [] })),
      configSyncStatus: vi.fn(async () => ({
        found: false as const,
        history: [],
        localSummary: {
          providerCount: 1,
          memoryCount: 0,
          skillGuideCount: 0,
          hookCount: 0,
          automationCount: 0,
        },
      })),
      configSyncPush: vi
        .fn()
        .mockResolvedValueOnce({
          ok: true as const,
          updatedAt: Date.now(),
          sizeBytes: 1024,
          summary: {
            providerCount: 1,
            memoryCount: 0,
            skillGuideCount: 0,
            hookCount: 0,
            automationCount: 0,
          },
        })
        .mockRejectedValueOnce(new Error("同步服务暂时不可用")),
      configSyncPull: vi.fn(),
    };

    render(
      <SettingsToastContext.Provider value={pushToast}>
        <ServerView
          settings={{
            url: "https://server.example",
            authMode: "token",
            token: "secret-token",
            username: "",
            password: "",
          }}
          source={source}
          onSave={async () => undefined}
        />
      </SettingsToastContext.Provider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "一键上传配置" }));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "success",
          title: expect.stringContaining("已加密上传全部配置到云端"),
        }),
      ),
    );
    expect(document.querySelector(".wa-sync-feedback")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "一键上传配置" }));
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "error",
          title: "同步服务暂时不可用",
        }),
      ),
    );
  });

  it("renders trajectory JSON server auto-upload disabled by default and propagates toggle changes", () => {
    const onTrajectoryServerUploadChange = vi.fn();
    render(
      <ServerView
        settings={{
          url: "https://server.example",
          authMode: "token",
          token: "secret-token",
          username: "",
          password: "",
        }}
        onSave={async () => undefined}
        onTrajectoryServerUploadChange={onTrajectoryServerUploadChange}
      />,
    );

    const checkbox = screen.getByLabelText("自动上传运行轨迹（JSON）到 Server") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);
    expect(onTrajectoryServerUploadChange).toHaveBeenCalledWith(true);
  });

  it("uses compact embedded header, omits idle test status text, and groups auth and archive controls inline", () => {
    render(
      <ServerView
        embedded
        settings={{
          url: "https://server.example",
          authMode: "token",
          token: "secret-token",
          username: "",
          password: "",
        }}
        archive={{ backupProvider: "", autoBackup: false }}
        onArchiveChange={vi.fn()}
        onSave={async () => undefined}
      />,
    );

    const compactHead = document.querySelector(".wa-server-compact-head");
    expect(compactHead).not.toBeNull();
    expect(compactHead?.querySelector(".wa-service-meta")).toBeNull();
    expect(compactHead?.querySelector(".wa-service-title")).toHaveClass("wa-sr-only");
    expect(compactHead?.querySelector(".wa-service-status")).toHaveTextContent("未检测");

    expect(document.querySelector(".wa-server-test-status")).toHaveTextContent("");

    const authControls = document.querySelector(".wa-server-auth-controls.is-token");
    expect(authControls).not.toBeNull();
    expect(authControls).toContainElement(screen.getByLabelText("鉴权方式"));
    expect(authControls).toContainElement(screen.getByLabelText("Server Token"));

    const archiveRow = document.querySelector(".wa-service-archive-row");
    expect(archiveRow).not.toBeNull();
    expect(archiveRow).toContainElement(screen.getByLabelText("会话全量自动归档"));
    expect(archiveRow).toContainElement(screen.getByLabelText("会话变更后自动归档到云端"));
  });

  it("separates URL-only unauthenticated config from connected status and uses Clear config when not connected", () => {
    render(
      <ServerView
        settings={{
          url: "http://127.0.0.1:8787",
          authMode: "token",
          token: "",
          username: "",
          password: "",
        }}
        onSave={async () => undefined}
      />,
    );

    expect(screen.getByText("未鉴权 · 未检测")).toBeVisible();
    expect(screen.getByRole("button", { name: "清空配置" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "断开连接" })).not.toBeInTheDocument();
  });

  it("unifies active authMode, probe status, and remoteControlEnabled in resolveServerStatusDisplay", () => {
    // Token mode with stale basic creds must NOT count as authenticated.
    const staleBasic = resolveServerStatusDisplay({
      server: {
        url: "http://127.0.0.1:8787",
        authMode: "token",
        token: "",
        username: "admin",
        password: "secret",
      },
      isZh: true,
    });
    expect(staleBasic.hasAuth).toBe(false);
    expect(staleBasic.text).toBe("未鉴权 · 未检测");

    // Basic mode with stale token (and missing password) must NOT count as authenticated.
    const staleToken = resolveServerStatusDisplay({
      server: {
        url: "http://127.0.0.1:8787",
        authMode: "basic",
        token: "stale-tok",
        username: "admin",
        password: "",
      },
      isZh: true,
    });
    expect(staleToken.hasAuth).toBe(false);
    expect(staleToken.text).toBe("未鉴权 · 未检测");

    // Basic mode with both username & password counts as authenticated.
    const validBasic = resolveServerStatusDisplay({
      server: {
        url: "http://127.0.0.1:8787",
        authMode: "basic",
        token: "",
        username: "admin",
        password: "secret",
      },
      remoteControlEnabled: true,
      isZh: true,
    });
    expect(
      hasActiveServerAuth({
        url: "http://127.0.0.1:8787",
        authMode: "basic",
        token: "",
        username: "admin",
        password: "secret",
      }),
    ).toBe(true);
    expect(validBasic.text).toBe("已填凭据 · 未检测 · 远控已开");

    // Probe connected & error override untested text while keeping remoteControl suffix.
    const connected = resolveServerStatusDisplay({
      server: {
        url: "http://127.0.0.1:8787",
        authMode: "token",
        token: "tok",
        username: "",
        password: "",
      },
      probe: { state: "connected", version: "0.27.0", hasToolDiagnostics: false },
      remoteControlEnabled: true,
      isZh: true,
    });
    expect(connected.className).toBe("is-ready");
    expect(connected.text).toBe("已连接 · 0.27.0 · 远控已开");

    const failed = resolveServerStatusDisplay({
      server: {
        url: "http://127.0.0.1:8787",
        authMode: "token",
        token: "tok",
        username: "",
        password: "",
      },
      probe: { state: "error", error: "Server 连接失败" },
      isZh: true,
    });
    expect(failed.className).toBe("is-error");
    expect(failed.text).toBe("连接失败");
  });

  it("clears busy state on external settings/resetSignal change while a probe is in flight and ignores stale responses", async () => {
    let resolveFirst:
      | ((value: {
          health: { ok: true; version: string; capabilities: string[] };
          toolCount: number;
          toolDiagnostics: [];
        }) => void)
      | undefined;
    let resolveSecond:
      | ((value: {
          health: { ok: true; version: string; capabilities: string[] };
          toolCount: number;
          toolDiagnostics: [];
        }) => void)
      | undefined;
    const status = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const source: ServerSource = {
      health: vi.fn(async () => ({ ok: true as const, version: "0.27.0", capabilities: [] })),
      status,
    };

    const renderView = (url: string, resetSignal: number) => (
      <ServerView
        settings={{
          url,
          authMode: "token",
          token: "tok-1",
          username: "",
          password: "",
        }}
        resetSignal={resetSignal}
        source={source}
        onSave={async () => undefined}
      />
    );

    const { rerender } = render(renderView("https://old.example", 1));
    const testBtn = screen.getByRole("button", { name: "检测连接" });
    fireEvent.click(testBtn);
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    expect(testBtn).toBeDisabled();

    // External settings + resetSignal change must immediately clear busy and invalidate the in-flight probe
    rerender(renderView("https://new.example", 2));
    expect(testBtn).not.toBeDisabled();
    expect(testBtn).toHaveAttribute("aria-busy", "false");

    // Start a fresh probe on the new URL before the stale first probe resolves
    fireEvent.click(testBtn);
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(testBtn).toBeDisabled();

    // Late resolution of the first probe must NOT clear busy for the second probe or paint old version
    resolveFirst?.({
      health: { ok: true, version: "old-ver", capabilities: [] },
      toolCount: 0,
      toolDiagnostics: [],
    });
    await Promise.resolve();
    expect(testBtn).toBeDisabled();
    expect(screen.queryByText(/old-ver/)).not.toBeInTheDocument();

    // Second probe resolves cleanly
    resolveSecond?.({
      health: { ok: true, version: "new-ver", capabilities: [] },
      toolCount: 0,
      toolDiagnostics: [],
    });
    expect(await screen.findByText("已连接 · new-ver")).toBeVisible();
    expect(testBtn).not.toBeDisabled();
  });
});
