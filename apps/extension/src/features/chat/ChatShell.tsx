import type { CanonicalMessage, RunStatus } from "@web-assist/contracts";
import { ExternalLink, MoreHorizontal } from "lucide-react";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { RunControls } from "./RunControls";

export interface ChatShellProps {
  messages: CanonicalMessage[];
  status: RunStatus;
  title?: string;
  error?: string;
  configurationRequired?: boolean;
  onConfigure?: (() => void) | undefined;
  onSend(message: string): void | boolean;
  onSteer?: ((message: string) => void) | undefined;
  onStop?: (() => void) | undefined;
  onRegenerate?: ((message: CanonicalMessage) => void) | undefined;
  onEdit?: ((message: CanonicalMessage) => void) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  onSpeak?: ((message: CanonicalMessage) => void) | undefined;
}

const active: RunStatus[] = ["running", "waiting_model", "waiting_tool", "waiting_document"];

export function ChatShell({
  messages,
  status,
  title = "当前页面",
  error,
  configurationRequired = false,
  onConfigure,
  onSend,
  onSteer,
  onStop,
  onRegenerate,
  onEdit,
  onFork,
  onSpeak,
}: ChatShellProps) {
  return (
    <section className="wa-chat-shell" aria-label="Web Assist 对话">
      <header className="wa-chat-header">
        <div>
          <span className="wa-eyebrow">WEB ASSIST / PAGE</span>
          <h1>{title}</h1>
        </div>
        <div className="wa-header-actions">
          <RunControls status={status} />
          <button
            type="button"
            className="wa-header-button"
            aria-label="在侧边栏打开"
            title="在侧边栏打开"
          >
            <ExternalLink aria-hidden="true" size={16} />
          </button>
          <button type="button" className="wa-header-button" aria-label="更多操作" title="更多操作">
            <MoreHorizontal aria-hidden="true" size={17} />
          </button>
        </div>
      </header>
      <MessageList
        messages={messages}
        onRegenerate={onRegenerate}
        onEdit={onEdit}
        onFork={onFork}
        onSpeak={onSpeak}
      />
      {configurationRequired ? (
        <div className="wa-configuration-required" role="status">
          <div>
            <strong>配置模型后即可开始使用 Web Assist</strong>
            <span>API 信息只保存在扩展中，不会发送给当前网页。</span>
          </div>
          <button type="button" onClick={onConfigure}>
            打开设置
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="wa-agent-error" role="alert">
          {error}
        </p>
      ) : null}
      <Composer
        running={active.includes(status)}
        onSend={onSend}
        onSteer={onSteer}
        onStop={onStop}
      />
    </section>
  );
}
