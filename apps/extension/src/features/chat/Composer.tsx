import type { ConversationDraft, ConversationId } from "@web-assist/contracts";
import { CornerDownLeft, Paperclip, Send, Square } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import type { StoredArtifact } from "../../platform/storage/database";
import { AttachmentTray, clipboardImageFiles } from "./AttachmentTray";
import type { ConversationDraftController } from "./draft-controller";

export interface ComposerProps {
  running?: boolean;
  disabled?: boolean;
  conversationId: ConversationId;
  draft: ConversationDraft;
  attachments: readonly StoredArtifact[];
  draftController: ConversationDraftController;
  onSend(draft: ConversationDraft): Promise<boolean | undefined> | boolean | undefined;
  onQueue?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onSteer?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onStop?: (() => void) | undefined;
}

export function Composer({
  running = false,
  disabled = false,
  conversationId,
  draft,
  attachments,
  draftController,
  onSend,
  onQueue,
  onSteer,
  onStop,
}: ComposerProps) {
  const [attachmentError, setAttachmentError] = useState<string>();
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const submit = () => {
    const message = draft.text.trim() || (attachments.length > 0 ? "请分析这些附件" : "");
    if (!message || disabled || pendingAttachments > 0) return;
    if (running && attachments.length > 0) {
      setAttachmentError("带附件的消息请等待当前运行结束");
      return;
    }
    void (async () => {
      const prepared = (await draftController.prepareSubmission(conversationId, message)).draft;
      const accepted = await (running ? onQueue?.(message) : onSend(prepared));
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
      <textarea
        id="wa-agent-composer"
        aria-label={running ? "给 Agent 的补充指令" : "给 Agent 的指令"}
        disabled={disabled}
        placeholder={
          running ? "添加后续任务；可在队列中选择立即转向" : "描述目标，或要求 Agent 操作当前页面"
        }
        rows={2}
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
      <div className="wa-composer-footer">
        <span className="wa-composer-hint">
          <CornerDownLeft aria-hidden="true" size={14} /> Enter 发送 · Shift + Enter 换行
        </span>
        <div className="wa-composer-actions">
          <label className="wa-icon-button" title="添加附件">
            <Paperclip aria-hidden="true" size={16} />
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
          {running ? (
            <button
              className="wa-icon-button wa-stop-button"
              type="button"
              aria-label="停止运行"
              title="停止运行"
              onClick={onStop}
            >
              <Square aria-hidden="true" size={16} fill="currentColor" />
            </button>
          ) : null}
          <button
            className="wa-icon-button wa-send-button"
            type="submit"
            disabled={
              disabled || pendingAttachments > 0 || (!draft.text.trim() && attachments.length === 0)
            }
            aria-label={running ? "加入待运行队列" : "发送指令"}
            title={running ? "加入待运行队列" : "发送指令"}
          >
            <Send aria-hidden="true" size={17} />
          </button>
        </div>
      </div>
    </form>
  );
}
