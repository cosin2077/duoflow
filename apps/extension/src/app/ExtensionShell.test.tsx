import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PageLayoutSettingsSchema } from "@web-assist/contracts";
import { afterEach, expect, it, vi } from "vitest";

import {
  PublicSettingsSnapshotSchema,
  type PublicShortcutSettings,
} from "../features/settings/public";
import { ExtensionShell } from "./ExtensionShell";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("toggles the page extension from the side-panel switch", async () => {
  const user = userEvent.setup();
  const snapshot = (extensionEnabled: boolean) =>
    PublicSettingsSnapshotSchema.parse({
      status: {
        providerConfigured: false,
        enhancedControlEnabled: false,
        companionEnabled: false,
        driveConfigured: false,
      },
      agent: {
        historyDisplayMode: "context",
        uiMode: "full",
        extensionEnabled,
        settingsDensity: "medium",
        desktopNotifications: true,
        skipSettingsCloseConfirmation: false,
      },
      capabilities: {
        showUsageStats: false,
        agentOperationPointerEnabled: true,
        agentOperationPointerPace: "normal",
      },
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
      } satisfies PublicShortcutSettings,
      pageLayout: PageLayoutSettingsSchema.parse({}),
    });
  const sendMessage = vi.fn(async (request: { id: string; method: string }) => ({
    version: 1,
    id: request.id,
    ok: true,
    value: snapshot(request.method === "settings.public.patch" ? false : true),
  }));
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<p>对话</p>}
      runs={<p>任务</p>}
      source={<p>源码</p>}
    />,
  );
  const power = await screen.findByRole("switch", { name: "关闭 Web Assist" });
  expect(power).toHaveAttribute("aria-checked", "true");
  await user.click(power);
  const switched = await screen.findByRole("switch", { name: "打开 Web Assist" });
  expect(switched).toHaveAttribute("aria-checked", "false");
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "settings.public.patch",
      params: { patch: { agent: { extensionEnabled: false } } },
    }),
  );
});

it("retains the current editor when viewing tasks and returning to chat", async () => {
  const user = userEvent.setup();
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<textarea aria-label="草稿" />}
      runs={<p>任务列表</p>}
      source={<p>页面源码</p>}
    />,
  );
  await user.type(screen.getByRole("textbox", { name: "草稿" }), "保留当前任务的草稿");
  await user.click(screen.getByRole("button", { name: "任务" }));
  expect(screen.getByText("任务列表")).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "草稿" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "对话" }));
  expect(screen.getByRole("textbox", { name: "草稿" })).toHaveValue("保留当前任务的草稿");
});

it("keeps 源码 behind 更多 instead of a top-level nav button", async () => {
  const user = userEvent.setup();
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<textarea aria-label="草稿" />}
      runs={<p>任务列表</p>}
      source={<p>页面源码</p>}
    />,
  );
  expect(screen.queryByRole("button", { name: "源码" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "更多" }));
  const sourceButton = screen.getByRole("button", { name: "源码" });
  expect(sourceButton).toBeVisible();
  await user.click(sourceButton);
  expect(screen.getByText("页面源码")).toBeVisible();
});

it("closes 更多 when Tab moves focus out of the menu", async () => {
  const user = userEvent.setup();
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<textarea aria-label="草稿" />}
      runs={<p>任务列表</p>}
      source={<p>页面源码</p>}
    />,
  );
  await user.click(screen.getByRole("button", { name: "更多" }));
  await user.tab();
  expect(screen.getByRole("button", { name: "源码" })).toHaveFocus();

  await user.tab();

  expect(screen.queryByRole("button", { name: "源码" })).not.toBeInTheDocument();
});

it("closes 更多 on blur that leaves the menu", async () => {
  const user = userEvent.setup();
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<textarea aria-label="草稿" />}
      runs={<p>任务列表</p>}
      source={<p>页面源码</p>}
    />,
  );
  await user.click(screen.getByRole("button", { name: "更多" }));
  const sourceButton = screen.getByRole("button", { name: "源码" });
  sourceButton.focus();

  fireEvent.blur(sourceButton, { relatedTarget: screen.getByRole("button", { name: "任务" }) });

  expect(screen.queryByRole("button", { name: "源码" })).not.toBeInTheDocument();
});

it("keeps 更多 open while focus moves inside the menu", async () => {
  const user = userEvent.setup();
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<textarea aria-label="草稿" />}
      runs={<p>任务列表</p>}
      source={<p>页面源码</p>}
    />,
  );
  const trigger = screen.getByRole("button", { name: "更多" });
  await user.click(trigger);
  const sourceButton = screen.getByRole("button", { name: "源码" });

  fireEvent.blur(trigger, { relatedTarget: sourceButton });

  expect(screen.getByRole("button", { name: "源码" })).toBeInTheDocument();
});
