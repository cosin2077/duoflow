import "@testing-library/jest-dom/vitest";

import { CanonicalMessageSchema, createId } from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeSubsequentDialogueImpact, MessageList } from "./MessageList";

afterEach(cleanup);

function message(role: "user" | "assistant" | "system", content: string) {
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

  it("expands and collapses long user messages locally without persisting collapsed state to the backend", async () => {
    const range = document.createRange();
    Object.defineProperty(range, "getBoundingClientRect", {
      value: () => ({ height: 520 }),
    });
    const createRange = vi.spyOn(document, "createRange").mockReturnValue(range);
    const onToggleMessageCollapsed = vi.fn(async () => true);
    try {
      renderList([message("user", "很长的用户指令内容")], { onToggleMessageCollapsed });
      const toggle = screen.getByRole("button", { name: "展开全文" });
      await userEvent.click(toggle);
      expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute("aria-expanded", "true");
      expect(onToggleMessageCollapsed).not.toHaveBeenCalled();
    } finally {
      createRange.mockRestore();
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
      speechPlayback: { state: undefined, toggle: vi.fn(), stop: vi.fn() },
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

describe("reply-level actions", () => {
  function parseStep(
    role: "user" | "assistant" | "system" | "tool",
    content: string,
    extra: Record<string, unknown> = {},
  ) {
    return CanonicalMessageSchema.parse({
      ...message(role === "tool" ? "assistant" : role, content),
      role,
      ...extra,
    });
  }

  it("renders one speaker and one action bar per reply, anchored after the last step", () => {
    const user1 = message("user", "帮我查询");
    const round1 = parseStep("assistant", "", {
      reasoning: "先想想",
      toolCalls: [{ id: "t1", name: "search", arguments: {} }],
    });
    const round2 = parseStep("assistant", "最终答案", { runOutcome: "success" });
    const view = renderList([user1, round1, round2], {
      onFork: vi.fn(),
      speechPlayback: { state: undefined, toggle: vi.fn(), stop: vi.fn() },
    });

    const items = [...view.container.querySelectorAll(".wa-message")];
    expect(items.map((item) => item.className)).toEqual([
      "wa-message wa-message-user",
      expect.stringContaining("wa-message-assistant"),
      expect.stringContaining("wa-message-assistant"),
    ]);
    const speakers = view.container.querySelectorAll(".wa-message-speaker");
    expect(speakers).toHaveLength(1);
    expect(speakers[0]).toHaveTextContent("Agent");
    expect(speakers[0]!.closest(".wa-message")).toBe(items[1]);
    const replyBars = view.container.querySelectorAll(".wa-message-assistant .wa-message-actions");
    expect(replyBars).toHaveLength(1);
    expect(replyBars[0]!.closest(".wa-message")).toBe(items[2]);
  });

  it("copies the whole reply text from the reply-level bar", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      const round1 = parseStep("assistant", "第一段");
      const round2 = parseStep("assistant", "最终答案", { runOutcome: "success" });
      const view = renderList([message("user", "问一下"), round1, round2]);
      const replyBar = view.container.querySelector<HTMLElement>(
        ".wa-message-assistant .wa-message-actions",
      )!;
      // userEvent 的指针序列在该按钮上不触发 onClick（同 bar 的 regenerate/speak 可以）；
      // fireEvent 直接触发 click，且已被同流程探针验证能到达 clipboard mock。
      fireEvent.click(within(replyBar).getByRole("button", { name: "复制这条消息" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("第一段\n\n最终答案"));
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it("keeps the reply bar after a trace/error-only trailing step and copies the whole reply", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      const round1 = parseStep("assistant", "先查一下", {
        toolCalls: [{ id: "t1", name: "search", arguments: {} }],
      });
      const round2 = parseStep("assistant", "", { runOutcome: "error", traceError: "上游限流" });
      const view = renderList([message("user", "问一下"), round1, round2]);
      const replyBar = view.container.querySelector<HTMLElement>(
        ".wa-message-assistant .wa-message-actions",
      )!;
      const items = [...view.container.querySelectorAll(".wa-message-assistant")];
      expect(replyBar.closest(".wa-message")).toBe(items[1]);
      fireEvent.click(within(replyBar).getByRole("button", { name: "复制这条消息" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("先查一下"));
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it("does not merge independent replies across a terminal runOutcome marker", () => {
    const a = parseStep("assistant", "回复A", { runOutcome: "success" });
    const b = parseStep("assistant", "回复B", { runOutcome: "success" });
    const view = renderList([message("user", "问一句"), a, b], {
      onFork: vi.fn(),
      speechPlayback: { state: undefined, toggle: vi.fn(), stop: vi.fn() },
    });
    const items = [...view.container.querySelectorAll(".wa-message-assistant")];
    const speakers = view.container.querySelectorAll(".wa-message-speaker");
    expect(speakers).toHaveLength(2);
    expect(speakers[0]!.closest(".wa-message")).toBe(items[0]);
    expect(speakers[1]!.closest(".wa-message")).toBe(items[1]);
    const replyBars = view.container.querySelectorAll(".wa-message-assistant .wa-message-actions");
    expect(replyBars).toHaveLength(2);
    expect(replyBars[0]!.closest(".wa-message")).toBe(items[0]);
    expect(replyBars[1]!.closest(".wa-message")).toBe(items[1]);
  });

  it("keeps the active reply intact across a background-tab outcome", () => {
    const round1 = parseStep("assistant", "", {
      toolCalls: [{ id: "t1", name: "search", arguments: {} }],
    });
    const background = parseStep("user", "后台任务已产出", { kind: "background-tab-outcome" });
    const round2 = parseStep("assistant", "继续的结论");
    const view = renderList([message("user", "问一句"), round1, background, round2]);
    const speakers = view.container.querySelectorAll(".wa-message-speaker");
    expect(speakers).toHaveLength(1);
    expect(speakers[0]!.closest(".wa-message")).toBe(
      view.container.querySelectorAll(".wa-message-assistant")[0],
    );
    const replyBars = view.container.querySelectorAll(".wa-message-assistant .wa-message-actions");
    expect(replyBars).toHaveLength(1);
    expect(replyBars[0]!.closest(".wa-message")).toBe(
      view.container.querySelectorAll(".wa-message-assistant")[1],
    );
  });

  it("keeps the active reply intact across an interleaved notice", () => {
    const round1 = parseStep("assistant", "", {
      toolCalls: [{ id: "notice-round", name: "write_file", arguments: {} }],
    });
    const notice = parseStep("system", "上一轮输出预算耗尽，请继续", {
      kind: "notice",
      noticeLevel: "warn",
    });
    const round2 = parseStep("assistant", "续写的内容");
    const view = renderList([message("user", "问一句"), round1, notice, round2]);
    const speakers = view.container.querySelectorAll(".wa-message-speaker");
    expect(speakers).toHaveLength(1);
    const replyBars = view.container.querySelectorAll(".wa-message-assistant .wa-message-actions");
    expect(replyBars).toHaveLength(1);
    expect(replyBars[0]!.closest(".wa-message")).toBe(
      view.container.querySelectorAll(".wa-message-assistant")[1],
    );
  });

  it("keeps the Agent speaker on a trace-only reply without an action bar", () => {
    const traceOnly = parseStep("assistant", "", { reasoning: "思考过程" });
    const view = renderList([traceOnly]);
    expect(view.container.querySelectorAll(".wa-message-speaker")).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "消息操作" })).not.toBeInTheDocument();
  });

  it("regenerate and fork from the reply bar target the reply anchor", async () => {
    const onRegenerate = vi.fn(async () => true);
    const onFork = vi.fn();
    const round1 = parseStep("assistant", "第一段");
    const round2 = parseStep("assistant", "最终答案", { runOutcome: "success" });
    const view = renderList([message("user", "问一下"), round1, round2], {
      onRegenerate,
      onFork,
    });
    const replyBar = view.container.querySelector<HTMLElement>(
      ".wa-message-assistant .wa-message-actions",
    )!;
    const user = userEvent.setup();
    await user.click(within(replyBar).getByRole("button", { name: "重新生成这条回复" }));
    expect(onRegenerate).toHaveBeenCalledExactlyOnceWith(round2);
    await user.click(within(replyBar).getByRole("button", { name: "从这条消息分叉" }));
    expect(onFork).toHaveBeenCalledExactlyOnceWith(round2);
  });

  it("speaks the whole reply text from the reply bar", async () => {
    const toggle = vi.fn();
    const round1 = parseStep("assistant", "先查一下", {
      toolCalls: [{ id: "t1", name: "search", arguments: {} }],
    });
    const round2 = parseStep("assistant", "", { runOutcome: "error", traceError: "上游限流" });
    renderList([message("user", "问一下"), round1, round2], {
      speechPlayback: { state: undefined, toggle, stop: vi.fn() },
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "朗读这条消息" }));
    expect(toggle).toHaveBeenCalledExactlyOnceWith(round1.id, "先查一下");
  });

  it("hides the assistant reply action bar while the current reply is still running", () => {
    const runningStep = parseStep("assistant", "我来在后台标签页打开 Google 并搜索。", {
      toolCalls: [{ id: "open-1", name: "open_tab", arguments: { url: "https://google.com" } }],
    });
    const view = renderList([message("user", "后台打开 google"), runningStep], {
      streaming: true,
      onRegenerate: vi.fn(),
      onFork: vi.fn(),
    });
    expect(view.container.querySelector(".wa-message-assistant .wa-message-actions")).toBeNull();

    view.rerender(
      <MessageList
        messages={[message("user", "后台打开 google"), runningStep]}
        streaming={false}
        onRegenerate={vi.fn()}
        onFork={vi.fn()}
      />,
    );
    expect(
      view.container.querySelector(".wa-message-assistant .wa-message-actions"),
    ).not.toBeNull();
  });

  it("folds tool results across interleaved background outcomes and omits actions on tool rows", () => {
    const step = parseStep("assistant", "我来在后台打开 Google。", {
      toolCalls: [
        {
          id: "open-1",
          name: "open_tab",
          arguments: { url: "https://www.google.com", instruction: "搜索哈基米", wait: true },
        },
      ],
    });
    const background = parseStep("user", "后台任务完成 · `www.google.com`：结果", {
      kind: "background-tab-outcome",
    });
    const toolResult = parseStep("tool", '{"status":"completed"}', {
      toolResult: {
        toolCallId: "open-1",
        name: "open_tab",
        status: "completed",
        outputTrust: "cross-tab",
        result: '{"status":"completed"}',
      },
    });
    const orphanTool = parseStep("tool", '{"status":"orphan"}', {
      toolResult: {
        toolCallId: "missing-call",
        name: "open_tab",
        status: "completed",
        outputTrust: "cross-tab",
        result: '{"status":"orphan"}',
      },
    });
    const view = renderList(
      [message("user", "后台打开 google"), step, background, toolResult, orphanTool],
      { onRegenerate: vi.fn() },
    );

    const standaloneToolRows = view.container.querySelectorAll(".wa-message-tool");
    expect(standaloneToolRows).toHaveLength(1);
    expect(standaloneToolRows[0]?.querySelector(".wa-message-actions")).toBeNull();

    const bgRow = view.container.querySelector(".wa-message-background-task");
    expect(bgRow).not.toBeNull();
    expect(
      within(bgRow as HTMLElement).queryByRole("button", { name: "重新生成这条回复" }),
    ).toBeNull();
  });

  it("hides internal runtime system nudges while keeping notice banners visible", () => {
    const internalSystem = message(
      "system",
      "相同工具调用连续失败三次。先检查错误和目标状态，下一步必须换方法。",
    );
    const notice = parseStep(
      "system",
      "相同工具调用持续失败，本次运行已停止。请检查目标状态后再继续。",
      {
        kind: "notice",
        noticeLevel: "warn",
      },
    );
    renderList([message("user", "继续"), internalSystem, notice]);
    expect(
      screen.queryByText("相同工具调用连续失败三次。先检查错误和目标状态，下一步必须换方法。"),
    ).toBeNull();
    expect(
      screen.getByText("相同工具调用持续失败，本次运行已停止。请检查目标状态后再继续。"),
    ).toBeVisible();
  });

  it("allows dismissing error and warning notices and marks non-latest errors as historical", async () => {
    const user = userEvent.setup();
    const onDismissNotice = vi.fn(async () => true);
    const errorNotice = parseStep(
      "system",
      "请求失败：Provider stream error: 1301 系统检测到敏感内容。",
      {
        kind: "notice",
        noticeLevel: "error",
      },
    );
    const warnNotice = parseStep("system", "助手未返回任何内容", {
      kind: "notice",
      noticeLevel: "warn",
    });
    const followUp = message("user", "继续");

    renderList([errorNotice, warnNotice, followUp], { onDismissNotice });

    const errorAlert = screen.getByRole("alert");
    expect(errorAlert).toHaveClass("is-historical");
    expect(errorAlert).toHaveTextContent("1301 系统检测到敏感内容。");
    expect(errorAlert).not.toHaveTextContent("Provider stream error:");

    await user.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(onDismissNotice).toHaveBeenCalledWith(errorNotice);

    await user.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(onDismissNotice).toHaveBeenCalledWith(warnNotice);
  });

  it("snaps to bottom again when streaming finishes and footer actions expand height", () => {
    const userMsg = message("user", "分析页面");
    const reply = message("assistant", "这是最终分析结果。");
    const view = renderList([userMsg, reply], { streaming: true, onRegenerate: vi.fn() });
    const boundary = screen.getByTestId("message-scroll-boundary");
    let scrollHeight = 600;
    Object.defineProperty(boundary, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(boundary, "clientHeight", {
      configurable: true,
      get: () => 400,
    });
    boundary.scrollTop = 600;

    // Streaming finishes and footer action bar increases scrollHeight while message object stays identical.
    scrollHeight = 648;
    view.rerender(
      <MessageList
        messages={[userMsg, reply]}
        streaming={false}
        onRegenerate={vi.fn()}
        conversationKey="conv-1"
      />,
    );

    expect(boundary.scrollTop).toBe(648);
  });

  it("remembers each conversation's reading position across conversation switches even with followRequest=0", async () => {
    window.sessionStorage.clear();
    const convA = [message("user", "问题 A"), message("assistant", "回复 A")];
    const convB = [message("user", "问题 B"), message("assistant", "回复 B")];

    const view = renderList(convA, { conversationKey: "conv-a", followRequest: 0 });
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_500 },
      clientHeight: { configurable: true, value: 400 },
    });

    // User scrolls up to read earlier part of conv-a.
    boundary.scrollTop = 260;
    fireEvent.scroll(boundary);
    expect(boundary.scrollTop).toBe(260);

    // Switch to conv-b: conv-b starts at bottom by default.
    view.rerender(<MessageList messages={convB} conversationKey="conv-b" followRequest={0} />);
    expect(boundary.scrollTop).toBe(1_500);

    // Scroll conv-b to a different reading position.
    boundary.scrollTop = 620;
    fireEvent.scroll(boundary);

    // Switch back to conv-a via a transient empty loading frame, then populated messages.
    view.rerender(<MessageList messages={[]} conversationKey="conv-a" followRequest={0} />);
    view.rerender(<MessageList messages={convA} conversationKey="conv-a" followRequest={0} />);
    expect(boundary.scrollTop).toBe(260);

    // Switch back to conv-b: restores 620.
    view.rerender(<MessageList messages={convB} conversationKey="conv-b" followRequest={0} />);
    expect(boundary.scrollTop).toBe(620);

    // Unmount and remount (e.g. closing/reopening sidepanel): restores from sessionStorage.
    view.unmount();
    const remounted = renderList(convA, { conversationKey: "conv-a", followRequest: 0 });
    const boundaryAfterRemount = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundaryAfterRemount, {
      scrollHeight: { configurable: true, value: 1_500 },
      clientHeight: { configurable: true, value: 400 },
    });
    remounted.rerender(
      <MessageList messages={[...convA]} conversationKey="conv-a" followRequest={0} />,
    );
    expect(boundaryAfterRemount.scrollTop).toBe(260);
  });

  it("computes subsequent dialogue impact while ignoring notices and system messages", () => {
    const u1 = message("user", "问题一");
    const a1 = message("assistant", "回复一");
    const sys = message("system", "系统提示");
    const u2 = message("user", "问题二");
    const a2 = message("assistant", "回复二");

    // Single turn: neither user nor assistant has subsequent dialogue
    expect(computeSubsequentDialogueImpact([u1, a1], u1)).toEqual({
      hasSubsequentDialogue: false,
      subsequentCount: 0,
      subsequentUserTurns: 0,
    });
    expect(computeSubsequentDialogueImpact([u1, a1, sys], a1)).toEqual({
      hasSubsequentDialogue: false,
      subsequentCount: 0,
      subsequentUserTurns: 0,
    });

    // Multi-turn: earlier assistant and earlier user both impact later turns
    expect(computeSubsequentDialogueImpact([u1, a1, sys, u2, a2], a1)).toEqual({
      hasSubsequentDialogue: true,
      subsequentCount: 2,
      subsequentUserTurns: 1,
    });
    expect(computeSubsequentDialogueImpact([u1, a1, sys, u2, a2], u1)).toEqual({
      hasSubsequentDialogue: true,
      subsequentCount: 2,
      subsequentUserTurns: 1,
    });
    // Latest turn in multi-turn conversation: no subsequent dialogue
    expect(computeSubsequentDialogueImpact([u1, a1, u2, a2], u2)).toEqual({
      hasSubsequentDialogue: false,
      subsequentCount: 0,
      subsequentUserTurns: 0,
    });
    expect(computeSubsequentDialogueImpact([u1, a1, u2, a2], a2)).toEqual({
      hasSubsequentDialogue: false,
      subsequentCount: 0,
      subsequentUserTurns: 0,
    });
  });

  it("requires confirmation before regenerating an earlier reply with subsequent dialogue, and offers lossless fork", async () => {
    const user = userEvent.setup();
    const u1 = message("user", "第一问");
    const a1 = message("assistant", "第一答");
    const u2 = message("user", "第二问");
    const a2 = message("assistant", "第二答");
    const onRegenerate = vi.fn();
    const onFork = vi.fn();

    renderList([u1, a1, u2, a2], { onRegenerate, onFork });

    // Order of regenerate buttons: [u1, a1, u2, a2]
    const regenButtons = screen.getAllByRole("button", { name: "重新生成这条回复" });
    expect(regenButtons).toHaveLength(4);
    const [u1Regen, a1Regen, u2Regen, a2Regen] = regenButtons;
    if (!u1Regen || !a1Regen || !u2Regen || !a2Regen) {
      throw new Error("Expected 4 regenerate buttons");
    }

    // Latest reply (a2) and latest user turn (u2) regenerate immediately without modal
    await user.click(a2Regen);
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    expect(onRegenerate).toHaveBeenLastCalledWith(a2);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await user.click(u2Regen);
    expect(onRegenerate).toHaveBeenCalledTimes(2);
    expect(onRegenerate).toHaveBeenLastCalledWith(u2);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    // Earlier reply (a1) opens confirmation dialog
    await user.click(a1Regen);
    const alertDialog = screen.getByRole("alertdialog", { name: "确认重新生成？" });
    expect(alertDialog).toHaveTextContent("2 条后续对话内容");
    expect(onRegenerate).toHaveBeenCalledTimes(2);

    // Cancel keeps everything intact
    await user.click(within(alertDialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onRegenerate).toHaveBeenCalledTimes(2);

    // Re-open and choose lossless fork
    await user.click(a1Regen);
    const forkDialog = screen.getByRole("alertdialog", { name: "确认重新生成？" });
    await user.click(within(forkDialog).getByRole("button", { name: "从此处分叉" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onFork).toHaveBeenCalledTimes(1);
    expect(onFork).toHaveBeenCalledWith(a1);
    expect(onRegenerate).toHaveBeenCalledTimes(2);

    // Re-open and confirm destructive regeneration
    await user.click(a1Regen);
    const confirmDialog = screen.getByRole("alertdialog", { name: "确认重新生成？" });
    await user.click(within(confirmDialog).getByRole("button", { name: "丢弃并重新生成" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onRegenerate).toHaveBeenCalledTimes(3);
    expect(onRegenerate).toHaveBeenLastCalledWith(a1);

    // Earlier user message (u1) also requires confirmation (without fork option)
    await user.click(u1Regen);
    const userRegenDialog = screen.getByRole("alertdialog", { name: "确认重新生成？" });
    expect(
      within(userRegenDialog).queryByRole("button", { name: "从此处分叉" }),
    ).not.toBeInTheDocument();
    await user.click(within(userRegenDialog).getByRole("button", { name: "丢弃并重新生成" }));
    expect(onRegenerate).toHaveBeenCalledTimes(4);
    expect(onRegenerate).toHaveBeenLastCalledWith(u1);
  });

  it("requires confirmation before saving edits to an earlier user message with subsequent turns", async () => {
    const user = userEvent.setup();
    const u1 = message("user", "旧问题一");
    const a1 = message("assistant", "回复一");
    const u2 = message("user", "后续问题二");
    const a2 = message("assistant", "回复二");
    const onEdit = vi.fn();

    renderList([u1, a1, u2, a2], { onEdit });

    const [firstEditButton] = screen.getAllByRole("button", { name: "编辑这条消息" });
    if (!firstEditButton) throw new Error("Expected edit button");
    await user.click(firstEditButton);
    const textarea = screen.getByLabelText("编辑消息");
    await user.clear(textarea);
    await user.type(textarea, "改写后的问题一");
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));

    const alertDialog = screen.getByRole("alertdialog", { name: "确认保存并重新生成？" });
    expect(alertDialog).toHaveTextContent("2 条后续对话内容");
    expect(onEdit).not.toHaveBeenCalled();

    // Cancel keeps editor open with user's draft intact
    await user.click(within(alertDialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("编辑消息")).toHaveValue("改写后的问题一");

    // Submit again and confirm
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));
    const confirmDialog = screen.getByRole("alertdialog", { name: "确认保存并重新生成？" });
    await user.click(within(confirmDialog).getByRole("button", { name: "丢弃并保存" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith(u1, "改写后的问题一");
  });

  it("does not attach a spinning waiting-for-model trace to an earlier completed reply during a follow-up turn", () => {
    const u1 = message("user", "第一轮问题");
    const a1 = message("assistant", "第一轮已完成回复");
    const u2 = message("user", "第二轮追问");

    renderList([u1, a1, u2], { streaming: true });
    expect(screen.queryByText("等待模型响应")).not.toBeInTheDocument();

    // Once the new assistant reply starts streaming plain text (no reasoning/toolCalls),
    // no spinning waiting-for-model trace should stay above the text.
    const a2 = message("assistant", "第二轮正在流式输出的回复");
    renderList([u1, a1, u2, a2], { streaming: true });
    expect(screen.queryByText("等待模型响应")).not.toBeInTheDocument();
  });
});
