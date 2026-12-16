import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationPermission } from "./ConversationPermission";

afterEach(cleanup);
it("shows each permission mode and its consequences", async () => {
  const user = userEvent.setup();
  render(<ConversationPermission mode="guarded" onChange={async () => undefined} />);
  const trigger = screen.getByRole("button", { name: "会话运行权限：按需确认" });
  expect(trigger).toHaveTextContent("按需确认");
  expect(trigger.querySelector(".lucide-shield")).not.toBeNull();
  expect(trigger).not.toHaveAttribute("title");
  expect(trigger).not.toHaveAttribute("data-tip");
  await user.click(trigger);
  expect(screen.getByRole("menuitemradio", { name: "只读" })).toHaveAttribute(
    "aria-description",
    "仅允许读取，不修改页面或数据",
  );
  expect(screen.getByRole("menuitemradio", { name: "按需确认" })).toHaveAttribute(
    "aria-description",
    "浏览与普通交互直接执行；提交、写入和代码需确认",
  );
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);
  // Each option now shows its consequence directly, alongside the accessible description.
  expect(screen.getByRole("menuitemradio", { name: "只读" })).toHaveTextContent(
    "仅允许读取，不修改页面或数据",
  );
  expect(
    screen.getByRole("menuitemradio", { name: "按需确认" }).querySelector(".lucide-check"),
  ).not.toBeNull();
  expect(
    screen.getByRole("menuitemradio", { name: "只读" }).querySelector(".lucide-check"),
  ).toBeNull();
  expect(screen.getByRole("menuitemradio", { name: "跟随全局设置" })).toHaveAttribute(
    "aria-description",
    "使用插件设置中的运行权限",
  );
  expect(screen.getByRole("menuitemradio", { name: "自动执行" })).toHaveAttribute(
    "aria-description",
    "允许主 Agent 自动执行提交、写入和代码；部分原生能力仍需确认",
  );
});

it("explains why the side-panel permission control is disabled before model connection", () => {
  render(
    <ConversationPermission
      mode="guarded"
      disabled
      disabledDescription="请先连接模型后再设置会话权限。"
      onChange={vi.fn(async () => {})}
    />,
  );
  const trigger = screen.getByRole("button", { name: /会话运行权限/u });
  expect(trigger).toBeDisabled();
  expect(trigger).toHaveAttribute("aria-description", "请先连接模型后再设置会话权限。");
});

it("uses the read-only icon for a read-only conversation", () => {
  render(<ConversationPermission mode="read_only" onChange={async () => undefined} />);
  const trigger = screen.getByRole("button", { name: "会话运行权限：只读" });
  expect(trigger.querySelector(".lucide-eye")).not.toBeNull();
});

it("does not use a media play triangle for the autonomous mode", async () => {
  // R3-A/Q2: "▷" read as play/pause; the autonomous entry must not render a Play triangle.
  const user = userEvent.setup();
  const { container } = render(
    <ConversationPermission mode="autonomous" onChange={async () => undefined} />,
  );
  const trigger = screen.getByRole("button", { name: "会话运行权限：自动执行" });
  expect(trigger.querySelector(".lucide-zap")).not.toBeNull();
  expect(trigger.querySelector("svg")).not.toHaveAttribute(
    "class",
    expect.stringContaining("lucide-play"),
  );
  await user.click(trigger);
  const autonomous = screen.getByRole("menuitemradio", { name: "自动执行" });
  expect(autonomous.querySelectorAll("svg.lucide-play")).toHaveLength(0);
  expect(container).toBeTruthy();
});

it("marks overridden conversation modes with state attributes while keeping follow-global neutral", () => {
  const { container, rerender } = render(
    <ConversationPermission effectiveMode="autonomous" onChange={async () => undefined} />,
  );
  const root = container.querySelector(".wa-permission-control");
  expect(root).not.toHaveClass("is-override");
  expect(root).not.toHaveAttribute("data-permission-mode");

  for (const mode of ["read_only", "guarded", "autonomous"] as const) {
    rerender(<ConversationPermission mode={mode} onChange={async () => undefined} />);
    expect(root).toHaveClass("is-override");
    expect(root).toHaveAttribute("data-permission-mode", mode);
  }
});

it.each([
  ["read_only", "只读"],
  ["guarded", "按需确认"],
  ["autonomous", "自动执行"],
] as const)(
  "keeps the trigger aligned with follow-global while surfacing the inherited %s mode in tooltip and menu",
  async (effectiveMode, expectedLabel) => {
    render(
      <ConversationPermission effectiveMode={effectiveMode} onChange={async () => undefined} />,
    );
    const trigger = screen.getByRole("button", { name: "会话运行权限：跟随全局设置" });
    expect(trigger).toHaveTextContent("跟随全局");
    expect(trigger.querySelector(".lucide-settings")).not.toBeNull();
    expect(trigger).toHaveAttribute("aria-description", expect.stringContaining("当前生效："));
    expect(trigger).toHaveAttribute("data-tip", expect.stringContaining("当前："));
    expect(trigger).not.toHaveAttribute("title");
    await userEvent.setup().click(trigger);
    const followGlobal = screen.getByRole("menuitemradio", { name: "跟随全局设置" });
    expect(followGlobal).toHaveAttribute("aria-checked", "true");
    expect(followGlobal.querySelector(".lucide-settings")).not.toBeNull();
    expect(followGlobal).toHaveTextContent(expectedLabel);
  },
);
