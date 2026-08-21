import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DriveView } from "./DriveView";

afterEach(cleanup);

const services = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
  enhancedControl: { enabled: false },
  services: {
    companion: { enabled: false, hostName: "com.web_assist.companion" },
    drive: { clientId: "client-id", autoBackup: false },
  },
}).services;

describe("DriveView", () => {
  it("uses real connection status and executes an encrypted backup", async () => {
    const user = userEvent.setup();
    const source = {
      status: vi.fn(async () => ({ state: "connected" as const, account: "user@example.test" })),
      connect: vi.fn(),
      test: vi.fn(async () => ({ state: "connected" as const })),
      disconnect: vi.fn(),
      backup: vi.fn(async () => ({ fileId: "file-1", bytes: 42 })),
      restore: vi.fn(),
    };
    render(<DriveView settings={services} onSave={vi.fn()} source={source} />);

    expect(await screen.findByText("已连接 user@example.test")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Drive 备份密码"), "long-passphrase");
    await user.click(screen.getByRole("button", { name: "立即备份" }));

    expect(source.backup).toHaveBeenCalledWith("long-passphrase");
    expect(await screen.findByRole("status")).toHaveTextContent("已备份 42 B");
  });

  it("connects with the configured client ID and enables connected actions", async () => {
    const user = userEvent.setup();
    const source = {
      status: vi.fn(async () => ({ state: "disconnected" as const })),
      connect: vi.fn(async () => ({ state: "connected" as const })),
      test: vi.fn(),
      disconnect: vi.fn(),
      backup: vi.fn(),
      restore: vi.fn(),
    };
    render(<DriveView settings={services} onSave={vi.fn()} source={source} />);

    const connect = await screen.findByRole("button", { name: "连接" });
    expect(screen.getByRole("button", { name: "测试" })).toBeDisabled();
    await user.click(connect);

    expect(source.connect).toHaveBeenCalledWith("client-id");
    expect(await screen.findByText("已连接")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "测试" })).toBeEnabled();
  });
});
