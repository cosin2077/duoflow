import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "./MessageList";

afterEach(cleanup);

function message(role: "user" | "assistant", content: string) {
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role,
    content,
    createdAt: 1,
    updatedAt: 1,
  });
}

function renderList(
  messages: ReturnType<typeof message>[],
  props: Partial<Parameters<typeof MessageList>[0]> = {},
) {
  return render(<MessageList messages={messages} {...props} />);
}

describe("message list actions", () => {
  it("measures rendered text rather than margin overflow and labels long-message controls", async () => {
    const range = document.createRange();
    let textHeight = 22;
    Object.defineProperty(range, "getBoundingClientRect", {
      value: () => ({ height: textHeight }),
    });
    const createRange = vi.spyOn(document, "createRange").mockReturnValue(range);
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 180,
    });
    try {
      const short = message("assistant", "短回复");
      const view = renderList([short]);
      expect(screen.queryByRole("button", { name: "收起长消息" })).not.toBeInTheDocument();
      textHeight = 350;
      view.rerender(<MessageList messages={[message("assistant", "需要折叠的多行长回复")]} />);
      const toggle = screen.getByRole("button", { name: "收起长消息" });
      expect(toggle).toHaveTextContent("收起长消息");
      await userEvent.click(toggle);
      expect(screen.getByRole("button", { name: "展开长消息" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    } finally {
      createRange.mockRestore();
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "scrollHeight", descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    }
  });
  it("hides the edit pencil when no onEdit is wired", () => {
    renderList([message("user", "第一轮"), message("assistant", "好的")]);
    expect(screen.queryByRole("button", { name: "编辑这条消息" })).not.toBeInTheDocument();
    // Regenerate without a handler stays hidden as well.
    expect(screen.queryByRole("button", { name: "重新生成这条回复" })).not.toBeInTheDocument();
  });

  it("shows edit and regenerate for user messages in the reference order", () => {
    renderList([message("user", "第一轮")], {
      onEdit: vi.fn(async () => true),
      onRegenerate: vi.fn(async () => true),
    });
    const actions = screen.getByRole("group", { name: "消息操作" });
    const labels = within(actions)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    // Reference image order: pencil, copy, regenerate, then the timestamp.
    expect(labels).toEqual(["编辑这条消息", "复制这条消息", "重新生成这条回复"]);
    expect(actions.lastElementChild).toHaveClass("wa-message-time");
  });

  it("locks edit and regenerate while the run is streaming", () => {
    renderList([message("user", "第一轮")], {
      streaming: true,
      onEdit: vi.fn(async () => true),
      onRegenerate: vi.fn(async () => true),
    });
    const pencil = screen.getByRole("button", { name: "编辑这条消息" });
    expect(pencil).toBeDisabled();
    expect(pencil).toHaveAttribute("title", "请先停止任务再编辑");
    const regenerate = screen.getByRole("button", { name: "重新生成这条回复" });
    expect(regenerate).toBeDisabled();
    expect(regenerate).toHaveAttribute("title", "请先停止任务再重新生成");
  });

  it("locks edit and regenerate while stopping", () => {
    renderList([message("user", "第一轮")], {
      stopping: true,
      onEdit: vi.fn(async () => true),
      onRegenerate: vi.fn(async () => true),
    });
    expect(screen.getByRole("button", { name: "编辑这条消息" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重新生成这条回复" })).toBeDisabled();
  });

  it("invokes onRegenerate with the clicked message", async () => {
    const onRegenerate = vi.fn(async () => true);
    const only = message("user", "第一轮");
    renderList([only], { onRegenerate });
    await userEvent.setup().click(screen.getByRole("button", { name: "重新生成这条回复" }));
    expect(onRegenerate).toHaveBeenCalledExactlyOnceWith(only);
  });

  it("shows the truncation hint for the edited message", async () => {
    const onEdit = vi.fn(async () => true);
    renderList(
      [
        message("user", "第一轮"),
        message("assistant", "回复"),
        message("user", "第二轮"),
        message("assistant", "回复二"),
      ],
      { onEdit },
    );
    await userEvent.setup().click(screen.getAllByRole("button", { name: "编辑这条消息" })[0]!);
    expect(screen.getByText("保存后将丢弃这条之后的 3 条消息并重新生成")).toBeInTheDocument();
  });
});
