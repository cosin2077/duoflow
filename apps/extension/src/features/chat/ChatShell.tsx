import { PRODUCT_NAME } from "@web-assist/brand";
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
import { DEFAULT_STARTER_TEMPLATES } from "@web-assist/contracts";
import {
  ArrowRightLeft,
  Bookmark,
  Camera,
  Code2,
  ExternalLink,
  FileJson,
  History,
  Link2,
  ListChecks,
  LoaderCircle,
  PenLine,
  Plus,
  Settings,
  Zap,
} from "lucide-react";
import {
  type PointerEventHandler,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ResolvedArtifact } from "../artifacts/service";
import type { SpeechPlaybackController } from "../audio/use-speech-playback";
import {
  dismissToast,
  SidePanelToastContext,
  type Toast,
  ToastViewport,
  upsertToast,
} from "../notifications/page-toasts";
import type { ClipEntry } from "../research/clips";
import { SidePanelButton } from "../sidepanel/SidePanelUI";
import type { ApprovalScope } from "../tools/approval-scope";
import { ActionMenu } from "./ActionMenu";
import { ActivityBar } from "./ActivityBar";
import { ApprovalPrompt } from "./ApprovalPrompt";
import { AttachmentDropOverlay, useAttachmentDrop } from "./AttachmentDropZone";
import { CompactionActivity, useCompactionFeedback } from "./CompactionFeedback";
import { Composer, type ComposerContextReference, type ComposerProps } from "./Composer";
import { type ConversationListItem, ConversationMenu } from "./ConversationMenu";
import { conversationMarkdown, downloadText, exportFileBase } from "./conversation-download";
import { displayConversationTitle } from "./display-title";
import type { ConversationDraftController } from "./draft-controller";
import { presentError } from "./error-presentation";
import { FileWorkspaceDialog } from "./FileWorkspaceDialog";
import { InlineNotice, useInlineNotice } from "./InlineNotice";
import { type MessageActionResult, MessageList } from "./MessageList";
import { MessageQueue } from "./MessageQueue";
import { StopConfirmBar, useStopConfirmation } from "./StopConfirmBar";
import { composerCommandHelp, parseComposerSlashCommand } from "./slash-commands";
import { starterTemplateVisual } from "./starter-template-visual";
import type { UserInputChange } from "./UserInputCard";
import { useConversationDraftState } from "./use-conversation-draft";
import { WebAssistIcon } from "./WebAssistIcon";

export interface ChatShellProps {
  runStartedAt?: number | undefined;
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
  onOpenConversationHistory?: (() => void) | undefined;
  onSearchConversationHistory?:
    | ((query: string) => Promise<
        Array<{
          runId: AgentRun["id"];
          messageId?: CanonicalMessage["id"] | undefined;
          snippet: string;
        }>
      >)
    | undefined;
  conversationHistoryStatus?: "loading" | "ready" | "error" | undefined;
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
  onConnectModel?: (() => void) | undefined;
  onManageStarterTemplates?: (() => void) | undefined;
  onDismissPage?: ((trigger: HTMLButtonElement) => void) | undefined;
  onOpenTasks?: (() => void) | undefined;
  onOpenClips?: (() => void) | undefined;
  onOpenPageSource?: (() => void) | undefined;
  onOpenInNewTab?: (() => void) | undefined;
  onCaptureRegion?: (() => void) | undefined;
  extensionPaused?: boolean | undefined;
  onResumeExtension?: (() => void) | undefined;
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
  /** Keep the source draft visible, but locked, until the other surface accepts input ownership. */
  editorTransferring?: boolean;
  editorNotice?: string;
  onRetryEditor?: () => void | Promise<void>;
  /** Re-open the handoff port after it dropped (WA-057). */
  onReconnectEditor?: () => void | Promise<void>;
  /** R7/P3: the read-only follow card's primary action names the surface it types on. */
  continueLabel?: string;
  onContinueElsewhere?: () => void;
  /** R7/P3: owner-side action that hands typing over to the other surface. */
  transferLabel?: string;
  onTransferElsewhere?: (() => void) | undefined;
  /** R7/P3: the other surface currently shows this conversation (sync-viewer chip). */
  editorPeerOnline?: boolean;
  onFocusPeer?: (() => void) | undefined;
  docked?: boolean;
  onToggleDocked?: () => void;
  maximized?: boolean;
  onToggleMaximized?: () => void;
  onHeaderPointerDown?: PointerEventHandler<HTMLElement> | undefined;
  /** Mobile bottom sheet: drag the handle to resize or dismiss. Absent on desktop. */
  onSheetDrag?: PointerEventHandler<HTMLElement> | undefined;
  onToastReady?: ((push: (toast: Omit<Toast, "id">) => void) => void) | undefined;
  onNotification?: ((toast: Omit<Toast, "id">) => void) | undefined;
  /** Page-owned notifications are shown below the header. */
  notificationSlot?: ReactNode;
  conversationId: ConversationId;
  draftController: ConversationDraftController;
  onSend(
    draft: import("@web-assist/contracts").ConversationDraft,
    relatedPages?: Array<{ title: string; url: string; text: string }>,
  ): Promise<boolean | undefined> | boolean | undefined;
  onListContextTabs?: ComposerProps["onListContextTabs"];
  onReadContextTab?: ComposerProps["onReadContextTab"];
  composerFocusRequest?: number | undefined;
  contextReferences?: readonly ComposerContextReference[] | undefined;
  onRemoveContextReference?: ((id: string) => void) | undefined;
  queuedInstructions?: QueuedInstruction[];
  pendingSteers?: readonly { id: string; text: string }[];
  onQueue?: ComposerProps["onQueue"];
  runningSendMode?: "queue" | "steer";
  onSteer?: ComposerProps["onSteer"];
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
  speechPlayback?: Pick<SpeechPlaybackController, "state" | "toggle" | "stop"> | undefined;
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
const TERMINAL_RUN_STATUSES: RunStatus[] = ["completed", "failed", "aborted", "uncertain"];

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

function openSidePanelHistory(source: Element): void {
  const root = source.getRootNode() as Document | ShadowRoot;
  root.querySelector<HTMLButtonElement>(".wa-chat-header .wa-conversation-menu > button")?.click();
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
  onDismiss,
}: {
  error: string;
  onOpenSettings?: (() => void) | undefined;
  onDismiss: () => void;
}) {
  const presented = presentError(error);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showDetail = presented.detail.length > 0 && presented.detail !== presented.summary;
  const showSettings = onOpenSettings !== undefined && presented.settingsRelated;
  return (
    <div className="wa-agent-error has-card" role="alert">
      <div className="wa-error-card">
        <strong>{presented.summary}</strong>
        <button
          type="button"
          className="wa-error-dismiss"
          aria-label="关闭错误提示"
          onClick={onDismiss}
        >
          <WebAssistIcon name="x" aria-hidden="true" />
        </button>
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

/**
 * R7/P3: replaces the composer on the surface that does not own the draft. It is deliberately
 * not dismissible — it is the only way back — and it carries no stop button, since stopping
 * lives once in the progress row / composer.
 */
function FollowCard({
  variant,
  busy,
  notice,
  connectionLost,
  continueLabel,
  onContinue,
  onRetry,
  onReconnect,
}: {
  variant: "page" | "sidepanel";
  busy: boolean;
  notice?: string | undefined;
  connectionLost: boolean;
  continueLabel?: string | undefined;
  onContinue?: (() => void) | undefined;
  onRetry?: (() => void | Promise<void>) | undefined;
  onReconnect?: (() => void | Promise<void>) | undefined;
}) {
  const otherSurface = variant === "page" ? "侧栏" : "网页面板";
  const lost = connectionLost;
  const title = lost
    ? `与${otherSurface}的连接已断开`
    : busy
      ? (notice ?? "正在接管输入…")
      : `正在${otherSurface}中输入`;
  const description = lost
    ? "草稿已保留在本地；重新连接后可以继续。"
    : busy && notice
      ? "正在读取会话记录，请稍候。"
      : (notice ??
        (busy ? "正在等待草稿保存和另一界面确认。" : "草稿会自动同步；回复与进度在这里实时显示。"));
  const actionLabel = lost ? "重新连接" : continueLabel;
  const action = lost ? onReconnect : onContinue;
  return (
    <section
      className={`wa-handoff-card${lost ? " is-lost" : ""}`}
      // Restored from the old handoff notice: the lock/unlock and connection state must be
      // announced, and the card is not a focus-trapping dialog.
      role="status"
      aria-live="polite"
      aria-label={title}
      data-busy={busy || undefined}
    >
      <span className="wa-handoff-icon" aria-hidden="true">
        {lost ? (
          <Link2 size={16} />
        ) : busy ? (
          <LoaderCircle size={16} className="wa-handoff-spinner" />
        ) : (
          <PenLine size={16} />
        )}
      </span>
      <div className="wa-handoff-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <div className="wa-handoff-actions">
        {onRetry ? (
          <button type="button" className="is-secondary" onClick={() => void onRetry()}>
            重试确认
          </button>
        ) : null}
        {action && actionLabel ? (
          <button
            type="button"
            className={lost ? "is-secondary" : "is-primary"}
            disabled={busy && !lost}
            onClick={() => void action()}
          >
            {lost ? null : <PenLine size={12} aria-hidden="true" />}
            {actionLabel}
          </button>
        ) : null}
      </div>
    </section>
  );
}

interface DraftComposerSlotProps extends Omit<ComposerProps, "draft" | "attachments"> {
  providerNotConfigured?: boolean | undefined;
  onDraftReadyChange: (ready: boolean) => void;
}

/**
 * Owns `useConversationDraftState` at the composer boundary so typing in the textarea does not
 * re-render `ChatShell`, `MessageList`, or `ConversationMenu` on every keystroke.
 */
function DraftComposerSlot({
  providerNotConfigured,
  onDraftReadyChange,
  draftController,
  conversationId,
  ...composerProps
}: DraftComposerSlotProps) {
  const {
    view: draftView,
    error: draftLoadError,
    retry: retryDraft,
  } = useConversationDraftState(draftController, conversationId);
  const ready = Boolean(draftView);
  useEffect(() => {
    onDraftReadyChange(ready);
  }, [ready, onDraftReadyChange]);
  if (draftView && !providerNotConfigured) {
    return (
      <Composer
        {...composerProps}
        conversationId={conversationId}
        draftController={draftController}
        draft={draftView.draft}
        attachments={draftView.attachments}
      />
    );
  }
  if (providerNotConfigured) return null;
  return (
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
  );
}

export function ChatShell({
  runStartedAt,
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
  onOpenConversationHistory,
  onSearchConversationHistory,
  conversationHistoryStatus,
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
  onConnectModel,
  onManageStarterTemplates,
  onDismissPage,
  onOpenTasks,
  onOpenClips,
  onOpenPageSource,
  onOpenInNewTab,
  onCaptureRegion,
  extensionPaused = false,
  onResumeExtension,
  starterTemplates,
  onSaveStarterTemplates,
  providerNotConfigured,
  routeEmptyChipsToSettings,
  onCompact,
  onOpenFiles,
  onClose,
  editorDisabled = false,
  editorBusy = false,
  editorTransferring = false,
  editorNotice,
  onRetryEditor,
  onReconnectEditor,
  continueLabel,
  onContinueElsewhere,
  transferLabel,
  onTransferElsewhere,
  editorPeerOnline = false,
  onFocusPeer,
  docked,
  onToggleDocked,
  maximized,
  onToggleMaximized,
  onHeaderPointerDown,
  onSheetDrag,
  onToastReady,
  notificationSlot,
  onNotification,
  conversationId,
  draftController,
  onSend,
  onListContextTabs,
  onReadContextTab,
  composerFocusRequest,
  contextReferences,
  onRemoveContextReference,
  queuedInstructions = [],
  pendingSteers = [],
  onQueue,
  runningSendMode = "queue",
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
  speechPlayback,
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
  const sidepanel = variant === "sidepanel";
  const [chatToasts, setChatToasts] = useState<Toast[]>([]);
  const sidePanelToast = useContext(SidePanelToastContext);
  const pushChatToast = useCallback(
    (toast: Omit<Toast, "id">) => {
      const push = onNotification ?? sidePanelToast;
      if (push) push(toast);
      else setChatToasts((current) => upsertToast(current, toast));
    },
    [onNotification, sidePanelToast],
  );
  const dismissChatToast = useCallback((key: string) => {
    setChatToasts((current) => dismissToast(current, key));
  }, []);
  const exportConversationPayload = async () => {
    if (!activeRunId || !onExportLatestRequest) {
      pushChatToast({ kind: "error", title: "当前会话没有可导出的 LLM 请求" });
      return;
    }
    try {
      await onExportLatestRequest(activeRunId);
      pushChatToast({ kind: "success", title: "已导出当前会话的 LLM 请求" });
    } catch (error) {
      pushChatToast({
        kind: "error",
        title: error instanceof Error ? error.message : "无法导出当前会话的 LLM 请求",
      });
    }
  };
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
    onDismissToast: dismissChatToast,
  });
  const compacting = compactionFeedback?.status === "pending";
  const [followRequest, setFollowRequest] = useState(0);
  const pendingApprovalId = pendingApproval?.id;
  useEffect(() => {
    if (pendingApprovalId) setFollowRequest((count) => count + 1);
  }, [pendingApprovalId]);
  const [searchTarget, setSearchTarget] = useState<
    { messageId: CanonicalMessage["id"]; request: number } | undefined
  >();
  const [libraryCloseRequest, setLibraryCloseRequest] = useState(0);
  const [libraryOpenRequest, setLibraryOpenRequest] = useState(0);
  const [filesOpen, setFilesOpen] = useState(false);
  const chatHeaderRef = useRef<HTMLElement>(null);
  const [expandedHeader, setExpandedHeader] = useState(false);
  const [wideHeader, setWideHeader] = useState(!sidepanel);
  useEffect(() => {
    if (sidepanel) return;
    const header = chatHeaderRef.current;
    if (!header) return;
    if (typeof ResizeObserver === "undefined") return;
    const update = () => {
      // Read layout width: the entrance animation scales getBoundingClientRect(), but its end
      // does not trigger ResizeObserver. Sampling that transform could leave actions collapsed.
      const width = header.offsetWidth;
      setWideHeader(width === 0 || width >= 520);
      setExpandedHeader(width >= 720);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, [sidepanel]);
  const {
    notice: actionNotice,
    show: showActionNotice,
    dismiss: dismissActionNotice,
  } = useInlineNotice(conversationId);
  const [draftReady, setDraftReady] = useState(false);
  const fallbackStopInput = useRef<HTMLTextAreaElement>(null);
  const fallbackStop = useStopConfirmation({
    running:
      (editorDisabled || providerNotConfigured || !draftReady) &&
      (active.includes(status) || activity?.phase === "approval" || activity?.phase === "steering"),
    inputRef: fallbackStopInput,
    onConfirm: async () => {
      const text = draftController.getCurrentText(conversationId);
      if (text && parseComposerSlashCommand(text)?.command.action === "stop")
        await draftController.clearCommand(conversationId, text);
      onStop?.();
    },
  });
  const handleStopClick = () => {
    if (editorDisabled || providerNotConfigured || !draftReady) fallbackStop.request();
    else setStopRequest((request) => request + 1);
  };
  const attachmentDrop = useAttachmentDrop({
    onFeedback: showActionNotice,
    onFiles: async (files) => {
      if (editorDisabled) throw new Error("请先在这里继续编辑，再添加附件");
      const view = await draftController.addFiles(conversationId, files);
      if (view.attachmentWarnings?.length) throw new Error(view.attachmentWarnings.join("；"));
    },
  });
  const isLiveRunning = active.includes(status) && !recoveryPending;
  const awaitingApproval =
    pendingApproval !== undefined ||
    (status === "paused" && !recoveryPending && activity?.phase === "approval");
  const effectiveActivity = compacting
    ? {
        phase: "compacting" as const,
        detail: "正在压缩上下文…",
        startedAt: compactionFeedback.startedAt,
      }
    : awaitingApproval && activity?.phase !== "approval"
      ? {
          phase: "approval" as const,
          detail: "等待授权",
          startedAt: activity?.startedAt ?? Date.now(),
        }
      : activity;
  const hasConversationProgress =
    compacting ||
    active.includes(status) ||
    stopping ||
    (activity !== undefined && !["idle", "completed", "failed"].includes(activity.phase));
  const welcomeTemplates = starterTemplates ?? DEFAULT_STARTER_TEMPLATES;
  const welcomeTemplateOccurrences = new Map<string, number>();
  const showCompactStarters =
    messages.length === 0 &&
    !hasConversationProgress &&
    !providerNotConfigured &&
    welcomeTemplates.length > 0;
  const sendStarterPrompt = (prompt: string) => {
    if (editorDisabled) return;
    if (providerNotConfigured || routeEmptyChipsToSettings) {
      (providerNotConfigured ? (onConnectModel ?? onOpenSettings) : onOpenSettings)?.();
      return;
    }
    showActionNotice(undefined);
    void draftController
      .setText(conversationId, prompt)
      .then(({ draft }) => handleSend(draft))
      .catch(() => showActionNotice("无法发送快捷指令"));
  };
  /**
   * The composer clears the draft as soon as a send is accepted, while the run itself may still
   * be `created`/`paused` for a tick. Without this the send button vanishes with nothing in its
   * place; the running controls take over immediately instead.
   */
  const [startingRun, setStartingRun] = useState(false);
  useEffect(() => {
    if (!startingRun) return;
    // A run that finishes before it is ever observed as active would otherwise leave "正在启动任务…"
    // in the placeholder until the 20s guard fires.
    if (active.includes(status) || stopping || TERMINAL_RUN_STATUSES.includes(status)) {
      setStartingRun(false);
      return;
    }
    const timer = window.setTimeout(() => setStartingRun(false), 20_000);
    return () => window.clearTimeout(timer);
  }, [startingRun, status, stopping]);
  const starting = startingRun && !active.includes(status) && !stopping;
  const handleSend = async (
    draft: import("@web-assist/contracts").ConversationDraft,
    relatedPages?: Array<{ title: string; url: string; text: string }>,
  ) => {
    if (editorDisabled) return false;
    setStartingRun(true);
    const accepted = await onSend(draft, relatedPages);
    if (accepted === false) setStartingRun(false);
    else setFollowRequest((current) => current + 1);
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
  // R7/P3: owner-side hint that the other surface is mirroring this conversation. It only
  // exists while that surface is online and never replaces the composer.
  const sidebarChip =
    editorPeerOnline && !editorDisabled ? (
      sidepanel && targetChip ? (
        <span className="wa-sync-viewer-chip">
          <span aria-hidden="true" className="wa-sync-viewer-dot" />
          页面同步查看中
        </span>
      ) : (
        <button
          type="button"
          className="wa-sync-viewer-chip"
          onClick={() => onFocusPeer?.()}
          disabled={!onFocusPeer}
        >
          <span aria-hidden="true" className="wa-sync-viewer-dot" />
          {sidepanel ? "页面同步查看中" : "侧栏同步查看中"}
        </button>
      )
    ) : null;
  const displayTitle = displayConversationTitle(title);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string>();
  const errorKey = error ? `${activeRunId ?? "draft"}:${error}` : undefined;
  useEffect(() => {
    if (!error) setDismissedErrorKey(undefined);
  }, [error]);
  const runningConversationCount = conversations.filter((conversation) =>
    active.includes(conversation.status),
  ).length;
  const newConversationButton = (
    <SidePanelButton
      type="button"
      className="wa-header-button"
      aria-label="新建会话"
      data-tip="新建会话"
      onClick={onNewConversation}
    >
      <Plus strokeWidth={1.8} size={17} aria-hidden="true" />
    </SidePanelButton>
  );
  const pageActionTrigger = useRef<HTMLButtonElement>(null);
  const dismissPageAction = onDismissPage ? (
    <button
      type="button"
      aria-label={`关闭本页 ${PRODUCT_NAME}`}
      onClick={() => {
        if (pageActionTrigger.current) onDismissPage(pageActionTrigger.current);
      }}
    >
      <WebAssistIcon name="x" aria-hidden="true" />
      关闭本页 {PRODUCT_NAME}
    </button>
  ) : null;

  const headerActions = (
    <div className="wa-header-actions">
      {!sidepanel && transferLabel && onTransferElsewhere ? (
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label={transferLabel}
          data-tip={transferLabel}
          disabled={editorBusy}
          onClick={onTransferElsewhere}
        >
          <ArrowRightLeft size={16} aria-hidden="true" />
        </button>
      ) : null}
      {newConversationButton}
      <ConversationMenu
        sidepanel={sidepanel}
        triggerLabel={sidepanel ? "打开历史会话" : "工作台"}
        closeRequest={libraryCloseRequest}
        openRequest={libraryOpenRequest}
        onNewConversation={onNewConversation}
        onOpenSettings={onOpenSettings}
        onOpenTasks={onOpenTasks}
        onOpenHistory={onOpenConversationHistory}
        onSearchHistory={onSearchConversationHistory}
        historyStatus={conversationHistoryStatus}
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
      {!sidepanel && wideHeader && onToggleDocked ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label={docked ? "取消停靠" : "停靠面板"}
          data-tip={docked ? "取消停靠" : "停靠面板"}
          aria-pressed={docked === true}
          onClick={onToggleDocked}
        >
          <WebAssistIcon name="pin" aria-hidden="true" />
        </button>
      ) : null}
      {!sidepanel && wideHeader ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label="打开设置"
          data-tip="设置"
          onClick={() => {
            setLibraryCloseRequest((current) => current + 1);
            onOpenSettings?.();
          }}
        >
          <WebAssistIcon name="settings" aria-hidden="true" />
        </button>
      ) : null}
      <ActionMenu
        label="更多对话操作"
        compact={sidepanel}
        inline={!sidepanel && expandedHeader}
        triggerRef={!sidepanel && !expandedHeader ? pageActionTrigger : undefined}
      >
        {!sidepanel && transferLabel && onTransferElsewhere ? (
          <button
            type="button"
            className="wa-r1-compact-header-item wa-r1-compact-switch"
            aria-label="切换到侧边栏"
            onClick={onTransferElsewhere}
          >
            <ArrowRightLeft aria-hidden="true" size={16} />
            <span>切换到侧边栏</span>
          </button>
        ) : null}
        {!sidepanel ? (
          <button
            type="button"
            className="wa-r1-compact-header-item wa-r1-compact-history"
            aria-label="历史会话"
            onClick={() => setLibraryOpenRequest((current) => current + 1)}
          >
            <History aria-hidden="true" size={16} />
            <span>历史会话</span>
          </button>
        ) : null}
        {sidepanel && onOpenTasks ? (
          <SidePanelButton type="button" aria-label="任务" onClick={onOpenTasks}>
            <ListChecks aria-hidden="true" size={16} />
            任务
            <span className="wa-r9-menu-count">
              {runningConversationCount > 0 ? `${runningConversationCount} 运行中` : ""}
            </span>
          </SidePanelButton>
        ) : null}
        {sidepanel && onOpenClips ? (
          <SidePanelButton type="button" aria-label="摘录与高亮" onClick={onOpenClips}>
            <Bookmark aria-hidden="true" size={16} />
            摘录与高亮
          </SidePanelButton>
        ) : null}
        {sidepanel && onOpenPageSource ? (
          <SidePanelButton type="button" aria-label="页面源码" onClick={onOpenPageSource}>
            <Code2 aria-hidden="true" size={16} />
            页面源码
          </SidePanelButton>
        ) : null}
        {sidepanel && onCaptureRegion ? (
          <SidePanelButton type="button" aria-label="框选网页截图" onClick={onCaptureRegion}>
            <Camera aria-hidden="true" size={16} />
            框选截图
          </SidePanelButton>
        ) : null}
        {sidepanel && onOpenInNewTab ? (
          <SidePanelButton
            type="button"
            aria-label="在新标签页查看完整视图"
            onClick={onOpenInNewTab}
          >
            <ExternalLink aria-hidden="true" size={16} />
            宽屏只读视图
          </SidePanelButton>
        ) : null}
        {sidepanel && onOpenSettings ? (
          <SidePanelButton type="button" aria-label="设置" onClick={onOpenSettings}>
            <Settings aria-hidden="true" size={16} />
            设置
          </SidePanelButton>
        ) : null}
        {sidepanel && transferLabel && onTransferElsewhere ? (
          <button
            type="button"
            aria-label={transferLabel}
            disabled={editorBusy}
            onClick={onTransferElsewhere}
          >
            <ArrowRightLeft size={16} aria-hidden="true" />
            <span>{transferLabel}</span>
          </button>
        ) : null}
        {!sidepanel && !wideHeader && onToggleDocked ? (
          <button
            type="button"
            className="wa-header-button"
            aria-label={docked ? "取消停靠" : "停靠面板"}
            aria-pressed={docked === true}
            onClick={onToggleDocked}
          >
            <WebAssistIcon name="pin" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label="导出会话为 Markdown"
          disabled={messages.length === 0}
          onClick={() =>
            downloadText(
              `${exportFileBase(title ?? PRODUCT_NAME)}.md`,
              conversationMarkdown(title ?? `${PRODUCT_NAME} 会话`, messages),
              "text/markdown",
            )
          }
        >
          <WebAssistIcon name="download" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label="导出会话为 JSON"
          disabled={messages.length === 0}
          onClick={() => void exportConversationPayload()}
        >
          <FileJson size={16} aria-hidden="true" />
        </button>
        {sidepanel && onExportTrajectory ? (
          <button
            type="button"
            className="wa-r9-secondary-action"
            aria-label="导出本会话轨迹"
            disabled={!activeRunId}
            onClick={() => activeRunId && void onExportTrajectory(activeRunId)}
          >
            <WebAssistIcon name="download" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label="打开文件工作区"
          disabled={!activeRunId}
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
          className="wa-r9-secondary-action"
          aria-label="压缩上下文"
          disabled={messages.length === 0 || active.includes(status) || compacting}
          onClick={() => void handleCompact()}
        >
          <WebAssistIcon name="archive" aria-hidden="true" />
        </button>
        {!sidepanel && !wideHeader ? (
          <button
            type="button"
            className="wa-header-button"
            aria-label="打开设置"
            onClick={() => {
              setLibraryCloseRequest((current) => current + 1);
              onOpenSettings?.();
            }}
          >
            <WebAssistIcon name="settings" aria-hidden="true" />
          </button>
        ) : null}
        {!sidepanel && !expandedHeader ? dismissPageAction : null}
      </ActionMenu>
      {!sidepanel && expandedHeader && dismissPageAction ? (
        <ActionMenu label="更多页面操作" triggerRef={pageActionTrigger}>
          {dismissPageAction}
        </ActionMenu>
      ) : null}
      {!sidepanel && onSwitchToMiniHud ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label="最小化为迷你条"
          data-tip="最小化"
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
          data-tip={maximized ? "恢复尺寸" : "最大化"}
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
          aria-label={`关闭 ${PRODUCT_NAME}`}
          data-tip="关闭"
          onClick={onClose}
        >
          <WebAssistIcon name="x" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
  return (
    <section
      className={`wa-chat-shell${sidepanel ? " is-sidepanel" : ""}${attachmentDrop.dragging ? " is-attachment-dragging" : ""}${providerNotConfigured ? " has-provider-onboarding" : ""}${showCompactStarters ? " has-compact-starters" : ""}`}
      aria-label={`${PRODUCT_NAME} 对话`}
      tabIndex={-1}
      style={{ outline: "none" }}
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
            event.currentTarget.focus();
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
          onPointerDown={onSheetDrag}
        />
      ) : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: title-bar gesture supplements the accessible maximize button and shortcut. */}
      <header
        ref={chatHeaderRef}
        className="wa-chat-header"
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
          {/* Chrome draws the extension icon in the native side panel's own title bar, so the
              in-panel mark would only repeat it. The in-page panel has no such chrome. */}
          {sidepanel ? null : (
            <span className="wa-chat-mark" aria-hidden="true">
              <img src={webAssistLogoUrl()} alt="" draggable={false} width={24} height={24} />
            </span>
          )}
          <h1 title={displayTitle}>
            {sidepanel ? (
              <button
                type="button"
                aria-label="会话标题：打开历史与重命名"
                data-tip="打开历史"
                onClick={(event) => openSidePanelHistory(event.currentTarget)}
              >
                <span className="wa-chat-title-text">{displayTitle}</span>
              </button>
            ) : (
              displayTitle
            )}
          </h1>
        </div>
        <div className="wa-r9-header-actions">
          {sidepanel ? (
            <span
              className={`wa-r9-run-state${active.includes(status) ? " is-running" : ""}${awaitingApproval ? " is-approval" : ""}${recoveryPending ? " is-recovery" : ""}${extensionPaused ? " is-paused" : ""}${providerNotConfigured ? " is-unconfigured" : ""}`}
            >
              <i aria-hidden="true" />
              {extensionPaused
                ? "已暂停"
                : providerNotConfigured
                  ? "未连接模型"
                  : awaitingApproval
                    ? "等待授权"
                    : recoveryPending
                      ? "待恢复"
                      : active.includes(status)
                        ? "运行中"
                        : "就绪"}
              {extensionPaused && onResumeExtension ? (
                <SidePanelButton
                  type="button"
                  aria-label={`恢复 ${PRODUCT_NAME}`}
                  className="wa-r9-resume"
                  onClick={onResumeExtension}
                >
                  恢复
                </SidePanelButton>
              ) : null}
            </span>
          ) : null}
          {headerActions}
        </div>
      </header>
      {notificationSlot ? <div className="wa-toast-overlay-anchor">{notificationSlot}</div> : null}
      {sidepanel && !sidePanelToast ? (
        <div className="wa-toast-overlay-anchor">
          <ToastViewport
            toasts={chatToasts}
            onDismiss={dismissChatToast}
            onClear={() => setChatToasts([])}
            placement="sidepanel"
          />
        </div>
      ) : null}

      {selectionText ? (
        <div className="wa-selection-context-bar" role="status">
          <span className="wa-selection-context-text">已选中：{selectionText}</span>
          {onClearSelection ? (
            <button
              type="button"
              className="wa-selection-context-clear"
              data-tip="清除选中上下文"
              aria-label="清除选中上下文"
              onClick={onClearSelection}
            >
              <WebAssistIcon name="x" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
      <MessageList
        compact={sidepanel}
        runStartedAt={runStartedAt}
        footer={
          sidepanel && pendingApproval && onResolveApproval ? (
            <ApprovalPrompt
              call={pendingApproval}
              allowConversation={allowConversationApproval}
              messages={messages}
              error={approvalError}
              onResolve={onResolveApproval}
              compact
            />
          ) : !sidepanel && pendingApproval && onResolveApproval ? (
            <ApprovalPrompt
              call={pendingApproval}
              allowConversation={allowConversationApproval}
              messages={messages}
              error={approvalError}
              onResolve={onResolveApproval}
            />
          ) : undefined
        }
        onUserInputChange={onUserInputChange}
        conversationKey={conversationId}
        messages={messages}
        compactionFeedback={compactionFeedback}
        onRetryCompact={(mode) => void handleCompact(mode)}
        onRegenerate={handleRegenerate}
        onToggleMessageCollapsed={onToggleMessageCollapsed}
        onEdit={handleEdit}
        onFork={onFork}
        speechPlayback={speechPlayback}
        onPreviewArtifact={onPreviewArtifact}
        onLoadArtifact={onLoadArtifact}
        onDownloadArtifact={onDownloadArtifact}
        followRequest={followRequest}
        searchTarget={searchTarget}
        streaming={isLiveRunning}
        stopping={stopping}
        {...(editorDisabled && isLiveRunning && onStop ? { onStop: handleStopClick } : {})}
        activity={recoveryPending ? undefined : effectiveActivity}
        onOpenSettings={onOpenSettings}
        onConnectModel={onConnectModel}
        onManageStarterTemplates={onManageStarterTemplates}
        editStarterTemplatesInSettings={sidepanel}
        starterTemplates={starterTemplates}
        onSaveStarterTemplates={onSaveStarterTemplates}
        providerNotConfigured={providerNotConfigured}
        onEmptyPrompt={sendStarterPrompt}
      />
      {/* R3-A/Q3: no separate "已停止" divider. Stop semantics live in the assistant trace chip
          (and RunList); when a stop happens before any output the composer simply re-enables. */}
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
      {error &&
      errorKey !== dismissedErrorKey &&
      !(lastMessageIsError && lastMessage?.content === error) ? (
        <RunErrorBar
          error={error}
          onOpenSettings={onOpenSettings}
          onDismiss={() => setDismissedErrorKey(errorKey)}
        />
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
            {usage.hasTask && !usage.taskUsage?.turnsComplete ? (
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
        {sidepanel && targetChip ? null : sidebarChip}
        {actionNotice ? (
          <InlineNotice notice={actionNotice} onDismiss={dismissActionNotice} />
        ) : null}
        <div hidden={providerNotConfigured}>
          {draftReady && !providerNotConfigured && sidepanel && targetChip ? (
            <div className="wa-r9-page-context">
              {targetChip}
              {sidebarChip}
            </div>
          ) : null}
          <div hidden={editorDisabled}>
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
            {pendingSteers.length > 0 && active.includes(status) ? (
              <div className="wa-pending-steer-tray" role="status" aria-label="待生效插话">
                <div className="wa-pending-steer-head">
                  <Zap aria-hidden="true" size={12} />
                  <span>已插话 · 下一步生效</span>
                </div>
                <ul className="wa-pending-steer-list">
                  {pendingSteers.map((item) => (
                    <li key={item.id}>{item.text}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          {editorTransferring ? (
            <div className="wa-editor-transfer-status" role="status" aria-label="正在切换输入位置">
              <LoaderCircle size={14} aria-hidden="true" />
              <span>正在切换输入位置，当前草稿已锁定等待确认…</span>
            </div>
          ) : null}
          <div
            className="wa-chat-composer-content"
            hidden={editorDisabled && !editorTransferring}
            inert={editorTransferring}
          >
            {showCompactStarters ? (
              <div className="wa-compact-starters">
                {welcomeTemplates.map((template, index) => {
                  const visual = starterTemplateVisual(template.label, template.prompt, index);
                  const TemplateIcon = visual.icon;
                  const identity = JSON.stringify([template.label, template.prompt]);
                  const occurrence = welcomeTemplateOccurrences.get(identity) ?? 0;
                  welcomeTemplateOccurrences.set(identity, occurrence + 1);
                  return (
                    <button
                      key={JSON.stringify([identity, occurrence])}
                      type="button"
                      aria-label={visual.accessibleName}
                      onClick={() => sendStarterPrompt(template.prompt)}
                    >
                      <TemplateIcon size={15} aria-hidden="true" />
                      <span>{template.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            <DraftComposerSlot
              providerNotConfigured={providerNotConfigured}
              onDraftReadyChange={setDraftReady}
              focusRequest={composerFocusRequest}
              contextReferences={contextReferences}
              onRemoveContextReference={onRemoveContextReference}
              onPreviewAttachment={onPreviewArtifact}
              disabled={Boolean(editorDisabled)}
              variant={sidepanel ? "sidepanel" : "page"}
              onLoadArtifact={onLoadArtifact}
              permission={permission}
              running={isLiveRunning}
              stopping={stopping}
              starting={starting}
              activityPhase={recoveryPending ? undefined : effectiveActivity?.phase}
              conversationId={conversationId}
              draftController={draftController}
              onSend={handleSend}
              onListContextTabs={onListContextTabs}
              onReadContextTab={onReadContextTab}
              onQueue={onQueue}
              runningSendMode={runningSendMode}
              onSteer={onSteer}
              {...(onAutoSteerPrompt === undefined ? {} : { onAutoSteerPrompt })}
              {...(onModel === undefined ? {} : { onModel })}
              onNewConversation={onNewConversation}
              onCompact={handleCompact}
              onStop={editorTransferring ? undefined : onStop}
              stopRequest={stopRequest}
              compacting={compacting}
              historyMessageCount={messages.length}
              onCommandHelp={handleCommandHelp}
              onExport={(format) => {
                const base = exportFileBase(title ?? PRODUCT_NAME);
                const markdown = conversationMarkdown(title ?? PRODUCT_NAME, messages);
                if (format === "json") {
                  void exportConversationPayload();
                  return;
                } else if (format === "markdown")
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
          </div>
        </div>
        {/* A follower sees the handoff card. The current editor keeps its disabled draft visible
            until ownership moves; recovery and connection loss still use the actionable card. */}
        {editorDisabled && !editorTransferring && !providerNotConfigured ? (
          <FollowCard
            variant={variant}
            busy={editorBusy}
            notice={editorNotice}
            connectionLost={onReconnectEditor !== undefined}
            continueLabel={continueLabel}
            onContinue={onContinueElsewhere}
            onRetry={onRetryEditor}
            onReconnect={onReconnectEditor}
          />
        ) : null}
      </div>
    </section>
  );
}
