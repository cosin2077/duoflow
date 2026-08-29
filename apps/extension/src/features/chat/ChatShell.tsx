import type {
  AgentRun,
  CanonicalMessage,
  ConversationId,
  QueuedInstruction,
  QueuedInstructionId,
  RunStatus,
  ToolCall,
} from "@web-assist/contracts";
import { Minimize2, Plus, Settings, Sparkles, X } from "lucide-react";
import { type PointerEventHandler, useState } from "react";
import type { ClipEntry } from "../research/clips";
import { ApprovalPrompt } from "./ApprovalPrompt";
import { AttachmentDropOverlay, useAttachmentDrop } from "./AttachmentDropZone";
import { Composer } from "./Composer";
import { type ConversationListItem, ConversationMenu } from "./ConversationMenu";
import type { ConversationDraftController } from "./draft-controller";
import { MessageList } from "./MessageList";
import { MessageQueue } from "./MessageQueue";
import { useConversationDraft } from "./use-conversation-draft";

export interface ChatShellProps {
  messages: CanonicalMessage[];
  status: RunStatus;
  title?: string;
  error?: string;
  configurationRequired?: boolean;
  recoveryPending?: boolean;
  recoveryCanResume?: boolean;
  pendingApproval?: ToolCall | undefined;
  approvalError?: string | undefined;
  conversations?: ConversationListItem[];
  activeRunId?: string | undefined;
  onConfigure?: (() => void) | undefined;
  onResolveRecovery?: ((decision: "resume" | "discard") => void) | undefined;
  onResolveApproval?: ((decision: "approve" | "reject") => void) | undefined;
  onSelectConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onNewConversation?: (() => void) | undefined;
  onRenameConversation?: ((runId: AgentRun["id"], title: string) => void) | undefined;
  onDeleteConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onCompact?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  onHeaderPointerDown?: PointerEventHandler<HTMLElement> | undefined;
  conversationId: ConversationId;
  draftController: ConversationDraftController;
  onSend(
    draft: import("@web-assist/contracts").ConversationDraft,
  ): Promise<boolean | undefined> | boolean | undefined;
  queuedInstructions?: QueuedInstruction[];
  onQueue?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onSteer?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onSteerQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdateQueued?: ((id: QueuedInstructionId, content: string) => void) | undefined;
  onRemoveQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onReorderQueue?: ((ids: QueuedInstructionId[]) => void) | undefined;
  onStop?: (() => void) | undefined;
  onRegenerate?: ((message: CanonicalMessage) => void) | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => void) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  onSpeak?: ((message: CanonicalMessage) => void) | undefined;
  onPreviewArtifact?: ((artifactId: string) => void) | undefined;
  onDownloadArtifact?: ((artifactId: string) => void) | undefined;
  clipEntries?: readonly ClipEntry[];
  onLocateClip?: ((entry: ClipEntry) => void) | undefined;
  onEditClipAnnotation?: ((entry: ClipEntry) => void) | undefined;
  onCycleClipColor?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipTranslation?: ((entry: ClipEntry) => void) | undefined;
  onRetranslateClip?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipConversation?: ((entry: ClipEntry) => void) | undefined;
  onDeleteClip?: ((entry: ClipEntry) => void) | undefined;
  usage?: AgentRun["usage"] | undefined;
  usageLimits?: { maxTurns: number; contextWindow: number } | undefined;
}

const active: RunStatus[] = ["running", "waiting_model", "waiting_tool", "waiting_document"];

export function ChatShell({
  messages,
  status,
  title = "当前页面",
  error,
  configurationRequired = false,
  recoveryPending = false,
  recoveryCanResume = true,
  pendingApproval,
  approvalError,
  conversations = [],
  activeRunId,
  onConfigure,
  onResolveRecovery,
  onResolveApproval,
  onSelectConversation,
  onNewConversation,
  onRenameConversation,
  onDeleteConversation,
  onOpenSettings,
  onCompact,
  onClose,
  onHeaderPointerDown,
  conversationId,
  draftController,
  onSend,
  queuedInstructions = [],
  onQueue,
  onSteer,
  onSteerQueued,
  onUpdateQueued,
  onRemoveQueued,
  onReorderQueue,
  onStop,
  onRegenerate,
  onEdit,
  onFork,
  onSpeak,
  onPreviewArtifact,
  onDownloadArtifact,
  clipEntries = [],
  onLocateClip,
  onEditClipAnnotation,
  onCycleClipColor,
  onOpenClipTranslation,
  onRetranslateClip,
  onOpenClipConversation,
  onDeleteClip,
  usage,
  usageLimits,
}: ChatShellProps) {
  const [followRequest, setFollowRequest] = useState(0);
  const [libraryCloseRequest, setLibraryCloseRequest] = useState(0);
  const [shortcutError, setShortcutError] = useState<string>();
  const draftView = useConversationDraft(draftController, conversationId);
  const attachmentDrop = useAttachmentDrop({
    onFiles: (files) => draftController.addFiles(conversationId, files).then(() => undefined),
  });
  const handleSend = async (draft: import("@web-assist/contracts").ConversationDraft) => {
    const accepted = await onSend(draft);
    if (accepted !== false) setFollowRequest((current) => current + 1);
    return accepted;
  };
  return (
    <section
      className={`wa-chat-shell${attachmentDrop.dragging ? " is-attachment-dragging" : ""}`}
      aria-label="Web Assist 对话"
      {...attachmentDrop.handlers}
    >
      {attachmentDrop.dragging ? <AttachmentDropOverlay /> : null}
      <header className="wa-chat-header" onPointerDown={onHeaderPointerDown}>
        <div className="wa-chat-identity">
          <span className="wa-chat-mark" aria-hidden="true">
            <Sparkles size={16} />
          </span>
          <h1 title={title}>{title}</h1>
        </div>
        <div className="wa-header-actions">
          <ConversationMenu
            closeRequest={libraryCloseRequest}
            conversations={conversations}
            activeRunId={activeRunId}
            onSelect={onSelectConversation}
            onRename={onRenameConversation}
            onDelete={onDeleteConversation}
            clipEntries={clipEntries}
            onLocateClip={onLocateClip}
            onEditClipAnnotation={onEditClipAnnotation}
            onCycleClipColor={onCycleClipColor}
            onOpenClipTranslation={onOpenClipTranslation}
            onRetranslateClip={onRetranslateClip}
            onOpenClipConversation={onOpenClipConversation}
            onDeleteClip={onDeleteClip}
          />
          <button
            type="button"
            className="wa-header-button"
            aria-label="新建会话"
            title="新建会话"
            onClick={onNewConversation}
          >
            <Plus aria-hidden="true" size={17} />
          </button>
          {onCompact ? (
            <button
              type="button"
              className="wa-header-button"
              aria-label="压缩上下文"
              title="压缩上下文"
              disabled={messages.length === 0 || active.includes(status)}
              onClick={onCompact}
            >
              <Minimize2 aria-hidden="true" size={17} />
            </button>
          ) : null}
          <button
            type="button"
            className="wa-header-button"
            aria-label="打开设置"
            title="打开设置"
            onClick={() => {
              setLibraryCloseRequest((current) => current + 1);
              onOpenSettings?.();
            }}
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
        followRequest={followRequest}
        onEmptyPrompt={(prompt) => {
          setShortcutError(undefined);
          void draftController
            .setText(conversationId, prompt)
            .catch(() => setShortcutError("无法填写快捷指令"));
        }}
      />
      {pendingApproval && onResolveApproval ? (
        <ApprovalPrompt
          call={pendingApproval}
          error={approvalError}
          onResolve={onResolveApproval}
        />
      ) : null}
      {recoveryPending ? (
        <div className="wa-recovery-prompt" role="alert">
          <div>
            <strong>检测到未完成任务</strong>
            <span>上次运行已中断，可以从持久检查点继续。</span>
          </div>
          <div className="wa-recovery-actions">
            <button type="button" onClick={() => onResolveRecovery?.("discard")}>
              放弃任务
            </button>
            {recoveryCanResume ? (
              <button type="button" onClick={() => onResolveRecovery?.("resume")}>
                继续任务
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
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
      {shortcutError ? (
        <p className="wa-agent-error" role="alert">
          {shortcutError}
        </p>
      ) : null}
      {attachmentDrop.error ? (
        <p className="wa-agent-error" role="alert">
          {attachmentDrop.error}
        </p>
      ) : null}
      <MessageQueue
        items={queuedInstructions}
        onSteer={onSteerQueued}
        onUpdate={onUpdateQueued}
        onRemove={onRemoveQueued}
        onReorder={onReorderQueue}
      />
      {usage && usageLimits ? (
        <div className="wa-usage-summary" role="status" aria-label="Agent 用量">
          <span>
            轮次 {usage.turns}/{usageLimits.maxTurns}
          </span>
          <span>
            Context {usage.inputTokens}/{usageLimits.contextWindow}
          </span>
          <span>累计 {usage.totalTokens}</span>
          <span>单轮 {(usage.lastTurnMs / 1_000).toFixed(1)}s</span>
        </div>
      ) : null}
      {draftView ? (
        <Composer
          running={active.includes(status)}
          conversationId={conversationId}
          draft={draftView.draft}
          attachments={draftView.attachments}
          draftController={draftController}
          onSend={handleSend}
          onQueue={onQueue}
          onSteer={onSteer}
          onStop={onStop}
        />
      ) : null}
    </section>
  );
}
