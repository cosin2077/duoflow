import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ShortcutSettingsSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ShortcutsView } from "./ShortcutsView";

afterEach(cleanup);

const baseSettings = ShortcutSettingsSchema.parse({});

describe("ShortcutsView browser commands [WA-012]", () => {
  it("saves a configurable page maximize shortcut through the normal settings path", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <ShortcutsView
        settings={baseSettings}
        onSave={onSave}
        commandsSource={{ getAll: async () => [] }}
      />,
    );
    const shortcut = screen.getByRole("textbox", { name: "页面最大化快捷键" });
    expect(shortcut).toHaveValue("alt+shift+m");
    await user.clear(shortcut);
    await user.type(shortcut, "ctrl+shift+m");
    await user.tab();
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ maximizePanel: "ctrl+shift+m" }),
    );
  });
  it("shows current Chrome command bindings and links to chrome://extensions/shortcuts", async () => {
    const commandsSource = {
      getAll: vi.fn(async () => [
        { name: "_execute_action", description: "打开 Web Assist 侧栏", shortcut: "Alt+Shift+W" },
        { name: "toggle-agent", description: "打开或关闭页面 Web Assist", shortcut: "Alt+Shift+A" },
        { name: "open-side-panel", description: "打开 Web Assist Side Panel", shortcut: "" },
      ]),
    };
    const onOpenChromeShortcuts = vi.fn();
    const user = userEvent.setup();
    render(
      <ShortcutsView
        settings={baseSettings}
        onSave={vi.fn()}
        commandsSource={commandsSource}
        onOpenChromeShortcuts={onOpenChromeShortcuts}
      />,
    );

    expect(await screen.findByText("打开扩展弹窗/面板")).toBeInTheDocument();
    expect(screen.queryByText("_execute_action")).not.toBeInTheDocument();
    expect(screen.getByText("Alt+Shift+W")).toBeInTheDocument();
    expect(screen.getByText("未设置")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "在 Chrome 中修改快捷键" }));
    expect(onOpenChromeShortcuts).toHaveBeenCalledOnce();
  });

  it("falls back to a hint when Chrome reports no commands", async () => {
    render(
      <ShortcutsView
        settings={baseSettings}
        onSave={vi.fn()}
        commandsSource={{ getAll: async () => [] }}
      />,
    );

    expect(await screen.findByText(/建议键被占用/u)).toBeInTheDocument();
  });
});
