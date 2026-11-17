import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SidePanelSettingsLayout } from "./SidePanelSettingsLayout";

afterEach(cleanup);

function renderLayout(overrides: Partial<Parameters<typeof SidePanelSettingsLayout>[0]> = {}) {
  const props: Parameters<typeof SidePanelSettingsLayout>[0] = {
    children: <p>设置内容</p>,
    flow: createRef<HTMLDivElement>(),
    category: "model",
    onCategory: vi.fn(),
    showAdvanced: false,
    onAdvanced: vi.fn(),
    onError: vi.fn(),
    saveStatus: <span>自动保存</span>,
    ...overrides,
  };
  return { ...render(<SidePanelSettingsLayout {...props} />), props };
}

describe("SidePanelSettingsLayout actions", () => {
  it("returns to the workbench through the provided close path", () => {
    const onBackToWorkbench = vi.fn();
    renderLayout({ onBackToWorkbench });

    fireEvent.click(screen.getByRole("button", { name: "返回工作台" }));

    expect(onBackToWorkbench).toHaveBeenCalledOnce();
  });

  it("shows the full settings entry error when its existing callback rejects", async () => {
    const onOpenFullSettings = vi.fn().mockRejectedValue(new Error("open failed"));
    const onError = vi.fn();
    renderLayout({ onOpenFullSettings, onError });

    fireEvent.click(screen.getByRole("button", { name: "在新标签页打开完整设置" }));

    await waitFor(() => expect(onError).toHaveBeenCalledWith("无法打开完整设置，请重试"));
  });

  it("omits the workbench action until a real callback is provided", () => {
    renderLayout();

    expect(screen.queryByRole("button", { name: "返回工作台" })).toBeNull();
  });
});
