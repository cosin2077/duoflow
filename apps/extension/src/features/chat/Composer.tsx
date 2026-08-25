import { CornerDownLeft, Paperclip, Send, Square } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { AttachmentTray, appendAttachments, clipboardImageFiles } from "./AttachmentTray";

export interface ComposerProps {
  running?: boolean;
  disabled?: boolean;
  onSend(message: string, files: File[]): boolean | undefined;
  onQueue?: ((message: string) => void) | undefined;
  onStop?: (() => void) | undefined;
  files?: File[] | undefined;
  onFilesChange?: ((files: File[]) => void) | undefined;
}

export function Composer({
  running = false,
  disabled = false,
  onSend,
  onQueue,
  onStop,
  files: controlledFiles,
  onFilesChange,
}: ComposerProps) {
  const [value, setValue] = useState("");
  const [localFiles, setLocalFiles] = useState<File[]>([]);
  const files = controlledFiles ?? localFiles;
  const setFiles = (next: File[] | ((current: File[]) => File[])) => {
    const value = typeof next === "function" ? next(files) : next;
    if (controlledFiles === undefined) setLocalFiles(value);
    onFilesChange?.(value);
  };
  const [attachmentError, setAttachmentError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const submit = () => {
    const message = value.trim() || (files.length > 0 ? "请分析这些附件" : "");
    if (!message || disabled) return;
    if (running && files.length > 0) {
      setAttachmentError("带附件的消息请等待当前运行结束");
      return;
    }
    const accepted = running ? onQueue?.(message) : onSend(message, files);
    if (accepted !== false) {
      setValue("");
      setFiles([]);
      setAttachmentError(undefined);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  return (
    <form className="wa-composer" onSubmit={handleSubmit}>
      <AttachmentTray
        files={files}
        onRemove={(index) => setFiles((current) => current.filter((_, offset) => offset !== index))}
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
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
        onPaste={(event) => {
          const selected = clipboardImageFiles(event.clipboardData);
          if (selected.length === 0) return;
          event.preventDefault();
          const next = appendAttachments(files, selected);
          setAttachmentError(next.error);
          setFiles(next.files);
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
                const next = appendAttachments(files, [...(event.currentTarget.files ?? [])]);
                setAttachmentError(next.error);
                setFiles(next.files);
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
            disabled={disabled || (!value.trim() && files.length === 0)}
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
