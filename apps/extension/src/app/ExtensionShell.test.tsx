import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";

import { ExtensionShell } from "./ExtensionShell";

afterEach(cleanup);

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
