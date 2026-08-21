import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CanonicalMessageSchema, createId, RunIdSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatShell } from "./ChatShell";
import { Composer } from "./Composer";

afterEach(cleanup);

function message(role: "user" | "assistant" | "tool", content: string) {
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
  it("keeps selected files in an attachment tray and submits them with the message", async () => {
    const onSend = vi.fn(() => true);
    const user = userEvent.setup();
    render(<Composer onSend={onSend} />);
    const file = new File(["report"], "report.txt", { type: "text/plain" });

    await user.upload(screen.getByLabelText("添加附件"), file);
    await user.type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "分析附件");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    expect(screen.queryByText("report.txt")).not.toBeInTheDocument();
    expect(onSend).toHaveBeenCalledWith("分析附件", [file]);
  });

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

    expect(onSend).toHaveBeenCalledWith("检查标题", []);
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
  it("shows functional conversation, new, settings, and close commands", async () => {
    const onSelectConversation = vi.fn();
    const onNewConversation = vi.fn();
    const onRenameConversation = vi.fn();
    const onDeleteConversation = vi.fn();
    const onOpenSettings = vi.fn();
    const onClose = vi.fn();
    const firstRunId = RunIdSchema.parse(createId("run"));
    const secondRunId = RunIdSchema.parse(createId("run"));
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[]}
        status="paused"
        title="页面研究"
        conversations={[
          { runId: firstRunId, title: "页面研究", status: "completed", updatedAt: 2 },
          { runId: secondRunId, title: "表单填写", status: "created", updatedAt: 1 },
        ]}
        activeRunId={firstRunId}
        onSelectConversation={onSelectConversation}
        onNewConversation={onNewConversation}
        onRenameConversation={onRenameConversation}
        onDeleteConversation={onDeleteConversation}
        onOpenSettings={onOpenSettings}
        onClose={onClose}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "会话列表" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 表单填写" }));
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    await user.click(screen.getByRole("button", { name: "打开设置" }));
    await user.click(screen.getByRole("button", { name: "关闭 Web Assist" }));

    await user.click(screen.getByRole("button", { name: "会话列表" }));
    await user.click(screen.getByRole("button", { name: "重命名 表单填写" }));
    const titleEditor = screen.getByRole("textbox", { name: "重命名会话" });
    await user.clear(titleEditor);
    await user.type(titleEditor, "资料整理");
    await user.click(screen.getByRole("button", { name: "保存会话名称" }));

    await user.click(screen.getByRole("button", { name: "删除 表单填写" }));
    await user.click(screen.getByRole("button", { name: "确认删除 表单填写" }));

    expect(onSelectConversation).toHaveBeenCalledWith(secondRunId);
    expect(onNewConversation).toHaveBeenCalledOnce();
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onRenameConversation).toHaveBeenCalledWith(secondRunId, "资料整理");
    expect(onDeleteConversation).toHaveBeenCalledWith(secondRunId);
  });

  it("uses a compact action-oriented empty state", () => {
    render(<ChatShell messages={[]} status="paused" onSend={() => undefined} />);

    expect(screen.getByRole("heading", { name: "告诉我你想完成什么" })).toBeInTheDocument();
    expect(screen.queryByText("把浏览器交给一个可追踪的 Agent")).not.toBeInTheDocument();
  });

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

  it("collapses verbose tool results until the user opens them", async () => {
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[message("tool", '{"nodes":[{"index":1,"name":"Primary action"}]}')]}
        status="completed"
        onSend={() => undefined}
      />,
    );

    const disclosure = screen.getByText("工具结果").closest("details");
    expect(disclosure).not.toHaveAttribute("open");
    await user.click(screen.getByText("工具结果"));
    expect(disclosure).toHaveAttribute("open");
  });

  it("keeps the newest message in view when the transcript updates", async () => {
    const first = message("user", "读取标题");
    const { rerender } = render(
      <ChatShell messages={[first]} status="running" onSend={() => undefined} />,
    );
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 640 },
      scrollTop: { configurable: true, value: 0, writable: true },
    });

    rerender(
      <ChatShell
        messages={[first, message("assistant", "标题为 Example")]}
        status="completed"
        onSend={() => undefined}
      />,
    );

    await waitFor(() => expect(boundary.scrollTop).toBe(640));
  });

  it("exposes message actions without relying on hover", async () => {
    const onRegenerate = vi.fn();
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
        onFork={onFork}
      />,
    );

    await user.click(screen.getByRole("button", { name: "复制这条消息" }));
    await user.click(screen.getByRole("button", { name: "重新生成这条回复" }));
    await user.click(screen.getByRole("button", { name: "从这条消息分叉" }));

    expect(writeText).toHaveBeenCalledWith("已找到页面标题");
    expect(onRegenerate).toHaveBeenCalledWith(assistant);
    expect(onFork).toHaveBeenCalledWith(assistant);
  });

  it("edits a user message inline and submits the replacement", async () => {
    const userMessage = message("user", "读取标题");
    const onEdit = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[userMessage]}
        status="completed"
        onSend={() => undefined}
        onEdit={onEdit}
      />,
    );

    await user.click(screen.getByRole("button", { name: "编辑这条消息" }));
    const editor = screen.getByRole("textbox", { name: "编辑消息" });
    await user.clear(editor);
    await user.type(editor, "读取标题和副标题");
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));

    expect(onEdit).toHaveBeenCalledWith(userMessage, "读取标题和副标题");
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

  it("renders message artifact references with preview and download actions", async () => {
    const artifactId = `artifact_${crypto.randomUUID()}` as const;
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "已生成报告"),
      artifactIds: [artifactId],
    });
    const onPreviewArtifact = vi.fn();
    const onDownloadArtifact = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[assistant]}
        status="completed"
        onSend={() => undefined}
        onPreviewArtifact={onPreviewArtifact}
        onDownloadArtifact={onDownloadArtifact}
      />,
    );

    await user.click(screen.getByRole("button", { name: "预览附件 1" }));
    await user.click(screen.getByRole("button", { name: "下载附件 1" }));

    expect(onPreviewArtifact).toHaveBeenCalledWith(artifactId);
    expect(onDownloadArtifact).toHaveBeenCalledWith(artifactId);
  });
});
