import { SettingsDesignContext } from "./SettingsDesign";
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DriveView } from "./DriveView";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const services = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
  services: {
    companion: { hostName: "com.web_assist.companion" },
    drive: { clientId: "client-id", autoBackup: false },
  },
}).services;

describe("DriveView", () => {
  it.each([false, true])(
    "shows skipped archive fields in the restore result (sidepanel=%s)",
    async (sidepanel) => {
      const user = userEvent.setup();
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const source = {
        status: vi.fn(async () => ({ state: "connected" as const })),
        connect: vi.fn(),
        startManual: vi.fn(),
        completeManual: vi.fn(),
        test: vi.fn(),
        disconnect: vi.fn(),
        backup: vi.fn(),
        restore: vi.fn(),
        archiveBackup: vi.fn(),
        archiveList: vi.fn(async () => [
          {
            id: "snapshot_test",
            version: 5 as const,
            createdAt: 1,
            sites: 0,
            counts: { conversations: 0, annotations: 0, attachments: 0, tasks: 0 },
            coverage: { knownOrigins: [], missingOrigins: [], limitations: [] },
          },
        ]),
        archiveRestore: vi.fn(async () => ({
          restored: true as const,
          skipped: ["globalToolsRaw", "siteToolsRaw:evil.test", "apiBase", "lifecycleHooks"],
        })),
      };
      render(
        <SettingsDesignContext value={sidepanel}>
          <DriveView variant="shared" settings={services.drive} onSave={vi.fn()} source={source} />
        </SettingsDesignContext>,
      );
      await waitFor(() => expect(screen.getByRole("button", { name: "归档历史" })).toBeEnabled());
      await user.click(screen.getByRole("button", { name: "归档历史" }));
      await user.click(await screen.findByRole("button", { name: "恢复选中归档" }));
      expect(window.confirm).toHaveBeenCalledWith(
        expect.stringContaining("生命周期 Hook 和自定义工具脚本不会导入"),
      );
      expect(
        await screen.findByText(
          "已从归档恢复；已跳过：globalToolsRaw、siteToolsRaw:evil.test、apiBase、lifecycleHooks",
          { exact: true },
        ),
      ).toHaveAttribute("role", "status");
    },
  );
  it.each([false, true])(
    "uses real connection status and executes an encrypted backup (sidepanel=%s)",
    async (sidepanel) => {
      const user = userEvent.setup();
      const source = {
        status: vi.fn(async () => ({ state: "connected" as const, account: "user@example.test" })),
        connect: vi.fn(),
        startManual: vi.fn(),
        completeManual: vi.fn(),
        test: vi.fn(async () => ({ state: "connected" as const })),
        disconnect: vi.fn(),
        backup: vi.fn(async () => ({ fileId: "file-1", bytes: 42 })),
        restore: vi.fn(),
      };
      render(
        <SettingsDesignContext value={sidepanel}>
          <DriveView settings={services.drive} onSave={vi.fn()} source={source} />
        </SettingsDesignContext>,
      );

      expect(await screen.findByText("已连接 user@example.test")).toBeInTheDocument();
      await user.type(screen.getByLabelText("Drive 备份密码"), "long-passphrase");
      await user.click(screen.getByRole("button", { name: "立即备份" }));

      expect(source.backup).toHaveBeenCalledWith("long-passphrase");
      expect(await screen.findByRole("status")).toHaveTextContent("已备份 42 B");
    },
  );

  it("connects with the configured client ID and enables connected actions", async () => {
    const user = userEvent.setup();
    const source = {
      status: vi.fn(async () => ({ state: "disconnected" as const })),
      connect: vi.fn(async () => ({ state: "connected" as const })),
      startManual: vi.fn(),
      completeManual: vi.fn(),
      test: vi.fn(),
      disconnect: vi.fn(),
      backup: vi.fn(),
      restore: vi.fn(),
    };
    render(<DriveView settings={services.drive} onSave={vi.fn()} source={source} />);

    const connect = await screen.findByRole("button", { name: "连接" });
    expect(screen.getByRole("button", { name: "测试" })).toBeDisabled();
    await user.click(connect);

    expect(source.connect).toHaveBeenCalledWith("client-id");
    expect(await screen.findByText("已连接")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "测试" })).toBeEnabled();
  });

  it("submits the pasted OAuth code through the manual Drive protocol", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    const source = {
      status: vi.fn(async () => ({ state: "disconnected" as const })),
      connect: vi.fn(),
      startManual: vi.fn(async () => ({ started: true as const })),
      completeManual: vi.fn(async () => ({ state: "connected" as const })),
      test: vi.fn(),
      disconnect: vi.fn(),
      backup: vi.fn(),
      restore: vi.fn(),
    };
    render(
      <DriveView variant="shared" settings={services.drive} onSave={vi.fn()} source={source} />,
    );

    const code = await screen.findByLabelText("Google Drive OAuth 授权码");
    await user.type(code, "oauth-code");
    await user.click(screen.getByRole("button", { name: "提交" }));

    expect(source.completeManual).toHaveBeenCalledWith("oauth-code");
    expect(screen.queryByLabelText("Google Drive OAuth 授权码")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "测试" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "断开" }));
    expect(await screen.findByLabelText("Google Drive OAuth 授权码")).toHaveValue("");
  });

  it("requires confirmation before disconnect and restore, then refreshes restored settings", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const onRestore = vi.fn(async () => undefined);
    const source = {
      status: vi.fn(async () => ({ state: "connected" as const })),
      connect: vi.fn(),
      startManual: vi.fn(),
      completeManual: vi.fn(),
      test: vi.fn(),
      disconnect: vi.fn(async () => ({ disconnected: true as const, remoteRevoked: false })),
      backup: vi.fn(),
      restore: vi.fn(async () => ({ restored: true as const })),
    };
    const user = userEvent.setup();
    render(
      <DriveView
        settings={services.drive}
        onSave={vi.fn()}
        onRestore={onRestore}
        source={source}
      />,
    );
    await screen.findByText("已连接");

    await user.click(screen.getByRole("button", { name: "断开" }));
    expect(source.disconnect).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Drive 备份密码"), "long-passphrase");
    await user.click(screen.getByRole("button", { name: "从云端恢复" }));

    expect(source.restore).toHaveBeenCalledWith("long-passphrase");
    expect(onRestore).toHaveBeenCalledOnce();
    expect(await screen.findByRole("status")).toHaveTextContent("已从云端恢复");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("keeps the pasted callback available when manual authorization fails", async () => {
    const user = userEvent.setup();
    const source = {
      status: vi.fn(async () => ({ state: "disconnected" as const })),
      connect: vi.fn(),
      startManual: vi.fn(async () => ({ started: true as const })),
      completeManual: vi.fn(async () => {
        throw new Error("state mismatch");
      }),
      test: vi.fn(),
      disconnect: vi.fn(),
      backup: vi.fn(),
      restore: vi.fn(),
    };
    render(
      <DriveView variant="shared" settings={services.drive} onSave={vi.fn()} source={source} />,
    );

    const code = await screen.findByLabelText("Google Drive OAuth 授权码");
    await user.type(
      code,
      "https://extension-id.chromiumapp.org/google-drive?code=oauth-code&state=bad",
    );
    await user.click(screen.getByRole("button", { name: "提交" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google Drive 操作失败，请检查授权和网络后重试",
    );
    expect(code).toHaveValue(
      "https://extension-id.chromiumapp.org/google-drive?code=oauth-code&state=bad",
    );
    expect(screen.getByRole("button", { name: "测试" })).toBeDisabled();
  });
});
