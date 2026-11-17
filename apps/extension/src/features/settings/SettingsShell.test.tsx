import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyPublicSettingsSnapshotPatch,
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
  let current = initial;
  return {
    load: vi.fn(async () => current),
    patch: vi.fn(async (patch) => {
      current = applyPublicSettingsSnapshotPatch(current, patch);
      return current;
    }),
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
  it("confirms page dismissal with cancel focused and waits for every queued save", async () => {
    const source = sourceFor();
    const first = deferred<ReturnType<typeof snapshot>>();
    const second = deferred<ReturnType<typeof snapshot>>();
    vi.mocked(source.patch)
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onDismissPage = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={onClose} onDismissPage={onDismissPage} />);
    await screen.findByText("模型已配置");
    await user.click(screen.getByRole("checkbox", { name: "显示使用统计" }));
    await user.click(screen.getByRole("checkbox", { name: "桌面通知" }));
    await user.click(screen.getByRole("button", { name: "关闭本页 Web Assist" }));
    const confirm = await screen.findByRole("alertdialog", { name: "关闭本页 Web Assist" });
    await waitFor(() => expect(screen.getByRole("button", { name: "取消" })).toHaveFocus());
    expect(confirm).toHaveTextContent("正在运行的任务继续执行");
    await user.click(screen.getByRole("button", { name: "确认关闭本页" }));
    expect(onDismissPage).not.toHaveBeenCalled();
    first.resolve(snapshot());
    await waitFor(() => expect(source.patch).toHaveBeenCalledTimes(2));
    expect(onDismissPage).not.toHaveBeenCalled();
    second.resolve(snapshot());
    await waitFor(() => expect(onDismissPage).toHaveBeenCalledOnce());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("cancels page dismissal and requires a failed save to succeed before dismissal", async () => {
    const source = sourceFor();
    vi.mocked(source.patch)
      .mockRejectedValueOnce(new Error("private failure"))
      .mockResolvedValueOnce(snapshot());
    const onDismissPage = vi.fn();
    const user = userEvent.setup();
    render(
      <SettingsShell source={source} onClose={() => undefined} onDismissPage={onDismissPage} />,
    );
    await screen.findByText("模型已配置");
    await user.click(screen.getByRole("button", { name: "关闭本页 Web Assist" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onDismissPage).not.toHaveBeenCalled();
    await user.click(screen.getByRole("checkbox", { name: "显示使用统计" }));
    await screen.findByRole("button", { name: "重试保存" });
    await user.click(screen.getByRole("button", { name: "关闭本页 Web Assist" }));
    await user.click(screen.getByRole("button", { name: "重试保存并关闭本页" }));
    await waitFor(() => expect(onDismissPage).toHaveBeenCalledOnce());
    expect(source.patch).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("private failure")).toBeNull();
  });

  it("previews opacity before saving and restores it when saving fails", async () => {
    const source = sourceFor();
    const preview = vi.fn();
    vi.mocked(source.patch).mockRejectedValueOnce(new Error("storage unavailable"));
    render(<SettingsShell source={source} onClose={() => undefined} onOpacityPreview={preview} />);
    const slider = await screen.findByRole("slider", { name: "面板不透明度" });
    fireEvent.change(slider, { target: { value: "60" } });
    expect(preview).toHaveBeenLastCalledWith(60);
    expect(source.patch).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(await screen.findByRole("alert")).toHaveTextContent("页面设置保存失败");
    expect(preview).toHaveBeenLastCalledWith(100);
    expect(slider).toHaveValue("100");
    await userEvent.setup().click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith(60));
    expect(slider).toHaveValue("60");
  });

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
    expect(onClose).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: /^确认关闭$/u }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("hides density controls and exposes the trusted entry", async () => {
    const source = sourceFor();
    render(<SettingsShell source={source} onClose={() => undefined} />);

    expect(await screen.findByRole("button", { name: "打开完整设置" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "紧凑" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "中等" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "宽松" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "打开完整设置" }));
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

  it("reports when the trusted settings action has no available opener", async () => {
    const source = sourceFor();
    delete source.openTrustedSettings;
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={() => undefined} />);

    await user.click(await screen.findByRole("button", { name: "打开完整设置" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("无法打开完整设置，请重试");
  });

  it("keeps the save label accurate while a patch is pending and after it fails", async () => {
    const source = sourceFor();
    const patch = deferred<ReturnType<typeof snapshot>>();
    vi.mocked(source.patch).mockImplementationOnce(() => patch.promise);
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={() => undefined} />);

    await user.click(await screen.findByRole("checkbox", { name: "显示使用统计" }));
    await waitFor(() => expect(source.patch).toHaveBeenCalledOnce());
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("正在保存");
    expect(status).not.toHaveTextContent("已保存");

    patch.reject(new Error("storage unavailable"));
    await waitFor(() => expect(status).toHaveTextContent("保存失败"));
    expect(status).not.toHaveTextContent("已保存");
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

    await user.click(await screen.findByRole("checkbox", { name: "显示使用统计" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("checkbox", { name: "显示 Agent 操作指针" }));
    expect(patch).toHaveBeenCalledTimes(1);

    const compact = snapshot();
    compact.capabilities.showUsageStats = true;
    first.resolve(compact);
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));

    second.reject(new Error("server-secret"));
    expect(await screen.findByRole("alert")).toHaveTextContent("页面设置保存失败，请重试");
    expect(screen.queryByText("server-secret")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "显示使用统计" })).toBeChecked();

    await user.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(3));
    const retried = snapshot();
    retried.capabilities.showUsageStats = true;
    retried.capabilities.agentOperationPointerEnabled = true;
    retry.resolve(retried);
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "显示 Agent 操作指针" })).toBeChecked(),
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
  it("blurs editors first, closes only the top confirmation on Escape and persists don't-remind", async () => {
    let current = snapshot();
    const source = sourceFor(current);
    source.load = vi.fn(async () => current);
    source.patch = vi.fn(async (patch) => {
      current = { ...current, agent: { ...current.agent, ...patch.agent } };
      return current;
    });
    const onClose = vi.fn();
    const user = userEvent.setup();
    const view = render(<SettingsShell source={source} onClose={onClose} />);
    const editor = await screen.findByRole("combobox", { name: "历史消息显示" });
    editor.focus();
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(editor).not.toHaveFocus();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "页面设置" }), { key: "Escape" });
    const confirm = await screen.findByRole("alertdialog", { name: "确认关闭设置" });
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "页面设置" }), { key: "Escape" });
    await user.click(await screen.findByRole("button", { name: "不再提醒" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(current.agent.skipSettingsCloseConfirmation).toBe(true);
    view.unmount();
    render(<SettingsShell source={source} onClose={onClose} />);
    await screen.findByText("模型已配置");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "页面设置" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  it("keeps the confirmation open when don't-remind saving fails and closes after retry succeeds", async () => {
    const source = sourceFor();
    vi.mocked(source.patch)
      .mockRejectedValueOnce(new Error("private failure"))
      .mockResolvedValueOnce({
        ...snapshot(),
        agent: { ...snapshot().agent, skipSettingsCloseConfirmation: true },
      });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={onClose} />);
    await screen.findByText("模型已配置");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "页面设置" }), { key: "Escape" });
    await user.click(await screen.findByRole("button", { name: "不再提醒" }));
    await screen.findByRole("button", { name: "重试保存并关闭" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText("private failure")).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试保存并关闭" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
  it("allows closing after a trusted-settings launch failure without inventing a failed save", async () => {
    const source = sourceFor();
    source.openTrustedSettings = vi.fn(async () => {
      throw new Error("launch failed");
    });
    const close = vi.fn();
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={close} />);
    await user.click(await screen.findByRole("button", { name: "打开完整设置" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法打开完整设置");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "页面设置" }), { key: "Escape" });
    expect(screen.queryByRole("button", { name: "重试保存并关闭" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: /^确认关闭$/u }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("switches the interface mode", async () => {
    const source = sourceFor();
    const user = userEvent.setup();
    render(<SettingsShell source={source} onClose={vi.fn()} />);
    await screen.findByText("模型已配置");
    expect(screen.getByRole("button", { name: "完整面板" })).toBeVisible();
    const miniButton = screen.getByRole("button", { name: "迷你助手" });
    expect(miniButton).toBeVisible();
    expect(screen.queryByText("所有网页都改用这种界面")).toBeNull();
    await user.click(miniButton);
    expect(source.patch).toHaveBeenCalledWith({ agent: { uiMode: "mini" } });
    const fieldset = screen.getByRole("group", { name: "界面模式" });
    expect(within(fieldset).getByText("所有网页都改用这种界面")).toBeVisible();
  });
});
