import type {
  ConversationActivityPhase,
  ConversationDraft,
  ConversationId,
} from "@web-assist/contracts";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import type { StoredArtifact } from "../../platform/storage/database";
import { AttachmentTray, clipboardImageFiles } from "./AttachmentTray";
import type { ConversationDraftController } from "./draft-controller";
import { WebAssistIcon } from "./WebAssistIcon";

export interface ComposerProps {
  running?: boolean;
  stopping?: boolean;
  activityPhase?: ConversationActivityPhase | undefined;
  disabled?: boolean;
  conversationId: ConversationId;
  draft: ConversationDraft;
  attachments: readonly StoredArtifact[];
  draftController: ConversationDraftController;
  onSend(draft: ConversationDraft): Promise<boolean | undefined> | boolean | undefined;
  onQueue?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onSteer?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onAutoSteerPrompt?: (command: {
    kind: "get" | "clear" | "set";
    prompt?: string;
  }) => Promise<boolean | undefined> | boolean | undefined;
  onStop?: (() => void) | undefined;
}

export function Composer({
  running = false,
  stopping = false,
  activityPhase,
  disabled = false,
  conversationId,
  draft,
  attachments,
  draftController,
  onSend,
  onQueue,
  onSteer,
  onAutoSteerPrompt,
  onStop,
}: ComposerProps) {
  const [attachmentError, setAttachmentError] = useState<string>();
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const hasText = Boolean(draft.text.trim());
  const autoSteering = activityPhase === "steering";
  const submit = () => {
    if (autoSteering && !hasText && attachments.length === 0) {
      if (!stopping && !disabled) onStop?.();
      return;
    }
    if (running && !hasText && attachments.length === 0) {
      if (!stopping && !disabled) onStop?.();
      return;
    }
    const message = draft.text.trim() || (attachments.length > 0 ? "请分析这些附件" : "");
    if (!message || disabled || pendingAttachments > 0) return;
    if (running && attachments.length > 0) {
      setAttachmentError("带附件的消息请等待当前运行结束");
      return;
    }
    const promptCommand = message.match(/^\/auto-steering-prompt(?:\s+([\s\S]*))?$/i);
    if (promptCommand && onAutoSteerPrompt) {
      const argument = promptCommand[1]?.trim() ?? "";
      const command =
        argument.toLowerCase() === "--clear"
          ? { kind: "clear" as const }
          : argument
            ? { kind: "set" as const, prompt: argument }
            : { kind: "get" as const };
      void Promise.resolve(onAutoSteerPrompt(command)).then((accepted) => {
        if (accepted !== false) void draftController.setText(conversationId, "");
      });
      return;
    }
    void (async () => {
      const prepared = (await draftController.prepareSubmission(conversationId, message)).draft;
      const accepted = await (autoSteering
        ? onSteer?.(message)
        : running
          ? onQueue?.(message)
          : onSend(prepared));
      if (accepted === false) return;
      if (running || autoSteering) await draftController.setText(conversationId, "");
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
        placeholder="告诉我你想在这页面上做什么…"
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
        className={`wa-send-button${autoSteering || (running && !hasText) ? " is-stop" : ""}`}
        type="submit"
        disabled={
          stopping ||
          disabled ||
          (!running && pendingAttachments > 0) ||
          (running && !hasText && attachments.length === 0 && onStop === undefined)
        }
        aria-label={
          stopping
            ? "停止中"
            : autoSteering
              ? hasText || attachments.length > 0
                ? "Auto Steering 运行中，发送新指令"
                : "停止 Auto Steering"
              : running && !hasText && attachments.length === 0
                ? "停止运行"
                : running
                  ? "加入待运行队列"
                  : "发送指令"
        }
        title={
          stopping
            ? "停止中"
            : autoSteering
              ? hasText || attachments.length > 0
                ? "Auto Steering 运行中，发送新指令"
                : "停止 Auto Steering"
              : running && !hasText && attachments.length === 0
                ? "停止运行"
                : running
                  ? "加入待运行队列"
                  : "发送指令"
        }
      >
        {stopping
          ? "停止中…"
          : autoSteering
            ? hasText || attachments.length > 0
              ? "AT… 发送"
              : "AT…"
            : running && !hasText && attachments.length === 0
              ? "停止"
              : running && hasText
                ? "排队 ↵"
                : "发送"}
      </button>
    </form>
  );
}
