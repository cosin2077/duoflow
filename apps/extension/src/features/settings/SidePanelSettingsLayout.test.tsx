import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SidePanelSettingsLayout, settingsCategories } from "./SidePanelSettingsLayout";

afterEach(cleanup);

function renderLayout(overrides: Partial<Parameters<typeof SidePanelSettingsLayout>[0]> = {}) {
  const props: Parameters<typeof SidePanelSettingsLayout>[0] = {
    children: <p>设置内容</p>,
    flow: createRef<HTMLDivElement>(),
    category: "model",
    onCategory: vi.fn(),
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

describe("SidePanelSettingsLayout four-tab navigation", () => {
  it("renders exactly the four side panel tabs with their display labels", () => {
    renderLayout();
    const nav = screen.getByRole("navigation", { name: "设置分类" });

    expect(settingsCategories.map(([key]) => key)).toEqual([
      "model",
      "agent",
      "extensions",
      "services",
    ]);
    expect(nav.querySelectorAll("button[data-category]")).toHaveLength(4);
    for (const label of ["模型", "安全", "指令", "通用"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
  });

  it("marks only the active tab as current and reports category changes", () => {
    const onCategory = vi.fn();
    renderLayout({ category: "agent", onCategory });
    const nav = screen.getByRole("navigation", { name: "设置分类" });

    expect(nav.querySelector('[data-category="agent"]')).toHaveAttribute("aria-current", "page");
    expect(nav.querySelector('[data-category="model"]')).not.toHaveAttribute("aria-current");
    expect(nav.querySelector('[data-category="agent"]')).toHaveAttribute("tabindex", "0");
    expect(nav.querySelector('[data-category="model"]')).toHaveAttribute("tabindex", "-1");

    fireEvent.click(screen.getByRole("button", { name: "指令" }));

    expect(onCategory).toHaveBeenCalledWith("extensions");
  });

  it("folds legacy categories into the closest visible tab", () => {
    const { rerender, props } = renderLayout({ category: "interaction" });
    const nav = screen.getByRole("navigation", { name: "设置分类" });

    expect(nav.querySelector('[data-category="services"]')).toHaveAttribute("aria-current", "page");

    rerender(<SidePanelSettingsLayout {...props} category="overview" />);
    expect(nav.querySelector('[data-category="model"]')).toHaveAttribute("aria-current", "page");

    rerender(<SidePanelSettingsLayout {...props} category="tasks" />);
    expect(nav.querySelector('[data-category="services"]')).toHaveAttribute("aria-current", "page");
  });

  it("moves focus with arrow, Home and End keys", () => {
    const onCategory = vi.fn();
    renderLayout({ category: "model", onCategory });
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    const model = screen.getByRole("button", { name: "模型" });

    model.focus();
    fireEvent.keyDown(model, { key: "ArrowRight" });
    expect(onCategory).toHaveBeenLastCalledWith("agent");

    fireEvent.keyDown(model, { key: "End" });
    expect(onCategory).toHaveBeenLastCalledWith("services");

    fireEvent.keyDown(model, { key: "Home" });
    expect(onCategory).toHaveBeenLastCalledWith("model");

    fireEvent.keyDown(model, { key: "ArrowLeft", altKey: true });
    expect(onCategory).toHaveBeenCalledTimes(3);
    expect(nav).toBeTruthy();
  });
});

describe("SidePanelSettingsLayout heading and footer", () => {
  it("shows the version only when supplied", () => {
    const { rerender, props } = renderLayout();
    expect(screen.queryByText(/^v\d/)).toBeNull();

    rerender(<SidePanelSettingsLayout {...props} version="0.87.9" />);
    expect(screen.getByText("v0.87.9")).toBeTruthy();
  });

  it("keeps the advanced disclosure in Options", () => {
    renderLayout();
    expect(screen.queryByRole("switch", { name: "显示高级选项" })).toBeNull();
  });

  it("announces where settings are stored and the build version in the footer", () => {
    renderLayout({ version: "0.97.52" });

    expect(screen.getByText("设置保存在本机浏览器")).toBeTruthy();
    expect(screen.getByText("v0.97.52")).toBeTruthy();
  });

  it("expands the sleek AI config bar on focus and submits prompts or quick chips", () => {
    const onAskAgentConfig = vi.fn();
    renderLayout({ onAskAgentConfig });

    const input = screen.getByPlaceholderText("告诉 Agent 想怎么改配置…");
    fireEvent.focus(input);
    expect(screen.getByText("支持随时撤销")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "开启用量+静音" }));
    expect(onAskAgentConfig).toHaveBeenCalledWith("帮我开启用量总览并关闭完成提示音");

    fireEvent.change(input, { target: { value: "关掉页面操作指针" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAskAgentConfig).toHaveBeenCalledWith("关掉页面操作指针");
  });
});
