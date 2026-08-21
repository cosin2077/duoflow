import type { AgentRun, CanonicalMessage, RunStatus } from "@web-assist/contracts";
import { Highlighter, Plus, Settings, Sparkles, X } from "lucide-react";
import type { PointerEventHandler } from "react";
import { Composer } from "./Composer";
import { type ConversationListItem, ConversationMenu } from "./ConversationMenu";
import { MessageList } from "./MessageList";
import { RunControls } from "./RunControls";

export interface ChatShellProps {
  messages: CanonicalMessage[];
  status: RunStatus;
  title?: string;
  error?: string;
  configurationRequired?: boolean;
  conversations?: ConversationListItem[];
  activeRunId?: string | undefined;
  onConfigure?: (() => void) | undefined;
  onSelectConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onNewConversation?: (() => void) | undefined;
  onRenameConversation?: ((runId: AgentRun["id"], title: string) => void) | undefined;
  onDeleteConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  onHeaderPointerDown?: PointerEventHandler<HTMLElement> | undefined;
  onSend(message: string): boolean | undefined;
  onSteer?: ((message: string) => void) | undefined;
  onStop?: (() => void) | undefined;
  onRegenerate?: ((message: CanonicalMessage) => void) | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => void) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  onSpeak?: ((message: CanonicalMessage) => void) | undefined;
  onPreviewArtifact?: ((artifactId: string) => void) | undefined;
  onDownloadArtifact?: ((artifactId: string) => void) | undefined;
  annotationCount?: number;
  onOpenAnnotations?: (() => void) | undefined;
}

const active: RunStatus[] = ["running", "waiting_model", "waiting_tool", "waiting_document"];

export function ChatShell({
  messages,
  status,
  title = "当前页面",
  error,
  configurationRequired = false,
  conversations = [],
  activeRunId,
  onConfigure,
  onSelectConversation,
  onNewConversation,
  onRenameConversation,
  onDeleteConversation,
  onOpenSettings,
  onClose,
  onHeaderPointerDown,
  onSend,
  onSteer,
  onStop,
  onRegenerate,
  onEdit,
  onFork,
  onSpeak,
  onPreviewArtifact,
  onDownloadArtifact,
  annotationCount = 0,
  onOpenAnnotations,
}: ChatShellProps) {
  return (
    <section className="wa-chat-shell" aria-label="Web Assist 对话">
      <header className="wa-chat-header" onPointerDown={onHeaderPointerDown}>
        <div className="wa-chat-identity">
          <span className="wa-chat-mark" aria-hidden="true">
            <Sparkles size={18} />
          </span>
          <div>
            <span className="wa-eyebrow">WEB ASSIST</span>
            <h1 title={title}>{title}</h1>
          </div>
        </div>
        <div className="wa-header-actions">
          <RunControls status={status} />
          <ConversationMenu
            conversations={conversations}
            activeRunId={activeRunId}
            onSelect={onSelectConversation}
            onRename={onRenameConversation}
            onDelete={onDeleteConversation}
          />
          <button
            type="button"
            className="wa-header-button"
            aria-label={`管理批注${annotationCount ? `（${annotationCount}）` : ""}`}
            title="管理批注"
            onClick={onOpenAnnotations}
          >
            <Highlighter aria-hidden="true" size={17} />
          </button>
          <button
            type="button"
            className="wa-header-button"
            aria-label="新建会话"
            title="新建会话"
            onClick={onNewConversation}
          >
            <Plus aria-hidden="true" size={17} />
          </button>
          <button
            type="button"
            className="wa-header-button"
            aria-label="打开设置"
            title="打开设置"
            onClick={onOpenSettings}
          >
            <Settings aria-hidden="true" size={17} />
          </button>
          <button
            type="button"
            className="wa-header-button"
            aria-label="关闭 Web Assist"
            title="关闭 Web Assist"
            onClick={onClose}
          >
            <X aria-hidden="true" size={17} />
          </button>
        </div>
      </header>
      <MessageList
        messages={messages}
        onRegenerate={onRegenerate}
        onEdit={onEdit}
        onFork={onFork}
        onSpeak={onSpeak}
        onPreviewArtifact={onPreviewArtifact}
        onDownloadArtifact={onDownloadArtifact}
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
