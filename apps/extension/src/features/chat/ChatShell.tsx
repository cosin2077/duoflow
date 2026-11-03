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
import { ArrowRightLeft, FileJson } from "lucide-react";
import {
  type PointerEventHandler,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { SidePanelActionsContext } from "../../app/sidepanel-header-context";
import type { ResolvedArtifact } from "../artifacts/service";
import { type Toast, ToastViewport, upsertToast } from "../notifications/page-toasts";
import type { ClipEntry } from "../research/clips";
import type { ApprovalScope } from "../tools/approval-scope";
import { ActionMenu } from "./ActionMenu";
import { ActivityBar } from "./ActivityBar";
import { ApprovalPrompt } from "./ApprovalPrompt";
import { AttachmentDropOverlay, useAttachmentDrop } from "./AttachmentDropZone";
import { CompactionActivity, useCompactionFeedback } from "./CompactionFeedback";
import { Composer, type ComposerProps } from "./Composer";
import { type ConversationListItem, ConversationMenu } from "./ConversationMenu";
import {
  conversationJson,
  conversationMarkdown,
  downloadText,
  exportFileBase,
} from "./conversation-download";
import { displayConversationTitle } from "./display-title";
import type { ConversationDraftController } from "./draft-controller";
import { presentError } from "./error-presentation";
import { FileWorkspaceDialog } from "./FileWorkspaceDialog";
import { type MessageActionResult, MessageList } from "./MessageList";
import { MessageQueue } from "./MessageQueue";
import { StopConfirmBar, useStopConfirmation } from "./StopConfirmBar";
import { composerCommandHelp, parseComposerSlashCommand } from "./slash-commands";
import type { UserInputChange } from "./UserInputCard";
import { useConversationDraftState } from "./use-conversation-draft";
import { WebAssistIcon } from "./WebAssistIcon";

export interface ChatShellProps {
  variant?: "page" | "sidepanel";
  targetChip?: ReactNode;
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
  allowConversationApproval?: boolean;
  onResolveApproval?: ((decision: "approve" | "reject", scope?: ApprovalScope) => void) | undefined;
  onSelectConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onStartTrajectoryRecording?: ((runId: AgentRun["id"]) => Promise<boolean> | boolean) | undefined;
  onPreviewLatestRequest?: ((runId: AgentRun["id"]) => Promise<{ record: unknown }>) | undefined;
  onExportLatestRequest?:
    | ((runId: AgentRun["id"]) => Promise<{ messageCount: number }>)
    | undefined;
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
  starterTemplates?: readonly import("@web-assist/contracts").StarterTemplate[] | undefined;
  onSaveStarterTemplates?:
    | ((templates: import("@web-assist/contracts").StarterTemplate[]) => Promise<void>)
    | undefined;
  onOpenSettings?: (() => void) | undefined;
  /** 只有显式 false 才是未配置；undefined 表示仍在加载，不得显示引导或锁输入。 */
  providerNotConfigured?: boolean | undefined;
  /**
   * 仅路由空会话快捷项到设置：侧栏已有自己的引导与可用 composer，不隐藏输入。
   * 与 `providerNotConfigured` 是两件事：这一项只决定快捷项发到哪里，不参与"未配置模型"判定。
   */
  routeEmptyChipsToSettings?: boolean | undefined;
  onCompact?: ((mode?: "normal" | "super") => Promise<void> | void) | undefined;
  onOpenFiles?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  editorDisabled?: boolean;
  editorBusy?: boolean;
  editorNotice?: string;
  onRetryEditor?: () => void | Promise<void>;
  /** Re-open the handoff port after it dropped (WA-057). */
  onReconnectEditor?: () => void | Promise<void>;
  continueLabel?: string;
  onContinueElsewhere?: () => void;
  docked?: boolean;
  onToggleDocked?: () => void;
  maximized?: boolean;
  onToggleMaximized?: () => void;
  onHeaderPointerDown?: PointerEventHandler<HTMLElement> | undefined;
  /** Mobile bottom sheet: drag the handle to resize or dismiss. Absent on desktop. */
  onSheetDrag?: PointerEventHandler<HTMLElement> | undefined;
  onToastReady?: ((push: (toast: Omit<Toast, "id">) => void) => void) | undefined;
  /** Page-owned notifications share the composer's content width. */
  notificationSlot?: ReactNode;
  conversationId: ConversationId;
  draftController: ConversationDraftController;
  onSend(
    draft: import("@web-assist/contracts").ConversationDraft,
  ): Promise<boolean | undefined> | boolean | undefined;
  queuedInstructions?: QueuedInstruction[];
  onQueue?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onSteer?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onAutoSteerPrompt?: ComposerProps["onAutoSteerPrompt"] | undefined;
  onModel?: ComposerProps["onModel"] | undefined;
  permission?: ComposerProps["permission"] | undefined;
  onSteerQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdateQueued?:
    | ((id: QueuedInstructionId, content: string, researchMode?: boolean) => void)
    | undefined;
  onRemoveQueued?: ((id: QueuedInstructionId) => void) | undefined;
  onReorderQueue?: ((ids: QueuedInstructionId[]) => void) | undefined;
  onStop?: (() => void) | undefined;
  onSwitchToMiniHud?: (() => void) | undefined;
  stopping?: boolean;
  onRegenerate?: ((message: CanonicalMessage) => MessageActionResult) | undefined;
  onUserInputChange?: UserInputChange | undefined;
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
  usage?:
    | (AgentRun["usage"] & {
        lastCacheReadTokens?: number | null;
        taskUsage?: import("@web-assist/contracts").TaskUsage;
        hasTask?: boolean;
        context?: import("@web-assist/contracts").UsageContext;
      })
    | undefined;
  usageLimits?: { maxTurns: number; contextWindow: number } | undefined;
  selectionText?: string | undefined;
  onClearSelection?: (() => void) | undefined;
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

/**
 * Run-level failure strip: one Chinese summary, an actionable hint, and the raw provider text
 * only behind "详情". Configuration failures also offer the settings shortcut so a wrong API
 * base does not leave the user guessing. Reuses the message-level error card styling.
 */
function RunErrorBar({
  error,
  onOpenSettings,
}: {
  error: string;
  onOpenSettings?: (() => void) | undefined;
}) {
  const presented = presentError(error);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showDetail = presented.detail.length > 0 && presented.detail !== presented.summary;
  const showSettings = onOpenSettings !== undefined && presented.settingsRelated;
  return (
    <div className="wa-agent-error" role="alert">
      <div className="wa-error-card">
        <strong>{presented.summary}</strong>
        {presented.hint ? <span className="wa-error-hint">{presented.hint}</span> : null}
        {showSettings || showDetail ? (
          <div className="wa-error-actions">
            {showSettings ? (
              <button type="button" onClick={onOpenSettings}>
                打开模型设置
              </button>
            ) : null}
            {showDetail ? (
              <button
                type="button"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                {detailsOpen ? "收起详情" : "详情"}
              </button>
            ) : null}
          </div>
        ) : null}
        {detailsOpen ? <pre className="wa-error-detail">{presented.detail}</pre> : null}
      </div>
    </div>
  );
}

export function ChatShell({
  variant = "page",
  targetChip,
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
  allowConversationApproval,
  onSelectConversation,
  onStartTrajectoryRecording,
  onExportTrajectory,
  onExportLatestRequest,
  onPreviewLatestRequest,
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
  starterTemplates,
  onSaveStarterTemplates,
  providerNotConfigured,
  routeEmptyChipsToSettings,
  onCompact,
  onOpenFiles,
  onClose,
  editorDisabled = false,
  editorBusy = false,
  editorNotice,
  onRetryEditor,
  onReconnectEditor,
  continueLabel,
  onContinueElsewhere,
  docked,
  onToggleDocked,
  maximized,
  onToggleMaximized,
  onHeaderPointerDown,
  onSheetDrag,
  onToastReady,
  notificationSlot,
  conversationId,
  draftController,
  onSend,
  queuedInstructions = [],
  onQueue,
  onSteer,
  onAutoSteerPrompt,
  onModel,
  permission,
  onSteerQueued,
  onUpdateQueued,
  onRemoveQueued,
  onReorderQueue,
  onStop,
  onSwitchToMiniHud,
  stopping = false,
  onRegenerate,
  onUserInputChange,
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
  selectionText,
  onClearSelection,
}: ChatShellProps) {
  const [chatToasts, setChatToasts] = useState<Toast[]>([]);
  const pushChatToast = useCallback((toast: Omit<Toast, "id">) => {
    setChatToasts((current) => upsertToast(current, toast));
  }, []);
  useEffect(() => {
    onToastReady?.(pushChatToast);
  }, [onToastReady, pushChatToast]);
  const [stopRequest, setStopRequest] = useState(0);
  const handleCommandHelp = useCallback(() => {
    pushChatToast({
      kind: "info",
      persistent: true,
      key: "slash-help",
      title: composerCommandHelp(active.includes(status)),
    });
  }, [pushChatToast, status]);
  const { feedback: compactionFeedback, compact: handleCompact } = useCompactionFeedback({
    conversationId,
    count: messages.length,
    onCompact,
    onToast: pushChatToast,
  });
  const compacting = compactionFeedback?.status === "pending";
  const [followRequest, setFollowRequest] = useState(0);
  const [searchTarget, setSearchTarget] = useState<
    { messageId: CanonicalMessage["id"]; request: number } | undefined
  >();
  const [libraryCloseRequest, setLibraryCloseRequest] = useState(0);
  const [filesOpen, setFilesOpen] = useState(false);
  const [shortcutError, setShortcutError] = useState<string>();
  const [handoffNoticeDismissed, setHandoffNoticeDismissed] = useState(false);
  useEffect(() => {
    if (conversationId || editorDisabled !== undefined) {
      setHandoffNoticeDismissed(false);
    }
  }, [conversationId, editorDisabled]);
  const {
    view: draftView,
    error: draftLoadError,
    retry: retryDraft,
  } = useConversationDraftState(draftController, conversationId);
  const fallbackStopInput = useRef<HTMLTextAreaElement>(null);
  const fallbackStop = useStopConfirmation({
    running:
      (editorDisabled || providerNotConfigured || !draftView) &&
      (active.includes(status) || activity?.phase === "approval" || activity?.phase === "steering"),
    inputRef: fallbackStopInput,
    onConfirm: async () => {
      const text = draftView?.draft.text;
      if (text && parseComposerSlashCommand(text)?.command.action === "stop")
        await draftController.clearCommand(conversationId, text);
      onStop?.();
    },
  });
  const handleStopClick = () => {
    if (editorDisabled || providerNotConfigured || !draftView) fallbackStop.request();
    else setStopRequest((request) => request + 1);
  };
  const attachmentDrop = useAttachmentDrop({
    onFiles: async (files) => {
      if (editorDisabled) throw new Error("请先在这里继续编辑，再添加附件");
      if (active.includes(status) || stopping || activity?.phase === "steering")
        throw new Error("带附件的消息请等待当前运行结束");
      const view = await draftController.addFiles(conversationId, files);
      if (view.attachmentWarnings?.length) throw new Error(view.attachmentWarnings.join("；"));
    },
  });
  const effectiveActivity = compacting
    ? {
        phase: "compacting" as const,
        detail: "正在压缩上下文…",
        startedAt: compactionFeedback.startedAt,
      }
    : activity;
  const hasConversationProgress =
    compacting ||
    active.includes(status) ||
    stopping ||
    (activity !== undefined && !["idle", "completed", "failed"].includes(activity.phase));
  const handleSend = async (draft: import("@web-assist/contracts").ConversationDraft) => {
    if (editorDisabled) return false;
    const accepted = await onSend(draft);
    if (accepted !== false) setFollowRequest((current) => current + 1);
    return accepted;
  };
  const lastMessage = messages.at(-1);
  const lastMessageIsError = lastMessage?.kind === "notice" && lastMessage.noticeLevel === "error";
  const handleRegenerate =
    onRegenerate && !editorDisabled
      ? async (message: CanonicalMessage) => {
          const accepted = await onRegenerate(message);
          if (accepted !== false) setFollowRequest((current) => current + 1);
          return accepted;
        }
      : undefined;
  const handleEdit =
    onEdit && !editorDisabled
      ? async (message: CanonicalMessage, content: string) => {
          const accepted = await onEdit(message, content);
          if (accepted !== false) setFollowRequest((current) => current + 1);
          return accepted;
        }
      : undefined;
  const sidepanel = variant === "sidepanel";
  const actionsHost = useContext(SidePanelActionsContext);
  const displayTitle = displayConversationTitle(title);
  const newConversationButton = (
    <button
      type="button"
      className="wa-header-button"
      aria-label="新建会话"
      title="新建会话"
      onClick={onNewConversation}
    >
      <WebAssistIcon name="plus" aria-hidden="true" />
    </button>
  );
  const headerActions = (
    <div className="wa-header-actions">
      {!sidepanel && onContinueElsewhere && continueLabel ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label={continueLabel}
          title={continueLabel}
          disabled={editorBusy}
          onClick={onContinueElsewhere}
        >
          <ArrowRightLeft size={16} aria-hidden="true" />
        </button>
      ) : null}
      {sidepanel ? newConversationButton : null}
      <ConversationMenu
        triggerLabel={sidepanel ? "历史" : "工作台"}
        closeRequest={libraryCloseRequest}
        conversations={conversations}
        activeRunId={activeRunId}
        onStartTrajectoryRecording={onStartTrajectoryRecording}
        onPreviewLatestRequest={onPreviewLatestRequest}
        onExportLatestRequest={onExportLatestRequest}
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
      {!sidepanel ? newConversationButton : null}
      <ActionMenu label="更多对话操作" inline={!sidepanel}>
        {sidepanel && onContinueElsewhere && continueLabel ? (
          <button
            type="button"
            aria-label={continueLabel}
            title={continueLabel}
            disabled={editorBusy}
            onClick={onContinueElsewhere}
          >
            <ArrowRightLeft size={16} aria-hidden="true" />
          </button>
        ) : null}
        {!sidepanel && onToggleDocked ? (
          <button
            type="button"
            className="wa-header-button"
            aria-label={docked ? "取消停靠" : "停靠面板"}
            title={docked ? "取消停靠" : "停靠面板"}
            aria-pressed={docked === true}
            onClick={onToggleDocked}
          >
            <WebAssistIcon name="pin" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="wa-header-button"
          aria-label="导出会话为 Markdown"
          title="导出为 Markdown"
          disabled={messages.length === 0}
          onClick={() =>
            downloadText(
              `${exportFileBase(title ?? "Web Assist")}.md`,
              conversationMarkdown(title ?? "Web Assist 会话", messages),
              "text/markdown",
            )
          }
        >
          <WebAssistIcon name="download" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-header-button"
          aria-label="导出会话为 JSON"
          title="导出为 JSON"
          disabled={messages.length === 0}
          onClick={() =>
            downloadText(
              `${exportFileBase(title ?? "Web Assist")}.json`,
              conversationJson(title ?? "Web Assist 会话", messages),
              "application/json",
            )
          }
        >
          <FileJson size={16} aria-hidden="true" />
        </button>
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
          disabled={active.includes(status) || compacting}
          onClick={() => void handleCompact()}
        >
          <WebAssistIcon name="archive" aria-hidden="true" />
        </button>
        {onSwitchToMiniHud ? (
          <button
            type="button"
            className="wa-header-button"
            aria-label="切换到迷你助手"
            title="切换到迷你助手"
            onClick={() => {
              setLibraryCloseRequest((current) => current + 1);
              onSwitchToMiniHud();
            }}
          >
            <WebAssistIcon name="sparkles" aria-hidden="true" />
          </button>
        ) : null}
        {!sidepanel ? (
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
        ) : null}
      </ActionMenu>
      {!sidepanel && onSwitchToMiniHud ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label="最小化为迷你条"
          title="最小化为迷你条"
          onClick={onSwitchToMiniHud}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M5 12h14" />
          </svg>
        </button>
      ) : null}
      {!sidepanel && onToggleMaximized ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label={maximized ? "恢复原始尺寸" : "最大化对话面板"}
          title={maximized ? "恢复原始尺寸" : "最大化对话面板"}
          aria-pressed={maximized === true}
          onClick={onToggleMaximized}
        >
          <WebAssistIcon name={maximized ? "restore" : "maximize"} aria-hidden="true" />
        </button>
      ) : null}
      {!sidepanel && onClose ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label="关闭 Web Assist"
          title="关闭 Web Assist（Esc）"
          onClick={onClose}
        >
          <WebAssistIcon name="x" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
  return (
    <section
      className={`wa-chat-shell${sidepanel ? " is-sidepanel" : ""}${attachmentDrop.dragging ? " is-attachment-dragging" : ""}${providerNotConfigured ? " has-provider-onboarding" : ""}`}
      aria-label="Web Assist 对话"
      {...attachmentDrop.handlers}
      onKeyDown={(event) => {
        // Esc (userscript parity): leave a focused field first, then minimise the panel.
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          event.nativeEvent.keyCode === 229
        )
          return;
        const target = event.target as HTMLElement;
        const innerDialog = target.closest("[role='dialog'],[role='menu'],[role='listbox']");
        // An inner surface (menu, popover, form) owns Escape while it is open, maximized or not.
        if (innerDialog && !innerDialog.classList.contains("wa-page-panel")) return;
        // Esc keeps its field-clearing behaviour inside the maximized page panel. Only the
        // "minimize the panel" step is suppressed there, per SPEC §2.
        if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
          if (target.value) {
            target.blur();
            event.preventDefault();
            return;
          }
        }
        if (maximized) return;
        if (onClose) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      {attachmentDrop.dragging ? <AttachmentDropOverlay /> : null}
      {!sidepanel && onSheetDrag ? (
        <button
          type="button"
          className="wa-sheet-handle"
          aria-label="拖动调整面板高度"
          title="上滑展开，下滑关闭"
          onPointerDown={onSheetDrag}
        />
      ) : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: title-bar gesture supplements the accessible maximize button and shortcut. */}
      <header
        className="wa-chat-header"
        hidden={sidepanel && providerNotConfigured ? true : undefined}
        onPointerDown={sidepanel ? undefined : onHeaderPointerDown}
        onDoubleClick={
          sidepanel
            ? undefined
            : (event) => {
                if ((event.target as Element).closest("button, input, textarea, a")) return;
                onToggleMaximized?.();
              }
        }
      >
        <div className="wa-chat-identity">
          {!sidepanel ? (
            <span className="wa-chat-mark" aria-hidden="true">
              <img src={webAssistLogoUrl()} alt="" draggable={false} width={24} height={24} />
            </span>
          ) : null}
          <h1 title={displayTitle}>
            {sidepanel ? (
              <button
                type="button"
                aria-label="会话标题：打开历史与重命名"
                onClick={() =>
                  actionsHost
                    ?.querySelector<HTMLButtonElement>(".wa-conversation-menu > button")
                    ?.click()
                }
              >
                {displayTitle}
              </button>
            ) : (
              displayTitle
            )}
          </h1>
        </div>
        {sidepanel && actionsHost ? createPortal(headerActions, actionsHost) : headerActions}
        {sidepanel ? targetChip : null}
      </header>
      {selectionText ? (
        <div className="wa-selection-context-bar" role="status">
          <span className="wa-selection-context-text">已选中：{selectionText}</span>
          {onClearSelection ? (
            <button
              type="button"
              className="wa-selection-context-clear"
              title="清除选中上下文"
              aria-label="清除选中上下文"
              onClick={onClearSelection}
            >
              <WebAssistIcon name="x" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
      {editorDisabled && !handoffNoticeDismissed ? (
        <div className="wa-editor-handoff-notice" role="status">
          <span>
            {editorNotice ?? (editorBusy ? "正在保存草稿，请稍候…" : "草稿正在另一界面编辑。")}
          </span>
          {onRetryEditor ? (
            <button type="button" onClick={() => void onRetryEditor()}>
              重试确认
            </button>
          ) : null}
          {onReconnectEditor ? (
            <button type="button" onClick={() => void onReconnectEditor()}>
              重新连接
            </button>
          ) : null}
          {/* WA-057: the exit is not gated on `editorBusy`, so losing the handoff port can never
              leave the surface with neither a composer nor a way out. */}
          {onContinueElsewhere ? (
            <button type="button" onClick={onContinueElsewhere}>
              {continueLabel}
            </button>
          ) : null}
          {onStop && active.includes(status) ? (
            <button type="button" onClick={handleStopClick} disabled={stopping}>
              停止任务
            </button>
          ) : null}
          <button
            type="button"
            className="wa-header-button wa-notice-dismiss"
            aria-label="收起提示"
            title="收起提示"
            onClick={() => setHandoffNoticeDismissed(true)}
          >
            <WebAssistIcon name="x" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <MessageList
        onUserInputChange={onUserInputChange}
        conversationKey={conversationId}
        messages={messages}
        compactionFeedback={compactionFeedback}
        onRetryCompact={(mode) => void handleCompact(mode)}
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
        activity={effectiveActivity}
        onOpenSettings={onOpenSettings}
        starterTemplates={starterTemplates}
        onSaveStarterTemplates={onSaveStarterTemplates}
        providerNotConfigured={providerNotConfigured}
        onEmptyPrompt={(prompt) => {
          if (editorDisabled) return;
          // 未配置模型时快捷项改成打开设置；provider 状态只在这一处参与路由，不再伪装成引导卡。
          if (providerNotConfigured || routeEmptyChipsToSettings) {
            onOpenSettings?.();
            return;
          }
          setShortcutError(undefined);
          // Userscript parity: a starter chip fills the input and sends right away.
          void draftController
            .setText(conversationId, prompt)
            .then(({ draft }) => handleSend(draft))
            .catch(() => setShortcutError("无法发送快捷指令"));
        }}
      />
      {/* R3-A/Q3: no separate "已停止" divider. Stop semantics live in the assistant trace chip
          (and RunList); when a stop happens before any output the composer simply re-enables. */}
      {pendingApproval && onResolveApproval ? (
        <ApprovalPrompt
          call={pendingApproval}
          allowConversation={allowConversationApproval}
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
      {error && !lastMessageIsError ? (
        <RunErrorBar error={error} onOpenSettings={onOpenSettings} />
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

      {usage && usageLimits ? (
        <div className="wa-usage-summary" role="status" aria-label="Agent 用量">
          <span title="当前任务的模型请求轮次；继续执行和压缩不重置">
            本次轮次{" "}
            {usage.taskUsage
              ? `${usage.taskUsage.turnsComplete ? "" : "≥"}${usage.taskUsage.turns}`
              : usage.hasTask
                ? "—"
                : "0"}
          </span>
          <span title="当前模型上下文；~表示本地估算">
            上下文{" "}
            {usage.context?.tokens == null
              ? "—"
              : `${usage.context.estimated ? "~" : ""}${formatUsageTokens(usage.context.tokens)}`}
            /{formatUsageTokens(usage.context?.contextWindow ?? usageLimits.contextWindow)}
          </span>
          <span title="当前任务主模型请求的已报告用量；≥表示不完整，—表示尚无数据">
            本次用量{" "}
            {usage.taskUsage
              ? usage.taskUsage.hasUsage ||
                (usage.taskUsage.tokensComplete && !usage.taskUsage.pending)
                ? `${usage.taskUsage.tokensComplete && !usage.taskUsage.pending ? "" : "≥"}${formatUsageTokens(usage.taskUsage.totalTokens)} tok`
                : "—"
              : usage.hasTask
                ? "—"
                : "0 tok"}
          </span>
          {usage.taskUsage?.lastLatencyMs == null ? null : (
            <span>上轮 {formatUsageLatency(usage.taskUsage.lastLatencyMs)}</span>
          )}
          <details className="wa-stats-details">
            <summary>详情</summary>
            <div>
              会话历史累计（已记录）：{usage.turns} 轮 · {formatUsageTokens(usage.totalTokens)} tok
            </div>
            <div>
              本次用量统计主模型请求，不含摘要、命名和子 Agent。~ 为上下文估算；≥ 为已知用量下限；—
              为暂无数据。
            </div>
            {usage.hasTask && (!usage.taskUsage || !usage.taskUsage.turnsComplete) ? (
              <div>旧记录缺少本任务的完整统计，仅显示更新后记录的数据。</div>
            ) : null}
          </details>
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
      <div className="wa-chat-composer-slot">
        {notificationSlot ? <div className="wa-page-toast-anchor">{notificationSlot}</div> : null}
        {fallbackStop.open ? (
          <StopConfirmBar
            inputRef={fallbackStopInput}
            onCancel={fallbackStop.cancel}
            onConfirm={() =>
              void fallbackStop.confirm().catch((cause: unknown) =>
                pushChatToast({
                  kind: "error",
                  title: cause instanceof Error ? cause.message : "无法停止任务",
                }),
              )
            }
          />
        ) : null}
        {compacting ? <CompactionActivity startedAt={compactionFeedback.startedAt} /> : null}
        {variant === "sidepanel" ? (
          <ToastViewport
            toasts={chatToasts}
            onDismiss={(id) => setChatToasts((items) => items.filter((item) => item.id !== id))}
            onClear={() => setChatToasts([])}
            placement="sidepanel"
          />
        ) : null}
        <div hidden={editorDisabled || providerNotConfigured}>
          <MessageQueue
            stopped={status === "failed" || status === "aborted"}
            onRunNext={
              activeRunId && onRunQueuedConversation
                ? () => onRunQueuedConversation(activeRunId)
                : undefined
            }
            items={queuedInstructions}
            onSteer={onSteerQueued}
            onUpdate={onUpdateQueued}
            onRemove={onRemoveQueued}
            onReorder={onReorderQueue}
          />
          <div
            className="wa-chat-composer-content"
            hidden={editorDisabled || providerNotConfigured}
          >
            {draftView && !providerNotConfigured ? (
              <Composer
                disabled={Boolean(editorDisabled)}
                onLoadArtifact={onLoadArtifact}
                permission={permission}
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
                {...(onModel === undefined ? {} : { onModel })}
                onNewConversation={onNewConversation}
                onCompact={handleCompact}
                onStop={onStop}
                stopRequest={stopRequest}
                compacting={compacting}
                historyMessageCount={messages.length}
                onCommandHelp={handleCommandHelp}
                onExport={(format) => {
                  const base = exportFileBase(title ?? "Web Assist");
                  const markdown = conversationMarkdown(title ?? "Web Assist", messages);
                  if (format === "json")
                    downloadText(
                      `${base}.json`,
                      conversationJson(title ?? "Web Assist", messages),
                      "application/json;charset=utf-8",
                    );
                  else if (format === "markdown")
                    downloadText(`${base}.md`, markdown, "text/markdown;charset=utf-8");
                  else {
                    const escaped = markdown
                      .replace(/&/gu, "&amp;")
                      .replace(/</gu, "&lt;")
                      .replace(/>/gu, "&gt;");
                    downloadText(
                      `${base}.html`,
                      `<!doctype html><meta charset="utf-8"><title>${base}</title><pre>${escaped}</pre>`,
                      "text/html;charset=utf-8",
                    );
                  }
                  pushChatToast({ kind: "success", title: `已导出会话（${format}）` });
                }}
              />
            ) : !providerNotConfigured ? (
              <div className="wa-composer wa-composer-loading">
                <textarea
                  aria-label={draftLoadError ? "给 Agent 的指令" : "正在读取草稿"}
                  disabled
                  placeholder={draftLoadError ? "草稿读取失败" : "正在读取草稿…"}
                />
                <div role={draftLoadError ? "alert" : "status"}>
                  {draftLoadError ? "草稿读取失败，请重试" : "正在读取草稿…"}
                  {draftLoadError ? (
                    <button type="button" onClick={retryDraft}>
                      重新读取草稿
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
