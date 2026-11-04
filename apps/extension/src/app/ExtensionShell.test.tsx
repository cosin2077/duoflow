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

it("uses the shared back header for extension subpages", async () => {
  const user = userEvent.setup();
  const { container } = render(
    <ExtensionShell
      defaultView="chat"
      chat={<textarea aria-label="草稿" />}
      runs={<p>任务列表</p>}
      source={<p>页面源码</p>}
      requestedView="source"
    />,
  );
  expect(container.querySelector(".wa-r9-sub-header")).toHaveTextContent("页面源码");
  await user.click(screen.getByRole("button", { name: "返回对话" }));
  expect(screen.queryByText("页面源码")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "草稿" })).toBeVisible();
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
  const chat = <textarea aria-label="草稿" />;
  const runs = <p>任务列表</p>;
  const view = render(
    <ExtensionShell defaultView="chat" chat={chat} runs={runs} source={<p>页面源码</p>} />,
  );
  await user.type(screen.getByRole("textbox", { name: "草稿" }), "保留当前任务的草稿");
  view.rerender(
    <ExtensionShell
      defaultView="chat"
      requestedView="runs"
      chat={chat}
      runs={runs}
      source={<p>页面源码</p>}
    />,
  );
  expect(screen.getByText("任务列表")).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "草稿" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "返回对话" }));
  expect(screen.getByRole("textbox", { name: "草稿" })).toHaveValue("保留当前任务的草稿");
});

it("keeps the retired tab strip out of the accessibility tree", () => {
  const { container } = render(
    <ExtensionShell
      defaultView="chat"
      chat={<p>聊天</p>}
      runs={<p>运行</p>}
      source={<p>代码</p>}
    />,
  );
  expect(screen.queryByRole("navigation", { name: "Web Assist 导航" })).not.toBeInTheDocument();
  expect(container.querySelector("nav")).toHaveAttribute("hidden");
});

it("keeps chat actions in the single header and opens history from the title", async () => {
  const user = userEvent.setup();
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
  expect(container.querySelector(".wa-chat-header .wa-header-actions")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "新建会话" })).toBeVisible();
  expect(screen.getByRole("button", { name: "更多对话操作" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "会话标题：打开历史与重命名" }));
  expect(screen.getByRole("dialog", { name: "历史会话" })).toBeVisible();
});
