import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createId } from "@web-assist/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createMemoryArtifactSource } from "../features/artifacts/source";
import { ChatShell } from "../features/chat/ChatShell";
import { ConversationDraftController } from "../features/chat/draft-controller";
import { createMemoryConversationDraftSource } from "../features/chat/draft-source";
import { ExtensionShell } from "./ExtensionShell";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("opens 源码 workspace from a direct nav tab", async () => {
  const user = userEvent.setup();
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<textarea aria-label="草稿" />}
      runs={<p>任务列表</p>}
      source={<p>页面源码</p>}
    />,
  );
  const sourceTab = screen.getByRole("button", { name: "源码" });
  expect(sourceTab).toBeVisible();
  await user.click(sourceTab);
  expect(screen.getByText("页面源码")).toBeVisible();
});

it("does not keep a power toggle in the navigation bar", () => {
  render(
    <ExtensionShell
      defaultView="chat"
      chat={<p>对话</p>}
      runs={<p>任务</p>}
      source={<p>源码</p>}
    />,
  );
  expect(screen.queryByRole("switch")).not.toBeInTheDocument();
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

it("provides four named icon tabs and one settings entry", () => {
  const { container } = render(
    <ExtensionShell
      defaultView="chat"
      chat={<p>聊天</p>}
      runs={<p>运行</p>}
      source={<p>代码</p>}
    />,
  );
  expect(screen.getAllByRole("button", { name: "打开设置" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "对话" })).toHaveAttribute("aria-current", "page");
  expect(container.querySelectorAll("nav > button")).toHaveLength(4);
  expect(container.querySelector("nav > button span")).toBeNull();
});

it("ports chat actions beside the tabs and opens history from the title", async () => {
  const { container } = render(
    <ExtensionShell
      defaultView="chat"
      chat={
        <ChatShell
          conversationId={createId("conversation")}
          draftController={
            new ConversationDraftController(
              createMemoryConversationDraftSource(),
              createMemoryArtifactSource(),
            )
          }
          variant="sidepanel"
          title="## 页面摘要"
          messages={[]}
          status="created"
          onSend={vi.fn()}
          onClose={vi.fn()}
          onToggleMaximized={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      }
      runs={<p>运行</p>}
      source={<p>源码</p>}
    />,
  );
  const nav = screen.getByRole("navigation");
  expect(nav).toContainElement(screen.getByRole("button", { name: "新建会话" }));
  expect(nav).toContainElement(screen.getByRole("button", { name: "历史" }));
  expect(screen.getAllByRole("button", { name: "打开设置" })).toHaveLength(1);
  expect(container.querySelector(".wa-chat-header .wa-header-actions")).toBeNull();
  expect(
    [...nav.querySelectorAll(".wa-header-actions > button, .wa-header-actions > div > button")].map(
      (button) => button.getAttribute("aria-label"),
    ),
  ).toEqual(["新建会话", "历史", "更多对话操作"]);
  await userEvent.setup().click(screen.getByRole("button", { name: "会话标题：打开历史与重命名" }));
  expect(screen.getByRole("dialog", { name: "工作台" })).toBeVisible();
});
