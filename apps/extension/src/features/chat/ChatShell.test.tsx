import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CanonicalMessageSchema,
  createId,
  QueuedInstructionSchema,
  RunIdSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appendAttachments } from "./AttachmentTray";
import { ChatShell } from "./ChatShell";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { MessageQueue } from "./MessageQueue";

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
  it("enforces the shared attachment size and count limits", () => {
    const oversized = new File(["large"], "large.bin");
    Object.defineProperty(oversized, "size", { value: 10 * 1024 * 1024 + 1 });
    expect(appendAttachments([], [oversized])).toEqual({
      files: [],
      error: "单个附件不能超过 10 MB",
    });

    const files = Array.from(
      { length: 6 },
      (_, index) => new File([String(index)], `${index + 1}.txt`),
    );
    expect(appendAttachments(files.slice(0, 4), files.slice(4))).toEqual({
      files: files.slice(0, 5),
      error: "最多只能添加 5 个附件",
    });
  });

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

  it("queues running input and exposes a stop control", async () => {
    const onSend = vi.fn();
    const onQueue = vi.fn();
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(<Composer running onSend={onSend} onQueue={onQueue} onStop={onStop} />);

    await user.type(screen.getByRole("textbox", { name: "给 Agent 的补充指令" }), "先看第二段");
    await user.click(screen.getByRole("button", { name: "加入待运行队列" }));
    await user.click(screen.getByRole("button", { name: "停止运行" }));

    expect(onSend).not.toHaveBeenCalled();
    expect(onQueue).toHaveBeenCalledWith("先看第二段");
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("preserves the running message and attachments instead of dropping them into a text queue", async () => {
    const onSend = vi.fn();
    const onQueue = vi.fn();
    const onFilesChange = vi.fn();
    const file = new File(["image"], "running.png", { type: "image/png" });
    const user = userEvent.setup();
    render(
      <Composer
        running
        files={[file]}
        onFilesChange={onFilesChange}
        onSend={onSend}
        onQueue={onQueue}
      />,
    );

    const textbox = screen.getByRole("textbox", { name: "给 Agent 的补充指令" });
    await user.type(textbox, "结合截图继续检查");
    await user.click(screen.getByRole("button", { name: "加入待运行队列" }));

    expect(onSend).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
    expect(onFilesChange).not.toHaveBeenCalled();
    expect(textbox).toHaveValue("结合截图继续检查");
    expect(screen.getByText("running.png")).toBeInTheDocument();
    expect(screen.getByText("带附件的消息请等待当前运行结束")).toBeInTheDocument();
  });
});

describe("MessageList", () => {
  it("labels a background-tab outcome as untrusted task context and does not offer editing", () => {
    const outcome = CanonicalMessageSchema.parse({
      ...message("user", "后台任务完成"),
      kind: "background-tab-outcome",
    });

    render(<MessageList messages={[outcome]} />);

    expect(screen.getByText("后台任务")).toBeVisible();
    expect(screen.queryByRole("button", { name: "编辑这条消息" })).toBeNull();
  });

  it("pauses auto-scroll away from the bottom and offers an explicit return", async () => {
    const initial = message("assistant", "第一条回复");
    const next = message("assistant", "第二条回复");
    const user = userEvent.setup();
    const view = render(<MessageList messages={[initial]} />);
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 200;
    fireEvent.scroll(boundary);

    view.rerender(<MessageList messages={[initial, next]} />);

    expect(boundary.scrollTop).toBe(200);
    await user.click(screen.getByRole("button", { name: "回到底部" }));
    expect(boundary.scrollTop).toBe(1_000);
    expect(screen.queryByRole("button", { name: "回到底部" })).not.toBeInTheDocument();
  });
});

describe("ChatShell", () => {
  it("restores message following after the user sends an accepted instruction", async () => {
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[message("assistant", "已有回复")]}
        status="paused"
        onSend={() => true}
      />,
    );
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 200;
    fireEvent.scroll(boundary);

    await user.type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "继续");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    expect(boundary.scrollTop).toBe(1_000);
  });

  it("offers only discard when an uncertain run cannot be resumed safely", () => {
    render(
      <ChatShell
        messages={[]}
        status="uncertain"
        recoveryPending
        recoveryCanResume={false}
        onResolveRecovery={() => undefined}
        onSend={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: "放弃任务" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "继续任务" })).not.toBeInTheDocument();
  });

  it("shows the durable usage summary above the composer", () => {
    render(
      <ChatShell
        messages={[]}
        status="completed"
        usage={{
          turns: 3,
          inputTokens: 1_200,
          outputTokens: 300,
          totalTokens: 1_500,
          lastTurnMs: 2_400,
        }}
        usageLimits={{ maxTurns: 2_000, contextWindow: 1_000_000 }}
        onSend={() => true}
      />,
    );

    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent("轮次 3/2000");
    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent(
      "Context 1200/1000000",
    );
    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent("累计 1500");
    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent("单轮 2.4s");
  });

  it("exposes explicit context compaction for an idle conversation", async () => {
    const onCompact = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[message("assistant", "已完成初步检查")]}
        status="completed"
        onCompact={onCompact}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "压缩上下文" }));

    expect(onCompact).toHaveBeenCalledOnce();
  });

  it("exposes queued instructions with explicit steering and removal", async () => {
    const instruction = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "完成后整理结果",
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const onSteerQueued = vi.fn();
    const onRemoveQueued = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[]}
        status="running"
        queuedInstructions={[instruction]}
        onSteerQueued={onSteerQueued}
        onRemoveQueued={onRemoveQueued}
        onSend={() => undefined}
      />,
    );

    expect(screen.getByText("完成后整理结果")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "立即转向：完成后整理结果" }));
    await user.click(screen.getByRole("button", { name: "删除队列项：完成后整理结果" }));

    expect(onSteerQueued).toHaveBeenCalledWith(instruction.id);
    expect(onRemoveQueued).toHaveBeenCalledWith(instruction.id);
  });

  it("announces keyboard queue reordering and exposes item positions", () => {
    const conversationId = createId("conversation");
    const first = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId,
      content: "先检查标题",
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const second = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId,
      content: "再整理正文",
      position: 1,
      createdAt: 2,
      updatedAt: 2,
    });
    const onReorder = vi.fn();
    render(<MessageQueue items={[first, second]} onReorder={onReorder} />);
    const firstItem = screen.getAllByRole("listitem")[0];
    if (!firstItem) throw new Error("queue item fixture is missing");

    expect(firstItem).toHaveAttribute("aria-posinset", "1");
    expect(firstItem).toHaveAttribute("aria-setsize", "2");
    fireEvent.keyDown(screen.getByRole("button", { name: "下移队列项：先检查标题" }), {
      key: "ArrowDown",
      altKey: true,
    });

    expect(onReorder).toHaveBeenCalledWith([second.id, first.id]);
    expect(document.querySelector("[aria-live='polite']")).toHaveTextContent(
      "已将“先检查标题”移动到第 2 项，共 2 项",
    );
  });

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
        annotationCount={2}
        onOpenAnnotations={vi.fn()}
        onOpenSettings={onOpenSettings}
        onClose={onClose}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "会话列表" }));
    expect(screen.getByRole("menuitem", { name: "管理页面批注（2）" })).toBeInTheDocument();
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
    expect(screen.queryByText("已暂停")).not.toBeInTheDocument();
  });

  it("keeps the conversation menu open for events retargeted across a shadow root", async () => {
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[]}
        status="paused"
        annotationCount={1}
        onOpenAnnotations={vi.fn()}
        onSend={() => undefined}
      />,
    );
    await user.click(screen.getByRole("button", { name: "会话列表" }));
    const annotationItem = screen.getByRole("menuitem", { name: "管理页面批注（1）" });
    const menuRoot = annotationItem.closest(".wa-conversation-menu");
    if (!menuRoot) throw new Error("conversation menu root is missing");
    const pointerDown = new Event("pointerdown", { bubbles: true, composed: true });
    Object.defineProperty(pointerDown, "composedPath", {
      value: () => [
        annotationItem,
        annotationItem.parentElement,
        menuRoot,
        document.body,
        document,
      ],
    });

    fireEvent(document, pointerDown);

    expect(annotationItem).toBeInTheDocument();
  });

  it("navigates the conversation menu by keyboard and restores the trigger on Escape", async () => {
    const runId = RunIdSchema.parse(createId("run"));
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[]}
        status="paused"
        conversations={[{ runId, title: "页面研究", status: "completed", updatedAt: 1 }]}
        onSend={() => undefined}
      />,
    );
    const trigger = screen.getByRole("button", { name: "会话列表" });

    await user.click(trigger);

    const annotations = screen.getByRole("menuitem", { name: "管理页面批注" });
    const conversation = screen.getByRole("menuitem", { name: "切换到 页面研究" });
    await waitFor(() => expect(annotations).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    expect(conversation).toHaveFocus();
    await user.keyboard("{Home}");
    expect(annotations).toHaveFocus();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("menu", { name: "页面会话" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("keeps an empty conversation visually quiet like the original page Agent", () => {
    render(<ChatShell messages={[]} status="paused" onSend={() => undefined} />);

    expect(screen.queryByRole("heading", { name: "告诉我你想完成什么" })).not.toBeInTheDocument();
    expect(
      screen.queryByText("我可以读取页面、查找信息，也可以按你的要求操作当前网页。"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("message-scroll-boundary")).toBeEmptyDOMElement();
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

  it("renders long transcripts in 100-message batches", async () => {
    const messages = Array.from({ length: 205 }, (_, index) =>
      message(index % 2 === 0 ? "user" : "assistant", `历史消息 ${index + 1}`),
    );
    const user = userEvent.setup();
    render(<ChatShell messages={messages} status="completed" onSend={() => undefined} />);

    expect(screen.queryByText("历史消息 105")).not.toBeInTheDocument();
    expect(screen.getByText("历史消息 106")).toBeInTheDocument();
    expect(screen.getByText("历史消息 205")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更早消息（105）" }));

    expect(screen.queryByText("历史消息 5")).not.toBeInTheDocument();
    expect(screen.getByText("历史消息 6")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更早消息（5）" }));

    expect(screen.getByText("历史消息 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /加载更早消息/ })).not.toBeInTheDocument();
  });

  it("preserves the reading position when earlier messages are prepended", async () => {
    const messages = Array.from({ length: 101 }, (_, index) =>
      message(index % 2 === 0 ? "user" : "assistant", `锚定消息 ${index + 1}`),
    );
    const user = userEvent.setup();
    render(<ChatShell messages={messages} status="completed" onSend={() => undefined} />);
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: {
        configurable: true,
        get: () => (screen.queryByText("锚定消息 1") ? 1_400 : 1_000),
      },
      scrollTop: { configurable: true, value: 240, writable: true },
    });

    await user.click(screen.getByRole("button", { name: "加载更早消息（1）" }));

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
