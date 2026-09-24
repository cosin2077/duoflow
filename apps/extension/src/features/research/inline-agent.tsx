import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  type ConversationDraft,
  type ConversationId,
  ConversationSchema,
  createId,
  type QueuedInstruction,
  type QueuedInstructionId,
  type TextQuoteAnchor,
  type ToolCall,
} from "@web-assist/contracts";
import {
  ArrowUpRight,
  Globe2,
  LoaderCircle,
  Paperclip,
  RotateCw,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { ApprovalPrompt } from "../chat/ApprovalPrompt";
import { AttachmentDropOverlay, useAttachmentDrop } from "../chat/AttachmentDropZone";
import { AttachmentTray, clipboardImageFiles } from "../chat/AttachmentTray";
import type { ConversationDraftController } from "../chat/draft-controller";
import { type MessageActionResult, MessageList } from "../chat/MessageList";
import { MessageQueue } from "../chat/MessageQueue";
import { SafeMarkdown } from "../chat/SafeMarkdown";
import { useConversationDraft } from "../chat/use-conversation-draft";
import type { ResearchPopoverPosition } from "./floating-position";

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
  onSteerQueued,
  onUpdateQueued,
  onRemoveQueued,
  onReorderQueue,
  onResolveApproval,
  onPromote,
  onPositionChange,
  onSizeChange,
  onStop,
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
  onSteer?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => MessageActionResult) | undefined;
  onRegenerate?: ((message: CanonicalMessage) => MessageActionResult) | undefined;
  onSteerQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdateQueued?: ((id: QueuedInstructionId, content: string) => void) | undefined;
  onRemoveQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onReorderQueue?: ((ids: QueuedInstructionId[]) => void) | undefined;
  onResolveApproval?: ((decision: "approve" | "reject") => void) | undefined;
  onPromote(response: string): void;
  onPositionChange?(position: ResearchPopoverPosition): void;
  onSizeChange?(size: { width: number; height: number }): void;
  onStop?: (() => void) | undefined;
  stopping?: boolean;
  onClose(): void;
}) {
  const [attachmentError, setAttachmentError] = useState<string>();
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const [followRequest, setFollowRequest] = useState(0);
  const draftView = useConversationDraft(draftController, conversationId);
  const hasDraftText = Boolean(draftView?.draft.text.trim());
  const hasDraftAttachments = (draftView?.attachments.length ?? 0) > 0;
  const stopAvailable =
    mode === "loading" && (pendingAttachments > 0 || (!hasDraftText && !hasDraftAttachments));
  const addFiles = async (files: readonly File[]) => {
    setPendingAttachments((count) => count + 1);
    try {
      await draftController.addFiles(conversationId, files);
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : "无法添加附件");
      throw error;
    } finally {
      setPendingAttachments((count) => count - 1);
    }
  };
  const attachmentDrop = useAttachmentDrop({
    onFiles: addFiles,
  });
  const dialogRef = useManagedDialog<HTMLElement>(onClose, "textarea");
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
        <h2>问 Agent</h2>
        <span className="wa-inline-head-actions">
          {response ? (
            <button
              type="button"
              aria-label="打开主会话"
              title="打开主会话"
              onClick={() => onPromote(response)}
            >
              <ArrowUpRight aria-hidden="true" size={15} />
            </button>
          ) : null}
          <button type="button" aria-label="关闭 Inline Agent" onClick={onClose}>
            <X aria-hidden="true" size={15} />
          </button>
        </span>
      </header>
      <button
        type="button"
        className="wa-inline-resize"
        aria-label="调整 Inline Agent 大小"
        title="拖动调整大小"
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
            messages={messages}
            followRequest={followRequest}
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
          error={approvalError}
          onResolve={onResolveApproval}
        />
      ) : null}
      {error ? (
        <p className="wa-inline-error" role="alert">
          {error}
        </p>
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
        artifacts={draftView?.attachments ?? []}
        onRemove={(artifactId) => void draftController.removeAttachment(conversationId, artifactId)}
      />
      {attachmentError ? (
        <p className="wa-inline-error" role="alert">
          {attachmentError}
        </p>
      ) : null}
      {attachmentDrop.error ? (
        <p className="wa-inline-error" role="alert">
          {attachmentDrop.error}
        </p>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (stopAvailable && onStop) {
            onStop();
            return;
          }
          const value =
            draftView?.draft.text.trim() ||
            ((draftView?.attachments.length ?? 0) > 0 ? "请分析这些附件" : "");
          if (!value && mode === "loading" && onStop) {
            onStop();
            return;
          }
          if (!value) return;
          if (!draftView) return;
          if (pendingAttachments > 0) return;
          void (async () => {
            const draft = (await draftController.prepareSubmission(conversationId, value)).draft;
            await onAsk(draft);
          })();
        }}
      >
        <textarea
          ref={questionRef}
          aria-label="围绕选区提问"
          value={draftView?.draft.text ?? ""}
          onKeyDown={(event) => {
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
            if ((draftView?.attachments.length ?? 0) > 0) {
              setAttachmentError("带附件的消息请等待当前运行结束");
              return;
            }
            const message = draftView?.draft.text.trim();
            if (!message || pendingAttachments > 0 || !onSteer) return;
            void (async () => {
              await draftController.prepareSubmission(conversationId, message);
              const accepted = await onSteer(message);
              if (accepted === false) return;
              await draftController.setText(conversationId, "");
              setAttachmentError(undefined);
            })().catch((error: unknown) =>
              setAttachmentError(error instanceof Error ? error.message : "无法立即调整方向"),
            );
          }}
          onChange={(event) =>
            void draftController
              .setText(conversationId, event.currentTarget.value)
              .catch((error: unknown) =>
                setAttachmentError(error instanceof Error ? error.message : "无法保存草稿"),
              )
          }
          onPaste={(event) => {
            const selected = clipboardImageFiles(event.clipboardData);
            if (selected.length === 0) return;
            event.preventDefault();
            void addFiles(selected).catch((error: unknown) =>
              setAttachmentError(error instanceof Error ? error.message : "无法添加附件"),
            );
          }}
        />
        <div className="wa-inline-composer-actions">
          <label className="wa-icon-button" title="添加 Inline 附件">
            <Paperclip aria-hidden="true" size={15} />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              aria-label="添加 Inline 附件"
              onChange={(event) => {
                void addFiles([...(event.currentTarget.files ?? [])]).catch((error: unknown) =>
                  setAttachmentError(error instanceof Error ? error.message : "无法添加附件"),
                );
              }}
            />
          </label>
          <button
            type={stopping ? "button" : "submit"}
            aria-label={stopping ? "停止中" : stopAvailable ? "停止运行" : "发送 Inline 问题"}
            disabled={
              stopping ||
              (pendingAttachments > 0 && !stopAvailable) ||
              (mode !== "loading" &&
                !draftView?.draft.text.trim() &&
                (draftView?.attachments.length ?? 0) === 0)
            }
          >
            {stopping ? (
              "停止中…"
            ) : stopAvailable ? (
              <>
                <Square aria-hidden="true" size={13} fill="currentColor" />
                停止
              </>
            ) : (
              <Send aria-hidden="true" size={15} />
            )}
          </button>
        </div>
      </form>
    </section>
  );
}

export function TranslationCard({
  kind = "translation",
  selectedText,
  result,
  error,
  loading = false,
  position,
  size,
  anchorRange,
  onClose,
  onPromote,
  onRetry,
  onPositionChange,
  onSizeChange,
}: {
  kind?: "translation" | "explanation";
  selectedText: string;
  result?: string;
  error?: string;
  loading?: boolean;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
  anchorRange?: Range;
  onClose(): void;
  onPromote?(result: string): void;
  onRetry?(): void;
  onPositionChange?(position: ResearchPopoverPosition): void;
  onSizeChange?(size: { width: number; height: number }): void;
}) {
  const label = kind === "explanation" ? "解释" : "翻译";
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
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (dragRef.current) {
        const width = dragRef.current.width;
        const height = dragRef.current.height;
        onPositionChange?.({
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
        onSizeChange?.({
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
  }, [onPositionChange, onSizeChange]);
  useEffect(() => {
    if (!anchorRange) return;
    const reposition = () => {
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
      const y =
        below + height <= window.innerHeight - 8 ? below : Math.max(8, target.top - height - 8);
      onPositionChange?.({
        x,
        y,
        placement: below + height <= window.innerHeight - 8 ? "bottom" : "top",
        alignment: "left",
      });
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
  }, [anchorRange, onPositionChange, size?.height, size?.width]);
  return (
    <section
      ref={cardRef}
      className={`wa-xlate-card is-${position.placement}${position.alignment ? ` is-${position.alignment}` : ""}`}
      role="dialog"
      aria-label={label}
      style={{
        left: position.x,
        top: position.y,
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
          {onRetry ? (
            <button
              type="button"
              aria-label={`重新${label}`}
              title={`重新${label}`}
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
      <div className="wa-xlate-body">
        <div className="wa-xlate-src">「{selectedText}」</div>
        {loading ? (
          <p className="wa-xlate-status" role="status">
            {label}中...
          </p>
        ) : null}
        {error ? (
          <p className="wa-inline-error" role="alert">
            {error}
          </p>
        ) : null}
        {result ? (
          <section className="wa-xlate-sec">
            <span className="wa-xlate-label">{kind === "explanation" ? "解释" : "译文"}</span>
            <div className="wa-xlate-result">
              <SafeMarkdown>{result}</SafeMarkdown>
            </div>
          </section>
        ) : null}
        {result && onPromote ? (
          <button type="button" className="wa-xlate-promote" onClick={() => onPromote(result)}>
            <ArrowUpRight aria-hidden="true" size={15} />
            {kind === "explanation" ? "打开主会话讨论解释" : "打开主会话"}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="wa-xlate-resize"
        aria-label="调整翻译卡片大小"
        title="拖动调整大小"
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
