import { CornerDownLeft, Paperclip, Send, Square } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { AttachmentTray } from "./AttachmentTray";

export interface ComposerProps {
  running?: boolean;
  disabled?: boolean;
  onSend(message: string, files: File[]): boolean | undefined;
  onSteer?: ((message: string) => void) | undefined;
  onStop?: (() => void) | undefined;
}

export function Composer({
  running = false,
  disabled = false,
  onSend,
  onSteer,
  onStop,
}: ComposerProps) {
  const [value, setValue] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const submit = () => {
    const message = value.trim();
    if (!message || disabled) return;
    const accepted = running ? onSteer?.(message) : onSend(message, files);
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
          running ? "补充方向，会在下一次模型调用前加入" : "描述目标，或要求 Agent 操作当前页面"
        }
        rows={2}
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="wa-composer-footer">
        <span className="wa-composer-hint">
          <CornerDownLeft aria-hidden="true" size={14} /> Enter 发送 · Shift + Enter 换行
        </span>
        <div className="wa-composer-actions">
          {!running ? (
            <label className="wa-icon-button" title="添加附件">
              <Paperclip aria-hidden="true" size={16} />
              <input
                ref={fileInput}
                type="file"
                multiple
                aria-label="添加附件"
                onChange={(event) => {
                  const selected = [...(event.currentTarget.files ?? [])];
                  if (selected.some((file) => file.size > 10 * 1024 * 1024)) {
                    setAttachmentError("单个附件不能超过 10 MB");
                    return;
                  }
                  setAttachmentError(undefined);
                  setFiles((current) => [...current, ...selected].slice(0, 5));
                }}
              />
            </label>
          ) : null}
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
            disabled={disabled || !value.trim()}
            aria-label={running ? "补充到当前运行" : "发送指令"}
            title={running ? "补充到当前运行" : "发送指令"}
          >
            <Send aria-hidden="true" size={17} />
          </button>
        </div>
      </div>
    </form>
  );
}
