import "@testing-library/jest-dom/vitest";

import { ShortcutSettingsSchema } from "@web-assist/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ShortcutsView } from "./ShortcutsView";

afterEach(cleanup);

const baseSettings = ShortcutSettingsSchema.parse({});

describe("ShortcutsView browser commands [WA-012]", () => {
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

    expect(await screen.findByText("打开 Web Assist 侧栏")).toBeInTheDocument();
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
