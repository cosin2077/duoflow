import type { ConversationDraft, ConversationId } from "@web-assist/contracts";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import type { StoredArtifact } from "../../platform/storage/database";
import { AttachmentTray, clipboardImageFiles } from "./AttachmentTray";
import type { ConversationDraftController } from "./draft-controller";
import { WebAssistIcon } from "./WebAssistIcon";

export interface ComposerProps {
  running?: boolean;
  stopping?: boolean;
  disabled?: boolean;
  conversationId: ConversationId;
  draft: ConversationDraft;
  attachments: readonly StoredArtifact[];
  draftController: ConversationDraftController;
  onSend(draft: ConversationDraft): Promise<boolean | undefined> | boolean | undefined;
  onQueue?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onSteer?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
}

export function Composer({
  running = false,
  stopping = false,
  disabled = false,
  conversationId,
  draft,
  attachments,
  draftController,
  onSend,
  onQueue,
  onSteer,
}: ComposerProps) {
  const [attachmentError, setAttachmentError] = useState<string>();
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const [runningMode, setRunningMode] = useState<"queue" | "steer">("queue");
  const fileInput = useRef<HTMLInputElement>(null);
  const hasText = Boolean(draft.text.trim());
  const submit = () => {
    const message = draft.text.trim() || (attachments.length > 0 ? "请分析这些附件" : "");
    if (!message || disabled || pendingAttachments > 0) return;
    if (running && attachments.length > 0) {
      setAttachmentError("带附件的消息请等待当前运行结束");
      return;
    }
    void (async () => {
      const prepared = (await draftController.prepareSubmission(conversationId, message)).draft;
      const accepted = await (running
        ? runningMode === "steer"
          ? onSteer?.(message)
          : onQueue?.(message)
        : onSend(prepared));
      if (accepted === false) return;
      if (running) await draftController.setText(conversationId, "");
      setAttachmentError(undefined);
      if (fileInput.current) fileInput.current.value = "";
    })().catch((error: unknown) =>
      setAttachmentError(error instanceof Error ? error.message : "无法更新草稿"),
    );
  };
  const addFiles = (files: readonly File[]) => {
    setPendingAttachments((count) => count + 1);
    void draftController
      .addFiles(conversationId, files)
      .catch((error: unknown) =>
        setAttachmentError(error instanceof Error ? error.message : "无法添加附件"),
      )
      .finally(() => setPendingAttachments((count) => count - 1));
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (running && (event.ctrlKey || event.metaKey)) {
      if (attachments.length > 0) {
        setAttachmentError("带附件的消息请等待当前运行结束");
        return;
      }
      const message = draft.text.trim();
      if (!message || disabled || pendingAttachments > 0 || !onSteer) return;
      void (async () => {
        await draftController.prepareSubmission(conversationId, message);
        const accepted = await onSteer(message);
        if (accepted === false) return;
        await draftController.setText(conversationId, "");
        setAttachmentError(undefined);
      })().catch((error: unknown) =>
        setAttachmentError(error instanceof Error ? error.message : "无法立即调整方向"),
      );
      return;
    }
    submit();
  };

  return (
    <form className="wa-composer" onSubmit={handleSubmit}>
      {running ? (
        <fieldset className="wa-composer-mode">
          <legend className="wa-sr-only">运行中发送方式</legend>
          <button
            type="button"
            aria-pressed={runningMode === "queue"}
            onClick={() => setRunningMode("queue")}
          >
            排队
          </button>
          <button
            type="button"
            aria-pressed={runningMode === "steer"}
            onClick={() => setRunningMode("steer")}
          >
            调整当前任务
          </button>
        </fieldset>
      ) : null}
      <AttachmentTray
        artifacts={attachments}
        onRemove={(artifactId) =>
          void draftController
            .removeAttachment(conversationId, artifactId)
            .catch((error: unknown) =>
              setAttachmentError(error instanceof Error ? error.message : "无法移除附件"),
            )
        }
      />
      {attachmentError ? <p className="wa-attachment-error">{attachmentError}</p> : null}
      <label className="wa-sr-only" htmlFor="wa-agent-composer">
        {running ? "给 Agent 的补充指令" : "给 Agent 的指令"}
      </label>
      <label className="wa-icon-button wa-attach-button" title="添加附件">
        <WebAssistIcon name="image" aria-hidden="true" />
        <input
          ref={fileInput}
          type="file"
          multiple
          aria-label="添加附件"
          onChange={(event) => {
            addFiles([...(event.currentTarget.files ?? [])]);
          }}
        />
      </label>
      <textarea
        id="wa-agent-composer"
        aria-label={running ? "给 Agent 的补充指令" : "给 Agent 的指令"}
        disabled={disabled}
        placeholder={
          running ? "添加后续任务；可按住 Ctrl/Cmd 立即调整方向" : "告诉我你想在这页面上做什么…"
        }
        rows={1}
        value={draft.text}
        onChange={(event) =>
          void draftController
            .setText(conversationId, event.currentTarget.value)
            .catch((error: unknown) =>
              setAttachmentError(error instanceof Error ? error.message : "无法保存草稿"),
            )
        }
        onKeyDown={handleKeyDown}
        onPaste={(event) => {
          const selected = clipboardImageFiles(event.clipboardData);
          if (selected.length === 0) return;
          event.preventDefault();
          addFiles(selected);
        }}
      />
      <button
        className="wa-send-button"
        type="submit"
        disabled={
          stopping ||
          disabled ||
          pendingAttachments > 0 ||
          (running && !hasText && attachments.length === 0)
        }
        aria-label={
          stopping
            ? "停止中"
            : running
              ? runningMode === "steer"
                ? "立即调整当前任务"
                : "加入待运行队列"
              : "发送指令"
        }
        title={
          stopping
            ? "停止中"
            : running
              ? runningMode === "steer"
                ? "立即调整当前任务"
                : "加入待运行队列"
              : "发送指令"
        }
      >
        {stopping
          ? "停止中…"
          : running && hasText
            ? runningMode === "steer"
              ? "调整 ↵"
              : "排队 ↵"
            : "发送"}
      </button>
    </form>
  );
}
