import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { ConversationPermission } from "./ConversationPermission";

afterEach(cleanup);
it("shows each permission mode and its consequences", async () => {
  const user = userEvent.setup();
  render(<ConversationPermission mode="guarded" onChange={async () => undefined} />);
  await user.click(screen.getByRole("button", { name: "会话运行权限：按需确认" }));
  expect(screen.getByRole("menuitemradio", { name: "只读" })).toHaveTextContent("仅允许读取");
  expect(screen.getByRole("menuitemradio", { name: "按需确认" })).toHaveTextContent(
    "提交、写入和代码需确认",
  );
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);
  expect(screen.getByRole("menuitemradio", { name: "跟随全局设置" })).toHaveTextContent(
    "使用插件设置中的运行权限",
  );
  expect(screen.getByRole("menuitemradio", { name: "自动执行" })).toHaveTextContent(
    "部分原生能力仍需确认",
  );
});

it("does not use a media play triangle for the autonomous mode", async () => {
  // R3-A/Q2: "▷" read as play/pause; the autonomous entry must not render a Play triangle.
  const user = userEvent.setup();
  const { container } = render(
    <ConversationPermission mode="autonomous" onChange={async () => undefined} />,
  );
  const trigger = screen.getByRole("button", { name: "会话运行权限：自动执行" });
  expect(trigger.querySelector("svg")).not.toBeNull();
  expect(trigger.querySelector("svg")).not.toHaveAttribute(
    "class",
    expect.stringContaining("lucide-play"),
  );
  await user.click(trigger);
  const autonomous = screen.getByRole("menuitemradio", { name: "自动执行" });
  expect(autonomous.querySelectorAll("svg.lucide-play")).toHaveLength(0);
  expect(container).toBeTruthy();
});
