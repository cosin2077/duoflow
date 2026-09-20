import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type PublicSettingsPatch,
  PublicSettingsSnapshotSchema,
  type PublicSettingsSource,
} from "./public";
import { SettingsShell } from "./SettingsShell";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function snapshot() {
  return PublicSettingsSnapshotSchema.parse({
    status: {
      providerConfigured: true,
      enhancedControlEnabled: false,
      companionEnabled: false,
      driveConfigured: false,
    },
    agent: { historyDisplayMode: "context", settingsDensity: "medium", desktopNotifications: true },
    capabilities: { showUsageStats: false },
    shortcuts: {
      panel: "a",
      translate: "alt+t",
      highlight: "alt+y",
      note: "alt+n",
      screenshot: "alt+s",
      screenshotMode: "page",
      highlightEngine: "mark",
      highlightColor: "yellow",
      noteColor: "blue",
    },
    pageLayout: {},
  });
}

function sourceFor(initial = snapshot()): PublicSettingsSource {
  return {
    load: vi.fn(async () => initial),
    patch: vi.fn(async () => initial),
    openTrustedSettings: vi.fn(async () => undefined),
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("SettingsShell", () => {
  it("renders safe same-page controls and closes through Escape", async () => {
    const source = sourceFor();
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(<SettingsShell source={source} onClose={onClose} />);

    const dialog = await screen.findByRole("dialog", { name: "页面设置" });
    expect(screen.getByText("模型已配置")).toBeVisible();
    expect(screen.queryByText(/provider-secret|server-secret|search-secret/)).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "显示使用统计" }));
    expect(source.patch).toHaveBeenCalledWith({ capabilities: { showUsageStats: true } });
    const pointer = screen.getByRole("checkbox", { name: "显示 Agent 操作指针" });
    expect(pointer).toBeChecked();
    await user.click(pointer);
    expect(source.patch).toHaveBeenCalledWith({
      capabilities: { agentOperationPointerEnabled: false },
    });

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("applies a display setting immediately and exposes the trusted entry", async () => {
    const source = sourceFor();
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={() => undefined} />);

    await user.click(await screen.findByRole("button", { name: "紧凑" }));
    expect(source.patch).toHaveBeenCalledWith({ agent: { settingsDensity: "compact" } });
    await user.click(screen.getByRole("button", { name: "打开完整设置" }));
    expect(source.openTrustedSettings).toHaveBeenCalledOnce();
  });

  it("uses an explicit trusted settings callback without invoking the source fallback", async () => {
    const source = sourceFor();
    const onOpenTrustedSettings = vi.fn();
    const user = userEvent.setup();
    render(
      <SettingsShell
        source={source}
        onClose={() => undefined}
        onOpenTrustedSettings={onOpenTrustedSettings}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "打开完整设置" }));
    expect(onOpenTrustedSettings).toHaveBeenCalledOnce();
    expect(source.openTrustedSettings).not.toHaveBeenCalled();
  });

  it("shows a save error and retries the last patch", async () => {
    const source = sourceFor();
    const patch = vi
      .mocked(source.patch)
      .mockRejectedValueOnce(new Error("provider-secret"))
      .mockResolvedValueOnce(snapshot());
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={() => undefined} />);

    await user.click(await screen.findByRole("checkbox", { name: "显示使用统计" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("页面设置保存失败，请重试");
    expect(screen.queryByText("provider-secret")).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  });

  it("serializes interleaved patches and retries only the failed patch", async () => {
    const initial = snapshot();
    const first = deferred<ReturnType<typeof snapshot>>();
    const second = deferred<ReturnType<typeof snapshot>>();
    const retry = deferred<ReturnType<typeof snapshot>>();
    const source = sourceFor(initial);
    const patch = vi.fn(async (_input: PublicSettingsPatch) => initial);
    patch
      .mockImplementationOnce(async () => first.promise)
      .mockImplementationOnce(async () => second.promise)
      .mockImplementationOnce(async () => retry.promise);
    source.patch = patch;
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={() => undefined} />);

    await user.click(await screen.findByRole("button", { name: "紧凑" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "宽松" }));
    expect(patch).toHaveBeenCalledTimes(1);

    const compact = snapshot();
    compact.agent.settingsDensity = "compact";
    first.resolve(compact);
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));

    second.reject(new Error("server-secret"));
    expect(await screen.findByRole("alert")).toHaveTextContent("页面设置保存失败，请重试");
    expect(screen.queryByText("server-secret")).toBeNull();
    expect(screen.getByRole("button", { name: "紧凑" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(3));
    const spacious = snapshot();
    spacious.agent.settingsDensity = "spacious";
    retry.resolve(spacious);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "宽松" })).toHaveAttribute("aria-pressed", "true"),
    );
  });

  it("ignores a late load result from a previous source", async () => {
    const first = deferred<ReturnType<typeof snapshot>>();
    const second = deferred<ReturnType<typeof snapshot>>();
    const firstSource = sourceFor();
    firstSource.load = vi.fn(async () => first.promise);
    const secondSource = sourceFor();
    secondSource.load = vi.fn(async () => second.promise);
    const view = render(<SettingsShell source={firstSource} onClose={() => undefined} />);

    await waitFor(() => expect(firstSource.load).toHaveBeenCalledOnce());
    view.rerender(<SettingsShell source={secondSource} onClose={() => undefined} />);
    await waitFor(() => expect(secondSource.load).toHaveBeenCalledOnce());

    const current = snapshot();
    current.status.providerConfigured = false;
    second.resolve(current);
    expect(await screen.findByText("模型未配置")).toBeVisible();

    first.resolve(snapshot());
    await Promise.resolve();
    expect(screen.getByText("模型未配置")).toBeVisible();
  });
});
