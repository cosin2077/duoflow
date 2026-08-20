import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatShell } from "./ChatShell";
import { Composer } from "./Composer";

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

describe("Composer", () => {
  it("does not send Enter during IME composition", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const textbox = screen.getByRole("textbox", { name: "给 Agent 的指令" });
    fireEvent.change(textbox, { target: { value: "继续分析" } });

    fireEvent.keyDown(textbox, { key: "Enter", isComposing: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(textbox).toHaveValue("继续分析");
  });

  it("sends a trimmed message with Enter and keeps Shift+Enter for a new line", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const textbox = screen.getByRole("textbox", { name: "给 Agent 的指令" });
    fireEvent.change(textbox, { target: { value: "  检查标题  " } });
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(textbox, { key: "Enter" });

    expect(onSend).toHaveBeenCalledWith("检查标题");
    expect(textbox).toHaveValue("");
  });

  it("turns running input into steering and exposes a stop control", async () => {
    const onSend = vi.fn();
    const onSteer = vi.fn();
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(<Composer running onSend={onSend} onSteer={onSteer} onStop={onStop} />);

    await user.type(screen.getByRole("textbox", { name: "给 Agent 的补充指令" }), "先看第二段");
    await user.click(screen.getByRole("button", { name: "补充到当前运行" }));
    await user.click(screen.getByRole("button", { name: "停止运行" }));

    expect(onSend).not.toHaveBeenCalled();
    expect(onSteer).toHaveBeenCalledWith("先看第二段");
    expect(onStop).toHaveBeenCalledOnce();
  });
});

describe("ChatShell", () => {
  it("keeps long message content inside a scroll boundary", () => {
    render(
      <ChatShell
        messages={[message("assistant", "x".repeat(2_000))]}
        status="paused"
        onSend={() => undefined}
      />,
    );

    expect(screen.getByTestId("message-scroll-boundary")).toHaveClass("wa-message-scroll");
    expect(screen.getByText("x".repeat(2_000))).toHaveClass("wa-message-content");
  });

  it("exposes message actions without relying on hover", async () => {
    const onRegenerate = vi.fn();
    const onEdit = vi.fn();
    const onFork = vi.fn();
    const assistant = message("assistant", "已找到页面标题");
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(
      <ChatShell
        messages={[assistant]}
        status="paused"
        onSend={() => undefined}
        onRegenerate={onRegenerate}
        onEdit={onEdit}
        onFork={onFork}
      />,
    );

    await user.click(screen.getByRole("button", { name: "复制这条消息" }));
    await user.click(screen.getByRole("button", { name: "重新生成这条回复" }));
    await user.click(screen.getByRole("button", { name: "编辑这条消息" }));
    await user.click(screen.getByRole("button", { name: "从这条消息分叉" }));

    expect(writeText).toHaveBeenCalledWith("已找到页面标题");
    expect(onRegenerate).toHaveBeenCalledWith(assistant);
    expect(onEdit).toHaveBeenCalledWith(assistant);
    expect(onFork).toHaveBeenCalledWith(assistant);
  });

  it("lets the user read an assistant response aloud", async () => {
    const assistant = message("assistant", "请听这段回答");
    const onSpeak = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[assistant]}
        status="paused"
        onSend={() => undefined}
        onSpeak={onSpeak}
      />,
    );

    await user.click(screen.getByRole("button", { name: "朗读这条消息" }));

    expect(onSpeak).toHaveBeenCalledWith(assistant);
  });
});
