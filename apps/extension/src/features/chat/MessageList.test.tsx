import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
      expect(screen.queryByRole("button", { name: "展开全文" })).not.toBeInTheDocument();
      textHeight = 520;
      view.rerender(<MessageList messages={[message("assistant", "需要折叠的多行长回复")]} />);
      const toggle = screen.getByRole("button", { name: "展开全文" });
      expect(toggle).toHaveTextContent("展开全文");
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(toggle).toHaveAttribute("aria-controls");
      expect(view.container.querySelector(".wa-message-content-wrap")).toHaveClass("is-collapsed");
      expect(view.container.querySelector(".wa-message-content-inner")).toHaveStyle({
        maxHeight: "300px",
      });
      await userEvent.click(toggle);
      expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute("aria-expanded", "true");
      // Expanding animates toward the measured height (scrollHeight is mocked at 180px)…
      const inner = () =>
        view.container.querySelector<HTMLElement>(".wa-message-content-inner")?.style.maxHeight;
      expect(inner()).toBe("180px");
      // …then the cap is dropped entirely, so late-arriving images cannot be clipped by a
      // stale max-height.
      await waitFor(() => expect(inner()).toBe(""));
    } finally {
      createRange.mockRestore();
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "scrollHeight", descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    }
  });
  it("skips the long-message measurement entirely while streaming", async () => {
    const range = document.createRange();
    const getBoundingClientRect = vi.fn(() => ({ height: 520 }));
    Object.defineProperty(range, "getBoundingClientRect", { value: getBoundingClientRect });
    const createRange = vi.spyOn(document, "createRange").mockReturnValue(range);
    try {
      // Streaming re-renders per delta; a forced layout per delta measured nothing, because the
      // only reachable conclusion was `setLong(false)`.
      const view = renderList([message("assistant", "正在生成的回复")], { streaming: true });
      expect(getBoundingClientRect).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "展开全文" })).not.toBeInTheDocument();

      // Once the stream settles the same content is measured for real.
      view.rerender(<MessageList messages={[message("assistant", "正在生成的回复")]} />);
      expect(getBoundingClientRect).toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "展开全文" })).toBeInTheDocument();
    } finally {
      createRange.mockRestore();
    }
  });

  it("follows the newest content while streaming and stops once the user scrolls up", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 1_000,
    });
    try {
      const first = message("assistant", "第一段");
      const view = renderList([first], { streaming: true });
      const boundary = screen.getByTestId("message-scroll-boundary");
      Object.defineProperty(boundary, "clientHeight", { configurable: true, value: 200 });
      boundary.scrollTop = 800;

      // Streaming must keep pinning the view to the bottom while the reader is following.
      view.rerender(<MessageList messages={[{ ...first, content: "第一段，继续" }]} streaming />);
      expect(boundary.scrollTop).toBe(1_000);

      // Scrolling up detaches the follow so an incoming delta cannot yank the reader back down.
      boundary.scrollTop = 100;
      await act(async () => {
        boundary.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
      view.rerender(
        <MessageList messages={[{ ...first, content: "第一段，继续，再来一段" }]} streaming />,
      );
      expect(boundary.scrollTop).toBe(100);
    } finally {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "scrollHeight", descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    }
  });

  it("preserves a reader's detached position when streaming ends until a new follow request", async () => {
    const first = message("assistant", "正在生成的回复");
    const view = renderList([first], { streaming: true, followRequest: 0 });
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 100;
    await act(async () => {
      boundary.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(boundary.scrollTop).toBe(100);

    view.rerender(<MessageList messages={[first]} streaming={false} followRequest={0} />);
    expect(boundary.scrollTop).toBe(100);

    view.rerender(<MessageList messages={[first]} streaming={false} followRequest={1} />);
    expect(boundary.scrollTop).toBe(1_000);
  });

  it("counts messages arriving while detached and clears the count on return", async () => {
    const first = message("assistant", "已读回复");
    const next = message("assistant", "未读回复");
    const view = renderList([first]);
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 0;
    fireEvent.scroll(boundary);

    view.rerender(<MessageList messages={[first, next]} />);

    const button = screen.getByRole("button", { name: "1 条新消息，滚动到底部" });
    expect(button).toHaveClass("has-new-messages");
    await userEvent.click(button);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /新消息，滚动到底部/u })).not.toBeInTheDocument(),
    );
  });

  it("shows a dot for detached stream deltas and counts the reply when it settles", async () => {
    const user = message("user", "新请求");
    const assistant = message("assistant", "正在生成");
    const view = renderList([user]);
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 0;
    fireEvent.scroll(boundary);

    view.rerender(<MessageList messages={[user, assistant]} streaming />);
    expect(
      screen.getByRole("button", { name: "滚动到底部" }).querySelector(".wa-scroll-to-bottom-dot"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/新消息/u)).not.toBeInTheDocument();

    view.rerender(<MessageList messages={[user, assistant]} />);
    expect(screen.getByRole("button", { name: "1 条新消息，滚动到底部" })).toBeInTheDocument();
  });

  it("keeps the scroll-to-bottom action outside the scrolling element", async () => {
    const view = renderList([message("assistant", "回复")]);
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 0;
    fireEvent.scroll(boundary);

    const button = screen.getByRole("button", { name: "滚动到底部" });
    // An absolutely positioned child would scroll away with the content; it has to be a
    // sibling of the scroller inside a positioned wrapper instead.
    expect(boundary.contains(button)).toBe(false);
    expect(button.parentElement).toBe(boundary.parentElement);
    expect(boundary.parentElement).toHaveClass("wa-message-scroll-wrap");
    expect(view.container.querySelector(".wa-message-scroll-wrap")).toContainElement(button);
  });

  it("does not mark the message scroll container as a live region", () => {
    renderList([message("user", "第一轮"), message("assistant", "回复")]);
    const boundary = screen.getByTestId("message-scroll-boundary");
    // A live region over the whole transcript re-announces every message on each streamed token.
    expect(boundary).not.toHaveAttribute("aria-live");
  });

  it("hides the edit pencil when no onEdit is wired", () => {
    renderList([message("user", "第一轮"), message("assistant", "好的")]);
    expect(screen.queryByRole("button", { name: "编辑这条消息" })).not.toBeInTheDocument();
    // Regenerate without a handler stays hidden as well.
    expect(screen.queryByRole("button", { name: "重新生成这条回复" })).not.toBeInTheDocument();
  });

  it("hides body actions for an assistant trace with no response text", () => {
    const traceOnly = CanonicalMessageSchema.parse({
      ...message("assistant", ""),
      reasoning: "思考过程",
    });
    renderList([traceOnly], {
      onSpeak: vi.fn(),
      onRegenerate: vi.fn(async () => true),
      onFork: vi.fn(),
    });

    expect(screen.queryByRole("group", { name: "消息操作" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制这条消息" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "朗读这条消息" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新生成这条回复" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "从这条消息分叉" })).not.toBeInTheDocument();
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
    expect(pencil).toHaveAttribute("data-tip", "请先停止任务再编辑");
    const regenerate = screen.getByRole("button", { name: "重新生成这条回复" });
    expect(regenerate).toBeDisabled();
    expect(regenerate).toHaveAttribute("data-tip", "请先停止任务再重新生成");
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
