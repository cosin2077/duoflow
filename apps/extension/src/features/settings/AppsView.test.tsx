import { SettingsDesignContext } from "./SettingsDesign";
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AppsAuthProfile } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppsSource } from "../apps/source";
import { AppsView } from "./AppsView";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function source(overrides: Partial<AppsSource> = {}): AppsSource {
  return {
    listConnections: vi.fn(async () => []),
    listAuthProfiles: vi.fn(async () => []),
    getDefaultDriveConnectionId: vi.fn(async () => null),
    serverBrokerAvailable: vi.fn(async () => true),
    setDefaultDriveConnectionId: vi.fn(async () => undefined),
    migrateLegacy: vi.fn(async () => ({ state: "absent" as const })),
    saveAuthProfile: vi.fn(async (input) => ({
      id: input.id,
      label: input.label,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
    })),
    connect: vi.fn(async () => {
      throw new Error("connect not configured");
    }),
    cancelAuthorization: vi.fn(async () => false),
    disconnect: vi.fn(async () => undefined),
    discover: vi.fn(async () => ({ connections: [], operations: [] })),
    ...overrides,
  };
}

describe("AppsView", () => {
  it.each([false, true])("keeps OAuth profile save behavior (sidepanel=%s)", async (sidepanel) => {
    const user = userEvent.setup();
    let resolveSave!: (value: AppsAuthProfile) => void;
    const saveAuthProfile = vi.fn(
      () =>
        new Promise<AppsAuthProfile>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const appSource = source({ saveAuthProfile });
    render(
      <SettingsDesignContext value={sidepanel}>
        <AppsView source={appSource} />
      </SettingsDesignContext>,
    );

    await user.type(screen.getByLabelText("Profile ID"), "drive-profile");
    await user.type(screen.getByLabelText("OAuth Client ID"), "client-id");
    await user.type(screen.getByLabelText("OAuth Client 密钥"), "client-secret");
    await user.click(screen.getByRole("button", { name: "保存 profile" }));

    expect(appSource.saveAuthProfile).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "取消授权" })).not.toBeInTheDocument();
    resolveSave({
      id: "drive-profile",
      label: "drive-profile",
      clientId: "client-id",
      redirectUri: "http://localhost/",
    });
    expect(await screen.findByText("OAuth profile 已保存")).toBeVisible();
  });

  it("cancels an in-progress authorization and suppresses its expected error", async () => {
    const user = userEvent.setup();
    let rejectConnect: ((reason?: unknown) => void) | undefined;
    const connect = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectConnect = reject;
        }),
    );
    const appSource = source({ connect, cancelAuthorization: vi.fn(async () => true) });
    render(<AppsView source={appSource} />);

    await user.click(await screen.findByRole("button", { name: "连接 Google Drive" }));
    const cancel = await screen.findByRole("button", { name: "取消授权" });
    await user.click(cancel);
    expect(appSource.cancelAuthorization).toHaveBeenCalledOnce();
    expect(await screen.findByText("Google Drive 授权已取消")).toBeVisible();

    rejectConnect?.(
      Object.assign(new Error("authorization_cancelled"), { code: "authorization_cancelled" }),
    );
    await Promise.resolve();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not offer cancellation for the local Chrome identity flow", async () => {
    const user = userEvent.setup();
    const appSource = source({
      serverBrokerAvailable: vi.fn(async () => false),
      connect: vi.fn(() => new Promise<never>(() => undefined)),
    });
    render(<AppsView source={appSource} />);

    await user.click(await screen.findByRole("button", { name: "连接 Google Drive" }));
    expect(screen.queryByRole("button", { name: "取消授权" })).not.toBeInTheDocument();
  });

  it("surfaces a non-cancellation failure after a cancel request", async () => {
    const user = userEvent.setup();
    let rejectConnect!: (reason?: unknown) => void;
    const connect = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectConnect = reject;
        }),
    );
    const appSource = source({ connect, cancelAuthorization: vi.fn(async () => true) });
    render(<AppsView source={appSource} />);

    await user.click(await screen.findByRole("button", { name: "连接 Google Drive" }));
    await user.click(await screen.findByRole("button", { name: "取消授权" }));
    rejectConnect(new Error("network failed"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Apps 授权失败");
  });

  it("restores the cancel action when the broker reports that commit already started", async () => {
    const user = userEvent.setup();
    const connect = vi.fn(() => new Promise<never>(() => undefined));
    const appSource = source({ connect, cancelAuthorization: vi.fn(async () => false) });
    render(<AppsView source={appSource} />);

    await user.click(await screen.findByRole("button", { name: "连接 Google Drive" }));
    await user.click(await screen.findByRole("button", { name: "取消授权" }));

    expect(await screen.findByText("Google Drive 授权已进入提交阶段，无法取消")).toBeVisible();
    expect(screen.getByRole("button", { name: "取消授权" })).toBeEnabled();
  });
});
