import {
  type ArtifactId,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type ConversationDraft,
  type ConversationId,
  ConversationSchema,
  createId,
  type QueuedInstruction,
  type QueuedInstructionId,
  type ReadingAidResult,
  type TextQuoteAnchor,
  type ToolCall,
} from "@web-assist/contracts";
import {
  ArrowUpRight,
  Check,
  Copy,
  Globe2,
  LoaderCircle,
  Paperclip,
  RotateCw,
  Search,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { subscribeIsolatedPaste } from "../../content/ui-input-isolation";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { isDeepResearchRequest } from "../agent/research-mode";
import type { ResolvedArtifact } from "../artifacts/service";
import { ApprovalPrompt } from "../chat/ApprovalPrompt";
import { AttachmentDropOverlay, useAttachmentDrop } from "../chat/AttachmentDropZone";
import { AttachmentTray, clipboardAttachmentFiles } from "../chat/AttachmentTray";
import { CompactionActivity, useCompactionFeedback } from "../chat/CompactionFeedback";
import type { ComposerProps } from "../chat/Composer";
import { ConversationPermission } from "../chat/ConversationPermission";
import { copyText } from "../chat/conversation-download";
import type { ConversationDraftController } from "../chat/draft-controller";
import { InlineNotice, useInlineNotice } from "../chat/InlineNotice";
import { type MessageActionResult, MessageList } from "../chat/MessageList";
import { MessageQueue } from "../chat/MessageQueue";
import { resizeComposerTextarea } from "../chat/resize-composer-textarea";
import { SafeMarkdown } from "../chat/SafeMarkdown";
import { StopConfirmBar, useStopConfirmation } from "../chat/StopConfirmBar";
import {
  composerCommandHelp,
  expandComposerSlashPrompt,
  parseComposerSlashCommand,
} from "../chat/slash-commands";
import type { UserInputChange } from "../chat/UserInputCard";
import { useConversationDraft } from "../chat/use-conversation-draft";
import { useSlashCommandAutocomplete } from "../chat/use-slash-command-autocomplete";
import { dismissToast, type Toast, ToastViewport, upsertToast } from "../notifications/page-toasts";
import { forwardPageNotification } from "../notifications/sidepanel-notifications";
import type { ResearchPopoverPosition } from "./floating-position";
import { explanationHeading } from "./selection-language";
import { isPlaceholderTranslation, translationPreview } from "./translation-output";

export function createInlineAgentSession(
  anchor: TextQuoteAnchor,
  question: string,
  now = Date.now(),
) {
  const conversationId = createId("conversation");
  const message = CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role: "user",
    content: `围绕选中文本回答问题。\n\n选中文本：${anchor.exact}\n\n问题：${question.trim()}`,
    createdAt: now,
    updatedAt: now,
  });
  const conversation = ConversationSchema.parse({
    id: conversationId,
    title: question.trim().slice(0, 200) || "Inline Agent",
    messageIds: [message.id],
    createdAt: now,
    updatedAt: now,
    revision: 1,
  });
  return { conversation, messages: [message] };
}

export function InlineAgentCard({
  mode,
  selectedText,
  response,
  error,
  messages,
  queuedInstructions = [],
  pendingApproval,
  approvalError,
  conversationId,
  draftController,
  position,
  size,
  onAsk,
  onSteer,
  onEdit,
  onRegenerate,
  onUserInputChange,
  onToggleMessageCollapsed,
  onSteerQueued,
  onUpdateQueued,
  onRemoveQueued,
  onReorderQueue,
  onResolveApproval,
  onPromote,
  onPositionChange,
  onSizeChange,
  onStop,
  onAutoSteerPrompt,
  onModel,
  permission,
  onLoadArtifact,
  onPreviewArtifact,
  onDownloadArtifact,
  onCompact,
  onNewConversation,
  stopping = false,
  onClose,
}: {
  mode: "question" | "loading" | "answer";
  selectedText: string;
  response?: string;
  error?: string;
  messages?: CanonicalMessage[];
  queuedInstructions?: QueuedInstruction[];
  pendingApproval?: ToolCall | undefined;
  approvalError?: string | undefined;
  conversationId: ConversationId;
  draftController: ConversationDraftController;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
  onAsk(draft: ConversationDraft): Promise<boolean | undefined> | boolean | undefined;
  onSteer?:
    | ((
        message: string,
        artifactIds?: readonly ArtifactId[],
      ) => Promise<boolean | undefined> | boolean | undefined)
    | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => MessageActionResult) | undefined;
  onRegenerate?: ((message: CanonicalMessage) => MessageActionResult) | undefined;
  onUserInputChange?: UserInputChange | undefined;
  onToggleMessageCollapsed?:
    | ((message: CanonicalMessage, collapsed: boolean) => MessageActionResult)
    | undefined;
  onSteerQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdateQueued?:
    | ((id: QueuedInstructionId, content: string, researchMode?: boolean) => void)
    | undefined;
  onRemoveQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onReorderQueue?: ((ids: QueuedInstructionId[]) => void) | undefined;
  onResolveApproval?: ((decision: "approve" | "reject") => void) | undefined;
  onPromote(response: string): void;
  onPositionChange?(position: ResearchPopoverPosition): void;
  onSizeChange?(size: { width: number; height: number }): void;
  onStop?: (() => void) | undefined;
  onAutoSteerPrompt?: ComposerProps["onAutoSteerPrompt"] | undefined;
  onModel?: ComposerProps["onModel"] | undefined;
  permission?: ComposerProps["permission"] | undefined;
  onLoadArtifact?: ((id: string) => Promise<ResolvedArtifact>) | undefined;
  onPreviewArtifact?: ((id: string) => void) | undefined;
  onDownloadArtifact?: ((id: string) => void) | undefined;
  onCompact?: ComposerProps["onCompact"] | undefined;
  onNewConversation?: (() => void) | undefined;
  stopping?: boolean;
  onClose(): void;
}) {
  const [permissionSaving, setPermissionSaving] = useState(false);
  const editorLocked = useRef(false);
  const [copied, setCopied] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const [followRequest, setFollowRequest] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const pushToast = useCallback((input: Omit<Toast, "id">) => {
    const toast = { ...input, id: `inline:${crypto.randomUUID()}` };
    void forwardPageNotification(toast).then((delivered) => {
      if (!delivered) setToasts((items) => upsertToast(items, toast));
    });
  }, []);
  const dismissInlineToast = useCallback((key: string) => {
    setToasts((items) => dismissToast(items, key));
  }, []);
  const { feedback: compactionFeedback, compact } = useCompactionFeedback({
    conversationId,
    count: messages?.length ?? 0,
    onCompact,
    onToast: pushToast,
    onDismissToast: dismissInlineToast,
  });
  const compacting = compactionFeedback?.status === "pending";
  const [researchArmed, setResearchArmed] = useState(false);
  const draftView = useConversationDraft(draftController, conversationId);
  const hasDraftText = Boolean(draftView?.draft.text.trim());
  const hasDraftAttachments = (draftView?.attachments.length ?? 0) > 0;
  const stopAvailable = mode === "loading" && Boolean(onStop);
  const taskState = stopping
    ? "stopping"
    : pendingApproval
      ? "approval"
      : mode === "loading"
        ? "running"
        : "idle";
  const {
    notice,
    show: setNotice,
    dismiss: dismissNotice,
  } = useInlineNotice<"task-active" | "task-idle" | "attachments-pending" | "upstream">(
    conversationId,
    {
      "task-active": taskState !== "idle",
      "task-idle": !stopAvailable,
      "attachments-pending": hasDraftAttachments,
      upstream: Boolean(error),
    },
  );
  useEffect(() => {
    if (error) setNotice(error, "upstream");
  }, [error, setNotice]);
  const addFiles = useCallback(
    async (files: readonly File[]) => {
      if (editorLocked.current) return;
      setNotice();
      setPendingAttachments((count) => count + 1);
      try {
        const view = await draftController.addFiles(conversationId, files);
        if (view.attachmentWarnings?.length) setNotice(view.attachmentWarnings.join("；"));
      } finally {
        setPendingAttachments((count) => count - 1);
      }
    },
    [conversationId, draftController, setNotice],
  );
  const attachmentDrop = useAttachmentDrop({
    onFiles: addFiles,
    onFeedback: setNotice,
  });
  const dialogRef = useManagedDialog<HTMLElement>(onClose, "textarea");
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = questionRef.current;
    if (!input) return;
    return subscribeIsolatedPaste(input, (clipboardData) => {
      const files = clipboardAttachmentFiles(clipboardData);
      if (files.length === 0) return false;
      void addFiles(files).catch((error: unknown) =>
        setNotice(error instanceof Error ? error.message : "无法添加附件"),
      );
      return true;
    });
  }, [addFiles, setNotice]);
  useLayoutEffect(() => {
    const input = questionRef.current;
    if (input) resizeComposerTextarea(input);
  });
  useEffect(() => {
    const input = questionRef.current;
    if (!input || typeof ResizeObserver === "undefined") return;
    let observedWidth = input.getBoundingClientRect().width;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width;
      if (width === undefined || width === observedWidth) return;
      observedWidth = width;
      resizeComposerTextarea(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, []);
  const stop = useStopConfirmation({
    running: mode === "loading",
    inputRef: questionRef,
    onConfirm: async () => {
      const text = questionRef.current?.value ?? draftView?.draft.text ?? "";
      if (parseComposerSlashCommand(text)?.command.action === "stop")
        await draftController.clearCommand(conversationId, text.trim());
      onStop?.();
    },
  });
  editorLocked.current = stop.open || compacting;
  const autocomplete = useSlashCommandAutocomplete(
    draftView?.draft.text ?? "",
    (command, name, execute) => {
      const suffix = (draftView?.draft.text ?? "").replace(/^\/[a-z0-9-]*/iu, "");
      const completed = `${name}${suffix}`;
      if (execute) {
        if (command.action === "stop" && draftView?.draft.text.trim() !== completed.trim()) {
          void draftController
            .setText(conversationId, completed)
            .then(() => submitInline(completed))
            .catch((error: unknown) =>
              setNotice(error instanceof Error ? error.message : "无法保存草稿"),
            );
          return;
        }
        submitInline(completed);
        return;
      }
      void draftController.setText(conversationId, `${name}${suffix || " "}`);
    },
    { running: mode === "loading", disabled: stop.open || compacting, inputRef: questionRef },
  );

  const dragRef = useRef<
    | {
        startX: number;
        startY: number;
        left: number;
        top: number;
        width: number;
        height: number;
        pointerId: number;
        target: HTMLElement;
      }
    | undefined
  >(undefined);
  const resizeRef = useRef<
    | {
        startX: number;
        startY: number;
        width: number;
        height: number;
        pointerId: number;
        target: HTMLElement;
      }
    | undefined
  >(undefined);
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        const width = drag.width;
        const height = drag.height;
        const left = Math.min(
          Math.max(8, drag.left + event.clientX - drag.startX),
          Math.max(8, window.innerWidth - width - 8),
        );
        const top = Math.min(
          Math.max(8, drag.top + event.clientY - drag.startY),
          Math.max(8, window.innerHeight - height - 8),
        );
        onPositionChange?.({ x: left, y: top, placement: "bottom", alignment: "left" });
      }
      const resize = resizeRef.current;
      if (resize) {
        const minWidth = Math.min(320, Math.max(0, window.innerWidth - 16));
        const minHeight = Math.min(280, Math.max(0, window.innerHeight - 16));
        const width = Math.min(
          Math.max(minWidth, resize.width + event.clientX - resize.startX),
          Math.max(minWidth, window.innerWidth - 16),
        );
        const height = Math.min(
          Math.max(minHeight, resize.height + event.clientY - resize.startY),
          Math.max(minHeight, window.innerHeight - 16),
        );
        onSizeChange?.({ width, height });
      }
    };
    const onUp = () => {
      const interaction = dragRef.current ?? resizeRef.current;
      if (interaction?.target.hasPointerCapture?.(interaction.pointerId)) {
        interaction.target.releasePointerCapture(interaction.pointerId);
      }
      dragRef.current = undefined;
      resizeRef.current = undefined;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [onPositionChange, onSizeChange]);
  const submitInline = (liveValue?: string) => {
    if (permissionSaving || stopping || stop.open || compacting) return;
    const value =
      (liveValue ?? draftView?.draft.text)?.trim() ||
      ((draftView?.attachments.length ?? 0) > 0 ? "请分析这些附件" : "");
    if (!value) return;
    if (!draftView) return;
    if (pendingAttachments > 0) return;
    setNotice();
    const parsed = parseComposerSlashCommand(value);
    if (parsed && !parsed.command.acceptsArgs && parsed.args) {
      setNotice(`${parsed.command.name} 不接受参数`);
      return;
    }
    if (parsed?.command.action === "help") {
      pushToast({
        kind: "info",
        key: "slash-help",
        persistent: true,
        title: composerCommandHelp(mode === "loading"),
      });
      void draftController.setText(conversationId, "");
      return;
    }
    if (parsed?.command.action === "new") {
      if (hasDraftAttachments) {
        setNotice("请先发送或移除待发送附件，再新建会话", "attachments-pending");
        return;
      }
      if (!onNewConversation) {
        setNotice("当前无法新建会话");
        return;
      }
      void draftController.setText(conversationId, "");
      onNewConversation();
      return;
    }
    if (parsed?.command.action === "attach") {
      void draftController.setText(conversationId, "");
      fileInputRef.current?.click();
      return;
    }
    if (parsed?.command.action === "stop") {
      if (mode !== "loading" || !onStop) {
        setNotice("当前没有正在运行的任务", "task-idle");
        return;
      }
      stop.request();
      return;
    }
    if (parsed?.command.action === "compact") {
      if (taskState !== "idle") {
        setNotice("请在主会话空闲时压缩上下文", "task-active");
        return;
      }
      void draftController.setText(conversationId, "");
      void compact(parsed.command.name === "/super-compact" ? "super" : "normal");
      return;
    }
    if (parsed?.command.action === "model") {
      if (!onModel) {
        setNotice("请先启动 Inline Agent，再设置模型");
        return;
      }
      const command =
        parsed.args.toLowerCase() === "--clear"
          ? { kind: "clear" as const }
          : parsed.args
            ? { kind: "set" as const, model: parsed.args }
            : { kind: "get" as const };
      void Promise.resolve(onModel(command))
        .then((accepted) => {
          if (accepted !== false) void draftController.clearCommand(conversationId, value);
        })
        .catch((error: unknown) =>
          setNotice(error instanceof Error ? error.message : "无法更新会话模型"),
        );
      return;
    }
    if (parsed?.command.action === "auto-steering-prompt" && onAutoSteerPrompt) {
      const command =
        parsed.args.toLowerCase() === "--clear"
          ? { kind: "clear" as const }
          : parsed.args
            ? { kind: "set" as const, prompt: parsed.args }
            : { kind: "get" as const };
      void Promise.resolve(onAutoSteerPrompt(command)).then((accepted) => {
        if (accepted !== false) void draftController.setText(conversationId, "");
      });
      return;
    }
    if (parsed?.command.action === "auto-steering-prompt") {
      setNotice("请先启动 Inline Agent，再设置 Auto Steering 规则");
      return;
    }
    const prompt = expandComposerSlashPrompt(value);
    if (!prompt) {
      setNotice("深度研究需要一个研究主题，例如：/research 比较浏览器 Agent 架构");
      return;
    }
    const researchMessage =
      researchArmed || parsed?.command.action === "research" || isDeepResearchRequest(prompt);
    const researchPrompt =
      researchMessage && !isDeepResearchRequest(prompt) ? `/research ${prompt}` : prompt;
    void (async () => {
      const draft = (await draftController.prepareSubmission(conversationId, researchPrompt)).draft;
      await onAsk(draft);
      setResearchArmed(false);
    })();
  };
  return (
    <section
      ref={dialogRef}
      className={`wa-inline-agent is-${position.placement}${position.alignment ? ` is-${position.alignment}` : ""}${attachmentDrop.dragging ? " is-attachment-dragging" : ""}`}
      role="dialog"
      aria-label="Inline Agent"
      aria-modal="true"
      style={{
        left: position.x,
        top: position.y,
        ...(size ? { width: size.width, height: size.height } : {}),
      }}
      {...attachmentDrop.handlers}
    >
      {attachmentDrop.dragging ? <AttachmentDropOverlay /> : null}
      <header
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
          const rect = dialogRef.current?.getBoundingClientRect();
          if (!rect) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          dragRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            pointerId: event.pointerId,
            target: event.currentTarget,
          };
        }}
      >
        <h2>选区对话，不是当前主会话</h2>
        <span className="wa-inline-head-actions">
          {response ? (
            <>
              <button
                type="button"
                aria-label={copied ? "已复制" : "复制回答"}
                data-tip={copied ? "已复制" : "复制回答"}
                onClick={() =>
                  void copyText(response).then((ok) => {
                    setCopied(ok);
                    if (ok) window.setTimeout(() => setCopied(false), 1_500);
                  })
                }
              >
                {copied ? (
                  <Check aria-hidden="true" size={15} />
                ) : (
                  <Copy aria-hidden="true" size={15} />
                )}
              </button>
              <button
                type="button"
                aria-label="打开主会话"
                data-tip="在侧栏打开"
                onClick={() => onPromote(response)}
              >
                <ArrowUpRight aria-hidden="true" size={15} />
              </button>
            </>
          ) : null}
          <button type="button" aria-label="关闭 Inline Agent" onClick={onClose}>
            <X aria-hidden="true" size={15} />
          </button>
        </span>
      </header>
      <ToastViewport
        toasts={toasts}
        onDismiss={dismissInlineToast}
        onClear={() => setToasts([])}
        placement="inline"
      />

      <button
        type="button"
        className="wa-inline-resize"
        aria-label="调整 Inline Agent 大小"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = dialogRef.current?.getBoundingClientRect();
          if (!rect) return;
          resizeRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            width: size?.width ?? rect.width,
            height: size?.height ?? rect.height,
            pointerId: event.pointerId,
            target: event.currentTarget,
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
      />
      <p className="wa-inline-selection" title={selectedText}>
        {selectedText}
      </p>
      {messages && messages.length > 0 ? (
        <div className="wa-inline-messages">
          <MessageList
            onLoadArtifact={onLoadArtifact}
            onPreviewArtifact={onPreviewArtifact}
            onDownloadArtifact={onDownloadArtifact}
            onUserInputChange={onUserInputChange}
            messages={messages}
            compactionFeedback={compactionFeedback}
            onRetryCompact={(mode) => void compact(mode)}
            followRequest={followRequest}
            conversationKey={conversationId}
            onToggleMessageCollapsed={onToggleMessageCollapsed}
            onEdit={
              onEdit
                ? async (message, content) => {
                    const accepted = await onEdit(message, content);
                    if (accepted !== false) setFollowRequest((request) => request + 1);
                    return accepted;
                  }
                : undefined
            }
            onRegenerate={
              onRegenerate
                ? async (message) => {
                    const accepted = await onRegenerate(message);
                    if (accepted !== false) setFollowRequest((request) => request + 1);
                    return accepted;
                  }
                : undefined
            }
          />
        </div>
      ) : null}
      {mode === "loading" ? (
        <p role="status" className="wa-inline-status">
          <LoaderCircle aria-hidden="true" size={14} className="wa-spin" /> Agent 正在处理...
        </p>
      ) : null}
      {pendingApproval && onResolveApproval ? (
        <ApprovalPrompt
          call={pendingApproval}
          messages={messages}
          error={approvalError}
          onResolve={onResolveApproval}
        />
      ) : null}
      {mode === "answer" && response && !messages?.length ? (
        <p className="wa-inline-response">{response}</p>
      ) : null}
      <MessageQueue
        items={queuedInstructions}
        onSteer={onSteerQueued}
        onUpdate={onUpdateQueued}
        onRemove={onRemoveQueued}
        onReorder={onReorderQueue}
      />
      <AttachmentTray
        onLoad={onLoadArtifact}
        onPreview={onPreviewArtifact}
        artifacts={draftView?.attachments ?? []}
        onRemove={(artifactId) => void draftController.removeAttachment(conversationId, artifactId)}
      />
      {notice ? (
        <InlineNotice
          notice={notice}
          onDismiss={dismissNotice}
          onClose={() => questionRef.current?.focus()}
        />
      ) : null}
      <div className="wa-inline-composer-slot">
        {compacting ? <CompactionActivity startedAt={compactionFeedback.startedAt} /> : null}
        <form
          data-locked={stop.open || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            submitInline(questionRef.current?.value);
          }}
        >
          {stop.open ? (
            <StopConfirmBar
              inputRef={questionRef}
              onCancel={stop.cancel}
              onConfirm={() =>
                void stop
                  .confirm()
                  .catch((error: unknown) =>
                    setNotice(error instanceof Error ? error.message : "无法停止任务"),
                  )
              }
            />
          ) : null}
          <div className="wa-composer-input-wrap">
            {autocomplete.ghost}
            <textarea
              {...autocomplete.inputProps}
              readOnly={stop.open || compacting}
              placeholder={compacting ? "压缩完成后可继续对话" : undefined}
              ref={questionRef}
              aria-label="围绕选区提问"
              value={draftView?.draft.text ?? ""}
              onKeyDown={(event) => {
                if (
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229 ||
                  autocomplete.composing
                )
                  return;
                autocomplete.onKeyDown(event);
                if (event.defaultPrevented) return;
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  ((!event.ctrlKey && !event.metaKey) ||
                    parseComposerSlashCommand(event.currentTarget.value))
                ) {
                  event.preventDefault();
                  submitInline(event.currentTarget.value);
                  return;
                }
                if (
                  event.key !== "Enter" ||
                  event.shiftKey ||
                  event.nativeEvent.isComposing ||
                  mode !== "loading" ||
                  (!event.ctrlKey && !event.metaKey)
                ) {
                  return;
                }
                event.preventDefault();
                const message = draftView?.draft.text.trim();
                if (!message || pendingAttachments > 0 || !onSteer) return;
                setNotice();
                if (parseComposerSlashCommand(message) || isDeepResearchRequest(message)) {
                  const parsed = parseComposerSlashCommand(message);
                  const prompt = parsed ? expandComposerSlashPrompt(message) : message;
                  if (!prompt) return;
                  void draftController
                    .prepareSubmission(conversationId, prompt)
                    .then(({ draft }) => onAsk(draft));
                  return;
                }
                void (async () => {
                  const prepared = await draftController.prepareSubmission(conversationId, message);
                  // Steering now carries the draft's files, so they leave the draft with the message.
                  const acceptedAttachments = prepared.draft.artifactIds;
                  const accepted = await onSteer(message, acceptedAttachments);
                  if (accepted === false) return;
                  if (acceptedAttachments.length === 0)
                    await draftController.setText(conversationId, "");
                  else
                    await draftController
                      .consume(conversationId, prepared.draft.revision, {
                        text: prepared.draft.text,
                        artifactIds: acceptedAttachments,
                      })
                      .catch(async () => {
                        await draftController.setText(conversationId, "").catch(() => undefined);
                      });
                })().catch((error: unknown) =>
                  setNotice(error instanceof Error ? error.message : "无法立即调整方向"),
                );
              }}
              onChange={(event) => {
                setNotice();
                void draftController
                  .setText(conversationId, event.currentTarget.value)
                  .catch((error: unknown) =>
                    setNotice(error instanceof Error ? error.message : "无法保存草稿"),
                  );
              }}
              onPaste={(event) => {
                const files = clipboardAttachmentFiles(event.clipboardData);
                if (files.length === 0) return;
                event.preventDefault();
                void addFiles(files).catch((error: unknown) =>
                  setNotice(error instanceof Error ? error.message : "无法添加附件"),
                );
              }}
            />
          </div>
          <label className="wa-icon-button wa-inline-attach-action" data-tip="添加 Inline 附件">
            <Paperclip aria-hidden="true" size={15} />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              aria-label="添加 Inline 附件"
              onChange={(event) => {
                void addFiles([...(event.currentTarget.files ?? [])]).catch((error: unknown) =>
                  setNotice(error instanceof Error ? error.message : "无法添加附件"),
                );
              }}
            />
          </label>
          {autocomplete.menu}
          <fieldset className="wa-inline-composer-actions">
            <legend className="wa-sr-only">Inline 消息发送选项</legend>
            <button
              type="button"
              className={`wa-icon-button wa-research-mode-toggle${researchArmed ? " is-armed" : ""}`}
              aria-label="单次深度调研"
              aria-pressed={researchArmed}
              data-tip={researchArmed ? "取消单次深度调研" : "开启单次深度调研"}
              onClick={() => setResearchArmed((armed) => !armed)}
            >
              <Search aria-hidden="true" size={15} />
            </button>
            {permission ? (
              <ConversationPermission
                {...permission}
                disabled={permission.disabled || mode === "loading" || stopping}
                onSaving={setPermissionSaving}
              />
            ) : null}
            <fieldset className="wa-submit-group" data-task-state={taskState}>
              <legend className="wa-sr-only">任务操作</legend>
              {stopAvailable ? (
                <button
                  type="button"
                  className="wa-icon-button wa-stop-button"
                  aria-label={stopping ? "停止中" : "停止运行"}
                  data-tip={stopping ? "正在停止" : "停止当前任务"}
                  disabled={stopping || permissionSaving || stop.open}
                  onClick={stop.request}
                >
                  <Square aria-hidden="true" size={13} fill="currentColor" />
                </button>
              ) : null}
              <button
                className={`wa-icon-button wa-inline-submit${mode === "loading" && !hasDraftText ? " wa-submit-status" : ""}`}
                type="submit"
                aria-label="发送 Inline 问题"
                disabled={
                  stopping ||
                  stop.open ||
                  compacting ||
                  permissionSaving ||
                  pendingAttachments > 0 ||
                  (!hasDraftText && !hasDraftAttachments)
                }
              >
                {taskState === "approval" && !hasDraftText ? (
                  <span className="wa-inline-task-label">等待确认</span>
                ) : (
                  <Send aria-hidden="true" size={15} />
                )}
              </button>
            </fieldset>
          </fieldset>
        </form>
      </div>
    </section>
  );
}

export function TranslationCard({
  kind = "translation",
  selectedText,
  result,
  readingAid,
  error,
  loading = false,
  position,
  size,
  anchorRange,
  onClose,
  onPromote,
  onRetry,
  onCancel,
  onPositionChange,
  onSizeChange,
}: {
  kind?: "translation" | "explanation";
  selectedText: string;
  result?: string;
  readingAid?: ReadingAidResult;
  error?: string;
  loading?: boolean;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
  anchorRange?: Range;
  onClose(): void;
  onPromote?(result: string): void;
  onRetry?(): void;
  onCancel?(): void;
  onPositionChange?(position: ResearchPopoverPosition): void;
  onSizeChange?(size: { width: number; height: number }): void;
}) {
  const label = kind === "explanation" ? "解释" : "翻译";
  const [loadingSeconds, setLoadingSeconds] = useState(0);
  useEffect(() => {
    if (!loading) {
      setLoadingSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(
      () => setLoadingSeconds(Math.floor((Date.now() - startedAt) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [loading]);
  const displayedAid =
    readingAid ?? (kind === "translation" && result ? translationPreview(result) : undefined);
  const sections = displayedAid
    ? [
        ...(displayedAid.translation && !isPlaceholderTranslation(displayedAid.translation)
          ? [{ title: "译文", content: displayedAid.translation }]
          : []),
        ...(displayedAid.explanation
          ? [
              {
                // 中文选区的解释性内容统一标成「释义（已是中文）」，避免被当成译文或摘要。
                title: explanationHeading(selectedText, kind === "explanation" ? "解释" : "释义"),
                content: displayedAid.explanation,
              },
            ]
          : []),
      ]
    : result
      ? [{ title: kind === "explanation" ? "解释" : "译文", content: result }]
      : [];
  const promotedResult = readingAid
    ? sections.map(({ title, content }) => `${title}：\n${content}`).join("\n\n")
    : (result ?? "");
  const dragRef = useRef<
    | {
        startX: number;
        startY: number;
        left: number;
        top: number;
        width: number;
        height: number;
        pointerId: number;
        target: HTMLElement;
      }
    | undefined
  >(undefined);
  const resizeRef = useRef<
    | {
        startX: number;
        startY: number;
        width: number;
        height: number;
        pointerId: number;
        target: HTMLElement;
      }
    | undefined
  >(undefined);
  const cardRef = useRef<HTMLElement>(null);
  const userMovedRef = useRef(false);
  const placementRef = useRef<"top" | "bottom" | undefined>(undefined);
  const onPositionChangeRef = useRef(onPositionChange);
  onPositionChangeRef.current = onPositionChange;
  const onSizeChangeRef = useRef(onSizeChange);
  onSizeChangeRef.current = onSizeChange;
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (dragRef.current) {
        userMovedRef.current = true;
        const width = dragRef.current.width;
        const height = dragRef.current.height;
        onPositionChangeRef.current?.({
          x: Math.min(
            Math.max(8, dragRef.current.left + event.clientX - dragRef.current.startX),
            Math.max(8, window.innerWidth - width - 8),
          ),
          y: Math.min(
            Math.max(8, dragRef.current.top + event.clientY - dragRef.current.startY),
            Math.max(8, window.innerHeight - height - 8),
          ),
          placement: "bottom",
          alignment: "left",
        });
      }
      if (resizeRef.current) {
        const minWidth = Math.min(280, Math.max(0, window.innerWidth - 16));
        const minHeight = Math.min(200, Math.max(0, window.innerHeight - 16));
        onSizeChangeRef.current?.({
          width: Math.min(
            Math.max(minWidth, resizeRef.current.width + event.clientX - resizeRef.current.startX),
            Math.min(600, Math.max(minWidth, window.innerWidth - 16)),
          ),
          height: Math.min(
            Math.max(
              minHeight,
              resizeRef.current.height + event.clientY - resizeRef.current.startY,
            ),
            Math.max(minHeight, window.innerHeight - 16),
          ),
        });
      }
    };
    const up = () => {
      const interaction = dragRef.current ?? resizeRef.current;
      if (interaction?.target.hasPointerCapture?.(interaction.pointerId)) {
        interaction.target.releasePointerCapture(interaction.pointerId);
      }
      dragRef.current = undefined;
      resizeRef.current = undefined;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  useEffect(() => {
    if (!anchorRange) return;
    const reposition = () => {
      if (userMovedRef.current) return;
      let rects: DOMRect[] = [];
      try {
        rects = [...anchorRange.getClientRects()].filter(
          (rect) => rect.width > 0 && rect.height > 0,
        );
      } catch {
        rects = [];
      }
      const visible = rects.filter(
        (rect) =>
          rect.bottom > 0 &&
          rect.top < window.innerHeight &&
          rect.right > 0 &&
          rect.left < window.innerWidth,
      );
      if (visible.length === 0) return;
      const target = visible.at(-1);
      if (!target) return;
      const card = cardRef.current;
      const width = card?.getBoundingClientRect().width ?? size?.width ?? 340;
      const height = card?.getBoundingClientRect().height ?? size?.height ?? 240;
      const x = Math.max(8, Math.min(target.left, window.innerWidth - width - 8));
      const below = target.bottom + 8;
      // Decide above/below once; growing content (streamed result) must not
      // flip the card. Below-placed cards scroll internally instead.
      placementRef.current ??=
        below + Math.max(height, 200) <= window.innerHeight - 8 ? "bottom" : "top";
      const placement = placementRef.current;
      const y = placement === "bottom" ? below : Math.max(8, target.top - height - 8);
      onPositionChangeRef.current?.({ x, y, placement, alignment: "left" });
    };
    document.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    reposition();
    return () => {
      document.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("scroll", reposition);
      window.visualViewport?.removeEventListener("resize", reposition);
    };
  }, [anchorRange, size?.height, size?.width]);
  return (
    <section
      ref={cardRef}
      className={`wa-xlate-card is-${position.placement}${position.alignment ? ` is-${position.alignment}` : ""}`}
      role="dialog"
      aria-label={label}
      style={{
        left: position.x,
        top: position.y,
        ...(position.placement === "bottom" && typeof window !== "undefined"
          ? { maxHeight: Math.max(160, window.innerHeight - position.y - 8) }
          : {}),
        ...(size ? { width: size.width, height: size.height } : {}),
      }}
    >
      <header
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
          const rect = event.currentTarget.parentElement?.getBoundingClientRect();
          if (rect) {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              pointerId: event.pointerId,
              target: event.currentTarget,
            };
          }
        }}
      >
        <strong>
          {kind === "explanation" ? (
            <Sparkles aria-hidden="true" size={14} />
          ) : (
            <Globe2 aria-hidden="true" size={14} />
          )}
          {label}
        </strong>
        <span className="wa-xlate-head-actions">
          {loading && onCancel ? (
            <button
              type="button"
              aria-label={`取消${label}`}
              data-tip={`取消${label}`}
              onClick={onCancel}
            >
              <X aria-hidden="true" size={15} />
            </button>
          ) : null}
          {onRetry ? (
            <button
              type="button"
              aria-label={`重新${label}`}
              data-tip={`重新${label}`}
              disabled={loading}
              onClick={onRetry}
            >
              <RotateCw aria-hidden="true" size={15} />
            </button>
          ) : null}
          <button type="button" aria-label={`关闭${label}`} onClick={onClose}>
            <X aria-hidden="true" size={15} />
          </button>
        </span>
      </header>
      <div className="wa-xlate-body" aria-busy={loading}>
        {selectedText.trim() ? <div className="wa-xlate-src">「{selectedText.trim()}」</div> : null}
        {loading ? (
          <p className="wa-xlate-status" role="status">
            <span className="wa-xlate-spinner" aria-hidden="true" />
            {sections.length ? `${label}中，正在输出…` : `${label}中…`}
            {loadingSeconds >= 2 ? ` ${loadingSeconds}s` : ""}
          </p>
        ) : null}
        {error ? (
          <p className="wa-inline-error" role="alert">
            {error}
          </p>
        ) : null}
        {sections.map(({ title, content }) => (
          <section className="wa-xlate-sec" key={title}>
            <span className="wa-xlate-label">{title}</span>
            <div className="wa-xlate-result">
              <SafeMarkdown>{content}</SafeMarkdown>
            </div>
          </section>
        ))}
        {readingAid?.sources.length ? (
          <section className="wa-xlate-sec">
            <span className="wa-xlate-label">来源</span>
            <ul aria-label="参考来源">
              {readingAid.sources.map((source) => {
                const url = new URL(source.url);
                if (url.protocol !== "http:" && url.protocol !== "https:") return null;
                return (
                  <li key={source.url}>
                    <a href={url.href} target="_blank" rel="noopener noreferrer">
                      {source.title || source.url}
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        {sections.length > 0 && !loading && onPromote ? (
          <button
            type="button"
            className="wa-xlate-promote"
            onClick={() => onPromote(promotedResult)}
          >
            <ArrowUpRight aria-hidden="true" size={15} />
            {kind === "explanation" ? "打开主会话讨论解释" : "打开主会话"}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="wa-xlate-resize"
        aria-label="调整翻译卡片大小"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.parentElement?.getBoundingClientRect();
          if (rect) {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            resizeRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              width: size?.width ?? rect.width,
              height: size?.height ?? rect.height,
              pointerId: event.pointerId,
              target: event.currentTarget,
            };
          }
        }}
      />
    </section>
  );
}
