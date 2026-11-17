import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MiniHud } from "./MiniHud";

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

const baseProps: ComponentProps<typeof MiniHud> = {
  messages: [message("user", "总结这一页"), message("assistant", "**要点** 三条")],
  running: false,
  stopping: false,
  launcher: { x: 1000, y: 600 },
  draft: "",
  approvalPending: false,
  onDraftChange: vi.fn(),
  onSubmit: vi.fn(),
  onStop: vi.fn(),
  onExpandPanel: vi.fn(),
  onMaximizePanel: vi.fn(),
  onExpandForApproval: vi.fn(),
};

function setup(overrides: Partial<ComponentProps<typeof MiniHud>> = {}) {
  // baseProps 的 vi.fn 是模块级共享实例，逐个用例重置，避免调用计数跨用例累积。
  for (const value of Object.values(baseProps)) {
    if (typeof value === "function" && "mockClear" in value) value.mockClear();
  }
  const props = { ...baseProps, ...overrides };
  render(<MiniHud {...props} />);
  return props;
}

describe("MiniHud", () => {
  it("switches to the multiline card when wrapped text needs two lines even after resize", () => {
    // jsdom 不做布局：把 textarea 的 scrollHeight 与 clientHeight 都模拟为两行内容所需
    // 高度（40px，line-height 20px），即 resizeComposerTextarea 已把高度调到刚好容纳
    // 内容后的贴合状态。旧实现在渲染期比较 scrollHeight > clientHeight + 2 —— 贴合后
    // 永远为 false，输入条被钉在 44px 胶囊上，两行文本纵向溢出被裁切。
    const proto = HTMLTextAreaElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "scrollHeight");
    const clientDescriptor = Object.getOwnPropertyDescriptor(proto, "clientHeight");
    Object.defineProperty(proto, "scrollHeight", {
      configurable: true,
      get() {
        return 40;
      },
    });
    Object.defineProperty(proto, "clientHeight", {
      configurable: true,
      get() {
        return 40;
      },
    });
    try {
      const longDraft = "开弦弓村，比如我一个外省人，想去定居，应该怎么做？想买宅基地，能实现吗？";
      setup({ draft: longDraft });
      const input = screen.getByRole("textbox", { name: "给 Agent 的指令" });
      expect(input.closest(".mini-composer")).toHaveAttribute("data-multiline");
    } finally {
      if (descriptor) Object.defineProperty(proto, "scrollHeight", descriptor);
      else delete (proto as { scrollHeight?: unknown }).scrollHeight;
      if (clientDescriptor) Object.defineProperty(proto, "clientHeight", clientDescriptor);
      else delete (proto as { clientHeight?: unknown }).clientHeight;
    }
  });

  it("keeps the compact pill while the draft fits one line", () => {
    const proto = HTMLTextAreaElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "scrollHeight");
    const clientDescriptor = Object.getOwnPropertyDescriptor(proto, "clientHeight");
    Object.defineProperty(proto, "scrollHeight", {
      configurable: true,
      get() {
        return 20;
      },
    });
    Object.defineProperty(proto, "clientHeight", {
      configurable: true,
      get() {
        return 20;
      },
    });
    try {
      setup({ draft: "你好" });
      const input = screen.getByRole("textbox", { name: "给 Agent 的指令" });
      expect(input.closest(".mini-composer")).not.toHaveAttribute("data-multiline");
    } finally {
      if (descriptor) Object.defineProperty(proto, "scrollHeight", descriptor);
      else delete (proto as { scrollHeight?: unknown }).scrollHeight;
      if (clientDescriptor) Object.defineProperty(proto, "clientHeight", clientDescriptor);
      else delete (proto as { clientHeight?: unknown }).clientHeight;
    }
  });

  it("renders only user and assistant text", () => {
    setup();
    expect(screen.getByText("总结这一页")).toBeInTheDocument();
    expect(screen.getByText("要点")).toBeInTheDocument();
    // R8 #16: 迷你条右侧按钮是 设置 + 展开为窗口，不再有重复的「切换到完整面板」。
    expect(screen.getByRole("button", { name: "展开为窗口" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "切换到完整面板" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "拖动迷你助手" })).toBeInTheDocument();
  });

  it("renders only the tail of a long transcript", () => {
    const messages = Array.from({ length: 20 }, (_, index) =>
      message(index % 2 === 0 ? "user" : "assistant", `第 ${index} 条`),
    );
    setup({ messages });
    // A 360px floating card shows the recent turns; parsing all 20 per streaming delta is waste.
    expect(screen.getByText("第 19 条")).toBeInTheDocument();
    expect(screen.getByText("第 14 条")).toBeInTheDocument();
    expect(screen.queryByText("第 13 条")).not.toBeInTheDocument();
    expect(screen.queryByText("第 0 条")).not.toBeInTheDocument();
  });

  it("hides an empty answer and hands the empty-chevron click to the input (R8 #13)", async () => {
    setup({ messages: [] });
    expect(screen.getByLabelText("迷你助手", { selector: ".mini-answer" })).not.toBeVisible();
    const toggle = screen.getByRole("button", { name: "折叠答案区" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.setup().click(toggle);
    // 没有内容可展开：点击聚焦输入框，aria-expanded 不变（不是「点了只翻图标」）。
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveFocus();
  });

  it("hands focus to the input when the HUD has nothing to expand (R8 #13)", async () => {
    const { rerender } = render(<MiniHud {...baseProps} messages={[]} />);
    const toggle = screen.getByRole("button", { name: "折叠答案区" });
    await userEvent.setup().click(toggle);
    // 没有内容可展开：点击不改变展开状态，而是聚焦输入框。
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveFocus();
    // 有消息后恢复正常的折叠/展开行为。
    rerender(<MiniHud {...baseProps} messages={[message("user", "第一问")]} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "折叠答案区" }));
    expect(screen.getByRole("button", { name: "展开答案区" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("submits on Enter and keeps Shift+Enter as newline", async () => {
    const props = setup({ draft: "继续" });
    const input = screen.getByRole("textbox", { name: "给 Agent 的指令" });
    const user = userEvent.setup();
    await user.click(input);
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(props.onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
  });

  it("places the input row before the toolbar and opens settings from its button", async () => {
    const onOpenSettings = vi.fn();
    setup({ onOpenSettings });
    const composer = document.querySelector(".mini-composer");
    const controls = Array.from(composer?.children ?? []);
    const inputRowIndex = controls.findIndex((element) =>
      element.classList.contains("mini-input-row"),
    );
    const toolbarIndex = controls.findIndex((element) =>
      element.classList.contains("mini-toolbar"),
    );
    const inputRow = controls[inputRowIndex];
    const toolbar = controls[toolbarIndex];
    expect(inputRowIndex).toBeGreaterThanOrEqual(0);
    expect(inputRowIndex).toBeLessThan(toolbarIndex);
    expect(inputRow?.querySelector(".mini-input")).not.toBeNull();
    expect(toolbar?.querySelector(".mini-collapse")).not.toBeNull();
    expect(toolbar?.querySelector('[aria-label="设置"]')).not.toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "设置" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("shows stop only while running and calls it once", async () => {
    setup();
    expect(screen.queryByRole("button", { name: "停止任务" })).toBeNull();
    cleanup();
    const props = setup({ running: true });
    await userEvent.setup().click(screen.getByRole("button", { name: "停止任务" }));
    expect(props.onStop).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "确认停止" }));
    expect(props.onStop).toHaveBeenCalledTimes(1);
  });

  it("opens confirmation before stopping for every running task", async () => {
    const props = setup({ running: true });
    await userEvent.setup().click(screen.getByRole("button", { name: "停止任务" }));
    expect(screen.getByText("停止当前任务？")).toBeInTheDocument();
    expect(props.onStop).not.toHaveBeenCalled();

    await userEvent.setup().click(screen.getByRole("button", { name: "继续运行" }));
    expect(screen.queryByText("停止当前任务？")).not.toBeInTheDocument();
    expect(props.onStop).not.toHaveBeenCalled();

    await userEvent.setup().click(screen.getByRole("button", { name: "停止任务" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "确认停止" }));
    expect(props.onStop).toHaveBeenCalledOnce();
  });

  it("collapses the answer area and toggles the control label", async () => {
    const props = setup();
    await userEvent.setup().click(screen.getByRole("button", { name: "折叠答案区" }));
    expect(screen.getByLabelText("迷你助手", { selector: ".mini-answer" })).not.toBeVisible();
    expect(screen.getByTestId("mini-collapse-dot")).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "展开答案区" })).toBeInTheDocument();
    expect(props.onExpandPanel).not.toHaveBeenCalled();
  });

  it("reflects shared expanded state and reports reset of a saved position", async () => {
    const onExpandedChange = vi.fn();
    const onPositionChange = vi.fn();
    const { rerender } = render(
      <MiniHud
        {...baseProps}
        expanded={false}
        position={{ left: 150, bottom: 100 }}
        onExpandedChange={onExpandedChange}
        onPositionChange={onPositionChange}
      />,
    );
    expect(screen.getByLabelText("迷你助手", { selector: ".mini-answer" })).not.toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "展开答案区" }));
    expect(onExpandedChange).toHaveBeenCalledWith(true);
    rerender(
      <MiniHud
        {...baseProps}
        expanded
        position={{ left: 150, bottom: 100 }}
        onExpandedChange={onExpandedChange}
        onPositionChange={onPositionChange}
      />,
    );
    expect(screen.getByLabelText("迷你助手", { selector: ".mini-answer" })).toBeVisible();
    await userEvent.setup().dblClick(screen.getByRole("button", { name: "拖动迷你助手" }));
    expect(onPositionChange).toHaveBeenCalledWith(null);
  });

  it("flags unseen output that arrives while collapsed", () => {
    const { rerender } = render(
      <MiniHud {...baseProps} messages={[message("user", "总结这一页")]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "折叠答案区" }));
    rerender(
      <MiniHud
        {...baseProps}
        messages={[message("user", "总结这一页"), message("assistant", "新的结论")]}
      />,
    );
    expect(screen.getByTestId("mini-collapse-dot")).not.toHaveAttribute("hidden");
  });

  it("switches back to the window mode from the maximize control", async () => {
    const onMaximizePanel = vi.fn();
    const onExpandPanel = vi.fn();
    setup({ onMaximizePanel, onExpandPanel });
    // R8 #16: 最大化按钮是唯一的完整面板入口，aria-label 明确为「展开为窗口」。
    const maximize = screen.getByRole("button", { name: "展开为窗口" });
    expect(maximize.querySelector("svg")).toHaveClass("lucide-maximize-2");
    await userEvent.setup().click(maximize);
    expect(onMaximizePanel).toHaveBeenCalledOnce();
    expect(onExpandPanel).not.toHaveBeenCalled();
  });

  it("keeps settings reachable and shows the idle placeholder", async () => {
    const onOpenSettings = vi.fn();
    setup({ onOpenSettings, draft: "" });
    expect(screen.getByPlaceholderText("让 Agent 帮你操作这个页面…")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "设置" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("nudges the saved position with arrow keys and respects the shift step", () => {
    const onPositionChange = vi.fn();
    setup({ position: { left: 200, bottom: 100 }, onPositionChange });
    const drag = screen.getByRole("button", { name: "拖动迷你助手" });
    fireEvent.keyDown(drag, { key: "ArrowLeft" });
    expect(onPositionChange).toHaveBeenLastCalledWith({ left: 192, bottom: 100 });
    fireEvent.keyDown(drag, { key: "ArrowUp", shiftKey: true });
    expect(onPositionChange).toHaveBeenLastCalledWith({ left: 192, bottom: 132 });
    fireEvent.keyDown(drag, { key: "a" });
    expect(onPositionChange).toHaveBeenCalledTimes(2);
  });

  it("marks the running state for the glow animation", () => {
    setup({ running: true });
    expect(document.querySelector("[data-mini-hud]")).toHaveAttribute("data-running", "");
  });

  it("ignores Enter while an IME composition is active", () => {
    const onSubmit = vi.fn();
    setup({ draft: "继续", onSubmit });
    const input = screen.getByRole("textbox", { name: "给 Agent 的指令" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // 组合态由原生事件标记，React 经 nativeEvent 读取。
    const composing = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    Object.defineProperty(composing, "isComposing", { value: true });
    fireEvent(input, composing);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("surfaces a pending approval with a warning bar, forced expansion and a primary action", async () => {
    const props = setup({ approvalPending: true, expanded: false });
    // R8 #7: 审批等待强制展开答案卡并给出警示色提示 + 主按钮。
    expect(screen.getByText("有操作等待确认。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "去审批" })).toBeVisible();
    // 折叠点显示警示色徽标（data-level 由 CSS 着色）。
    expect(screen.getByTestId("mini-collapse-dot")).toHaveAttribute("data-level", "warning");
    // 强制展开时折叠按钮不生效，避免盖住审批提示。
    await userEvent.setup().click(screen.getByRole("button", { name: "折叠答案区" }));
    expect(screen.getByText("有操作等待确认。")).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "去审批" }));
    expect(props.onExpandForApproval).toHaveBeenCalled();
    expect(props.onExpandPanel).not.toHaveBeenCalled();
  });

  it("shows queued instructions while running", () => {
    setup({ running: true, queuedCount: 2 });
    expect(screen.getByText("排队中 · 2 条")).toBeInTheDocument();
    expect(screen.queryByText("正在处理任务")).not.toBeInTheDocument();
    cleanup();
    // 空闲或没有排队时不显示。
    setup({ running: false, queuedCount: 2 });
    expect(screen.queryByText(/排队中/)).not.toBeInTheDocument();
    cleanup();
    setup({ running: true, queuedCount: 0 });
    expect(screen.queryByText(/排队中/)).not.toBeInTheDocument();
    expect(document.querySelector(".mini-queued")).toBeNull();
  });

  it("keeps accessible control names without hover tooltips", () => {
    setup({ running: true });
    expect(document.querySelector("[data-mini-hud] [data-tip]")).toBeNull();
    expect(screen.getByRole("button", { name: "停止任务" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "拖动迷你助手" })).toHaveAttribute(
      "aria-description",
      "双击复位，方向键微调",
    );
  });

  it("shows the typing dots only while running", () => {
    setup({ running: true });
    expect(document.querySelector(".mini-typing")).not.toBeNull();
    cleanup();
    setup({ running: false });
    expect(document.querySelector(".mini-typing")).toBeNull();
  });

  it("shows the agent error inside the HUD", () => {
    setup({ error: "模型未配置" });
    expect(screen.getByRole("alert")).toHaveTextContent("模型未配置");
  });

  it("flags growth of the last assistant message while collapsed", () => {
    const first = message("assistant", "第一段");
    const { rerender } = render(<MiniHud {...baseProps} messages={[first]} />);
    fireEvent.click(screen.getByRole("button", { name: "折叠答案区" }));
    rerender(<MiniHud {...baseProps} messages={[{ ...first, content: "第一段，继续输出" }]} />);
    expect(screen.getByTestId("mini-collapse-dot")).not.toHaveAttribute("hidden");
  });

  it("guides an unconfigured provider and drops the composer until configured", async () => {
    const props = setup({ providerNotConfigured: true, onOpenSettings: vi.fn() });
    expect(screen.getByRole("status")).toHaveTextContent("连接一个模型");
    // R8 #14: 输入条内说明只保留一处，不再重复「连接模型后即可开始」。
    expect(screen.queryByText("连接模型后即可开始")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "连接模型" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "给 Agent 的指令" })).not.toBeInTheDocument();
    // 去掉输入框不能困住用户：展开为窗口的入口必须还在。
    expect(screen.getByRole("button", { name: "展开为窗口" })).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "连接模型" }));
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it("keeps stop available for an active run without a configured provider", async () => {
    const props = setup({ providerNotConfigured: true, running: true });
    expect(screen.queryByRole("textbox", { name: "给 Agent 的指令" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "停止任务" }));
    expect(props.onStop).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "确认停止" }));
    expect(props.onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "展开为窗口" })).toBeVisible();
  });

  it("keeps the composer and hides the guidance while provider state is still loading", () => {
    setup({ providerNotConfigured: undefined });
    expect(screen.queryByText("连接一个模型")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toBeVisible();
  });

  it("sticks to the bottom on content growth until the user scrolls up", () => {
    const props = {
      ...baseProps,
      messages: [message("user", "第一问"), message("assistant", "回答")],
    };
    const { rerender } = render(<MiniHud {...props} />);
    const answer = screen.getByLabelText("迷你助手", { selector: ".mini-answer" }) as HTMLElement;
    // jsdom 不做布局：给滚动容器一个可读几何（scrollHeight 只读，用 getter 模拟）。
    let height = 1000;
    Object.defineProperty(answer, "scrollHeight", { get: () => height, configurable: true });
    Object.defineProperty(answer, "clientHeight", { value: 200, configurable: true });
    answer.scrollTop = 0;
    // 内容增长 → 仍贴底（这就是窗口滑移/流式增长的场景）。
    height = 1400;
    rerender(
      <MiniHud
        {...props}
        messages={[message("user", "第一问"), message("assistant", "回答更长一些")]}
      />,
    );
    expect(answer.scrollTop).toBe(1400);
    // 用户滚轮上滚 → 采样后离底很远 → 停止贴底。
    answer.scrollTop = 300;
    fireEvent.wheel(answer);
    fireEvent.scroll(answer);
    height = 1800;
    rerender(
      <MiniHud
        {...props}
        messages={[message("user", "第一问"), message("assistant", "回答更长一些再加长")]}
      />,
    );
    expect(answer.scrollTop).toBe(300);
    // 用户滚回底部后再发内容 → 恢复贴底。
    answer.scrollTop = 1600;
    fireEvent.wheel(answer);
    fireEvent.scroll(answer);
    height = 2200;
    rerender(
      <MiniHud
        {...props}
        messages={[message("user", "第一问"), message("assistant", "第四个版本的更长的回答")]}
      />,
    );
    expect(answer.scrollTop).toBe(2200);
  });
});
