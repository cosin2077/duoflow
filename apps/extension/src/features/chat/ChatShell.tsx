import type {
  AgentRun,
  CanonicalMessage,
  ConversationActivityState,
  ConversationId,
  QueuedInstruction,
  QueuedInstructionId,
  RunId,
  RunStatus,
  RuntimeTask,
  ToolCall,
} from "@web-assist/contracts";
import { type PointerEventHandler, useState } from "react";
import type { ResolvedArtifact } from "../artifacts/service";
import type { ClipEntry } from "../research/clips";
import { ActionMenu } from "./ActionMenu";
import { ActivityBar } from "./ActivityBar";
import { ApprovalPrompt } from "./ApprovalPrompt";
import { AttachmentDropOverlay, useAttachmentDrop } from "./AttachmentDropZone";
import { Composer, type ComposerProps } from "./Composer";
import { type ConversationListItem, ConversationMenu } from "./ConversationMenu";
import type { ConversationDraftController } from "./draft-controller";
import { FileWorkspaceDialog } from "./FileWorkspaceDialog";
import { type MessageActionResult, MessageList } from "./MessageList";
import { MessageQueue } from "./MessageQueue";
import { useConversationDraft } from "./use-conversation-draft";
import { WebAssistIcon } from "./WebAssistIcon";

export interface ChatShellProps {
  messages: CanonicalMessage[];
  status: RunStatus;
  title?: string;
  error?: string;
  recoveryPending?: boolean;
  recoveryCanResume?: boolean;
  pendingApproval?: ToolCall | undefined;
  approvalError?: string | undefined;
  conversations?: ConversationListItem[];
  activeRunId?: RunId | undefined;
  activity?: ConversationActivityState | undefined;
  onResolveRecovery?: ((decision: "resume" | "discard") => void) | undefined;
  onResolveApproval?: ((decision: "approve" | "reject") => void) | undefined;
  onSelectConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onStartTrajectoryRecording?: ((runId: AgentRun["id"]) => Promise<boolean> | boolean) | undefined;
  onExportTrajectory?: ((runId: AgentRun["id"]) => Promise<{ traceCount: number }>) | undefined;
  onManageTrajectory?: ((conversationId?: string) => void) | undefined;
  onNewConversation?: (() => void) | undefined;
  onRenameConversation?: ((runId: AgentRun["id"], title: string) => void) | undefined;
  onDeleteConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onStopConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onRunQueuedConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onRetryConversationTask?:
    | ((runId: AgentRun["id"], messageId: CanonicalMessage["id"]) => void)
    | undefined;
  onRetryConversationSave?: ((runId: AgentRun["id"]) => void) | undefined;
  onDismissTaskError?: ((runId: AgentRun["id"]) => void) | undefined;
  onResolveConversationRecovery?:
    | ((runId: AgentRun["id"], decision: "resume" | "discard") => void)
    | undefined;
  runtimeTasks?: RuntimeTask[];
  onDisableRuntimeTask?: ((id: RuntimeTask["id"]) => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onCompact?: ((mode?: "normal" | "super") => void) | undefined;
  onOpenFiles?: (() => void) | undefined;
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
  onAutoSteerPrompt?: ComposerProps["onAutoSteerPrompt"] | undefined;
  onSteerQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdateQueued?:
    | ((id: QueuedInstructionId, content: string, researchMode?: boolean) => void)
    | undefined;
  onRemoveQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onReorderQueue?: ((ids: QueuedInstructionId[]) => void) | undefined;
  onStop?: (() => void) | undefined;
  stopping?: boolean;
  onRegenerate?: ((message: CanonicalMessage) => MessageActionResult) | undefined;
  onToggleMessageCollapsed?:
    | ((message: CanonicalMessage, collapsed: boolean) => MessageActionResult)
    | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => MessageActionResult) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  onSpeak?: ((message: CanonicalMessage) => void) | undefined;
  onPreviewArtifact?: ((artifactId: string) => void) | undefined;
  onLoadArtifact?: ((artifactId: string) => Promise<ResolvedArtifact>) | undefined;
  onDownloadArtifact?: ((artifactId: string) => void) | undefined;
  clipEntries?: readonly ClipEntry[];
  onLocateClip?: ((entry: ClipEntry) => void) | undefined;
  onEditClipAnnotation?: ((entry: ClipEntry) => void) | undefined;
  onCycleClipColor?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipTranslation?: ((entry: ClipEntry) => void) | undefined;
  onRetranslateClip?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipConversation?: ((entry: ClipEntry) => void) | undefined;
  onDeleteClip?: ((entry: ClipEntry) => void) | undefined;
  usage?: (AgentRun["usage"] & { lastCacheReadTokens?: number | null }) | undefined;
  usageLimits?: { maxTurns: number; contextWindow: number } | undefined;
}

const active: RunStatus[] = ["running", "waiting_model", "waiting_tool", "waiting_document"];

function formatUsageTokens(value: number): string {
  const tokens = Math.max(0, value || 0);
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

function formatUsageLatency(milliseconds: number): string {
  return milliseconds >= 1_000
    ? `${(milliseconds / 1_000).toFixed(1)}s`
    : `${Math.round(milliseconds)}ms`;
}

function webAssistLogoUrl(): string {
  return typeof chrome !== "undefined" && chrome.runtime?.getURL
    ? chrome.runtime.getURL("icons/web-assist-logo.png")
    : "/icons/web-assist-logo.png";
}

export function ChatShell({
  messages,
  status,
  title = "当前页面",
  error,
  recoveryPending = false,
  recoveryCanResume = true,
  pendingApproval,
  approvalError,
  conversations = [],
  activeRunId,
  activity,
  onResolveRecovery,
  onResolveApproval,
  onSelectConversation,
  onStartTrajectoryRecording,
  onExportTrajectory,
  onManageTrajectory,
  onNewConversation,
  onRenameConversation,
  onDeleteConversation,
  onStopConversation,
  onRunQueuedConversation,
  onRetryConversationTask,
  onRetryConversationSave,
  onDismissTaskError,
  onResolveConversationRecovery,
  runtimeTasks = [],
  onDisableRuntimeTask,
  onOpenSettings,
  onCompact,
  onOpenFiles,
  onClose,
  onHeaderPointerDown,
  conversationId,
  draftController,
  onSend,
  queuedInstructions = [],
  onQueue,
  onSteer,
  onAutoSteerPrompt,
  onSteerQueued,
  onUpdateQueued,
  onRemoveQueued,
  onReorderQueue,
  onStop,
  stopping = false,
  onRegenerate,
  onToggleMessageCollapsed,
  onEdit,
  onFork,
  onSpeak,
  onPreviewArtifact,
  onLoadArtifact,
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
  const [searchTarget, setSearchTarget] = useState<
    { messageId: CanonicalMessage["id"]; request: number } | undefined
  >();
  const [libraryCloseRequest, setLibraryCloseRequest] = useState(0);
  const [filesOpen, setFilesOpen] = useState(false);
  const [shortcutError, setShortcutError] = useState<string>();
  const draftView = useConversationDraft(draftController, conversationId);
  const attachmentDrop = useAttachmentDrop({
    onFiles: async (files) => {
      const view = await draftController.addFiles(conversationId, files);
      if (view.attachmentWarnings?.length) throw new Error(view.attachmentWarnings.join("；"));
    },
  });
  const hasConversationProgress =
    active.includes(status) ||
    stopping ||
    (activity !== undefined && !["idle", "completed", "failed"].includes(activity.phase));
  const handleSend = async (draft: import("@web-assist/contracts").ConversationDraft) => {
    const accepted = await onSend(draft);
    if (accepted !== false) setFollowRequest((current) => current + 1);
    return accepted;
  };
  const handleRegenerate = onRegenerate
    ? async (message: CanonicalMessage) => {
        const accepted = await onRegenerate(message);
        if (accepted !== false) setFollowRequest((current) => current + 1);
        return accepted;
      }
    : undefined;
  const handleEdit = onEdit
    ? async (message: CanonicalMessage, content: string) => {
        const accepted = await onEdit(message, content);
        if (accepted !== false) setFollowRequest((current) => current + 1);
        return accepted;
      }
    : undefined;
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
            <img src={webAssistLogoUrl()} alt="" draggable={false} width={24} height={24} />
          </span>
          <h1 title={title}>{title}</h1>
        </div>
        <div className="wa-header-actions">
          <ConversationMenu
            closeRequest={libraryCloseRequest}
            conversations={conversations}
            activeRunId={activeRunId}
            onStartTrajectoryRecording={onStartTrajectoryRecording}
            onExportTrajectory={onExportTrajectory}
            onManageTrajectory={onManageTrajectory}
            onSelect={(runId, messageId) => {
              if (messageId) {
                setSearchTarget((current) => ({
                  messageId,
                  request: (current?.request ?? 0) + 1,
                }));
              } else {
                setSearchTarget(undefined);
              }
              onSelectConversation?.(runId);
            }}
            onRename={onRenameConversation}
            onDelete={onDeleteConversation}
            onStop={onStopConversation}
            onRunQueued={onRunQueuedConversation}
            onRetryTask={onRetryConversationTask}
            onRetrySave={onRetryConversationSave}
            onDismissTaskError={onDismissTaskError}
            onResolveRecovery={onResolveConversationRecovery}
            runtimeTasks={runtimeTasks}
            onDisableRuntimeTask={onDisableRuntimeTask}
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
            <WebAssistIcon name="plus" aria-hidden="true" />
          </button>
          <ActionMenu label="更多对话操作" inline>
            <button
              type="button"
              className="wa-header-button"
              aria-label="打开文件工作区"
              title="文件工作区"
              onClick={() => {
                if (!activeRunId) return;
                setLibraryCloseRequest((current) => current + 1);
                setFilesOpen(true);
                onOpenFiles?.();
              }}
            >
              <WebAssistIcon name="folder" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="wa-header-button"
              aria-label="压缩上下文"
              title="压缩上下文"
              disabled={active.includes(status)}
              onClick={() => onCompact?.()}
            >
              <WebAssistIcon name="archive" aria-hidden="true" />
            </button>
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
              <WebAssistIcon name="settings" aria-hidden="true" />
            </button>
          </ActionMenu>
          <button
            type="button"
            className="wa-header-button"
            aria-label="关闭 Web Assist"
            title="关闭 Web Assist"
            onClick={onClose}
          >
            <WebAssistIcon name="x" aria-hidden="true" />
          </button>
        </div>
      </header>
      <MessageList
        conversationKey={conversationId}
        messages={messages}
        onRegenerate={handleRegenerate}
        onToggleMessageCollapsed={onToggleMessageCollapsed}
        onEdit={handleEdit}
        onFork={onFork}
        onSpeak={onSpeak}
        onPreviewArtifact={onPreviewArtifact}
        onLoadArtifact={onLoadArtifact}
        onDownloadArtifact={onDownloadArtifact}
        followRequest={followRequest}
        searchTarget={searchTarget}
        streaming={active.includes(status)}
        stopping={stopping}
        activity={activity}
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
          messages={messages}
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
            Context {formatUsageTokens(usage.inputTokens)}/
            {formatUsageTokens(usageLimits.contextWindow)}
          </span>
          <span>累计 {formatUsageTokens(usage.totalTokens)}</span>
          {usage.lastCacheReadTokens === undefined ? null : (
            <span>
              缓存读入{" "}
              {usage.lastCacheReadTokens === null
                ? "未知"
                : formatUsageTokens(usage.lastCacheReadTokens)}
            </span>
          )}
          <span>单轮 {formatUsageLatency(usage.lastTurnMs)}</span>
        </div>
      ) : null}
      {hasConversationProgress ? null : (
        <ActivityBar
          {...(activity === undefined ? {} : { activity })}
          status={status}
          stopping={stopping}
        />
      )}
      {filesOpen && activeRunId ? (
        <FileWorkspaceDialog runId={activeRunId} onClose={() => setFilesOpen(false)} />
      ) : null}
      {draftView ? (
        <Composer
          running={active.includes(status)}
          stopping={stopping}
          activityPhase={activity?.phase}
          conversationId={conversationId}
          draft={draftView.draft}
          attachments={draftView.attachments}
          draftController={draftController}
          onSend={handleSend}
          onQueue={onQueue}
          onSteer={onSteer}
          {...(onAutoSteerPrompt === undefined ? {} : { onAutoSteerPrompt })}
          onNewConversation={onNewConversation}
          onCompact={onCompact}
          onStop={onStop}
        />
      ) : null}
    </section>
  );
}
