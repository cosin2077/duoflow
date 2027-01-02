import "@testing-library/jest-dom/vitest";

import { normalizeProviderError } from "@duoflow/agent-core";
import {
  AnnotationRecordSchema,
  CanonicalMessageSchema,
  createId,
  MessageIdSchema,
  QueuedInstructionSchema,
  ResearchAnchorRecordSchema,
  RunIdSchema,
  RuntimeTaskSchema,
} from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useMemo, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deepActiveElement, getFocusableElements, UiRootProvider } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import type { ArtifactSource } from "../artifacts/source";
import { buildClipEntries } from "../research/clips";
import { ChatShell, type ChatShellProps } from "./ChatShell";
import { Composer, type ComposerProps } from "./Composer";
import { ConversationDraftController } from "./draft-controller";
import { createMemoryConversationDraftSource } from "./draft-source";
import { MessageList } from "./MessageList";
import { MessageQueue } from "./MessageQueue";
import { expandComposerSlashPrompt } from "./slash-commands";
import { useConversationDraft } from "./use-conversation-draft";

afterEach(cleanup);

it("labels background approval and stops the selected task by id", async () => {
  const { conversationId, controller } = createDraftTestHarness();
  const stop = vi.fn();
  render(
    <ChatShell
      conversationId={conversationId}
      draftController={controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
      backgroundTabTasks={[
        {
          id: "remote:a2a_1",
          sourceRunId: createId("run"),
          status: "active",
          channel: "a2a",
          host: "example.test",
          url: "https://example.test",
          phase: "monitoring",
          state: "approval",
          createdAt: 1,
        },
      ]}
      onStopBackgroundTabTask={stop}
    />,
  );
  expect(await screen.findByText("A2A · 待审批")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "停止 example.test" }));
  expect(stop).toHaveBeenCalledWith("remote:a2a_1");
});

it("lets users open tabless A2A direct-chat background tasks directly in conversation view", async () => {
  const { conversationId, controller } = createDraftTestHarness();
  const selectConversation = vi.fn();
  const runId = createId("run");
  render(
    <ChatShell
      conversationId={conversationId}
      draftController={controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
      backgroundTabTasks={[
        {
          id: "remote:a2a_direct_1",
          sourceRunId: runId,
          status: "active",
          channel: "a2a",
          host: "",
          url: "",
          phase: "monitoring",
          state: "approval",
          createdAt: 1,
        },
      ]}
      onSelectConversation={selectConversation}
    />,
  );
  expect(await screen.findByText("A2A · 待审批")).toBeVisible();
  expect(screen.getByText("纯对话")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "回到会话" }));
  expect(selectConversation).toHaveBeenCalledWith(runId);
});

it("shows a recoverable composer when the persisted draft cannot be loaded", async () => {
  const harness = createDraftTestHarness();
  vi.spyOn(harness.controller, "load").mockRejectedValueOnce(new Error("storage unavailable"));
  const { container } = render(
    <ChatShell
      conversationId={harness.conversationId}
      draftController={harness.controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
    />,
  );
  expect(await screen.findByText("草稿读取失败，请重试")).toBeVisible();
  expect(
    container.querySelector(".wa-composer-card.wa-composer-card-loading.is-error"),
  ).not.toBeNull();
  expect(screen.getByRole("textbox", { name: "给 Agent 的指令" })).toBeDisabled();
  await userEvent.setup().click(screen.getByRole("button", { name: "重新读取草稿" }));
  expect(await screen.findByRole("combobox", { name: "给 Agent 的指令" })).toBeEnabled();
});

it("renders the draft loading shell inside a styled composer card without duplicate copy", () => {
  const harness = createDraftTestHarness();
  vi.spyOn(harness.controller, "load").mockReturnValue(new Promise(() => undefined));
  const { container } = render(
    <ChatShell
      conversationId={harness.conversationId}
      draftController={harness.controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
    />,
  );
  expect(container.querySelector(".wa-composer-card.wa-composer-card-loading")).not.toBeNull();
  expect(screen.getByRole("textbox", { name: "正在读取草稿" })).toHaveAttribute("placeholder", "");
  expect(screen.getAllByText("正在读取草稿…")).toHaveLength(1);
});

it("renders a seeded or cached draft synchronously without flashing the loading state", async () => {
  const harness = createDraftTestHarness();
  const loadSpy = vi.spyOn(harness.controller, "load");
  harness.controller.seedEmpty(harness.conversationId);
  render(
    <ChatShell
      conversationId={harness.conversationId}
      draftController={harness.controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
    />,
  );
  expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toBeEnabled();
  expect(screen.queryByText("正在读取草稿…")).toBeNull();
  expect(loadSpy).not.toHaveBeenCalled();

  const secondId = createId("conversation");
  await harness.controller.setText(secondId, "已缓存草稿");
  const { rerender } = render(
    <ChatShell
      conversationId={secondId}
      draftController={harness.controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
    />,
  );
  expect(screen.getAllByRole("combobox", { name: "给 Agent 的指令" })[1]).toHaveValue("已缓存草稿");
  rerender(
    <ChatShell
      conversationId={harness.conversationId}
      draftController={harness.controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
    />,
  );
  expect(screen.queryByText("正在读取草稿…")).toBeNull();
});

describe("editor handoff recovery", () => {
  it("groups the sidebar sync status with its target and removes it when the peer leaves", async () => {
    const { conversationId, controller } = createDraftTestHarness();
    const options = {
      variant: "sidepanel",
      conversationId,
      draftController: controller,
      messages: [],
      status: "created",
      onSend: vi.fn(),
      targetChip: <button type="button">回到该页</button>,
    } satisfies ChatShellProps;
    const view = render(<ChatShell {...options} editorPeerOnline />);
    const target = await screen.findByRole("button", { name: "回到该页" });
    const status = screen.getByText("页面同步查看中");
    expect(target.parentElement).toHaveClass("wa-r9-page-context");
    expect(status.parentElement).toBe(target.parentElement);
    expect(status).not.toHaveRole("button");
    view.rerender(<ChatShell {...options} />);
    expect(screen.queryByText("页面同步查看中")).not.toBeInTheDocument();
    expect(target).toBeVisible();
  });

  it("keeps the source draft visible but locked while its input ownership transfers", async () => {
    const { conversationId, controller } = createDraftTestHarness();
    await controller.setText(conversationId, "尚未发送的草稿");
    await controller.addFiles(conversationId, [new File(["attachment"], "pending.txt")]);
    render(
      <ChatShell
        conversationId={conversationId}
        draftController={controller}
        messages={[]}
        status="created"
        onSend={vi.fn()}
        editorDisabled
        editorBusy
        editorTransferring
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    expect(input).toBeDisabled();
    expect(input).toHaveValue("尚未发送的草稿");
    const content = input.closest(".wa-chat-composer-content");
    expect(content).toHaveAttribute("inert");
    expect(content?.querySelector('input[type="file"]')).toBeDisabled();
    expect(content?.querySelector(".wa-attachment-remove")).toBeDisabled();
    expect(screen.getByRole("status", { name: "正在切换输入位置" })).toBeVisible();
    expect(screen.queryByText("正在接管输入…")).toBeNull();
  });
  it("closes confirmation when its editor surface changes so no hidden dialog keeps focus", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    const props = {
      messages: [],
      status: "running" as const,
      editorNotice: "会话正在另一界面编辑",
      onSend: vi.fn(),
      onStop,
    };
    const { rerender } = render(<DraftChatShell {...props} />);
    await screen.findByRole("combobox");
    await user.click(screen.getByRole("button", { name: "停止任务" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    rerender(<DraftChatShell {...props} editorDisabled />);
    expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull();
    await user.click(screen.getByRole("button", { name: "停止当前任务" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    rerender(<DraftChatShell {...props} />);
    expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull();
    expect(onStop).not.toHaveBeenCalled();
  });
  it("keeps stop confirmation visible after the editor has handed off and hidden its composer", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        editorDisabled
        editorNotice="会话正在另一界面编辑"
        onSend={vi.fn()}
        onStop={onStop}
      />,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    // R7/P3: the follow card carries no stop button; the progress row is the only stop entry.
    // It stays a polite live region so the lock/unlock is announced (as the old notice was).
    const card = screen.getByRole("status", { name: "正在侧栏中输入" });
    expect(within(card).queryByRole("button", { name: "停止任务" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "停止当前任务" });
    await user.click(trigger);
    const bar = screen.getByRole("alertdialog", { name: "停止当前任务？" });
    expect(bar).toBeVisible();
    expect(onStop).not.toHaveBeenCalled();
    await user.click(within(bar).getByRole("button", { name: "继续运行" }));
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
  });
  it("offers retry confirmation while the original editor remains locked", async () => {
    const { conversationId, controller } = createDraftTestHarness();
    const retry = vi.fn();
    render(
      <ChatShell
        conversationId={conversationId}
        draftController={controller}
        messages={[]}
        status="created"
        onSend={vi.fn()}
        editorDisabled
        editorBusy
        onRetryEditor={retry}
      />,
    );
    const button = screen.getByRole("button", { name: "重试确认" });
    expect(button).toBeEnabled();
    expect(screen.queryByRole("combobox", { name: "给 Agent 的指令" })).not.toBeInTheDocument();
    await userEvent.setup().click(button);
    expect(retry).toHaveBeenCalledOnce();
  });

  it("keeps a way out when the handoff port dropped and the composer is hidden", async () => {
    const { conversationId, controller } = createDraftTestHarness();
    const onReconnectEditor = vi.fn();
    const onContinueElsewhere = vi.fn();
    render(
      <ChatShell
        conversationId={conversationId}
        draftController={controller}
        messages={[]}
        status="created"
        onSend={vi.fn()}
        editorDisabled
        editorBusy
        onReconnectEditor={onReconnectEditor}
        continueLabel="在页面输入"
        onContinueElsewhere={onContinueElsewhere}
      />,
    );

    expect(screen.queryByRole("combobox", { name: "给 Agent 的指令" })).not.toBeInTheDocument();
    const card = screen.getByText("与侧栏的连接已断开").closest(".wa-handoff-card");
    if (!(card instanceof HTMLElement)) throw new Error("handoff card is missing");
    const user = userEvent.setup();
    // Both exits stay clickable even though the editor reports "busy".
    await user.click(within(card).getByRole("button", { name: "重新连接" }));
    expect(onReconnectEditor).toHaveBeenCalledOnce();
    // R7/P3: the read-only card can never be dismissed — it is the only way back to typing.
    expect(within(card).queryByRole("button", { name: /收起|关闭/u })).toBeNull();
  });

  it("keeps the follow card non-dismissible and free of a second stop entry", async () => {
    const { conversationId, controller } = createDraftTestHarness();
    const onContinueElsewhere = vi.fn();
    render(
      <ChatShell
        conversationId={conversationId}
        draftController={controller}
        messages={[]}
        status="running"
        onSend={vi.fn()}
        editorDisabled
        continueLabel="在页面输入"
        onContinueElsewhere={onContinueElsewhere}
      />,
    );
    const card = screen.getByRole("status", { name: "正在侧栏中输入" });
    expect(card).toHaveAttribute("aria-live", "polite");
    expect(card).toHaveTextContent("草稿会自动同步；回复与进度在这里实时显示。");
    expect(within(card).queryByRole("button", { name: /收起|关闭/u })).toBeNull();
    expect(within(card).queryByRole("button", { name: /^停止/u })).toBeNull();
    await userEvent.setup().click(within(card).getByRole("button", { name: "在页面输入" }));
    expect(onContinueElsewhere).toHaveBeenCalledOnce();
  });

  it("switches to mini chat without an extra word space in the accessible name", async () => {
    const { conversationId, controller } = createDraftTestHarness();
    const onSwitchToMiniHud = vi.fn();
    render(
      <ChatShell
        conversationId={conversationId}
        draftController={controller}
        messages={[]}
        status="created"
        onSend={vi.fn()}
        onSwitchToMiniHud={onSwitchToMiniHud}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "最小化为迷你条" }));
    expect(onSwitchToMiniHud).toHaveBeenCalledOnce();
  });
});

function message(role: "user" | "assistant" | "system" | "tool", content: string) {
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role,
    content,
    createdAt: 1,
    updatedAt: 1,
  });
}

function createDraftTestHarness() {
  const stored: Awaited<ReturnType<ArtifactSource["create"]>>[] = [];
  const artifacts: ArtifactSource = {
    create: async (file) => {
      const artifact = {
        id: createId("artifact"),
        kind: "file" as const,
        mimeType: file.type || "application/octet-stream",
        name: file.name,
        size: file.size,
        sha256: "a".repeat(64),
        createdAt: 1,
      };
      stored.push(artifact);
      return artifact;
    },
    list: async () => stored,
    get: async () => {
      throw new Error("not needed");
    },
  };
  const conversationId = createId("conversation");
  return {
    conversationId,
    controller: new ConversationDraftController(
      createMemoryConversationDraftSource(() => 1),
      artifacts,
    ),
  };
}

function DraftComposer(
  props: Omit<ComposerProps, "conversationId" | "draft" | "attachments" | "draftController">,
) {
  const harness = useMemo(createDraftTestHarness, []);
  const view = useConversationDraft(harness.controller, harness.conversationId);
  return view ? (
    <Composer
      {...props}
      conversationId={harness.conversationId}
      draft={view.draft}
      attachments={view.attachments}
      draftController={harness.controller}
    />
  ) : null;
}

describe("conversation model command", () => {
  it("preserves typing entered while the model command receipt is pending", async () => {
    const user = userEvent.setup(),
      pending = Promise.withResolvers<boolean>();
    render(<DraftComposer onSend={vi.fn()} onModel={() => pending.promise} />);
    const input = await screen.findByRole("combobox");
    await user.type(input, "/model next-model");
    await user.keyboard("{Enter}");
    await user.clear(input);
    await user.type(input, "new unsent draft");
    await act(async () => pending.resolve(true));
    expect(input).toHaveValue("new unsent draft");
  });
  it("handles model query, set and clear without sending them to the Agent", async () => {
    const user = userEvent.setup(),
      onSend = vi.fn(),
      onModel = vi.fn(
        async (_command: Parameters<NonNullable<ComposerProps["onModel"]>>[0]) => true,
      );
    render(<DraftComposer onSend={onSend} onModel={onModel} />);
    const input = await screen.findByRole("combobox");
    for (const text of ["/model", "/model next-model", "/model --clear"]) {
      await user.type(input, text);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(input).toHaveValue(""));
    }
    expect(onModel.mock.calls.map((call) => call[0])).toEqual([
      { kind: "get" },
      { kind: "set", model: "next-model" },
      { kind: "clear" },
    ]);
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("slash command behavior", () => {
  it("preserves arguments when completing the first token from a middle caret", async () => {
    render(<DraftComposer onSend={vi.fn()} />);
    const input = await screen.findByRole("combobox");
    if (!(input instanceof HTMLTextAreaElement)) throw new Error("textarea missing");
    fireEvent.change(input, { target: { value: "/mo existing-model" } });
    input.focus();
    input.setSelectionRange(3, 3);
    fireEvent.select(input);
    await userEvent.setup().keyboard("{Tab}");
    expect(input).toHaveValue("/model existing-model");
  });
  it("keeps an ordinary draft when stopping through the button, and restores focus after Escape", async () => {
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(<DraftChatShell messages={[]} status="running" onSend={vi.fn()} onStop={onStop} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    await user.type(input, "后面检查邮箱");
    await user.click(screen.getByRole("button", { name: "停止任务" }));
    await user.keyboard("{Escape}");
    expect(input).toHaveValue("后面检查邮箱");
    expect(input).toHaveFocus();
    expect(onStop).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "停止任务" }));
    await user.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(input).toHaveValue("后面检查邮箱");
  });
  it("keeps stop out of an idle menu, shows the no-match hint, and does not run it", async () => {
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(<DraftChatShell messages={[]} status="created" onSend={vi.fn()} onStop={onStop} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "/stx");
    expect(screen.getByText("没有匹配的命令")).toBeVisible();
    await user.clear(input);
    await user.type(input, "/stop");
    await user.keyboard("{Enter}");
    expect(onStop).not.toHaveBeenCalled();
    expect(input).toHaveValue("/stop");
  });

  it("requires confirmation for /stop and preserves the draft on keep", async () => {
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(<DraftChatShell messages={[]} status="running" onSend={vi.fn()} onStop={onStop} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    await user.type(input, "/stop");
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog", { name: "停止当前任务？" });
    expect(onStop).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "继续运行" }));
    expect(onStop).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, "/stop");
    await user.keyboard("{Enter}");
    await user.click(
      within(await screen.findByRole("alertdialog", { name: "停止当前任务？" })).getByRole(
        "button",
        {
          name: "确认停止",
        },
      ),
    );
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("shows /help in a structured dismissible command sheet and inserts clicked command", async () => {
    const user = userEvent.setup();
    render(<DraftChatShell variant="sidepanel" messages={[]} status="created" onSend={vi.fn()} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "/help");
    await user.keyboard("{Enter}");
    const sheet = document.querySelector(".wa-slash-help-sheet");
    expect(sheet).not.toBeNull();
    expect(within(sheet as HTMLElement).getByText("/help")).toBeVisible();
    expect(within(sheet as HTMLElement).getByText("/export")).toBeVisible();
    expect(within(sheet as HTMLElement).getByText("/compact")).toBeVisible();
    expect(input).toHaveValue("");
    await user.click(within(sheet as HTMLElement).getByRole("button", { name: /\/export/u }));
    expect(document.querySelector(".wa-slash-help-sheet")).toBeNull();
    expect(input).toHaveValue("/export ");
  });

  it.each(["/compact", "/super-compact"])(
    "clears the %s warning as soon as the task ends and allows retry",
    async (command) => {
      const user = userEvent.setup();
      const onCompact = vi.fn();
      const onSend = vi.fn();
      const { rerender } = render(<DraftComposer running onSend={onSend} onCompact={onCompact} />);
      const input = await screen.findByRole("combobox");
      await user.type(input, command);
      await user.keyboard("{Enter}");
      const warning = "请等待当前任务结束后再压缩会话";
      expect(screen.getByText(warning)).toBeVisible();
      expect(onCompact).not.toHaveBeenCalled();
      rerender(<DraftComposer onSend={onSend} onCompact={onCompact} />);
      expect(screen.queryByText(warning)).not.toBeInTheDocument();
      expect(input).toHaveValue(command);
      await user.keyboard("{Enter}");
      expect(onCompact).toHaveBeenCalledExactlyOnceWith(
        command === "/compact" ? "normal" : "super",
      );
    },
  );

  it("lets the user close a notice and expires a repeated notice without removing the draft", async () => {
    const user = userEvent.setup();
    render(<DraftComposer onSend={vi.fn()} />);
    const input = await screen.findByRole("combobox");
    await user.type(input, "/research");
    await user.keyboard("{Enter}");
    const warning = /深度研究需要一个研究主题/u;
    expect(screen.getByText(warning)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByText(warning)).toBeVisible();
      act(() => vi.advanceTimersByTime(8_000));
      expect(screen.queryByText(warning)).not.toBeInTheDocument();
      expect(input).toHaveValue("/research");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a failed page lookup after the picker is dismissed", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<[]>();
    const onListContextTabs = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce([]);
    render(<DraftComposer onSend={vi.fn()} onListContextTabs={onListContextTabs} />);
    expect(screen.queryByRole("button", { name: "关联其他页面" })).not.toBeInTheDocument();
    const input = await screen.findByRole("combobox");
    await user.type(input, "@");
    await waitFor(() => expect(onListContextTabs).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    await act(async () => pending.reject(new Error("旧页面列表失败")));
    expect(screen.queryByText("旧页面列表失败")).not.toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "@");
    await waitFor(() => expect(onListContextTabs).toHaveBeenCalledTimes(2));
  });

  it("does not compact a short history and does not send empty research", async () => {
    const user = userEvent.setup();
    const onCompact = vi.fn();
    const onSend = vi.fn();
    render(<DraftComposer historyMessageCount={2} onSend={onSend} onCommandHelp={vi.fn()} />);
    const input = await screen.findByRole("combobox");
    await user.type(input, "/compact");
    await user.keyboard("{Enter}");
    expect(onCompact).not.toHaveBeenCalled();
    expect(screen.getByText("当前历史无需压缩")).toBeVisible();
    await user.clear(input);
    await user.type(input, "/research");
    await user.keyboard("{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText(/深度研究需要一个研究主题/u)).toBeVisible();
  });

  it("uses the control envelope for explain and recognizes it before Ctrl+Enter steering", async () => {
    const onSteer = vi.fn(async (_message: string) => true);
    const onSend = vi.fn();
    render(<DraftComposer running onSteer={onSteer} onSend={onSend} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.change(input, { target: { value: "/explain 梗" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(onSteer).toHaveBeenCalledOnce());
    expect(onSteer.mock.calls[0]?.[0]).toContain('<duoflow_control source="slash-command"');
    expect(onSteer.mock.calls[0]?.[0]).toContain("```json");
    expect(onSteer.mock.calls[0]?.[0]).toContain('"mode":"culture","limit":15');
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps unrecognized explain arguments as an ordinary prompt", () => {
    expect(expandComposerSlashPrompt("/explain 请解释“云养猫”")).toBe("/explain 请解释“云养猫”");
  });

  it("hides command navigation help when there are no matches", async () => {
    const user = userEvent.setup();
    render(<DraftComposer onSend={vi.fn()} />);
    const input = await screen.findByRole("combobox");
    await user.type(input, "/zzzz");
    expect(screen.getByText("没有匹配的命令")).toBeVisible();
    expect(screen.queryByText("↑↓ 选择 · ↵ 确认 · Esc 关闭")).not.toBeInTheDocument();
  });

  it("moves a middle caret on ArrowRight without accepting the ghost completion", async () => {
    render(<DraftComposer onSend={vi.fn()} />);
    const input = (await screen.findByRole("combobox")) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "/mo" } });
    input.focus();
    input.setSelectionRange(2, 2);
    await userEvent.setup().keyboard("{ArrowRight}");
    expect(input).toHaveValue("/mo");
    expect(input.selectionStart).toBe(3);
    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeVisible();
  });
});

describe("run error bar", () => {
  it("lets the user close a failed regeneration hint until a new error arrives", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <DraftChatShell
        messages={[]}
        status="failed"
        error="无法重新生成回复"
        onSend={() => undefined}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("无法重新生成回复");
    await user.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(<DraftChatShell messages={[]} status="created" onSend={() => undefined} />);
    rerender(
      <DraftChatShell
        messages={[]}
        status="failed"
        error="无法重新生成回复"
        onSend={() => undefined}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("无法重新生成回复");
    rerender(
      <DraftChatShell messages={[]} status="failed" error="另一条错误" onSend={() => undefined} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("另一条错误");
  });
  it("keeps a raw transport failure out of the alert and behind 详情", async () => {
    // The real pipeline: transport TypeError → normalizeProviderError → presentError → bar.
    const error = normalizeProviderError(new TypeError("Failed to fetch")).message;
    const onOpenSettings = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="failed"
        error={error}
        onOpenSettings={onOpenSettings}
        onSend={() => undefined}
      />,
    );

    const alert = screen.getByRole("alert");
    // Only the Chinese summary and hint are visible; the English text is not.
    expect(alert).toHaveTextContent("网络连接失败");
    expect(alert).not.toHaveTextContent("Failed to fetch");
    expect(within(alert).getByText("网络连接失败")).toBeVisible();
    expect(within(alert).getByText(/请检查网络/)).toBeVisible();

    await user.click(within(alert).getByRole("button", { name: "详情" }));
    expect(within(alert).getByText(/Failed to fetch/)).toBeVisible();
    await user.click(within(alert).getByRole("button", { name: "打开模型设置" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("reduces a DNS failure to a summary that points at the settings", async () => {
    const error = normalizeProviderError(
      new TypeError("Failed to fetch", {
        cause: new Error("getaddrinfo ENOTFOUND invalid.example"),
      }),
    ).message;
    render(<DraftChatShell messages={[]} status="failed" error={error} onSend={() => undefined} />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("无法解析模型服务地址");
    expect(alert).not.toHaveTextContent("ENOTFOUND");
  });
});

function DraftChatShell(props: Omit<ChatShellProps, "conversationId" | "draftController">) {
  const harness = useMemo(createDraftTestHarness, []);
  return (
    <ChatShell
      {...props}
      conversationId={harness.conversationId}
      draftController={harness.controller}
    />
  );
}

function NestedLightboxHarness() {
  const [open, setOpen] = useState(false);
  const dialogRef = useManagedDialog<HTMLDivElement>(
    () => setOpen(false),
    '[aria-label="关闭外层 Modal"]',
    open,
  );
  const remote = message("assistant", "![页面截图](https://cdn.example.test/shot.png)");

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开外层 Modal
      </button>
      <button type="button">背景控件</button>
      {open ? (
        <section ref={dialogRef} role="dialog" aria-label="外层 Modal" aria-modal="true">
          <MessageList messages={[remote]} />
          <button type="button" aria-label="关闭外层 Modal" onClick={() => setOpen(false)}>
            关闭
          </button>
        </section>
      ) : null}
    </>
  );
}

describe("Composer", () => {
  it("swaps the send control for running controls the moment a message is accepted", async () => {
    const pending = Promise.withResolvers<boolean>();
    const onSend = vi.fn(() => pending.promise);
    const onStop = vi.fn();
    render(<DraftChatShell messages={[]} status="created" onSend={onSend} onStop={onStop} />);
    const user = userEvent.setup();
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "从零秒就开始运行");
    await user.click(screen.getByRole("button", { name: "发送指令" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const composer = input.closest(".wa-composer") as HTMLElement;
    // The draft is already cleared; the right side must not be empty until the run reports back.
    expect(within(composer).getByRole("button", { name: "停止任务" })).toBeVisible();
    await act(async () => pending.resolve(true));
  });

  it("explains the approval wait in the placeholder instead of a caption row", async () => {
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        activity={{ phase: "approval", detail: "等待工具确认", startedAt: 1 }}
        onSend={() => undefined}
        onStop={vi.fn()}
      />,
    );
    const composer = (await screen.findByPlaceholderText("先处理上方确认")).closest(
      ".wa-composer",
    ) as HTMLElement;
    // The composer has no caption row any more; the state is carried by the placeholder.
    expect(composer.querySelector(".wa-composer-hint")).toBeNull();
    expect(composer.querySelector("textarea")).toHaveAttribute("placeholder", "先处理上方确认");
  });

  it("submits the original request without a research toggle or an injected mode prefix", async () => {
    const onSend = vi.fn(() => true);
    render(<DraftChatShell messages={[]} status="created" onSend={onSend} />);
    const user = userEvent.setup();
    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    expect(screen.queryByRole("button", { name: "单次深度调研" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更多对话操作" }));
    expect(
      screen.queryByRole("menuitemcheckbox", { name: "单次深度调研" }),
    ).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.type(input, "核对浏览器 API");
    await user.click(screen.getByRole("button", { name: "发送指令" }));
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({ text: "核对浏览器 API" }),
        undefined,
      ),
    );
  });

  it("keeps selected files in an attachment tray and submits them with the message", async () => {
    const onSend = vi.fn(() => true);
    const user = userEvent.setup();
    render(<DraftComposer onSend={onSend} />);
    const file = new File(["report"], "report.txt", { type: "text/plain" });

    await user.upload(await screen.findByLabelText("添加附件"), file);
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "分析附件");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "分析附件",
        artifactIds: [expect.stringMatching(/^artifact_/)],
      }),
      undefined,
    );
  });

  it("does not send Enter during IME composition", async () => {
    const onSend = vi.fn();
    render(<DraftComposer onSend={onSend} />);
    const textbox = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    fireEvent.change(textbox, { target: { value: "继续分析" } });
    await waitFor(() => expect(textbox).toHaveValue("继续分析"));

    fireEvent.keyDown(textbox, { key: "Enter", isComposing: true });

    expect(onSend).not.toHaveBeenCalled();
    expect(textbox).toHaveValue("继续分析");
  });

  it("sends a trimmed message with Enter and keeps Shift+Enter for a new line", async () => {
    const onSend = vi.fn();
    render(<DraftComposer onSend={onSend} />);
    const textbox = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    fireEvent.change(textbox, { target: { value: "  检查标题  " } });
    await waitFor(() => expect(textbox).toHaveValue("  检查标题  "));
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(textbox, { key: "Enter" });

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({ text: "检查标题", artifactIds: [] }),
        undefined,
      ),
    );
  });

  it("switches the primary control between stop and delivery intent as the composer fills", async () => {
    const onStop = vi.fn();
    const onQueue = vi.fn(async () => true);
    const onSteer = vi.fn(async () => true);
    const user = userEvent.setup();
    render(
      <DraftComposer
        running
        onSend={vi.fn()}
        onStop={onStop}
        onQueue={onQueue}
        onSteer={onSteer}
      />,
    );
    const composer = (await screen.findByRole("combobox", { name: "给 Agent 的补充指令" })).closest(
      ".wa-composer",
    ) as HTMLElement;
    const textbox = composer.querySelector("textarea") as HTMLTextAreaElement;
    const intent = () => composer.querySelector<HTMLButtonElement>(".wa-send-button.is-intent");
    const stop = () => within(composer).queryByRole("button", { name: "停止任务" });

    // Empty: only stop is offered; there is no delivery control to mislead the user.
    expect(stop()).toBeInTheDocument();
    expect(intent()).toBeNull();

    // One character is enough to make a delivery possible, so the slot becomes the intent.
    await user.type(textbox, "改");
    expect(intent()).not.toBeNull();
    expect(stop()).toBeNull();
    expect(intent()).toHaveAttribute("aria-label", "排队发送");

    // Clearing the draft hands the slot back to stop; nothing stale is left behind.
    await user.clear(textbox);
    expect(intent()).toBeNull();
    expect(stop()).toBeInTheDocument();
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSteer).not.toHaveBeenCalled();
  });

  it("queues running input through the single intent control", async () => {
    const onSend = vi.fn();
    const onQueue = vi.fn();
    const user = userEvent.setup();
    render(<DraftComposer running onSend={onSend} onQueue={onQueue} />);

    await user.type(
      await screen.findByRole("combobox", { name: "给 Agent 的补充指令" }),
      "先看第二段",
    );
    // One control replaces the old stop+send pair: with content it shows the delivery mode.
    const intent = screen.getByRole("button", { name: "排队发送" });
    expect(intent).toHaveAttribute("data-tip", "排队发送 · 按住 Ctrl/⌘ 切换插话");
    expect(screen.queryByRole("button", { name: "停止任务" })).not.toBeInTheDocument();
    await user.click(intent);

    expect(onSend).not.toHaveBeenCalled();
    expect(onQueue).toHaveBeenCalledWith("先看第二段", []);
    // The accepted message clears the draft, so the control returns to nothing actionable.
    expect(screen.queryByRole("button", { name: "排队发送" })).not.toBeInTheDocument();
  });

  it("previews the alternate delivery mode while Ctrl/⌘ is held", async () => {
    const onQueue = vi.fn(async () => true);
    const onSteer = vi.fn(async () => true);
    const user = userEvent.setup();
    render(<DraftComposer running onSend={vi.fn()} onQueue={onQueue} onSteer={onSteer} />);
    await user.type(await screen.findByRole("combobox", { name: "给 Agent 的补充指令" }), "补一句");
    // Queue is the default mode; holding the modifier previews immediate steering.
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
    const steer = screen.getByRole("button", { name: "插话发送" });
    expect(steer).toHaveAttribute("data-tip", "插话发送 · 按住 Ctrl/⌘ 切换排队");
    fireEvent.click(steer);
    await waitFor(() => expect(onSteer).toHaveBeenCalledWith("补一句", []));
    expect(onQueue).not.toHaveBeenCalled();

    fireEvent.keyUp(window, { key: "Control" });
    // A flipped default (steer-first) previews queue instead.
    cleanup();
    render(
      <DraftComposer
        running
        runningSendMode="steer"
        onSend={vi.fn()}
        onQueue={onQueue}
        onSteer={onSteer}
      />,
    );
    await user.type(
      await screen.findByRole("combobox", { name: "给 Agent 的补充指令" }),
      "再补一句",
    );
    expect(screen.getByRole("button", { name: "插话发送" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
    expect(screen.getByRole("button", { name: "排队发送" })).toBeInTheDocument();
    fireEvent.keyUp(window, { key: "Control", ctrlKey: true });
    fireEvent.blur(window);
    expect(screen.getByRole("button", { name: "插话发送" })).toBeInTheDocument();
  });

  it("shows an immediate disabled stopping state", async () => {
    render(<DraftComposer running stopping onSend={vi.fn()} onStop={vi.fn()} />);

    expect(await screen.findByRole("button", { name: "停止任务" })).toBeDisabled();
    // R3-A/Q2: the stopping status is a plain status span next to the stop button, not a button.
    expect(screen.getByPlaceholderText("正在停止，可先输入下一条")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "任务正在停止" })).not.toBeInTheDocument();
  });

  it("keeps running submission disabled while an attachment is still processing", async () => {
    const pending = Promise.withResolvers<void>();
    const stored: Awaited<ReturnType<ArtifactSource["create"]>>[] = [];
    const artifacts: ArtifactSource = {
      create: async (file) => {
        await pending.promise;
        const artifact = {
          id: createId("artifact"),
          kind: "file" as const,
          mimeType: file.type || "application/octet-stream",
          name: file.name,
          size: file.size,
          sha256: "a".repeat(64),
          createdAt: 1,
        };
        stored.push(artifact);
        return artifact;
      },
      list: async () => stored,
      get: async () => {
        throw new Error("not needed");
      },
    };
    const conversationId = createId("conversation");
    const controller = new ConversationDraftController(
      createMemoryConversationDraftSource(() => 1),
      artifacts,
    );
    const user = userEvent.setup();
    const onStop = vi.fn();

    function PendingComposer() {
      const view = useConversationDraft(controller, conversationId);
      return view ? (
        <Composer
          running
          conversationId={conversationId}
          draft={view.draft}
          attachments={view.attachments}
          draftController={controller}
          onSend={vi.fn()}
          onStop={onStop}
        />
      ) : null;
    }

    render(<PendingComposer />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        items: [
          {
            kind: "file",
            getAsFile: () => new File(["evidence"], "pending.txt", { type: "text/plain" }),
          },
        ],
        getData: () => "",
      },
    });
    // The upload is still in flight, so nothing is staged in the draft yet and the send stays inert.
    expect(screen.queryByText("pending.txt")).not.toBeInTheDocument();
    const stop = await screen.findByRole("button", { name: "停止任务" });
    expect(stop).toBeEnabled();
    await user.click(stop);
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
    pending.resolve();
  });

  it("steers text-only running input immediately with Ctrl or Command Enter", async () => {
    const onSend = vi.fn();
    const onQueue = vi.fn();
    const onSteer = vi.fn(async () => true);
    render(<DraftComposer running onSend={onSend} onQueue={onQueue} onSteer={onSteer} />);
    const textbox = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.change(textbox, { target: { value: "立即改为检查来源" } });
    await waitFor(() => expect(textbox).toHaveValue("立即改为检查来源"));

    fireEvent.keyDown(textbox, { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(onSteer).toHaveBeenCalledWith("立即改为检查来源", []));
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    await waitFor(() => expect(textbox).toHaveValue(""));
  });

  it("closes slash suggestions on Escape without blurring the textarea or stopping", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<DraftChatShell messages={[]} status="running" onSend={vi.fn()} onStop={onStop} />);
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    await user.type(input, "/re");
    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(input).toHaveValue("/re");
    expect(onStop).not.toHaveBeenCalled();
  });

  it("ignores IME and Escape while running, and Ctrl+Enter steers", async () => {
    const onSteer = vi.fn();
    const onQueue = vi.fn();
    const onStop = vi.fn();
    render(
      <DraftComposer
        running
        onSend={vi.fn()}
        onSteer={onSteer}
        onQueue={onQueue}
        onStop={onStop}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.change(input, { target: { value: "先看校验" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSteer).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(onSteer).toHaveBeenCalledWith("先看校验", []));
  });

  it("queues a running message together with its attachments and clears the draft", async () => {
    const onSend = vi.fn();
    const onQueue = vi.fn(async () => true);
    const file = new File(["image"], "running.png", { type: "image/png" });
    const user = userEvent.setup();
    render(<DraftComposer running onSend={onSend} onQueue={onQueue} />);

    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.paste(input, {
      clipboardData: {
        files: [file],
        items: [{ kind: "file", getAsFile: () => file }],
        getData: () => "",
      },
    });
    const textbox = screen.getByRole("combobox", { name: "给 Agent 的补充指令" });
    await waitFor(() => expect(screen.getByText("running.png")).toBeInTheDocument());
    await user.type(textbox, "结合截图继续检查");
    await user.click(screen.getByRole("button", { name: "排队发送" }));

    await waitFor(() => expect(onQueue).toHaveBeenCalledOnce());
    const [message, artifactIds] = onQueue.mock.calls[0] as unknown as [string, readonly string[]];
    expect(message).toBe("结合截图继续检查");
    expect(artifactIds).toHaveLength(1);
    expect(screen.queryByText("带附件的消息请等待当前运行结束")).not.toBeInTheDocument();
    await waitFor(() => expect(textbox).toHaveValue(""));
    await waitFor(() => expect(screen.queryByText("running.png")).not.toBeInTheDocument());
    expect(onSend).not.toHaveBeenCalled();
  });

  it("steers with attachments instead of refusing the shortcut", async () => {
    const onSteer = vi.fn(async () => true);
    const file = new File(["image"], "steer.png", { type: "image/png" });
    const user = userEvent.setup();
    render(<DraftComposer running onSend={vi.fn()} onSteer={onSteer} />);

    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.paste(input, {
      clipboardData: {
        files: [file],
        items: [{ kind: "file", getAsFile: () => file }],
        getData: () => "",
      },
    });
    await waitFor(() => expect(screen.getByText("steer.png")).toBeInTheDocument());
    await user.type(input, "先看这张图");
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(onSteer).toHaveBeenCalledOnce());
    const [message, artifactIds] = onSteer.mock.calls[0] as unknown as [string, readonly string[]];
    expect(message).toBe("先看这张图");
    expect(artifactIds).toHaveLength(1);
    expect(screen.queryByText("带附件的消息请等待当前运行结束")).not.toBeInTheDocument();
  });

  it("accepts a new attachment while the run is active", async () => {
    const user = userEvent.setup();
    render(<DraftComposer running onSend={vi.fn()} onQueue={async () => true} />);

    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.paste(input, {
      clipboardData: {
        files: [new File(["image"], "late.png", { type: "image/png" })],
        items: [
          {
            kind: "file",
            getAsFile: () => new File(["image"], "late.png", { type: "image/png" }),
          },
        ],
        getData: () => "",
      },
    });

    await waitFor(() => expect(screen.getByText("late.png")).toBeInTheDocument());
    expect(screen.queryByText("带附件的消息请等待当前运行结束")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /移除附件 late\.png|预览附件 late\.png/ }));
  });
});

describe("MessageList", () => {
  it("shows transient run progress at the end of the conversation without adding a message", () => {
    const userMessage = message("user", "检查当前页面");
    const { container, rerender } = render(
      <MessageList
        messages={[userMessage]}
        streaming
        activity={{ phase: "requesting", detail: "等待模型响应", startedAt: 1_000 }}
      />,
    );

    const progress = screen.getByRole("status");
    expect(progress).toHaveClass("wa-conversation-progress");
    expect(progress).toHaveTextContent("请求模型等待模型响应");
    expect(progress.querySelector(".wa-conversation-progress-label")).toHaveTextContent("请求模型");
    // The waiting dot is a real node now — getComputedStyle-able, animation from tokens.css.
    expect(progress.querySelector(".wa-conversation-progress-dot")).not.toBeNull();
    expect(progress.querySelector("strong")).not.toBeInTheDocument();
    expect(progress.querySelector("time")).toHaveTextContent("已等待");
    expect(container.querySelectorAll("[data-message-id]")).toHaveLength(1);
    // The progress row alone communicates waiting; it does not reserve a fake reply block.
    expect(container.querySelector(".wa-waiting-skeleton")).toBeNull();

    rerender(
      <MessageList
        messages={[userMessage]}
        streaming
        activity={{ phase: "tool", detail: "page_snapshot", startedAt: 1_200 }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("执行工具page_snapshot");
    expect(screen.getByRole("status").querySelector("time")).toHaveTextContent("已用");
    expect(container.querySelectorAll(".wa-conversation-progress")).toHaveLength(1);
    // Tool phases own the row; the skeleton yields.
    expect(container.querySelector(".wa-waiting-skeleton")).toBeNull();

    rerender(
      <MessageList
        messages={[userMessage, message("assistant", "这是页面摘要。")]}
        streaming
        activity={{ phase: "streaming", detail: "模型正在生成回复", startedAt: 1_400 }}
      />,
    );
    expect(container.querySelector(".wa-waiting-skeleton")).toBeNull();

    rerender(<MessageList messages={[userMessage]} />);
    expect(container.querySelector(".wa-conversation-progress")).toBeNull();
    expect(container.querySelector(".wa-waiting-skeleton")).toBeNull();
  });

  it("expands new long assistant messages and persists toggle choices", async () => {
    const user = userEvent.setup();
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "长回复内容"),
      collapsed: false,
    });
    const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return this.classList.contains("wa-message-content-inner") ? 520 : 0;
      },
    });
    const range = document.createRange();
    Object.defineProperty(range, "getBoundingClientRect", { value: () => ({ height: 520 }) });
    const createRange = vi.spyOn(document, "createRange").mockReturnValue(range);
    const onToggleMessageCollapsed = vi.fn(async () => true);
    try {
      render(
        <MessageList messages={[assistant]} onToggleMessageCollapsed={onToggleMessageCollapsed} />,
      );

      const content = screen.getByText("长回复内容").closest(".wa-message-content-inner");
      expect(content?.parentElement).not.toHaveClass("is-collapsed");
      const collapse = await screen.findByRole("button", { name: "收起" });
      expect(collapse).toHaveAttribute("aria-expanded", "true");
      await user.click(collapse);
      expect(await screen.findByRole("button", { name: "展开全文" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      expect(content?.parentElement).toHaveClass("is-collapsed");
      await user.click(screen.getByRole("button", { name: "展开全文" }));
      expect(await screen.findByRole("button", { name: "收起" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      expect(content?.parentElement).not.toHaveClass("is-collapsed");
      expect(onToggleMessageCollapsed).toHaveBeenNthCalledWith(1, assistant, true);
      expect(onToggleMessageCollapsed).toHaveBeenNthCalledWith(2, assistant, false);
    } finally {
      createRange.mockRestore();
      if (scrollHeightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeightDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
      }
    }
  });

  it("displays honest error message when copy fails (WA-049)", async () => {
    const user = userEvent.setup();
    const assistant = CanonicalMessageSchema.parse(message("assistant", "要复制的文本"));
    const originalClipboard = navigator.clipboard;
    const originalExecCommand = document.execCommand;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("clipboard denied")) },
    });
    document.execCommand = vi.fn().mockReturnValue(false);

    try {
      render(<MessageList messages={[assistant]} />);
      const copyButton = screen.getByRole("button", { name: "复制这条消息" });
      await user.click(copyButton);

      expect(await screen.findByText("复制失败，请手动选中文本复制")).toBeInTheDocument();
      expect(copyButton).toHaveAttribute("data-tip", "复制失败，请手动选中文本复制");
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: originalClipboard,
        });
      }
      document.execCommand = originalExecCommand;
    }
  });

  it("remeasures completed messages when deferred layout becomes visible or the same message receives more content", async () => {
    let height = 0;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return this.classList.contains("wa-message-content-inner") ? height : 0;
      },
    });
    let visible: (() => void) | undefined;
    const disconnect = vi.fn();
    const previous = globalThis.IntersectionObserver;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          visible = () => callback([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const initial = CanonicalMessageSchema.parse({
      ...message("assistant", "Hidden table"),
      collapsed: false,
    });
    try {
      const { rerender } = render(<MessageList messages={[initial]} />);
      expect(screen.queryByRole("button", { name: "展开全文" })).toBeNull();
      height = 520;
      await act(async () => visible?.());
      expect(await screen.findByRole("button", { name: "收起" })).toBeVisible();
      await userEvent.setup().click(screen.getByRole("button", { name: "收起" }));
      expect(await screen.findByRole("button", { name: "展开全文" })).toBeVisible();
      height = 0;
      rerender(
        <MessageList messages={[{ ...initial, content: "Short replacement", collapsed: false }]} />,
      );
      expect(screen.queryByRole("button", { name: "展开全文" })).toBeNull();
      height = 520;
      rerender(
        <MessageList messages={[{ ...initial, content: "Long replacement", collapsed: true }]} />,
      );
      expect(await screen.findByRole("button", { name: "展开全文" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    } finally {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "scrollHeight", descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
      vi.stubGlobal("IntersectionObserver", previous);
    }
  });

  it("reveals and highlights a search target outside the latest message batch", async () => {
    const messages = Array.from({ length: 205 }, (_, index) =>
      message("assistant", index === 4 ? "很早以前的 Cloudflare Tunnel 证据" : `历史消息 ${index}`),
    );
    const target = messages[4];
    if (!target) throw new Error("search target fixture is missing");
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    try {
      render(
        <MessageList messages={messages} searchTarget={{ messageId: target.id, request: 1 }} />,
      );

      const revealed = await screen.findByText("很早以前的 Cloudflare Tunnel 证据");
      expect(revealed.closest(".wa-message")).toHaveClass("wa-search-hit");
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      if (descriptor) Object.defineProperty(Element.prototype, "scrollIntoView", descriptor);
      else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("shows the source of every untrusted tool result", () => {
    const labels = [
      ["page", "页面"],
      ["web", "网络"],
      ["server", "服务端"],
      ["cross-tab", "跨标签页"],
      ["attachment", "附件"],
      ["local-file", "本地文件"],
    ] as const;
    const messages = labels.map(([outputTrust], index) =>
      CanonicalMessageSchema.parse({
        ...message("tool", `result-${index}`),
        id: createId("message"),
        toolResult: {
          toolCallId: `provider-call-${index}`,
          name: `fixture_tool_${index}`,
          result: `result-${index}`,
          outputTrust,
        },
      }),
    );

    render(<MessageList messages={messages} />);

    for (const [, label] of labels) expect(screen.getByText(label)).toBeVisible();
  });

  it("hides the empty trace on a successful text-only assistant reply", () => {
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "普通文字回复"),
      runOutcome: "success",
      traceDurationMs: 1_250,
      runDurationMs: 2_500,
    });
    const { container } = render(<MessageList messages={[assistant]} />);

    expect(container.querySelector(".wa-execution-trace")).not.toBeInTheDocument();
    expect(screen.getByText("普通文字回复")).toBeVisible();
  });

  it("folds a completed tool round into the upstream assistant execution trace", async () => {
    const user = userEvent.setup();
    const conversationId = createId("conversation");
    const userMessage = CanonicalMessageSchema.parse({
      ...message("user", "READ_TITLE"),
      conversationId,
    });
    const toolAssistant = CanonicalMessageSchema.parse({
      ...message("assistant", ""),
      conversationId,
      runOutcome: "success",
      traceDurationMs: 1_250,
      runDurationMs: 3_000,
      toolCalls: [
        { id: "provider-read-title", name: "page_snapshot", arguments: {}, status: "committed" },
      ],
    });
    const toolResult = CanonicalMessageSchema.parse({
      ...message("tool", '{"title":"E2E Basic"}'),
      conversationId,
      toolResult: {
        toolCallId: "provider-read-title",
        name: "page_snapshot",
        result: '{"title":"E2E Basic"}',
        outputTrust: "page",
        status: "completed",
        durationMs: 1_250,
      },
    });
    const finalAssistant = CanonicalMessageSchema.parse({
      ...message("assistant", "标题为 E2E Basic"),
      conversationId,
    });

    const { container } = render(
      <MessageList messages={[userMessage, toolAssistant, toolResult, finalAssistant]} />,
    );

    expect(container.querySelectorAll(".wa-message")).toHaveLength(3);
    expect(container.querySelectorAll(".wa-message")[1]).toHaveClass("wa-message-trace-only");
    expect(
      container.querySelectorAll(".wa-message")[2]?.querySelector(".wa-execution-trace"),
    ).toBeNull();
    expect(screen.queryByText("工具结果")).not.toBeInTheDocument();
    expect(screen.getByText("已完成 · 3.0s")).toBeVisible();
    expect(screen.getByText("1 次调用 · 1.3s")).toBeVisible();
    expect(screen.queryByText("page_snapshot")).not.toBeVisible();

    await user.click(screen.getByRole("button", { name: "展开执行过程" }));
    expect(screen.getAllByText("整次任务 3.0s").length).toBeGreaterThan(0);
    expect(screen.getByText("page_snapshot")).toBeVisible();
    expect(screen.getAllByText("获取页面快照")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "展开工具 page_snapshot 详情" }));
    expect(screen.getByText("参数")).toBeVisible();
    expect(screen.getByText("返回结果")).toBeVisible();
    const traceCodes = container.querySelectorAll(".wa-execution-trace-code");
    expect(traceCodes[1]).toHaveTextContent('"title": "E2E Basic"');
    expect(screen.getByText("页面")).toBeVisible();
    expect(screen.getByText("完成 · 1.3s")).toBeVisible();
    expect(screen.getByText("标题为 E2E Basic")).toBeVisible();
  });

  it("shows an aborted-turn recovery row with regenerate action when run stops before reply", async () => {
    const user = userEvent.setup();
    const onRegenerate = vi.fn();
    const promptMessage = message("user", "分析当前页面");
    render(
      <MessageList messages={[promptMessage]} runStatus="aborted" onRegenerate={onRegenerate} />,
    );
    expect(screen.getByText("已停止生成")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "重新生成" }));
    expect(onRegenerate).toHaveBeenCalledWith(promptMessage);
  });

  it("shows honest pure-chat empty copy on restricted pages", () => {
    render(<MessageList messages={[]} pageUnavailable />);
    expect(
      screen.getByText("当前页面仅支持纯对话，可直接提问或输入 @ 关联其他网页。"),
    ).toBeVisible();
  });

  it("treats a successful tool result as authoritative over a stale uncertain call state", () => {
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "已完成页面检查"),
      runOutcome: "success",
      toolCalls: [
        { id: "stale-uncertain-call", name: "page_snapshot", arguments: {}, status: "uncertain" },
      ],
    });
    const result = CanonicalMessageSchema.parse({
      ...message("tool", "页面读取完成"),
      conversationId: assistant.conversationId,
      toolResult: {
        toolCallId: "stale-uncertain-call",
        name: "page_snapshot",
        result: "页面读取完成",
        outputTrust: "page",
        status: "completed",
      },
    });
    const { container } = render(<MessageList messages={[assistant, result]} />);

    expect(container.querySelector(".wa-execution-trace-status")).toHaveTextContent("已完成");
    expect(container.querySelector('[data-status="completed"]')).toBeInTheDocument();
    expect(container.querySelector('[data-status="uncertain"]')).not.toBeInTheDocument();
  });

  it("shows failed tool and run outcomes in the assistant trace", async () => {
    const user = userEvent.setup();
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "部分结果"),
      runOutcome: "error",
      traceError: "请求被中断",
      traceDurationMs: 2_500,
      runDurationMs: 2_500,
      toolCalls: [
        { id: "provider-failed", name: "click_element", arguments: {}, status: "failed" },
      ],
    });
    const failedResult = CanonicalMessageSchema.parse({
      ...message("tool", "按钮当前不可用"),
      conversationId: assistant.conversationId,
      status: "error",
      toolResult: {
        toolCallId: "provider-failed",
        name: "click_element",
        result: "按钮当前不可用",
        outputTrust: "page",
        status: "failed",
      },
    });
    const { container } = render(<MessageList messages={[assistant, failedResult]} />);

    expect(container.querySelector(".wa-execution-trace-status")).toHaveTextContent("失败");
    expect(screen.getByText(/1 次调用.*2\.5s/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "展开执行过程" }));
    expect(container.querySelector(".wa-execution-trace-summary")).toHaveTextContent(
      "点击元素：请求被中断",
    );
    expect(screen.getByText("原因：按钮当前不可用")).toBeVisible();
    expect(container.querySelector('[data-status="failed"]')).toBeInTheDocument();
  });

  it.each([
    ["aborted", "已停止", false],
    ["limit", "已达上限", true],
  ] as const)("keeps %s distinct from success and failure", (runOutcome, label, failed) => {
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "部分结果"),
      runOutcome,
      traceDurationMs: 2_500,
    });
    const { container } = render(<MessageList messages={[assistant]} />);

    expect(container.querySelector(".wa-execution-trace-status")).toHaveTextContent(label);
    if (failed)
      expect(container.querySelector(".wa-execution-trace-status")).toHaveClass("is-failed");
    else expect(container.querySelector(".wa-execution-trace-status")).not.toHaveClass("is-failed");
  });

  it("highlights an incomplete model response as a non-success outcome", () => {
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "部分答复"),
      incompleteReason: "truncated",
      runOutcome: "error",
    });
    const { container } = render(<MessageList messages={[assistant]} />);

    expect(container.querySelector(".wa-execution-trace-status")).toHaveTextContent("未完整");
    expect(container.querySelector(".wa-execution-trace-status")).toHaveClass("is-failed");
    expect(container.querySelector(".wa-execution-trace-summary")).toHaveTextContent(
      "模型输出达到长度上限",
    );
  });

  it("renders a friendly fallback for archived empty-response reasons", () => {
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", ""),
      incompleteReason: "empty_response",
      runOutcome: "error",
    });
    const { container } = render(<MessageList messages={[assistant]} />);

    expect(container.querySelector(".wa-execution-trace-summary")).toHaveTextContent(
      "模型未返回内容",
    );
    expect(container.querySelector(".wa-execution-trace-summary")).not.toHaveTextContent(
      "empty_response",
    );
  });

  it("shows the specific no-progress failure in the execution trace", () => {
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "部分结果"),
      incompleteReason: "no_progress",
      runOutcome: "error",
    });
    const { container } = render(<MessageList messages={[assistant]} />);

    expect(container.querySelector(".wa-execution-trace-summary")).toHaveTextContent(
      "相同工具调用持续失败",
    );
    expect(container.querySelector(".wa-execution-trace-status")).toHaveTextContent("未完整");
  });

  it("does not leave a dispatched tool looking active after its run fails", async () => {
    const user = userEvent.setup();
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", "部分结果"),
      runOutcome: "error",
      traceError: "页面响应中断",
      runDurationMs: 3_000,
      toolCalls: [
        {
          id: "provider-uncertain",
          name: "click_element",
          arguments: {},
          status: "dispatched",
          durationMs: 1_750,
        },
      ],
    });
    const { container } = render(<MessageList messages={[assistant]} />);

    await user.click(screen.getByRole("button", { name: "展开执行过程" }));
    expect(container.querySelector('[data-status="uncertain"]')).toBeInTheDocument();
    expect(screen.getByText("结果：执行结果未确认，请核验后再操作")).toBeVisible();
  });

  it("labels a background-tab outcome as untrusted task context and does not offer editing", () => {
    const outcome = CanonicalMessageSchema.parse({
      ...message("user", "后台任务完成"),
      kind: "background-tab-outcome",
    });

    render(<MessageList messages={[outcome]} />);

    expect(screen.getByText("后台任务")).toBeVisible();
    expect(screen.queryByRole("button", { name: "编辑这条消息" })).toBeNull();
  });

  it("renders a persistent failure notice without message actions", () => {
    const notice = CanonicalMessageSchema.parse({
      ...message("system", "请求失败：模型服务暂时不可用"),
      kind: "notice",
      noticeLevel: "error",
    });

    render(<MessageList messages={[notice]} />);

    expect(screen.getByRole("alert")).toHaveTextContent("模型服务暂时不可用");
    expect(screen.queryByRole("group", { name: "消息操作" })).not.toBeInTheDocument();
  });

  it("offers retry, edit-resend, settings and details on the latest failure only", async () => {
    const user = userEvent.setup();
    const ask = message("user", "总结页面");
    const notice = CanonicalMessageSchema.parse({
      ...message("system", "请求失败：Provider HTTP 401: unauthorized"),
      kind: "notice",
      noticeLevel: "error",
    });
    const onEdit = vi.fn(async () => true);
    const onOpenSettings = vi.fn();
    render(
      <MessageList messages={[ask, notice]} onEdit={onEdit} onOpenSettings={onOpenSettings} />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("API 密钥无效或已过期");
    await user.click(screen.getByRole("button", { name: "详情" }));
    expect(screen.getByText("Provider HTTP 401: unauthorized")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开设置" }));
    expect(onOpenSettings).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onEdit).toHaveBeenCalledWith(ask, "总结页面");
    await user.click(screen.getByRole("button", { name: "编辑后重发" }));
    expect(screen.getByDisplayValue("总结页面")).toBeInTheDocument();
  });

  it("dismisses an inline error notice without resurfacing the duplicate RunErrorBar", async () => {
    const user = userEvent.setup();
    const ask = message("user", "总结页面");
    const errorContent = "请求失败：模型服务暂时不可用";
    const notice = CanonicalMessageSchema.parse({
      ...message("system", errorContent),
      kind: "notice",
      noticeLevel: "error",
    });
    const onDismissError = vi.fn();
    const onDismissNotice = vi.fn(async () => true);
    const harness = createDraftTestHarness();

    const view = render(
      <ChatShell
        conversationId={harness.conversationId}
        draftController={harness.controller}
        title="测试会话"
        messages={[ask, notice]}
        status="failed"
        error={errorContent}
        onDismissError={onDismissError}
        onDismissNotice={onDismissNotice}
        onSend={vi.fn()}
      />,
    );

    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "关闭错误提示" }));

    expect(onDismissNotice).toHaveBeenCalledWith(notice);
    expect(onDismissError).toHaveBeenCalledTimes(1);

    // Even before parent clears `error`, once the notice disappears RunErrorBar stays dismissed.
    view.rerender(
      <ChatShell
        conversationId={harness.conversationId}
        draftController={harness.controller}
        title="测试会话"
        messages={[ask]}
        status="failed"
        error={errorContent}
        onDismissError={onDismissError}
        onDismissNotice={onDismissNotice}
        onSend={vi.fn()}
      />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders only approved Markdown images without leaking the page referrer", () => {
    const remote = message(
      "assistant",
      "![远程图](https://cdn.example.test/image.png)\n\n![内联图](data:image/png;base64,iVBORw0KGgo=)\n\n![危险图](data:text/html;base64,PHNjcmlwdD4=)",
    );

    render(<MessageList messages={[remote]} />);

    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(2);
    expect(images.map((image) => image.getAttribute("src"))).toEqual([
      "https://cdn.example.test/image.png",
      "data:image/png;base64,iVBORw0KGgo=",
    ]);
    for (const image of images) {
      expect(image).toHaveAttribute("loading", "lazy");
      expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
    }
    expect(screen.queryByRole("img", { name: "危险图" })).not.toBeInTheDocument();
  });

  it("preserves upstream-safe Markdown link protocols and blocks executable URLs", () => {
    const assistant = message(
      "assistant",
      "[磁力下载](magnet:?xt=urn:btih:abc&dn=Sample)\n\n[站内路径](/downloads)\n\n[危险链接](javascript:alert%281%29)",
    );

    render(<MessageList messages={[assistant]} />);

    expect(screen.getByRole("link", { name: "磁力下载" })).toHaveAttribute(
      "href",
      "magnet:?xt=urn:btih:abc&dn=Sample",
    );
    expect(screen.getByRole("link", { name: "站内路径" })).toHaveAttribute("href", "/downloads");
    expect(screen.getByRole("link", { name: "危险链接" })).toHaveAttribute("href", "#");
  });

  it("opens Markdown images in a modal lightbox and isolates the chat", async () => {
    const user = userEvent.setup();
    const remote = message("assistant", "![页面截图](https://cdn.example.test/shot.png)");

    const { container } = render(<MessageList messages={[remote]} />);
    await user.click(screen.getByRole("img", { name: "页面截图" }));

    const lightbox = screen.getByRole("dialog", { name: "截图放大预览" });
    expect(document.body.lastElementChild).toBe(lightbox);
    expect(container.inert).toBe(true);
    expect(document.body).toHaveStyle({ overflow: "hidden" });
    expect(screen.getByRole("button", { name: "重置图片缩放" })).toHaveTextContent("100%");

    await user.click(screen.getByRole("button", { name: "放大图片" }));
    expect(screen.getByRole("img", { name: "页面截图，125%" })).toHaveStyle({
      transform: "scale(1.25)",
    });

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "截图放大预览" })).not.toBeInTheDocument();
    expect(document.body).not.toHaveStyle({ overflow: "hidden" });
  });

  it("keeps an outer modal isolated while its Markdown lightbox is open", async () => {
    const user = userEvent.setup();
    document.body.style.overflow = "auto";
    render(<NestedLightboxHarness />);

    const outerTrigger = screen.getByRole("button", { name: "打开外层 Modal" });
    const background = screen.getByRole("button", { name: "背景控件" });
    await user.click(outerTrigger);

    const outer = screen.getByRole("dialog", { name: "外层 Modal" });
    const outerContainer = outer.parentElement;
    if (!(outerContainer instanceof HTMLElement))
      throw new Error("outer modal container is missing");
    expect(background.inert).toBe(true);

    const image = screen.getByRole("img", { name: "页面截图" });
    await user.click(image);

    const lightbox = screen.getByRole("dialog", { name: "截图放大预览" });
    expect(outerContainer.inert).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");

    await user.click(screen.getByRole("button", { name: "关闭截图" }));
    await waitFor(() => expect(lightbox).not.toBeInTheDocument());
    expect(outerContainer.inert).toBeFalsy();
    expect(background.inert).toBe(true);
    expect(image).toHaveFocus();
    expect(document.body.style.overflow).toBe("auto");

    await user.click(screen.getByRole("button", { name: "关闭外层 Modal" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "外层 Modal" })).not.toBeInTheDocument(),
    );
    expect(background.inert).toBeFalsy();
    expect(outerTrigger).toHaveFocus();
    expect(document.body.style.overflow).toBe("auto");
  });

  it("releases the nested lightbox scroll lock when its ShadowRoot host unmounts", async () => {
    const user = userEvent.setup();
    document.body.style.overflow = "scroll";
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const uiRoot = document.createElement("div");
    uiRoot.className = "wa-root";
    const mount = document.createElement("div");
    uiRoot.append(mount);
    shadowRoot.append(uiRoot);
    document.body.append(host);

    const view = render(
      <UiRootProvider container={uiRoot}>
        <NestedLightboxHarness />
      </UiRootProvider>,
      { container: mount },
    );
    const shadowView = within(mount);
    await user.click(shadowView.getByRole("button", { name: "打开外层 Modal" }));
    await user.click(shadowView.getByRole("img", { name: "页面截图" }));
    expect(shadowRoot.querySelector('[aria-label="截图放大预览"]')).toBeInTheDocument();
    expect(mount.inert).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");

    view.unmount();
    expect(shadowRoot.querySelector('[aria-label="截图放大预览"]')).not.toBeInTheDocument();
    expect(mount.inert).toBeFalsy();
    expect(document.body.style.overflow).toBe("scroll");
    host.remove();
  });

  it("restores Markdown image focus after the message rerenders while the lightbox is open", async () => {
    const user = userEvent.setup();
    const remote = message("assistant", "![页面截图](https://cdn.example.test/shot.png)");
    const view = render(<MessageList messages={[remote]} />);
    const image = screen.getByRole("img", { name: "页面截图" });

    await user.click(image);
    view.rerender(
      <MessageList
        messages={[{ ...remote, content: `${remote.content}\n`, updatedAt: remote.updatedAt + 1 }]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "关闭截图" }));

    expect(screen.getByRole("img", { name: "页面截图" })).toHaveFocus();
  });

  it("keeps the Markdown lightbox inside the Agent shadow root", async () => {
    const user = userEvent.setup();
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const uiRoot = document.createElement("div");
    uiRoot.className = "wa-root";
    const mount = document.createElement("div");
    uiRoot.append(mount);
    shadowRoot.append(uiRoot);
    document.documentElement.append(host);
    const remote = message("assistant", "![页面截图](https://cdn.example.test/shot.png)");

    const view = render(<MessageList messages={[remote]} />, { container: mount });
    const image = shadowRoot.querySelector<HTMLImageElement>('[alt="页面截图"]');
    if (!image) throw new Error("shadow-root Markdown image is missing");
    await user.click(image);

    const lightbox = shadowRoot.querySelector('[role="dialog"][aria-label="截图放大预览"]');
    expect(lightbox).toBeInTheDocument();
    expect(lightbox?.getRootNode()).toBe(shadowRoot);
    const overlay = uiRoot.querySelector("[data-duoflow-overlay-root]");
    expect(overlay).toBeInTheDocument();
    expect(lightbox?.parentElement).toBe(overlay);
    expect(document.body.querySelector(".wa-shot-lb")).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    view.unmount();
    host.remove();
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
    await user.click(screen.getByRole("button", { name: /滚动到底部$/u }));
    expect(boundary.scrollTop).toBe(1_000);
    expect(screen.queryByRole("button", { name: "滚动到底部" })).not.toBeInTheDocument();
  });

  it("animates newly appended messages without replaying animation for history", () => {
    const older = message("assistant", "已有回复");
    const newer = message("user", "刚刚发送");
    const loadedEarlier = message("assistant", "更早的历史");
    const view = render(<MessageList conversationKey="arrival-test" messages={[older]} />);

    view.rerender(<MessageList conversationKey="arrival-test" messages={[older, newer]} />);
    expect(document.querySelector(`[data-message-id="${newer.id}"]`)).toHaveClass("wa-message-new");

    view.rerender(
      <MessageList conversationKey="arrival-test" messages={[loadedEarlier, older, newer]} />,
    );
    expect(document.querySelector(`[data-message-id="${loadedEarlier.id}"]`)).not.toHaveClass(
      "wa-message-new",
    );
  });
});

describe("ChatShell", () => {
  it("stores selected files through the shared draft controller and sends only Artifact IDs", async () => {
    const stored: Awaited<ReturnType<ArtifactSource["create"]>>[] = [];
    const artifacts: ArtifactSource = {
      create: async (file) => {
        const artifact = {
          id: createId("artifact"),
          kind: "file" as const,
          mimeType: file.type || "application/octet-stream",
          name: file.name,
          size: file.size,
          sha256: "a".repeat(64),
          createdAt: 1,
        };
        stored.push(artifact);
        return artifact;
      },
      list: async () => stored,
      get: async () => {
        throw new Error("not needed");
      },
    };
    const controller = new ConversationDraftController(
      createMemoryConversationDraftSource(() => 1),
      artifacts,
    );
    const conversationId = createId("conversation");
    const onSend = vi.fn(async () => true);
    const user = userEvent.setup();
    render(
      <ChatShell
        messages={[]}
        status="paused"
        conversationId={conversationId}
        draftController={controller}
        onSend={onSend}
      />,
    );

    await user.upload(
      await screen.findByLabelText("添加附件"),
      new File(["evidence"], "evidence.txt", { type: "text/plain" }),
    );
    await screen.findByText("evidence.txt");
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "分析附件");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const sentDraft = (onSend.mock.calls as unknown as Array<[unknown]>)[0]?.[0];
    if (!sentDraft || typeof sentDraft !== "object") throw new Error("draft was not sent");
    const sent = sentDraft as { text: string; artifactIds: string[] };
    expect(sent).toMatchObject({ text: "分析附件" });
    expect(sent.artifactIds).toHaveLength(1);
    expect(sent.artifactIds[0]).toMatch(/^artifact_/);
    expect(JSON.stringify(sent)).not.toContain("evidence");
  });

  it("stores long pasted plain text as a removable attachment", async () => {
    render(<DraftChatShell messages={[]} status="paused" onSend={() => undefined} />);
    const composer = await screen.findByRole("combobox", { name: "给 Agent 的指令" });

    fireEvent.paste(composer, {
      clipboardData: {
        items: [],
        getData: (type: string) => (type === "text/plain" ? "材料".repeat(2_001) : ""),
      },
    });

    expect(await screen.findByText("粘贴的文本.txt")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "移除附件 粘贴的文本.txt" }));
    await waitFor(() => expect(screen.queryByText("粘贴的文本.txt")).not.toBeInTheDocument());
  });

  it("stores arbitrary dropped files in the Draft without flickering over nested content", async () => {
    render(<DraftChatShell messages={[]} status="paused" onSend={() => undefined} />);
    const shell = screen.getByRole("region", { name: "DuoFlow 对话" });
    const nested = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    const file = new File(['{"ok":true}'], "evidence.json", {
      type: "application/json",
    });
    const dataTransfer = { files: [file], types: ["Files"] };

    fireEvent.dragEnter(shell, { dataTransfer });
    fireEvent.dragEnter(nested, { dataTransfer });
    expect(screen.getByRole("status", { name: "拖放附件" })).toBeVisible();

    fireEvent.dragLeave(nested, { dataTransfer });
    expect(screen.getByRole("status", { name: "拖放附件" })).toBeVisible();

    fireEvent.drop(shell, { dataTransfer });
    expect(screen.queryByRole("status", { name: "拖放附件" })).not.toBeInTheDocument();
    await screen.findByText("evidence.json");
  });

  it("accepts a file dropped while the run is active", async () => {
    render(<DraftChatShell messages={[]} status="running" onSend={() => undefined} />);
    const shell = screen.getByRole("region", { name: "DuoFlow 对话" });
    const file = new File(["image"], "dropped-while-running.png", { type: "image/png" });

    fireEvent.drop(shell, { dataTransfer: { files: [file], types: ["Files"] } });

    expect(await screen.findByText("dropped-while-running.png")).toBeVisible();
    expect(screen.queryByText("带附件的消息请等待当前运行结束")).not.toBeInTheDocument();
  });

  it("reports the shared attachment limits for whole-panel drops", async () => {
    render(<DraftChatShell messages={[]} status="paused" onSend={() => undefined} />);
    const oversized = new File(["large"], "large.bin");
    Object.defineProperty(oversized, "size", { value: 30 * 1024 * 1024 + 1 });

    fireEvent.drop(screen.getByRole("region", { name: "DuoFlow 对话" }), {
      dataTransfer: { files: [oversized], types: ["Files"] },
    });

    expect(await screen.findByText(/单个附件不能超过 30 MiB/)).toBeVisible();
  });

  it("restores message following after the user sends an accepted instruction", async () => {
    const user = userEvent.setup();
    render(
      <DraftChatShell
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

    await user.type(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), "继续");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    expect(boundary.scrollTop).toBe(1_000);
  });

  it("restores message following before regenerating an assistant response", async () => {
    const assistant = message("assistant", "已有回复");
    const onRegenerate = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[assistant]}
        status="completed"
        onSend={() => undefined}
        onRegenerate={onRegenerate}
      />,
    );
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 200;
    fireEvent.scroll(boundary);

    await user.click(screen.getByRole("button", { name: "重新生成这条回复" }));

    expect(onRegenerate).toHaveBeenCalledWith(assistant);
    await waitFor(() => expect(boundary.scrollTop).toBe(1_000));
  });

  it("restores message following before rerunning an edited user message", async () => {
    const userMessage = message("user", "读取标题");
    const onEdit = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[userMessage]}
        status="completed"
        onSend={() => undefined}
        onEdit={onEdit}
      />,
    );
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 200;
    fireEvent.scroll(boundary);

    await user.click(screen.getByRole("button", { name: "编辑这条消息" }));
    const editor = screen.getByRole("textbox", { name: "编辑消息" });
    await user.clear(editor);
    await user.type(editor, "读取标题和副标题");
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));

    expect(onEdit).toHaveBeenCalledWith(userMessage, "读取标题和副标题");
    await waitFor(() => expect(boundary.scrollTop).toBe(1_000));
  });

  it("keeps the current scroll position when regeneration is not accepted", async () => {
    const assistant = message("assistant", "已有回复");
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[assistant]}
        status="completed"
        onSend={() => undefined}
        onRegenerate={() => false}
      />,
    );
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 200;
    fireEvent.scroll(boundary);

    await user.click(screen.getByRole("button", { name: "重新生成这条回复" }));

    expect(boundary.scrollTop).toBe(200);
    expect(screen.getByRole("button", { name: /滚动到底部$/u })).toBeInTheDocument();
  });

  it("keeps an edited draft open when the replacement run is not accepted", async () => {
    const userMessage = message("user", "读取标题");
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[userMessage]}
        status="completed"
        onSend={() => undefined}
        onEdit={() => false}
      />,
    );
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
    });
    boundary.scrollTop = 200;
    fireEvent.scroll(boundary);

    await user.click(screen.getByRole("button", { name: "编辑这条消息" }));
    const editor = screen.getByRole("textbox", { name: "编辑消息" });
    await user.clear(editor);
    await user.type(editor, "读取标题和副标题");
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));

    expect(screen.getByRole("textbox", { name: "编辑消息" })).toHaveValue("读取标题和副标题");
    expect(boundary.scrollTop).toBe(200);
  });

  it("offers only discard when an uncertain run cannot be resumed safely", () => {
    render(
      <DraftChatShell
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
      <DraftChatShell
        messages={[]}
        status="completed"
        usage={{
          turns: 3,
          hasTask: true,
          taskUsage: {
            taskCycleId: MessageIdSchema.parse(createId("message")),
            turns: 3,
            totalTokens: 1500,
            turnsComplete: true,
            tokensComplete: true,
            hasUsage: true,
            lastLatencyMs: 2400,
            pending: false,
          },
          context: { tokens: 1200, estimated: true, contextWindow: 1000000 },
          inputTokens: 1_200,
          outputTokens: 300,
          totalTokens: 1_500,
          lastCacheReadTokens: 800,
          lastTurnMs: 2_400,
        }}
        usageLimits={{ maxTurns: 2_000, contextWindow: 1_000_000 }}
        onSend={() => true}
      />,
    );

    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent("本次轮次 3");
    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent(
      "上下文 ~1.2k/1.0M",
    );
    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent(
      "本次用量 1.5k tok",
    );
    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent("上轮 2.4s");
  });

  it("formats sub-second usage latency in milliseconds", () => {
    render(
      <DraftChatShell
        messages={[]}
        status="completed"
        usage={{
          turns: 1,
          taskUsage: {
            taskCycleId: MessageIdSchema.parse(createId("message")),
            turns: 1,
            totalTokens: 999,
            turnsComplete: true,
            tokensComplete: true,
            hasUsage: true,
            lastLatencyMs: 368,
            pending: false,
          },
          context: { tokens: 999, estimated: false, contextWindow: 32000 },
          inputTokens: 999,
          outputTokens: 0,
          totalTokens: 999,
          lastTurnMs: 368,
        }}
        usageLimits={{ maxTurns: 20, contextWindow: 32_000 }}
        onSend={() => true}
      />,
    );

    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent(
      "上下文 999/32.0k",
    );
    expect(screen.getByRole("status", { name: "Agent 用量" })).toHaveTextContent("上轮 368ms");
  });

  it("preserves usage details disclosure and focus when usage refreshes", async () => {
    const user = userEvent.setup();
    const taskCycleId = MessageIdSchema.parse(createId("message"));
    const props = {
      messages: [],
      status: "completed" as const,
      usage: {
        turns: 1,
        hasTask: true,
        taskUsage: {
          taskCycleId,
          turns: 1,
          totalTokens: 120,
          turnsComplete: true,
          tokensComplete: true,
          hasUsage: true,
          lastLatencyMs: 240,
          pending: false,
        },
        context: { tokens: 100, estimated: false, contextWindow: 32_000 },
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        lastTurnMs: 240,
      },
      usageLimits: { maxTurns: 20, contextWindow: 32_000 },
      onSend: () => true,
    };
    const view = render(<DraftChatShell {...props} />);
    const summary = screen.getByText("详情");
    await user.click(summary);
    expect(summary).toHaveFocus();
    expect(screen.getByText("详情").closest("details")).toHaveAttribute("open");

    view.rerender(
      <DraftChatShell
        {...props}
        usage={{
          ...props.usage,
          turns: 2,
          taskUsage: { ...props.usage.taskUsage, turns: 2, totalTokens: 240 },
          totalTokens: 240,
        }}
      />,
    );

    const refreshedSummary = screen.getByText("详情");
    expect(refreshedSummary.closest("details")).toHaveAttribute("open");
    expect(refreshedSummary).toHaveFocus();
  });

  it("shows a known usage lower bound and an unknown context after interruption", () => {
    render(
      <DraftChatShell
        messages={[]}
        status="aborted"
        usage={{
          turns: 1,
          hasTask: true,
          taskUsage: {
            taskCycleId: MessageIdSchema.parse(createId("message")),
            turns: 2,
            totalTokens: 120,
            turnsComplete: true,
            tokensComplete: false,
            hasUsage: true,
            lastLatencyMs: null,
            pending: false,
          },
          context: { tokens: null, estimated: true, contextWindow: 32_000 },
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          lastTurnMs: 0,
        }}
        usageLimits={{ maxTurns: 20, contextWindow: 32_000 }}
        onSend={() => true}
      />,
    );

    const usage = screen.getByRole("status", { name: "Agent 用量" });
    expect(usage).toHaveTextContent("本次轮次 2");
    expect(usage).toHaveTextContent("上下文 —/32.0k");
    expect(usage).toHaveTextContent("本次用量 ≥120 tok");
    expect(usage).not.toHaveTextContent("上轮");
    fireEvent.click(screen.getByText("详情"));
    expect(usage).toHaveTextContent("会话历史累计（已记录）：1 轮 · 120 tok");
  });

  it("shows durable activity and a separate composer stop control", async () => {
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="waiting_tool"
        activity={{ phase: "tool", detail: "click_at", startedAt: Date.now() - 2_500 }}
        onStop={onStop}
        onSend={() => undefined}
      />,
    );

    const activity = screen.getByRole("status", { name: "Agent 活动" });
    expect(activity).toHaveTextContent("执行工具");
    expect(activity).toHaveTextContent("click_at");
    expect(activity).toHaveTextContent(/^[\s\S]*[23]秒[\s\S]*$/);
    const textbox = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    const composer = textbox.closest(".wa-composer");
    if (!(composer instanceof HTMLElement)) throw new Error("composer fixture is missing");
    await user.click(within(composer).getByRole("button", { name: "停止任务" }));
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("uses Command+Enter to steer while running", async () => {
    const onSteer = vi.fn(async () => true);
    const onQueue = vi.fn();
    render(<DraftComposer running onSend={vi.fn()} onQueue={onQueue} onSteer={onSteer} />);
    const textbox = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.change(textbox, { target: { value: "改查价格" } });
    await waitFor(() => expect(textbox).toHaveValue("改查价格"));
    fireEvent.keyDown(textbox, { key: "Enter", metaKey: true });
    await waitFor(() => expect(onSteer).toHaveBeenCalledWith("改查价格", []));
    expect(onQueue).not.toHaveBeenCalled();
  });

  it("uses the global running send mode for ordinary Enter", async () => {
    const onSteer = vi.fn(async () => true);
    const onQueue = vi.fn();
    render(
      <DraftComposer
        running
        runningSendMode="steer"
        onSend={vi.fn()}
        onQueue={onQueue}
        onSteer={onSteer}
      />,
    );
    const input = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    fireEvent.change(input, { target: { value: "立即调整" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onSteer).toHaveBeenCalledWith("立即调整", []));
    expect(onQueue).not.toHaveBeenCalled();
    expect(screen.queryByRole("radiogroup", { name: "运行中发送方式" })).toBeNull();
  });

  it("keeps streamed reasoning collapsed and renders content deltas incrementally", async () => {
    const user = message("user", "介绍杭州");
    const base = message("assistant", "");
    const frame = (content: string, reasoning: string) =>
      CanonicalMessageSchema.parse({ ...base, content, reasoning, status: "streaming" });
    const props = {
      status: "running" as const,
      activity: { phase: "streaming" as const, detail: "模型正在生成回复", startedAt: 1 },
      onStop: vi.fn(),
      onSend: () => undefined,
    };
    const view = render(<DraftChatShell messages={[user, frame("", "先想想杭州的")]} {...props} />);
    expect(screen.getByText("思考中…")).toBeInTheDocument();
    // WA-024: the reasoning body is available but not shown by default; models often reason in
    // another language, and an open pane pushed the answer out of view.
    const details = () => document.querySelector(".wa-execution-trace-detail.is-live");
    expect(details()).not.toBeVisible();

    view.rerender(
      <DraftChatShell messages={[user, frame("", "先想想杭州的历史与西湖。")]} {...props} />,
    );
    expect(details()).toHaveTextContent("先想想杭州的历史与西湖。");

    const chunks = ["杭州", "是浙江", "省会，", "以西湖闻名。"];
    let content = "";
    for (const chunk of chunks) {
      content += chunk;
      view.rerender(
        <DraftChatShell messages={[user, frame(content, "先想想杭州的历史与西湖。")]} {...props} />,
      );
      expect(screen.queryByText("思考中…")).toBeNull();
    }
    // Streaming content is presented on a coalesced cadence rather than per delta; whatever the
    // last frame was, the final content must be on screen once the stream settles.
    await waitFor(() =>
      expect(screen.getByText("杭州是浙江省会，以西湖闻名。")).toBeInTheDocument(),
    );
  });

  it("renders streaming activity inside the active assistant message", () => {
    render(
      <DraftChatShell
        messages={[
          message("user", "检查页面"),
          { ...message("assistant", "第一段"), reasoning: "正在整理要点" },
        ]}
        status="running"
        activity={{ phase: "streaming", detail: "模型正在生成回复", startedAt: 1 }}
        onStop={vi.fn()}
        onSend={() => undefined}
      />,
    );

    const assistant = screen.getByText("第一段").closest(".wa-message-assistant");
    expect(assistant).toHaveTextContent("生成中…");
    const trace = assistant?.querySelector(".wa-execution-trace");
    expect(trace).toBeInTheDocument();
    expect(trace?.querySelector(".wa-execution-trace-status")).toHaveClass("is-active");
    const head = assistant?.querySelector(".wa-execution-trace-head");
    const toggle = assistant?.querySelector(".wa-execution-trace-toggle");
    expect(head?.tagName).toBe("DIV");
    expect(toggle?.tagName).toBe("BUTTON");
    expect(head).toContainElement(toggle as HTMLElement);
  });

  it("keeps a paused approval visible and stoppable while its empty send remains a status", async () => {
    const onStop = vi.fn();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        activity={{ phase: "approval", detail: "确认", startedAt: 1 }}
        onStop={onStop}
        onSend={() => undefined}
      />,
    );
    expect(await screen.findByPlaceholderText("先处理上方确认")).toBeInTheDocument();
    // R3-A/Q2: approval keeps the capsule (stop button + status span) and stop keeps working.
    await userEvent.click(screen.getByRole("button", { name: "停止任务" }));
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("projects approval state into the composer task group without changing stop handling", async () => {
    const onStop = vi.fn();
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        activity={{ phase: "approval", detail: "等待工具确认", startedAt: 1 }}
        onStop={onStop}
        onSend={() => undefined}
      />,
    );
    const input = await screen.findByPlaceholderText("先处理上方确认");
    expect(input.closest(".wa-composer")).toHaveAttribute("data-task-state", "approval");
    expect(screen.queryByRole("radiogroup", { name: "运行中发送方式" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "停止任务" }));
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("keeps stop separate from the empty running composer send control", async () => {
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        activity={{ phase: "streaming", detail: "模型正在生成回复", startedAt: 1 }}
        onStop={onStop}
        onSend={() => undefined}
      />,
    );

    const textbox = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    const composer = textbox.closest(".wa-composer");
    if (!(composer instanceof HTMLElement)) throw new Error("composer fixture is missing");
    // One stop control, and the running state is now text rather than a second clickable stop.
    expect(within(composer).queryByRole("radiogroup", { name: "运行中发送方式" })).toBeNull();
    expect(
      within(composer).queryByRole("button", { name: "任务运行中，点击停止" }),
    ).not.toBeInTheDocument();
    const stop = within(composer).getByRole("button", { name: "停止任务" });
    await user.click(stop);
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
    // The running status is a status, not a second control that stops the task on click.
    expect(within(composer).queryByRole("button", { name: /任务运行中/ })).not.toBeInTheDocument();
  });

  it("renders running controls in stable slots with an empty draft", async () => {
    const onStop = vi.fn();
    render(
      <DraftChatShell
        variant="sidepanel"
        messages={[]}
        status="running"
        activity={{ phase: "streaming", detail: "模型正在生成回复", startedAt: 1 }}
        onStop={onStop}
        onSend={() => undefined}
      />,
    );
    const composer = (await screen.findByRole("combobox", { name: "给 Agent 的补充指令" })).closest(
      ".wa-composer",
    ) as HTMLElement;
    expect(composer.querySelector(".wa-submit-group")).toBeNull();
    const stop = within(composer).getByRole("button", { name: "停止任务" });
    expect(within(composer).queryByText("任务运行中")).not.toBeInTheDocument();
    expect(within(composer).queryByRole("radiogroup", { name: "运行中发送方式" })).toBeNull();
    const send = composer.querySelector<HTMLButtonElement>(".wa-send-button");
    expect(send).toBeNull();
    await userEvent.setup().click(stop);
    expect(onStop).not.toHaveBeenCalled();
    expect(composer.querySelector(".wa-r11-queue-mode-compact")).toBeNull();
    expect(within(composer).getByRole("alertdialog", { name: "停止当前任务？" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("reserves sidepanel control slots while approval is locked or auto-steering", async () => {
    const props = {
      variant: "sidepanel" as const,
      messages: [],
      status: "running" as const,
      onStop: vi.fn(),
      onSend: () => undefined,
    };
    const view = render(
      <DraftChatShell
        {...props}
        activity={{ phase: "approval", detail: "确认工具操作", startedAt: 1 }}
      />,
    );
    let composer = (await screen.findByRole("combobox", { name: "给 Agent 的补充指令" })).closest(
      ".wa-composer",
    ) as HTMLElement;
    let send = composer.querySelector<HTMLButtonElement>(".wa-send-button");
    expect(composer.querySelector(".wa-r11-queue-mode-compact")).toBeNull();
    expect(send).toHaveClass("is-reserved");
    expect(send).toHaveAttribute("aria-hidden", "true");
    expect(send).toBeDisabled();

    view.rerender(
      <DraftChatShell
        {...props}
        activity={{ phase: "steering", detail: "自动插话运行中", startedAt: 1 }}
      />,
    );
    composer = (await screen.findByRole("combobox", { name: "给 Agent 的补充指令" })).closest(
      ".wa-composer",
    ) as HTMLElement;
    send = composer.querySelector<HTMLButtonElement>(".wa-send-button");
    expect(composer.querySelector(".wa-r11-queue-mode-compact")).toBeNull();
    // Auto Steering with an empty composer has nothing to deliver, so the slot is held but
    // inert — the same reserved treatment the approval lock uses.
    expect(send).toHaveClass("is-reserved");
    expect(send).toHaveAttribute("aria-hidden", "true");
    expect(send).toBeDisabled();
  });

  it("hands the primary control from stop to delivery intent while running", async () => {
    const onStop = vi.fn();
    const onQueue = vi.fn(async () => true);
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        activity={{ phase: "streaming", detail: "调整方向", startedAt: 1 }}
        onStop={onStop}
        onSend={() => undefined}
        onSteer={vi.fn(async () => true)}
        onQueue={onQueue}
      />,
    );
    const composer = (await screen.findByRole("combobox", { name: "给 Agent 的补充指令" })).closest(
      ".wa-composer",
    ) as HTMLElement;
    const textbox = composer.querySelector("textarea") as HTMLTextAreaElement;
    expect(composer).toHaveClass("is-active");
    expect(composer.querySelector(".wa-composer-hint")).toBeNull();
    expect(textbox.placeholder).not.toMatch(/排队|插话/u);
    expect(composer.querySelector(".wa-attach-button")).toBeInTheDocument();
    expect(
      within(composer).queryByRole("button", { name: "单次深度调研" }),
    ).not.toBeInTheDocument();
    expect(composer.querySelector(".wa-send-mode")).toBeNull();
    // Empty composer: the primary control is stop.
    const stop = within(composer).getByRole("button", { name: "停止任务" });
    expect(within(composer).queryByRole("button", { name: "排队发送" })).toBeNull();
    await user.click(stop);
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();

    // With text, the same slot becomes the delivery intent and stop steps aside.
    await user.type(textbox, "改看第二段");
    const intent = within(composer).getByRole("button", { name: "排队发送" });
    expect(intent).toBeVisible();
    expect(within(composer).queryByRole("button", { name: "停止任务" })).toBeNull();
    expect(intent).toHaveAttribute("data-tip", "排队发送 · 按住 Ctrl/⌘ 切换插话");
    await user.click(intent);
    await waitFor(() => expect(onQueue).toHaveBeenCalledWith("改看第二段", []));
  });

  it("leaves no 已停止 divider after a stop before any output", () => {
    render(
      <DraftChatShell
        messages={[message("user", "帮我总结这一页")]}
        status="aborted"
        onSend={() => undefined}
      />,
    );
    // Q3: stop semantics live in the trace chip / RunList only.
    expect(document.querySelector(".wa-stopped-marker")).toBeNull();
    expect(screen.queryByText("已停止")).not.toBeInTheDocument();
  });

  it("greys out the send control when there is nothing to send", async () => {
    const onSend = vi.fn();
    render(<DraftComposer onSend={onSend} />);

    const send = await screen.findByRole("button", { name: "发送指令" });
    expect(send).toBeDisabled();
    await userEvent.setup().click(send);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("always opens the stop bar, and stops on confirmation", async () => {
    const onStop = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        activity={{ phase: "streaming", detail: "模型正在生成回复", startedAt: 1 }}
        onStop={onStop}
        onSend={() => undefined}
      />,
    );
    const stop = await screen.findByRole("button", { name: "停止任务" });
    await user.click(stop);
    expect(screen.getByText("停止当前任务？")).toBeInTheDocument();
    expect(onStop).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "继续运行" }));
    expect(screen.queryByText("停止当前任务？")).not.toBeInTheDocument();
    expect(onStop).not.toHaveBeenCalled();

    await user.click(stop);
    await user.click(screen.getByRole("button", { name: "确认停止" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("keeps the stop confirmation escapable while the answer keeps streaming", async () => {
    const onStop = vi.fn();
    const user = userEvent.setup();
    const userMessage = message("user", "检查页面");
    const streaming = CanonicalMessageSchema.parse({
      ...message("assistant", ""),
      content: "写到一半",
      status: "streaming",
    });
    render(
      <DraftChatShell
        messages={[userMessage, streaming]}
        status="running"
        activity={{ phase: "streaming", detail: "模型正在生成回复", startedAt: 1 }}
        onStop={onStop}
        onSend={() => undefined}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "停止任务" }));
    const dialog = screen.getByRole("alertdialog", { name: "停止当前任务？" });
    expect(dialog).toBeInTheDocument();

    // The stream is deliberately not paused behind the dialog, so the dialog must be
    // dismissible without touching the moving composer.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog", { name: "停止当前任务？" })).not.toBeInTheDocument();
    expect(onStop).not.toHaveBeenCalled();
  });

  it("shows Auto Steering state and sends typed text as immediate steering", async () => {
    const onSteer = vi.fn(async () => true);
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        activity={{ phase: "steering", detail: "判断是否继续", startedAt: 1 }}
        onSend={vi.fn()}
        onQueue={vi.fn()}
        onSteer={onSteer}
        onStop={vi.fn()}
      />,
    );
    const textbox = await screen.findByRole("combobox", { name: "给 Agent 的补充指令" });
    await user.type(textbox, "改查第二部分");
    await user.click(screen.getByRole("button", { name: "插话发送" }));

    expect(onSteer).toHaveBeenCalledWith("改查第二部分", []);
    expect(textbox).toHaveValue("");
  });

  it("exposes explicit context compaction for an idle conversation", async () => {
    const onCompact = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[
          message("user", "检查页面"),
          message("assistant", "已完成初步检查"),
          message("user", "继续"),
        ]}
        status="completed"
        onCompact={onCompact}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "更多对话操作" }));
    await user.click(screen.getByRole("menuitem", { name: "压缩上下文" }));

    expect(onCompact).toHaveBeenCalledOnce();
  });

  it("clears the previous compaction error when starting a retry", async () => {
    const pending = Promise.withResolvers<void>();
    const onCompact = vi.fn().mockRejectedValueOnce(new Error("压缩服务不可用"));
    onCompact.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup();
    render(
      <DraftChatShell
        variant="sidepanel"
        messages={[
          message("user", "检查页面"),
          message("assistant", "已检查"),
          message("user", "继续"),
        ]}
        status="completed"
        onCompact={onCompact}
        onSend={() => undefined}
      />,
    );

    const input = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
    await user.type(input, "/compact{Enter}");
    expect(await screen.findByText("压缩服务不可用")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: /^重试$/u }));

    await waitFor(() => expect(screen.queryByText("压缩服务不可用")).not.toBeInTheDocument());
    expect(screen.getByRole("status", { name: "Agent 活动" })).toHaveTextContent("正在压缩上下文");
    await act(async () => pending.resolve());
    expect(screen.queryByText("压缩服务不可用")).not.toBeInTheDocument();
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
      <DraftChatShell
        messages={[]}
        status="running"
        queuedInstructions={[instruction]}
        onSteerQueued={onSteerQueued}
        onRemoveQueued={onRemoveQueued}
        onSend={() => undefined}
      />,
    );

    expect(screen.getByText("完成后整理结果")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "转为插话：完成后整理结果" }));
    await user.click(screen.getByRole("button", { name: "删除：完成后整理结果" }));

    expect(onSteerQueued).toHaveBeenCalledWith(instruction.id);
    expect(onRemoveQueued).toHaveBeenCalledWith(instruction.id);
  });

  it("hides steer button when stopped and does not mark paused approval runs as stopped", () => {
    const instruction = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "等审批后执行",
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const onSteerQueued = vi.fn();
    const onRunQueuedConversation = vi.fn();
    const runId = createId("run");

    const { rerender } = render(
      <DraftChatShell
        messages={[]}
        status="aborted"
        activeRunId={runId}
        queuedInstructions={[instruction]}
        onSteerQueued={onSteerQueued}
        onRunQueuedConversation={onRunQueuedConversation}
        onSend={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "发送下一条" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "转为插话：等审批后执行" }),
    ).not.toBeInTheDocument();

    rerender(
      <DraftChatShell
        messages={[]}
        status="paused"
        activeRunId={runId}
        queuedInstructions={[instruction]}
        onSteerQueued={onSteerQueued}
        onRunQueuedConversation={onRunQueuedConversation}
        onSend={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: "发送下一条" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "转为插话：等审批后执行" }),
    ).not.toBeInTheDocument();
  });

  it("shows how many attachments a queued instruction will send", () => {
    const item = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "结合截图检查",
      artifactIds: [createId("artifact"), createId("artifact")],
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    render(<MessageQueue items={[item]} />);

    expect(screen.getByText("附 2 个文件")).toBeVisible();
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
    fireEvent.keyDown(firstItem, {
      key: "ArrowDown",
      altKey: true,
    });

    expect(onReorder).toHaveBeenCalledWith([second.id, first.id]);
    expect(document.querySelector("[aria-live='polite']")).toHaveTextContent(
      "已将“先检查标题”移动到第 2 项，共 2 项",
    );
  });

  it("confirms empty queue edits before deletion and cancels editing with Escape", async () => {
    const item = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "检查标题",
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const onRemove = vi.fn();
    const onUpdate = vi.fn();
    const user = userEvent.setup();
    render(<MessageQueue items={[item]} onRemove={onRemove} onUpdate={onUpdate} />);
    await user.click(screen.getByRole("button", { name: "编辑：检查标题" }));
    const input = screen.getByRole("textbox", { name: "编辑排队项" });
    await user.clear(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRemove).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(onRemove).toHaveBeenCalledWith(item.id);
    await user.click(screen.getByRole("button", { name: "编辑：检查标题" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "编辑排队项" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "编辑排队项" })).not.toBeInTheDocument();
  });

  it("focuses a mounted queue editor immediately even when animation frames are throttled", async () => {
    const item = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "检查标题",
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const raf = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    try {
      render(<MessageQueue items={[item]} />);
      fireEvent.click(screen.getByRole("button", { name: "编辑：检查标题" }));
      const editor = screen.getByRole("textbox", { name: "编辑排队项" });
      expect(editor).toHaveFocus();
      await userEvent.keyboard("Z");
      expect(editor).toHaveValue("Z检查标题");
    } finally {
      raf.mockRestore();
    }
  });

  it("keeps keyboard focus through queue save, cancel, async reorder, deletion and empty confirmation", async () => {
    const first = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "检查标题",
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const second = QueuedInstructionSchema.parse({
      ...first,
      id: createId("queue"),
      content: "整理正文",
      position: 1,
    });
    function QueueHarness() {
      const [items, setItems] = useState([first, second]);
      return (
        <div className="wa-chat-composer-slot">
          <MessageQueue
            items={items}
            onUpdate={(id, content) => {
              void Promise.resolve().then(() =>
                setItems((current) =>
                  current.map((item) => (item.id === id ? { ...item, content } : item)),
                ),
              );
            }}
            onRemove={(id) => {
              void Promise.resolve().then(() =>
                setItems((current) => current.filter((item) => item.id !== id)),
              );
            }}
            onReorder={(ids) => {
              void Promise.resolve().then(() =>
                setItems((current) =>
                  ids.flatMap((id) => current.filter((item) => item.id === id)),
                ),
              );
            }}
          />
          <form className="wa-composer">
            <textarea aria-label="继续输入" />
          </form>
        </div>
      );
    }
    const user = userEvent.setup();
    render(<QueueHarness />);
    await user.click(screen.getByRole("button", { name: "编辑：检查标题" }));
    const editor = screen.getByRole("textbox", { name: "编辑排队项" });
    await user.clear(editor);
    await user.type(editor, "检查改后的标题");
    await user.keyboard("{Enter}");
    const row = screen.getByText("检查改后的标题").closest("li");
    if (!row) throw new Error("queue row missing");
    expect(row).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "编辑：检查改后的标题" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(row).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "编辑：检查改后的标题" }));
    await user.keyboard("{Escape}");
    expect(row).toHaveFocus();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await waitFor(() => expect(row).toHaveAttribute("aria-posinset", "2"));
    expect(row).toHaveFocus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await waitFor(() => expect(row).toHaveAttribute("aria-posinset", "1"));
    expect(row).toHaveFocus();
    const secondRow = screen.getByText("整理正文").closest("li");
    if (!secondRow) throw new Error("second row missing");
    const dataTransfer = { effectAllowed: "", setData: vi.fn() };
    fireEvent.dragStart(screen.getByRole("button", { name: "拖动排序：检查改后的标题" }), {
      dataTransfer,
    });
    fireEvent.drop(secondRow, { dataTransfer });
    await waitFor(() => expect(row).toHaveAttribute("aria-posinset", "2"));
    expect(row).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "删除：检查改后的标题" }));
    await waitFor(() => expect(secondRow).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "编辑：整理正文" }));
    await user.clear(screen.getByRole("textbox", { name: "编辑排队项" }));
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "保留" }));
    expect(screen.getByRole("textbox", { name: "编辑排队项" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "继续输入" })).toHaveFocus());
  });

  it("renders viewport-fixed grip tooltip outside scroll clipping and drags with a full-row floating ghost", async () => {
    const first = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "第一条排队指令",
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const second = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "第二条排队指令",
      position: 1,
      createdAt: 2,
      updatedAt: 2,
    });
    const onReorder = vi.fn();
    render(<MessageQueue items={[first, second]} onReorder={onReorder} />);

    const grip = screen.getByRole("button", { name: "拖动排序：第一条排队指令" });
    const [row0, row1] = screen.getAllByRole("listitem");
    if (!row0 || !row1) throw new Error("expected two queue rows");
    vi.spyOn(row0, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 100, 320, 34));
    vi.spyOn(row1, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 138, 320, 34));
    vi.spyOn(grip, "getBoundingClientRect").mockReturnValue(new DOMRect(18, 108, 18, 18));

    // Hovering grip mounts tooltip in document.body (outside overflow-y:auto list)
    fireEvent.mouseEnter(grip);
    const tip = screen.getByRole("tooltip");
    expect(tip).toBeInTheDocument();
    expect(tip.closest("ol")).toBeNull();

    // Pointer-drag row 1 past row 2 midpoint -> floating ghost + placeholder + reorder on pointerup
    fireEvent(grip, new MouseEvent("pointerdown", { button: 0, clientY: 117, bubbles: true }));
    fireEvent(window, new MouseEvent("pointermove", { clientY: 162, bubbles: true }));
    expect(document.querySelector(".wa-queue-drag-ghost")).not.toBeNull();
    expect(document.querySelector(".wa-message-queue li.is-drag-placeholder")).not.toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent(window, new MouseEvent("pointerup", { clientY: 162, bubbles: true }));
    expect(document.querySelector(".wa-queue-drag-ghost")).toBeNull();
    expect(onReorder).toHaveBeenCalledWith([second.id, first.id]);
  });

  it("edits queued text without exposing a research setting", async () => {
    const user = userEvent.setup();
    const instruction = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: createId("conversation"),
      content: "比较浏览器 Agent 架构",
      researchMode: true,
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const onUpdate = vi.fn();
    render(<MessageQueue items={[instruction]} onUpdate={onUpdate} />);

    expect(screen.queryByText("调研")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "编辑：比较浏览器 Agent 架构" }));
    expect(
      screen.queryByRole("button", { name: "队列项使用深度调研模式" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onUpdate).toHaveBeenCalledWith(instruction.id, instruction.content);
  });

  it("shows functional conversation, new, settings, and close commands", async () => {
    const onSelectConversation = vi.fn();
    const onNewConversation = vi.fn();
    const onRenameConversation = vi.fn();
    const onDeleteConversation = vi.fn();
    const onStopConversation = vi.fn();
    const onOpenSettings = vi.fn();
    const onClose = vi.fn();
    const firstRunId = RunIdSchema.parse(createId("run"));
    const secondRunId = RunIdSchema.parse(createId("run"));
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        title="页面研究"
        conversations={[
          { runId: firstRunId, title: "页面研究", status: "completed", updatedAt: 2 },
          { runId: secondRunId, title: "表单填写", status: "running", updatedAt: 1 },
        ]}
        activeRunId={firstRunId}
        onSelectConversation={onSelectConversation}
        onNewConversation={onNewConversation}
        onRenameConversation={onRenameConversation}
        onDeleteConversation={onDeleteConversation}
        onStopConversation={onStopConversation}
        onPreviewLatestRequest={async () => ({ record: { request: "preview" } })}
        onExportLatestRequest={async () => ({ messageCount: 1 })}
        onOpenSettings={onOpenSettings}
        onClose={onClose}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "任务" }));
    for (const action of screen.getAllByRole("button", {
      name: /任务：表单填写|打开会话：表单填写/u,
    })) {
      expect(action).toHaveAttribute("data-tip");
      expect(action).not.toHaveAttribute("title");
    }
    await user.click(screen.getByRole("tab", { name: "会话" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 表单填写" }));
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    await user.click(screen.getByRole("button", { name: "打开设置" }));
    await user.click(screen.getByRole("button", { name: "关闭 DuoFlow" }));

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("button", { name: "会话操作：表单填写" }));
    expect(screen.getByRole("button", { name: "会话操作：表单填写" })).not.toHaveAttribute("title");
    expect(screen.getByRole("menuitem", { name: "导出请求预览" })).not.toHaveAttribute("title");
    const exportRequest = screen.getByRole("menuitem", { name: "导出请求预览" });
    expect(exportRequest).not.toHaveAttribute("data-tip");
    expect(exportRequest).toHaveTextContent("导出请求预览");
    const renameItem = screen.getByRole("menuitem", { name: "重命名 表单填写" });
    expect(renameItem).toHaveTextContent(/^重命名$/);
    await user.click(renameItem);
    expect(screen.getByRole("button", { name: "保存会话名称" })).toHaveAttribute(
      "data-tip",
      "保存会话名称",
    );
    expect(screen.getByRole("button", { name: "保存会话名称" })).not.toHaveAttribute("title");
    const titleEditor = screen.getByRole("textbox", { name: "重命名会话" });
    await user.clear(titleEditor);
    await user.type(titleEditor, "资料整理");
    await user.click(screen.getByRole("button", { name: "保存会话名称" }));

    await user.click(screen.getByRole("button", { name: "会话操作：表单填写" }));
    const deleteItem = screen.getByRole("menuitem", { name: "删除 表单填写" });
    expect(deleteItem).toHaveTextContent(/^删除会话$/);
    await user.click(deleteItem);
    await user.click(screen.getByRole("button", { name: "确认删除 表单填写" }));

    expect(onSelectConversation).toHaveBeenCalledWith(secondRunId);
    expect(onNewConversation).toHaveBeenCalledOnce();
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onRenameConversation).toHaveBeenCalledWith(secondRunId, "资料整理");
    expect(onDeleteConversation).toHaveBeenCalledWith(secondRunId);
    expect(screen.queryByText("已暂停")).not.toBeInTheDocument();
  });

  it("starts partial trajectory recording and exports all traces for the active conversation", async () => {
    const runId = RunIdSchema.parse(createId("run"));
    const onStartTrajectoryRecording = vi.fn(async () => true);
    const onExportTrajectory = vi.fn(async () => ({ traceCount: 2 }));
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="running"
        conversations={[{ runId, title: "页面研究", status: "running", updatedAt: 2 }]}
        activeRunId={runId}
        onStartTrajectoryRecording={onStartTrajectoryRecording}
        onExportTrajectory={onExportTrajectory}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("button", { name: "导出本会话轨迹" }));
    await waitFor(() => expect(onExportTrajectory).toHaveBeenCalledWith(runId));
    expect(await screen.findByText("已导出 2 条轨迹")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "从现在开始记录" }));
    await waitFor(() => expect(onStartTrajectoryRecording).toHaveBeenCalledWith(runId));
    expect(await screen.findByRole("button", { name: "正在记录" })).toBeDisabled();
  });

  it("opens trajectory management filtered to the selected conversation", async () => {
    const runId = RunIdSchema.parse(createId("run"));
    const activeMessage = message("user", "查看当前轨迹");
    const onManageTrajectory = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="completed"
        conversations={[
          {
            runId,
            conversationId: activeMessage.conversationId,
            title: "页面研究",
            status: "completed",
            updatedAt: 2,
            messages: [activeMessage],
          },
        ]}
        activeRunId={runId}
        onManageTrajectory={onManageTrajectory}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("button", { name: "管理执行轨迹" }));

    expect(onManageTrajectory).toHaveBeenCalledWith(activeMessage.conversationId);
    expect(screen.queryByRole("dialog", { name: "工作台" })).not.toBeInTheDocument();
  });

  it("closes the library when settings is opened without a pointer event", async () => {
    const onOpenSettings = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        onOpenSettings={onOpenSettings}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    expect(screen.getByRole("dialog", { name: "工作台" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "工作台" })).not.toBeInTheDocument();
  });

  it("keeps the sidepanel handoff label in the menu without a duplicate native tooltip", async () => {
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        variant="sidepanel"
        transferLabel="在页面输入"
        onTransferElsewhere={vi.fn()}
        onSend={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "更多对话操作" }));
    const transfer = screen.getByRole("menuitem", { name: "在页面输入" });
    expect(transfer).toBeVisible();
    expect(transfer).not.toHaveAttribute("title");
  });

  it("uses the upstream workbench tabs for conversations, clips, and tasks", async () => {
    const user = userEvent.setup();
    const clipEntries = buildClipEntries({
      currentPageUrl: "https://example.test/article",
      annotations: [
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: "https://example.test/article",
          anchor: { exact: "资料摘录", prefix: "", suffix: "", start: 0, end: 4 },
          color: "yellow",
          createdAt: 1,
          updatedAt: 1,
        }),
      ],
      researchAnchors: [],
    });
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        clipEntries={clipEntries}
        onLocateClip={vi.fn()}
        onEditClipAnnotation={vi.fn()}
        onCycleClipColor={vi.fn()}
        onOpenClipTranslation={vi.fn()}
        onRetranslateClip={vi.fn()}
        onOpenClipConversation={vi.fn()}
        onDeleteClip={vi.fn()}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    expect(screen.getByRole("heading", { name: "工作台" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "会话" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "任务" })).toBeInTheDocument();
    screen.getByRole("tab", { name: "会话" }).focus();
    await user.keyboard("{ArrowRight}");

    expect(screen.getByRole("tab", { name: "摘录" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "摘录" })).toHaveFocus();
    expect(screen.getByText("资料摘录")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "管理页面批注" })).not.toBeInTheDocument();
  });

  it("finds conversation body matches, filters running work, and exposes task actions", async () => {
    const currentRunId = RunIdSchema.parse(createId("run"));
    const queuedRunId = RunIdSchema.parse(createId("run"));
    const onSelectConversation = vi.fn();
    const onStopConversation = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        conversations={[
          {
            runId: currentRunId,
            title: "当前抓取",
            status: "waiting_tool",
            updatedAt: 2,
            activity: { phase: "tool", detail: "page_snapshot", startedAt: 1 },
            messages: [message("assistant", "检查 Cloudflare Tunnel 的生产状态")],
          },
          {
            runId: queuedRunId,
            title: "后台整理",
            status: "completed",
            updatedAt: 1,
            queueCount: 1,
            messages: [message("user", "整理结果")],
          },
        ]}
        activeRunId={currentRunId}
        onSelectConversation={onSelectConversation}
        onStopConversation={onStopConversation}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    const search = screen.getByRole("searchbox", { name: "搜索会话" });
    await user.type(search, "cloudflare tunnel");
    expect(await screen.findByRole("menuitem", { name: "切换到 当前抓取" })).toHaveTextContent(
      "Cloudflare Tunnel",
    );
    expect(screen.queryByRole("menuitem", { name: "切换到 后台整理" })).not.toBeInTheDocument();

    await user.clear(search);
    await user.click(screen.getByRole("button", { name: "运行中" }));
    expect(screen.getByRole("menuitem", { name: "切换到 当前抓取" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "切换到 后台整理" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "任务" }));
    expect(screen.getByRole("article", { name: "当前抓取" })).toHaveTextContent(
      "执行工具page_snapshot",
    );
    expect(screen.getByRole("article", { name: "后台整理" })).toHaveTextContent(
      "等待运行1 条待运行",
    );
    await user.click(screen.getByRole("button", { name: "停止任务：当前抓取" }));
    expect(onStopConversation).toHaveBeenCalledWith(currentRunId);
    await user.click(screen.getByRole("button", { name: "打开会话：后台整理" }));
    expect(onSelectConversation).toHaveBeenCalledWith(queuedRunId);
  });

  it("opens a body search match at the exact historical message", async () => {
    const runId = RunIdSchema.parse(createId("run"));
    const history = Array.from({ length: 205 }, (_, index) =>
      message("assistant", index === 4 ? "正文里的精准定位词" : `历史消息 ${index}`),
    );
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={history}
        status="completed"
        conversations={[
          {
            runId,
            title: "历史会话",
            status: "completed",
            updatedAt: 1,
            messages: history,
          },
        ]}
        activeRunId={runId}
        onSelectConversation={vi.fn()}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.type(screen.getByRole("searchbox", { name: "搜索会话" }), "精准定位词");
    await user.click(await screen.findByRole("menuitem", { name: "切换到 历史会话" }));

    const revealed = await screen.findByText("正文里的精准定位词");
    expect(revealed.closest(".wa-message")).toHaveClass("wa-search-hit");
  });

  it("offers only save retry and dismissal for a terminal save failure", async () => {
    const failedRunId = RunIdSchema.parse(createId("run"));
    const onRetryConversationSave = vi.fn();
    const onDismissTaskError = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        conversations={[
          {
            runId: failedRunId,
            title: "资料整理",
            status: "completed",
            updatedAt: 2,
            taskError: {
              message: "会话最终状态未确认保存",
              at: 2,
              retry: { kind: "save" },
            },
          },
        ]}
        onRetryConversationSave={onRetryConversationSave}
        onDismissTaskError={onDismissTaskError}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "任务" }));

    expect(screen.getByRole("article", { name: "资料整理" })).toHaveTextContent(
      "运行失败会话最终状态未确认保存",
    );
    expect(screen.queryByRole("button", { name: "重试任务：资料整理" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试保存：资料整理" }));
    expect(onRetryConversationSave).toHaveBeenCalledWith(failedRunId);
    await user.click(screen.getByRole("button", { name: "清除错误：资料整理" }));
    expect(onDismissTaskError).toHaveBeenCalledWith(failedRunId);
  });

  it("offers resume and discard for every interrupted conversation in the task center", async () => {
    const interruptedRunId = RunIdSchema.parse(createId("run"));
    const onResolveConversationRecovery = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="completed"
        conversations={[
          {
            runId: interruptedRunId,
            title: "后台未完成任务",
            status: "waiting_model",
            updatedAt: 2,
            recoveryPending: true,
          },
        ]}
        onResolveConversationRecovery={onResolveConversationRecovery}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "任务" }));
    expect(screen.getByRole("article", { name: "后台未完成任务" })).toHaveTextContent("等待恢复");
    await user.click(screen.getByRole("button", { name: "继续任务：后台未完成任务" }));
    await user.click(screen.getByRole("button", { name: "放弃任务：后台未完成任务" }));

    expect(onResolveConversationRecovery).toHaveBeenNthCalledWith(1, interruptedRunId, "resume");
    expect(onResolveConversationRecovery).toHaveBeenNthCalledWith(2, interruptedRunId, "discard");
  });

  it("shows enabled runtime tasks and disables them from the task center", async () => {
    const task = RuntimeTaskSchema.parse({
      id: "daily-check",
      pluginId: "system",
      schedule: { type: "interval", intervalMs: 60_000 },
      action: { type: "agent", instruction: "定时检查页面", trigger: "queue" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 60_000,
      failureCount: 0,
      lastStatus: "pending",
      createdAt: 1,
      updatedAt: 1,
    });
    const onDisableRuntimeTask = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="completed"
        runtimeTasks={[task]}
        onDisableRuntimeTask={onDisableRuntimeTask}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "任务" }));
    expect(screen.getByRole("article", { name: "定时检查页面" })).toHaveTextContent("等待中");
    await user.click(screen.getByRole("button", { name: "停用定时任务：定时检查页面" }));

    expect(onDisableRuntimeTask).toHaveBeenCalledWith("daily-check");
  });

  it("filters every conversation by title before rendering the conversation view", async () => {
    const conversations = [
      {
        runId: RunIdSchema.parse(createId("run")),
        title: "Release Notes",
        status: "completed" as const,
        updatedAt: 3,
      },
      {
        runId: RunIdSchema.parse(createId("run")),
        title: "页面研究",
        status: "completed" as const,
        updatedAt: 2,
      },
    ];
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        conversations={conversations}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    const search = screen.getByRole("searchbox", { name: "搜索会话" });
    await waitFor(() => expect(search).toHaveFocus());

    await user.type(search, "release");
    expect(
      await screen.findByRole("menuitem", { name: "切换到 Release Notes" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "切换到 页面研究" })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "不存在");
    expect(await screen.findByText("没有匹配的会话")).toBeInTheDocument();

    await user.clear(search);
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  });

  it("searches all matching conversations in batches and reports when the scan is still running", async () => {
    const conversations = Array.from({ length: 25 }, (_, index) => ({
      runId: RunIdSchema.parse(createId("run")),
      title: `历史会话 ${index + 1}`,
      status: "completed" as const,
      updatedAt: index + 1,
      messages: [message("user", `批量检索标记 ${index + 1}`)],
    }));
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        conversations={conversations}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    const list = screen
      .getByRole("tabpanel", { name: "会话" })
      .querySelector(".wa-conversation-list");
    expect(list).not.toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索会话" }), {
      target: { value: "批量检索标记" },
    });
    expect(list).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("正在搜索会话正文…")).toBeInTheDocument();
    await waitFor(() => expect(list).toHaveAttribute("aria-busy", "false"));
    expect(screen.getAllByRole("menuitem")).toHaveLength(25);
  });

  it("renders long conversation histories in reachable batches", async () => {
    const conversations = Array.from({ length: 125 }, (_, index) => ({
      runId: RunIdSchema.parse(createId("run")),
      title: `归档会话 ${index + 1}`,
      status: "completed" as const,
      updatedAt: index + 1,
    }));
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        conversations={conversations}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await waitFor(() => expect(screen.getAllByRole("menuitem")).toHaveLength(100));
    await user.click(screen.getByRole("button", { name: "加载更多会话（剩余 25 条）" }));

    expect(screen.getAllByRole("menuitem")).toHaveLength(125);
  });

  it("cancels a debounced conversation search when the query changes", async () => {
    const conversations = [
      {
        runId: RunIdSchema.parse(createId("run")),
        title: "旧查询专属会话",
        status: "completed" as const,
        updatedAt: 2,
      },
      {
        runId: RunIdSchema.parse(createId("run")),
        title: "新查询专属会话",
        status: "completed" as const,
        updatedAt: 1,
      },
    ];
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        conversations={conversations}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    const search = screen.getByRole("searchbox", { name: "搜索会话" });
    await user.type(search, "旧查询");
    await user.clear(search);
    await user.type(search, "新查询");

    expect(await screen.findByRole("menuitem", { name: "切换到 新查询专属会话" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "切换到 旧查询专属会话" })).toBeNull();
  });

  it("closes the library before opening a saved translation card", async () => {
    const user = userEvent.setup();
    const onOpenClipTranslation = vi.fn();
    const clipEntries = buildClipEntries({
      currentPageUrl: "https://example.test/article",
      annotations: [],
      researchAnchors: [
        ResearchAnchorRecordSchema.parse({
          id: createId("research"),
          kind: "translation",
          pageKey: "https://example.test/article",
          anchor: { exact: "翻译摘录", prefix: "", suffix: "", start: 0, end: 4 },
          content: "Translated clip",
          model: "translation-model",
          targetLanguage: "zh-CN",
          createdAt: 1,
          updatedAt: 1,
        }),
      ],
    });
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        clipEntries={clipEntries}
        onOpenClipTranslation={onOpenClipTranslation}
        onSend={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "摘录" }));
    await user.click(screen.getByRole("button", { name: "查看详情：翻译摘录" }));

    expect(onOpenClipTranslation).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "工作台" })).not.toBeInTheDocument();
  });

  it("keeps the library open while Tab follows normal focus navigation", async () => {
    const user = userEvent.setup();
    render(<DraftChatShell messages={[]} status="paused" onSend={() => undefined} />);

    await user.click(screen.getByRole("button", { name: "工作台" }));
    screen.getByRole("tab", { name: "会话" }).focus();
    await user.tab();

    expect(screen.getByRole("dialog", { name: "工作台" })).toBeInTheDocument();
  });

  it("keeps the conversation menu open for events retargeted across a shadow root", async () => {
    const user = userEvent.setup();
    render(<DraftChatShell messages={[]} status="paused" onSend={() => undefined} />);
    await user.click(screen.getByRole("button", { name: "工作台" }));
    const libraryTab = screen.getByRole("tab", { name: "会话" });
    const menuRoot = libraryTab.closest(".wa-conversation-menu");
    if (!menuRoot) throw new Error("conversation menu root is missing");
    const pointerDown = new Event("pointerdown", { bubbles: true, composed: true });
    Object.defineProperty(pointerDown, "composedPath", {
      value: () => [libraryTab, libraryTab.parentElement, menuRoot, document.body, document],
    });

    fireEvent(document, pointerDown);

    expect(libraryTab).toBeInTheDocument();
  });

  it("focuses conversation search and restores the trigger on Escape", async () => {
    const runId = RunIdSchema.parse(createId("run"));
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        conversations={[{ runId, title: "页面研究", status: "completed", updatedAt: 1 }]}
        onSend={() => undefined}
      />,
    );
    const trigger = screen.getByRole("button", { name: "工作台" });

    await user.click(trigger);

    const search = screen.getByRole("searchbox", { name: "搜索会话" });
    await waitFor(() => expect(search).toHaveFocus());
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "工作台" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("loops ConversationMenu focus through a ShadowRoot and restores its trigger", async () => {
    const user = userEvent.setup();
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const uiRoot = document.createElement("div");
    uiRoot.className = "wa-root";
    const mount = document.createElement("div");
    uiRoot.append(mount);
    shadowRoot.append(uiRoot);
    document.body.append(host);
    render(<DraftChatShell messages={[]} status="paused" onSend={() => undefined} />, {
      container: mount,
    });
    const view = within(mount);
    const trigger = view.getByRole("button", { name: "工作台" });
    await user.click(trigger);
    const search = view.getByRole("searchbox", { name: "搜索会话" });
    const close = view.getByRole("button", { name: "关闭工作台" });
    await waitFor(() => expect(deepActiveElement(document)).toBe(search));

    const dialog = view.getByRole("dialog", { name: "工作台" });
    const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const secondTab = tabs[1];
    const thirdTab = tabs[2];
    if (!secondTab || !thirdTab) throw new Error("ConversationMenu tabs are missing");
    secondTab.focus();
    fireEvent.keyDown(secondTab, { key: "ArrowDown" });
    expect(deepActiveElement(document)).toBe(thirdTab);

    const focusables = getFocusableElements(dialog);
    const first = focusables[0];
    const last = focusables.at(-1);
    if (!first || !last) throw new Error("ConversationMenu focusables are missing");
    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(deepActiveElement(document)).toBe(first);
    first.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(deepActiveElement(document)).toBe(last);
    close.focus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(view.queryByRole("dialog", { name: "工作台" })).not.toBeInTheDocument(),
    );
    expect(deepActiveElement(document)).toBe(trigger);
  });

  it("fills the composer from the upstream empty-conversation shortcuts", async () => {
    const user = userEvent.setup();
    render(<DraftChatShell messages={[]} status="paused" onSend={() => undefined} />);

    expect(screen.getByText("想在这个页面上做点什么？")).toBeVisible();
    expect(screen.getByText("我能阅读并操作当前页面，具体权限由当前会话设置决定。")).toBeVisible();
    const starters = document.querySelector(".wa-r9-template-list");
    if (!(starters instanceof HTMLElement)) throw new Error("starter list missing");
    expect(within(starters).getByRole("button", { name: "认知脚手架精学" })).toBeVisible();
    expect(within(starters).getByRole("button", { name: "精炼总结当前页面" })).toBeVisible();
    expect(within(starters).getByRole("button", { name: "深度调研当前主题" })).toBeVisible();
    expect(within(starters).getByRole("button", { name: "提取关键信息与要点" })).toBeVisible();

    await user.click(within(starters).getByRole("button", { name: "精炼总结当前页面" }));

    expect(await screen.findByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue(
      "帮我精炼总结当前页面：第一句先给出一句话核心结论，随后用不超过 3 条精炼要点概括关键信息，避免冗长分节，方便首屏速览。",
    );
  });

  it("renders manual Live toggle button instead of Teach Me and routes active Live messages directly to onSend", async () => {
    const user = userEvent.setup();
    const onToggleLive = vi.fn();
    const onSend = vi.fn(() => true);
    const onQueue = vi.fn(() => true);

    const { rerender } = render(
      <DraftChatShell
        messages={[]}
        status="created"
        onSend={onSend}
        onQueue={onQueue}
        onToggleLive={onToggleLive}
        liveStatus="idle"
      />,
    );

    // Teach Me button is hidden and replaced by Live toggle button
    const liveBtn = await screen.findByRole("button", { name: /手动开启 Gemini Live/ });
    expect(screen.queryByRole("button", { name: /教我做一遍|演示教学/ })).not.toBeInTheDocument();
    expect(liveBtn).toHaveTextContent("Live");
    expect(liveBtn).toHaveAttribute("aria-pressed", "false");
    expect(liveBtn).not.toBeDisabled();

    await user.click(liveBtn);
    expect(onToggleLive).toHaveBeenCalledTimes(1);

    // While a normal run is active, Live toggle button is disabled (mutual exclusion)
    rerender(
      <DraftChatShell
        messages={[]}
        status="running"
        onSend={onSend}
        onQueue={onQueue}
        onToggleLive={onToggleLive}
        liveStatus="idle"
      />,
    );
    expect(screen.getByRole("button", { name: /手动开启 Gemini Live/ })).toBeDisabled();

    // When manual Live is active, Live button stays enabled for stopping and Enter submits via onSend (not onQueue)
    rerender(
      <DraftChatShell
        messages={[]}
        status="running"
        onSend={onSend}
        onQueue={onQueue}
        onToggleLive={onToggleLive}
        liveStatus="active"
      />,
    );
    const stopLiveBtn = screen.getByRole("button", { name: /停止当前 Live/ });
    // Keep the toolbar Live button compact ("Live") when active so the model selector is never squeezed
    // and there is no duplicate "停止 Live" label next to the Live status bar.
    expect(stopLiveBtn).toHaveTextContent("Live");
    expect(stopLiveBtn).toHaveAttribute("aria-pressed", "true");
    expect(stopLiveBtn).not.toBeDisabled();

    const input = await screen.findByPlaceholderText(/Live 实时看屏中/);
    await user.type(input, "看看页面右上角按钮{Enter}");
    expect(onSend).toHaveBeenCalledOnce();
    expect(onQueue).not.toHaveBeenCalled();

    await user.click(stopLiveBtn);
    expect(onToggleLive).toHaveBeenCalledTimes(2);
  });

  it("re-measures the composer height only when the draft text changes", async () => {
    const view = render(
      <DraftChatShell messages={[]} status="paused" onSend={() => undefined} stopping={false} />,
    );
    const input = await screen.findByPlaceholderText("告诉我你想在这页面上做什么…");
    const resize = vi.spyOn(window, "getComputedStyle");
    const measure = () => resize.mock.calls.filter(([target]) => target === input).length;
    try {
      resize.mockClear();
      // An unrelated state change must not force a synchronous layout of the textarea.
      view.rerender(
        <DraftChatShell messages={[]} status="paused" onSend={() => undefined} stopping />,
      );
      expect(measure()).toBe(0);

      await userEvent.setup().type(input, "a");
      expect(measure()).toBeGreaterThan(0);
    } finally {
      resize.mockRestore();
    }
  });

  it("routes the empty-conversation shortcuts to settings without faking a missing provider", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    const onSend = vi.fn(() => true);
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        onSend={onSend}
        routeEmptyChipsToSettings
        onOpenSettings={onOpenSettings}
      />,
    );

    // The provider IS configured here: showing the "connect a model" card would be a lie, and the
    // composer must stay available. Only the shortcut target changes.
    const starters = document.querySelector(".wa-r9-template-list");
    if (!(starters instanceof HTMLElement)) throw new Error("starter list missing");
    const chip = within(starters).getAllByRole("button")[0];
    if (!chip) throw new Error("starter chip missing");
    expect(screen.queryByText("连接一个模型")).not.toBeInTheDocument();
    expect(await screen.findByPlaceholderText("告诉我你想在这页面上做什么…")).toBeVisible();
    await user.click(chip);
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("routes the empty-conversation shortcuts to settings while the provider is unconfigured", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    const onSend = vi.fn(() => true);
    render(
      <DraftChatShell
        messages={[]}
        status="paused"
        onSend={onSend}
        providerNotConfigured
        onOpenSettings={onOpenSettings}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("连接一个模型");
    expect(screen.getByRole("status")).toHaveTextContent("密钥仅保存在本机浏览器");
    expect(screen.queryByRole("button", { name: "认知脚手架精学" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).not.toHaveTextContent("读取和更改您在所有网站上的数据");
    expect(screen.getByRole("status")).not.toHaveTextContent(
      "Read and change all your data on all websites",
    );
    expect(screen.queryByPlaceholderText("告诉我你想在这页面上做什么…")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "连接模型" }));

    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps long message content inside a scroll boundary", () => {
    render(
      <DraftChatShell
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
      <DraftChatShell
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
      <DraftChatShell messages={[first]} status="running" onSend={() => undefined} />,
    );
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 640 },
      scrollTop: { configurable: true, value: 0, writable: true },
    });

    rerender(
      <DraftChatShell
        messages={[first, message("assistant", "标题为 Example")]}
        status="completed"
        onSend={() => undefined}
      />,
    );

    await waitFor(() => expect(boundary.scrollTop).toBe(640));
  });

  it("restores each conversation's independent reading position and follow state", async () => {
    const first = message("assistant", "会话 A");
    const second = message("assistant", "会话 B");
    const view = render(<MessageList conversationKey="conversation-a" messages={[first]} />);
    const boundary = screen.getByTestId("message-scroll-boundary");
    Object.defineProperties(boundary, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: { configurable: true, value: 0, writable: true },
    });
    boundary.scrollTop = 200;
    fireEvent.scroll(boundary);

    view.rerender(<MessageList conversationKey="conversation-b" messages={[second]} />);
    expect(boundary.scrollTop).toBe(1_000);
    boundary.scrollTop = 700;
    fireEvent.scroll(boundary);

    view.rerender(<MessageList conversationKey="conversation-a" messages={[first]} />);

    expect(boundary.scrollTop).toBe(200);
    expect(screen.getByRole("button", { name: /滚动到底部$/u })).toBeInTheDocument();
  });

  it("renders long transcripts in 100-message batches", async () => {
    const messages = Array.from({ length: 205 }, (_, index) =>
      message(index % 2 === 0 ? "user" : "assistant", `历史消息 ${index + 1}`),
    );
    const user = userEvent.setup();
    render(<DraftChatShell messages={messages} status="completed" onSend={() => undefined} />);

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
    render(<DraftChatShell messages={messages} status="completed" onSend={() => undefined} />);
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
      <DraftChatShell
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
      <DraftChatShell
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
    const toggle = vi.fn();
    const user = userEvent.setup();
    render(
      <DraftChatShell
        messages={[assistant]}
        status="paused"
        onSend={() => undefined}
        speechPlayback={{ state: undefined, toggle, stop: vi.fn() }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "朗读这条消息" }));

    expect(toggle).toHaveBeenCalledWith(assistant.id, assistant.content);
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
      <DraftChatShell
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

  describe("WP8-B accessibility: accessible names and Esc handling", () => {
    it("exposes accessible names for all header and overflow actions", async () => {
      const user = userEvent.setup();
      render(
        <DraftChatShell
          messages={[]}
          status="paused"
          title="测试会话"
          docked={false}
          maximized={false}
          selectionText="选区文本"
          onToggleDocked={() => undefined}
          onToggleMaximized={() => undefined}
          onSwitchToMiniHud={() => undefined}
          onOpenSettings={() => undefined}
          onClose={() => undefined}
          onClearSelection={() => undefined}
          onSheetDrag={() => undefined}
          onSend={() => undefined}
        />,
      );

      expect(screen.getByRole("button", { name: "拖动调整面板高度" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "新建会话" })).toBeInTheDocument();
      // R8 #15: 菜单里的「切换到迷你助手」已删除，页头的「最小化为迷你条」是唯一入口。
      expect(screen.queryByRole("button", { name: "切换到迷你助手" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "最小化为迷你条" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "最大化对话面板" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "关闭 DuoFlow" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "清除选中上下文" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "停靠面板" })).toHaveAttribute(
        "data-tip",
        "停靠面板",
      );
      expect(screen.getByRole("button", { name: "打开设置" })).toHaveAttribute("data-tip", "设置");

      await user.click(screen.getByRole("button", { name: "更多对话操作" }));
      expect(screen.queryByRole("menuitem", { name: "单次深度调研" })).not.toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "停靠面板" })).not.toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "打开设置" })).not.toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "导出会话为 Markdown" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "导出请求预览 JSON" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "打开文件工作区" })).toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "压缩上下文" })).toBeInTheDocument();
    });

    it("catches trajectory export errors and surfaces an error toast instead of throwing", async () => {
      const user = userEvent.setup();
      const onExportTrajectory = vi.fn(async () => {
        throw new Error("轨迹文件写入失败");
      });
      render(
        <DraftChatShell
          variant="sidepanel"
          activeRunId={createId("run")}
          messages={[
            {
              id: createId("message"),
              conversationId: createId("conversation"),
              role: "user",
              content: "Hello",
              toolCallIds: [],
              artifactIds: [],
              modelArtifactIds: [],
              artifactDescriptions: {},
              status: "complete",
              createdAt: 1,
              updatedAt: 1,
            },
          ]}
          status="completed"
          onExportTrajectory={onExportTrajectory}
          onSend={() => undefined}
        />,
      );

      await user.click(screen.getByRole("button", { name: "更多对话操作" }));
      await user.click(screen.getByRole("menuitem", { name: "导出本会话轨迹" }));
      expect(onExportTrajectory).toHaveBeenCalledOnce();
      expect(await screen.findByText(/轨迹文件写入失败/)).toBeVisible();
    });

    it("closes the panel on Escape when input is empty or element inside panel is focused", () => {
      const onClose = vi.fn();
      render(
        <div className="wa-page-panel" role="dialog" aria-label="DuoFlow 面板">
          <DraftChatShell
            messages={[]}
            status="paused"
            onClose={onClose}
            onSend={() => undefined}
          />
        </div>,
      );

      const headerButton = screen.getByRole("button", { name: "新建会话" });
      headerButton.focus();
      fireEvent.keyDown(headerButton, { key: "Escape" });
      expect(onClose).toHaveBeenCalledOnce();
    });

    it("blurs input first on Escape when textarea has text, without closing the panel", async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <div className="wa-page-panel" role="dialog" aria-label="DuoFlow 面板">
          <DraftChatShell
            messages={[]}
            status="paused"
            onClose={onClose}
            onSend={() => undefined}
          />
        </div>,
      );

      const composer = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
      await user.type(composer, "草稿内容");
      expect(composer).toHaveFocus();

      fireEvent.keyDown(composer, { key: "Escape" });
      expect(composer).not.toHaveFocus();
      expect(onClose).not.toHaveBeenCalled();

      // Second escape when blurred or empty closes
      fireEvent.keyDown(screen.getByRole("button", { name: "新建会话" }), { key: "Escape" });
      expect(onClose).toHaveBeenCalledOnce();
    });

    it("does not close the panel on Escape while IME is composing", async () => {
      const onClose = vi.fn();
      render(
        <div className="wa-page-panel" role="dialog" aria-label="DuoFlow 面板">
          <DraftChatShell
            messages={[]}
            status="paused"
            onClose={onClose}
            onSend={() => undefined}
          />
        </div>,
      );

      const composer = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
      fireEvent.keyDown(composer, {
        key: "Escape",
        isComposing: true,
      });
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.keyDown(composer, {
        key: "Escape",
        keyCode: 229,
      });
      expect(onClose).not.toHaveBeenCalled();
    });

    it("keeps the outer panel open on Escape while maximized, but still clears a focused field", async () => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      render(
        <div className="wa-page-panel is-maximized" role="dialog" aria-label="DuoFlow 面板">
          <DraftChatShell
            messages={[]}
            status="paused"
            maximized
            onClose={onClose}
            onSend={() => undefined}
          />
        </div>,
      );

      // Maximized: Escape must not leave the page maximum (SPEC §2).
      fireEvent.keyDown(screen.getByRole("button", { name: "新建会话" }), { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();

      // It still does its ordinary field-clearing job inside the maximized panel.
      const composer = await screen.findByRole("combobox", { name: "给 Agent 的指令" });
      await user.type(composer, "最大化下保留");
      expect(composer).toHaveFocus();
      fireEvent.keyDown(composer, { key: "Escape" });
      expect(composer).not.toHaveFocus();
      expect(onClose).not.toHaveBeenCalled();
      expect(composer).toHaveValue("最大化下保留");
    });

    it("does not close the outer panel on Escape when an inner dialog is open", async () => {
      const onClose = vi.fn();
      const runId = RunIdSchema.parse(createId("run"));
      const user = userEvent.setup();
      render(
        <div className="wa-page-panel" role="dialog" aria-label="DuoFlow 面板">
          <DraftChatShell
            messages={[]}
            status="paused"
            conversations={[{ runId, title: "页面研究", status: "completed", updatedAt: 1 }]}
            onClose={onClose}
            onSend={() => undefined}
          />
        </div>,
      );

      const trigger = screen.getByRole("button", { name: "工作台" });
      await user.click(trigger);

      const search = screen.getByRole("searchbox", { name: "搜索会话" });
      await waitFor(() => expect(search).toHaveFocus());

      // Press Escape inside the ConversationMenu dialog
      fireEvent.keyDown(search, { key: "Escape" });

      // Inner dialog closes, but outer panel onClose is NOT called
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog", { name: "工作台" })).not.toBeInTheDocument();
    });
  });
});

describe("composer card layout (R3-A/Q1)", () => {
  it("nests the attachment tray, textarea and toolbar inside one .wa-composer-card", async () => {
    function CardWithAttachment() {
      const harness = useMemo(createDraftTestHarness, []);
      const view = useConversationDraft(harness.controller, harness.conversationId);
      const added = useRef(false);
      useEffect(() => {
        if (added.current) return;
        added.current = true;
        void harness.controller.addFiles(harness.conversationId, [
          new File(["x"], "notes.txt", { type: "text/plain" }),
        ]);
      }, [harness]);
      return view ? (
        <Composer
          conversationId={harness.conversationId}
          draft={view.draft}
          attachments={view.attachments}
          draftController={harness.controller}
          onSend={() => true}
        />
      ) : null;
    }
    render(<CardWithAttachment />);
    const textbox = await screen.findByRole("combobox");
    await screen.findByText("notes.txt");
    const card = textbox.closest(".wa-composer-card");
    expect(card).not.toBeNull();
    // The tray is a descendant of the single card, not a sibling of it.
    expect(card?.querySelector(".wa-attachment-tray")).not.toBeNull();
    expect(card?.querySelector(".wa-composer-toolbar")).not.toBeNull();
    expect(card?.querySelector(".wa-composer-toolbar .wa-send-button")).not.toBeNull();
    // No leftover flat grid: the card is a real box, never display:contents.
    expect(getComputedStyle(card as Element).display).not.toBe("contents");
    // The composer itself no longer splits into three columns.
    const composer = card?.closest(".wa-composer") as HTMLElement;
    expect(getComputedStyle(composer).display).not.toBe("grid");
  });

  it("scrolls inside the card once the draft passes the line limit", async () => {
    const user = userEvent.setup();
    render(<DraftComposer onSend={() => true} />);
    const textbox = (await screen.findByRole("combobox")) as HTMLTextAreaElement;
    Object.defineProperty(textbox, "scrollHeight", { configurable: true, value: 900 });
    const many = Array.from({ length: 20 }, (_, index) => `第 ${index + 1} 行`).join("\n");
    await act(async () => {
      await user.click(textbox);
      await user.paste(many);
    });
    await waitFor(() => expect(textbox.style.overflowY).toBe("auto"));
    // Height is clamped to the declared 8-line max, not the raw 900px scroll height.
    expect(Number.parseFloat(textbox.style.height)).toBeLessThan(400);
  });
});

it("keeps native sidepanel chrome compact and cleans the title", async () => {
  const harness = createDraftTestHarness();
  const { container } = render(
    <ChatShell
      variant="sidepanel"
      title="## *> 页面摘要这是测试"
      conversationId={harness.conversationId}
      draftController={harness.controller}
      messages={[]}
      status="created"
      onSend={vi.fn()}
      onClose={vi.fn()}
      onToggleMaximized={vi.fn()}
      onOpenSettings={vi.fn()}
    />,
  );
  expect(screen.getByRole("heading").textContent).toBe("页面摘要这是测试");
  // Chrome already shows the extension icon in the native side panel's own title bar.
  expect(container.querySelector(".wa-chat-mark")).toBeNull();
  expect(screen.queryByRole("button", { name: "最大化对话面板" })).toBeNull();
  expect(screen.queryByRole("button", { name: "关闭 DuoFlow" })).toBeNull();
  expect(screen.queryByRole("button", { name: "打开设置" })).toBeNull();
  expect(container.querySelector(".wa-action-inline")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "更多对话操作" }));
  expect(screen.getByRole("menuitem", { name: "导出会话为 Markdown" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "更多操作" })).not.toBeInTheDocument();
});

it("hides unsupported edit, regenerate, and fork actions while manual Live is active", () => {
  const harness = createDraftTestHarness();
  const messages: import("@duoflow/contracts").CanonicalMessage[] = [
    {
      id: createId("message"),
      conversationId: harness.conversationId,
      role: "user",
      content: "能去那个页面看吗",
      toolCallIds: [],
      artifactIds: [],
      modelArtifactIds: [],
      artifactDescriptions: {},
      status: "complete",
      createdAt: 1_000,
      updatedAt: 1_000,
    },
    {
      id: createId("message"),
      conversationId: harness.conversationId,
      role: "assistant",
      content: "好的，我马上帮你打开结算页面。",
      toolCallIds: [],
      artifactIds: [],
      modelArtifactIds: [],
      artifactDescriptions: {},
      status: "complete",
      createdAt: 2_000,
      updatedAt: 2_000,
    },
  ];
  const { rerender } = render(
    <ChatShell
      variant="sidepanel"
      title="Live 会话"
      conversationId={harness.conversationId}
      draftController={harness.controller}
      messages={messages}
      status="running"
      liveStatus="active"
      liveDock={<div>live-dock</div>}
      onSend={vi.fn()}
      onEdit={vi.fn()}
      onRegenerate={vi.fn()}
      onFork={vi.fn()}
      onQuoteReply={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "编辑这条消息" })).toBeNull();
  expect(screen.queryByRole("button", { name: "重新生成这条回复" })).toBeNull();
  expect(screen.queryByRole("button", { name: "从这条消息分叉" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "复制这条消息" })).toHaveLength(2);

  rerender(
    <ChatShell
      variant="sidepanel"
      title="Live 会话"
      conversationId={harness.conversationId}
      draftController={harness.controller}
      messages={messages}
      status="completed"
      liveStatus="idle"
      onSend={vi.fn()}
      onEdit={vi.fn()}
      onRegenerate={vi.fn()}
      onFork={vi.fn()}
      onQuoteReply={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: "编辑这条消息" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "重新生成这条回复" }).length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "从这条消息分叉" })).toBeInTheDocument();
});

it("keeps long pending steer trays compact by default with an expand/collapse toggle and resets when cleared", async () => {
  const user = userEvent.setup();
  const shortSteer = [{ id: "steer-short", text: "顺便检查一下标题" }];
  const longSteer = [
    {
      id: "steer-long",
      text: "那就不找了，帮我发这个吧：请帮我在当前打开的站点新建一个帖子，只填写分类、标签、标题和正文，填完后先不要点击最终发布按钮，等我确认。\n- 分类：开发调优\n- 标签：AI、开源",
    },
  ];
  const onInterruptSteer = vi.fn();

  const { rerender } = render(
    <DraftChatShell
      variant="sidepanel"
      messages={[]}
      status="running"
      pendingSteers={shortSteer}
      onInterruptSteer={onInterruptSteer}
      onSend={() => undefined}
    />,
  );

  const tray = screen.getByRole("status", { name: "待生效插话" });
  expect(tray).not.toHaveClass("is-expanded");
  expect(screen.queryByRole("button", { name: "展开" })).toBeNull();
  expect(screen.getByRole("button", { name: "立即打断" })).toBeInTheDocument();

  rerender(
    <DraftChatShell
      variant="sidepanel"
      messages={[]}
      status="running"
      pendingSteers={longSteer}
      onInterruptSteer={onInterruptSteer}
      onSend={() => undefined}
    />,
  );

  const expandBtn = screen.getByRole("button", { name: "展开" });
  expect(expandBtn).toHaveAttribute("aria-expanded", "false");
  expect(tray).not.toHaveClass("is-expanded");

  await user.click(expandBtn);
  const collapseBtn = screen.getByRole("button", { name: "收起" });
  expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
  expect(tray).toHaveClass("is-expanded");

  // Clearing and re-adding a long steer resets back to compact state
  rerender(
    <DraftChatShell
      variant="sidepanel"
      messages={[]}
      status="running"
      pendingSteers={[]}
      onInterruptSteer={onInterruptSteer}
      onSend={() => undefined}
    />,
  );
  rerender(
    <DraftChatShell
      variant="sidepanel"
      messages={[]}
      status="running"
      pendingSteers={[...longSteer, { id: "steer-2", text: "第二条插话" }]}
      onInterruptSteer={onInterruptSteer}
      onSend={() => undefined}
    />,
  );

  const reopenedTray = screen.getByRole("status", { name: "待生效插话" });
  expect(reopenedTray).not.toHaveClass("is-expanded");
  expect(screen.getByRole("button", { name: "展开" })).toHaveAttribute("aria-expanded", "false");
  expect(reopenedTray.querySelector(".wa-pending-steer-count")).toHaveTextContent("2");
});
