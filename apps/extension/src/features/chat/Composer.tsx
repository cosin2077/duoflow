import { CornerDownLeft, Send, Square } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useState } from "react";

export interface ComposerProps {
  running?: boolean;
  disabled?: boolean;
  onSend(message: string): boolean | undefined;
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
  const submit = () => {
    const message = value.trim();
    if (!message || disabled) return;
    const accepted = running ? onSteer?.(message) : onSend(message);
    if (accepted !== false) setValue("");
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
