import { PRODUCT_NAME } from "@duoflow/brand";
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
} from "@duoflow/contracts";
import { DEFAULT_STARTER_TEMPLATES } from "@duoflow/contracts";
import {
  Archive,
  ArrowRightLeft,
  Bookmark,
  Camera,
  ChevronDown,
  ChevronUp,
  Code2,
  Download,
  ExternalLink,
  FileJson,
  FolderOpen,
  History,
  ListChecks,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Minus,
  Pin,
  Plus,
  ScrollText,
  Settings,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import {
  type PointerEventHandler,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { ResolvedArtifact } from "../artifacts/service";
import type { SpeechPlaybackController } from "../audio/use-speech-playback";
import {
  dismissToast,
  SidePanelToastContext,
  SidePanelToastDismissContext,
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
import type { ComposerContextReference, ComposerProps } from "./Composer";
import { type ConversationListItem, ConversationMenu } from "./ConversationMenu";
import { conversationMarkdown, downloadText, exportFileBase } from "./conversation-download";
import { DraftComposerSlot } from "./DraftComposerSlot";
import { displayConversationTitle } from "./display-title";
import type { ConversationDraftController } from "./draft-controller";
import { FileWorkspaceDialog } from "./FileWorkspaceDialog";
import { FollowCard } from "./FollowCard";
import { InlineNotice, useInlineNotice } from "./InlineNotice";
import { type MessageActionResult, MessageList, type MessageListProps } from "./MessageList";
import { MessageQueue } from "./MessageQueue";
import { RunErrorBar } from "./RunErrorBar";
import { StopConfirmBar, useStopConfirmation } from "./StopConfirmBar";
import { COMPOSER_SLASH_COMMANDS, parseComposerSlashCommand } from "./slash-commands";
import { starterTemplateVisual } from "./starter-template-visual";
import { UsageSummaryBar } from "./UsageSummaryBar";
import type { UserInputChange } from "./UserInputCard";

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
  onResolveApproval?:
    | ((decision: "approve" | "reject", scope?: ApprovalScope, feedback?: string) => void)
    | undefined;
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
    | ((runId: AgentRun["id"]) => Promise<{
        messageCount: number;
        hasRecordedExchange?: boolean | undefined;
      }>)
    | undefined;
  onExportTrajectory?: ((runId: AgentRun["id"]) => Promise<{ traceCount: number }>) | undefined;
  onManageTrajectory?: ((conversationId?: string) => void) | undefined;
  onDetachTask?: ((environment: "tab" | "window") => void) | undefined;
  canMoveTask?: boolean | undefined;
  onNewConversation?: (() => void) | undefined;
  onRenameConversation?: ((runId: AgentRun["id"], title: string) => void) | undefined;
  onPinConversation?: ((runId: AgentRun["id"], pinned: boolean) => void) | undefined;
  onDeleteConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onStopConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  onRunQueuedConversation?: ((runId: AgentRun["id"]) => void) | undefined;
  compactTimeoutSec?: number | undefined;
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
  backgroundTabTasks?: readonly import("../agent/source").ActiveBackgroundTabTask[] | undefined;
  onFocusBackgroundTabTask?: ((tabId: number) => void) | undefined;
  onStopBackgroundTabTask?: ((id: string) => void) | undefined;
  starterTemplates?: readonly import("@duoflow/contracts").StarterTemplate[] | undefined;
  onSaveStarterTemplates?:
    | ((templates: import("@duoflow/contracts").StarterTemplate[]) => Promise<void>)
    | undefined;
  onOpenSettings?: (() => void) | undefined;
  onOpenLiveSettings?: (() => void) | undefined;
  onRetryError?: (() => void) | undefined;
  onDismissError?: (() => void) | undefined;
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
  beforeComposer?: ReactNode;
  liveStage?: ReactNode;
  liveFooter?: ReactNode;
  liveDock?: ReactNode;
  onToggleLive?: (() => void) | undefined;
  liveStatus?: ComposerProps["liveStatus"];
  liveConfigured?: boolean | undefined;
  liveReadinessReason?: ComposerProps["liveReadinessReason"];
  onTestRunSkill?:
    | ((skill: import("../skill-recording/SkillDraftCard").SkillDraftCardData) => void)
    | undefined;
  onPublishSkill?:
    | ((skill: import("../skill-recording/SkillDraftCard").SkillDraftCardData) => Promise<boolean>)
    | undefined;
  onRepairSkill?:
    | ((skill: import("../skill-recording/SkillDraftCard").SkillDraftCardData) => void)
    | undefined;
  liveHandoffCardStates?: MessageListProps["liveHandoffCardStates"];
  onAcceptLiveHandoff?: MessageListProps["onAcceptLiveHandoff"];
  onDeclineLiveHandoff?: MessageListProps["onDeclineLiveHandoff"];
  liveHandoffDisabled?: boolean | undefined;
  conversationId: ConversationId;
  draftController: ConversationDraftController;
  onSend(
    draft: import("@duoflow/contracts").ConversationDraft,
    relatedPages?: Array<{ title: string; url: string; text: string }>,
  ): Promise<boolean | undefined> | boolean | undefined;
  onListContextTabs?: ComposerProps["onListContextTabs"];
  onReadContextTab?: ComposerProps["onReadContextTab"];
  composerFocusRequest?: number | undefined;
  contextReferences?: readonly ComposerContextReference[] | undefined;
  onRemoveContextReference?: ((id: string) => void) | undefined;
  queuedInstructions?: QueuedInstruction[];
  runningQueued?: boolean;
  pendingSteers?: readonly { id: string; text: string }[];
  onInterruptSteer?: (() => void) | undefined;
  onQueue?: ComposerProps["onQueue"];
  runningSendMode?: "queue" | "steer";
  onSteer?: ComposerProps["onSteer"];
  onAutoSteerPrompt?: ComposerProps["onAutoSteerPrompt"] | undefined;
  onModel?: ComposerProps["onModel"] | undefined;
  modelControl?: ComposerProps["modelControl"] | undefined;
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
  onDismissNotice?: ((message: CanonicalMessage) => MessageActionResult) | undefined;
  onEdit?: ((message: CanonicalMessage, content: string) => MessageActionResult) | undefined;
  onFork?: ((message: CanonicalMessage) => void) | undefined;
  completedTaskOrigin?:
    | {
        label: string;
        url: string;
        onOpen(): void;
      }
    | undefined;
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
        taskUsage?: import("@duoflow/contracts").TaskUsage;
        hasTask?: boolean;
        context?: import("@duoflow/contracts").UsageContext;
      })
    | undefined;
  usageLimits?: { maxTurns: number; contextWindow: number } | undefined;
  selectionText?: string | undefined;
  onClearSelection?: (() => void) | undefined;
  onQuoteReply?: MessageListProps["onQuoteReply"];
  onLocateReference?: MessageListProps["onLocateReference"];
  pageUnavailable?: boolean | undefined;
}

const active: RunStatus[] = ["running", "waiting_model", "waiting_tool", "waiting_document"];
const TERMINAL_RUN_STATUSES: RunStatus[] = ["completed", "failed", "aborted", "uncertain"];

function openSidePanelHistory(source: Element): void {
  const root = source.getRootNode() as Document | ShadowRoot;
  root.querySelector<HTMLButtonElement>(".wa-chat-header .wa-conversation-menu > button")?.click();
}

const EMPTY_ARRAY: never[] = [];

export function ChatShell({
  runStartedAt,
  variant = "page",
  targetChip,
  messages,
  status,
  title,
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
  onDetachTask,
  canMoveTask,
  onNewConversation,
  onRenameConversation,
  onPinConversation,
  onDeleteConversation,
  onStopConversation,
  onRunQueuedConversation,
  compactTimeoutSec,
  onRetryConversationTask,
  onRetryConversationSave,
  onDismissTaskError,
  onResolveConversationRecovery,
  runtimeTasks = EMPTY_ARRAY,
  onDisableRuntimeTask,
  backgroundTabTasks = EMPTY_ARRAY,
  onFocusBackgroundTabTask,
  onStopBackgroundTabTask,
  onOpenSettings,
  onOpenLiveSettings,
  onRetryError,
  onDismissError,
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
  beforeComposer,
  liveStage,
  liveFooter,
  liveDock,
  onToggleLive,
  liveStatus,
  liveConfigured,
  liveReadinessReason,
  onTestRunSkill,
  onPublishSkill,
  onRepairSkill,
  onNotification,
  conversationId,
  draftController,
  onSend,
  onListContextTabs,
  onReadContextTab,
  composerFocusRequest,
  contextReferences,
  onRemoveContextReference,
  queuedInstructions = EMPTY_ARRAY,
  runningQueued = false,
  pendingSteers = EMPTY_ARRAY,
  onInterruptSteer,
  onQueue,
  runningSendMode = "queue",
  onSteer,
  onAutoSteerPrompt,
  onModel,
  modelControl,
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
  onDismissNotice,
  onEdit,
  onFork,
  completedTaskOrigin,
  speechPlayback,
  onPreviewArtifact,
  onLoadArtifact,
  onDownloadArtifact,
  clipEntries = EMPTY_ARRAY,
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
  onQuoteReply,
  onLocateReference,
  pageUnavailable = false,
  liveHandoffCardStates,
  onAcceptLiveHandoff,
  onDeclineLiveHandoff,
  liveHandoffDisabled = false,
}: ChatShellProps) {
  const { t } = useI18n();
  const effectiveTitle = title ?? t("chat.currentPage");
  const sidepanel = variant === "sidepanel";
  const [pendingSteerExpanded, setPendingSteerExpanded] = useState(false);
  const pendingSteerExpandable = useMemo(() => {
    if (pendingSteers.length > 2) return true;
    return pendingSteers.some((item) => {
      if (item.text.split("\n").length > 2) return true;
      let weightedLength = 0;
      for (const ch of item.text) {
        weightedLength += ch.charCodeAt(0) > 0x7f ? 2 : 1;
        if (weightedLength > 84) return true;
      }
      return false;
    });
  }, [pendingSteers]);
  useEffect(() => {
    if (pendingSteers.length === 0 || !pendingSteerExpandable) {
      setPendingSteerExpanded(false);
    }
  }, [pendingSteers.length, pendingSteerExpandable]);
  const [chatToasts, setChatToasts] = useState<Toast[]>([]);
  const sidePanelToast = useContext(SidePanelToastContext);
  const sidePanelDismissToast = useContext(SidePanelToastDismissContext);
  const pushChatToast = useCallback(
    (toast: Omit<Toast, "id">) => {
      const push = onNotification ?? sidePanelToast;
      if (push) push(toast);
      else setChatToasts((current) => upsertToast(current, toast));
    },
    [onNotification, sidePanelToast],
  );
  const dismissChatToast = useCallback(
    (key: string) => {
      sidePanelDismissToast?.(key);
      setChatToasts((current) => dismissToast(current, key));
    },
    [sidePanelDismissToast],
  );
  const exportConversationPayload = async () => {
    if (!activeRunId || !onExportLatestRequest) {
      pushChatToast({ kind: "error", title: t("chat.exportNoRequest") });
      return;
    }
    try {
      const result = await onExportLatestRequest(activeRunId);
      const titleKey =
        result?.hasRecordedExchange === true
          ? "chat.exportRequestSuccessWithRecorded"
          : result?.hasRecordedExchange === false
            ? "chat.exportRequestSuccessRebuiltOnly"
            : "chat.exportRequestSuccess";
      pushChatToast({ kind: "success", title: t(titleKey) });
    } catch (error) {
      pushChatToast({
        kind: "error",
        title: error instanceof Error ? error.message : t("chat.exportRequestError"),
      });
    }
  };
  const exportTrajectoryPayload = async () => {
    if (!activeRunId || !onExportTrajectory) {
      pushChatToast({ kind: "error", title: t("chat.exportTrajectoryError") });
      return;
    }
    try {
      await onExportTrajectory(activeRunId);
      pushChatToast({ kind: "success", title: t("chat.exportTrajectorySuccess") });
    } catch (error) {
      pushChatToast({
        kind: "error",
        title: error instanceof Error ? error.message : t("chat.exportTrajectoryError"),
      });
    }
  };
  useEffect(() => {
    onToastReady?.(pushChatToast);
  }, [onToastReady, pushChatToast]);
  const [stopRequest, setStopRequest] = useState(0);
  const [localFocusRequest, setLocalFocusRequest] = useState(0);
  const [slashHelpOpen, setSlashHelpOpen] = useState(false);
  const handleCommandHelp = useCallback(() => {
    setSlashHelpOpen(true);
  }, []);
  useEffect(() => {
    if (!slashHelpOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setSlashHelpOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [slashHelpOpen]);
  const statusActive = active.includes(status);
  useEffect(() => {
    if (statusActive) setSlashHelpOpen(false);
  }, [statusActive]);
  const latestSummaryId = useMemo(
    () => messages.findLast((message) => message.contextSummary !== undefined)?.id,
    [messages],
  );
  const { feedback: compactionFeedback, compact: handleCompact } = useCompactionFeedback({
    conversationId,
    count: messages.length,
    latestSummaryId,
    onCompact,
    onToast: pushChatToast,
    onDismissToast: dismissChatToast,
    ...(typeof compactTimeoutSec === "number" && compactTimeoutSec > 0
      ? { timeoutMs: (compactTimeoutSec + 15) * 1_000 }
      : {}),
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
  const fallbackStopRequest = fallbackStop.request;
  const handleStopClick = useCallback(() => {
    if (editorDisabled || providerNotConfigured || !draftReady) fallbackStopRequest();
    else setStopRequest((request) => request + 1);
  }, [draftReady, editorDisabled, fallbackStopRequest, providerNotConfigured]);
  const attachmentDrop = useAttachmentDrop({
    onFeedback: showActionNotice,
    onFiles: async (files) => {
      if (editorDisabled) throw new Error(t("chat.dropNeedEditHere"));
      const view = await draftController.addFiles(conversationId, files);
      if (view.attachmentWarnings?.length) throw new Error(view.attachmentWarnings.join("；"));
    },
  });
  const isManualLiveMode =
    liveStatus === "connecting" || liveStatus === "active" || liveStatus === "stopping";
  const isLiveRunning = !isManualLiveMode && active.includes(status) && !recoveryPending;
  const awaitingApproval =
    pendingApproval !== undefined ||
    (status === "paused" && !recoveryPending && activity?.phase === "approval");
  const effectiveActivity = useMemo(
    () =>
      compacting
        ? {
            phase: "compacting" as const,
            detail: t("chat.compactingDetail"),
            startedAt: compactionFeedback.startedAt,
          }
        : awaitingApproval && activity?.phase !== "approval"
          ? {
              phase: "approval" as const,
              detail: t("chat.waitingApproval"),
              startedAt: activity?.startedAt ?? Date.now(),
            }
          : activity,
    [activity, awaitingApproval, compacting, compactionFeedback?.startedAt, t],
  );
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
  const handleSend = useCallback(
    async (
      draft: import("@duoflow/contracts").ConversationDraft,
      relatedPages?: Array<{ title: string; url: string; text: string }>,
    ) => {
      if (editorDisabled) return false;
      setStartingRun(true);
      const accepted = await onSend(draft, relatedPages);
      if (accepted === false) setStartingRun(false);
      else setFollowRequest((current) => current + 1);
      return accepted;
    },
    [editorDisabled, onSend],
  );
  const sendStarterPrompt = useCallback(
    (prompt: string) => {
      if (editorDisabled) return;
      if (providerNotConfigured || routeEmptyChipsToSettings) {
        (providerNotConfigured ? (onConnectModel ?? onOpenSettings) : onOpenSettings)?.();
        return;
      }
      if (pageUnavailable && /(?:当前页面|this page|current page)/iu.test(prompt)) {
        showActionNotice(t("chat.pureChatTemplateHint"));
        return;
      }
      showActionNotice(undefined);
      void draftController
        .setText(conversationId, prompt)
        .then(({ draft }) => handleSend(draft))
        .catch(() => showActionNotice(t("chat.starterSendError")));
    },
    [
      conversationId,
      draftController,
      editorDisabled,
      handleSend,
      onConnectModel,
      onOpenSettings,
      pageUnavailable,
      providerNotConfigured,
      routeEmptyChipsToSettings,
      showActionNotice,
      t,
    ],
  );
  const lastMessage = messages.at(-1);
  const lastMessageIsError = lastMessage?.kind === "notice" && lastMessage.noticeLevel === "error";
  const handleRegenerate = useMemo(
    () =>
      onRegenerate && !editorDisabled
        ? async (message: CanonicalMessage) => {
            const accepted = await onRegenerate(message);
            if (accepted !== false) setFollowRequest((current) => current + 1);
            return accepted;
          }
        : undefined,
    [editorDisabled, onRegenerate],
  );
  const handleEdit = useMemo(
    () =>
      onEdit && !editorDisabled
        ? async (message: CanonicalMessage, content: string) => {
            const accepted = await onEdit(message, content);
            if (accepted !== false) setFollowRequest((current) => current + 1);
            return accepted;
          }
        : undefined,
    [editorDisabled, onEdit],
  );
  const handleRetryCompact = useCallback(
    (mode: "normal" | "super") => {
      void handleCompact(mode);
    },
    [handleCompact],
  );
  // R7/P3: owner-side hint that the other surface is mirroring this conversation. It only
  // exists while that surface is online and never replaces the composer.
  const sidebarChip =
    editorPeerOnline && !editorDisabled ? (
      sidepanel && targetChip ? (
        <span className="wa-sync-viewer-chip">
          <span aria-hidden="true" className="wa-sync-viewer-dot" />
          {t("chat.syncViewingPage")}
        </span>
      ) : (
        <button
          type="button"
          className="wa-sync-viewer-chip"
          onClick={() => onFocusPeer?.()}
          disabled={!onFocusPeer}
        >
          <span aria-hidden="true" className="wa-sync-viewer-dot" />
          {sidepanel ? t("chat.syncViewingPage") : t("chat.syncViewingSidebar")}
        </button>
      )
    ) : null;
  const displayTitle = displayConversationTitle(effectiveTitle);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string>();
  const errorKey = error ? `${activeRunId ?? "draft"}:${error}` : undefined;
  const handleDismissNotice = useMemo(
    () =>
      onDismissNotice
        ? async (message: CanonicalMessage) => {
            const dismissed = await onDismissNotice(message);
            if (dismissed !== false && error && message.content === error) {
              setDismissedErrorKey(errorKey);
              onDismissError?.();
            }
            return dismissed;
          }
        : undefined,
    [error, errorKey, onDismissError, onDismissNotice],
  );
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
      aria-label={t("chat.newConversation")}
      data-tip={t("chat.newConversation")}
      onClick={onNewConversation}
    >
      <Plus strokeWidth={1.8} size={17} aria-hidden="true" />
    </SidePanelButton>
  );
  const pageActionTrigger = useRef<HTMLButtonElement>(null);
  const dismissPageAction = onDismissPage ? (
    <button
      type="button"
      aria-label={t("chat.closePageProduct", { product: PRODUCT_NAME })}
      onClick={() => {
        if (pageActionTrigger.current) onDismissPage(pageActionTrigger.current);
      }}
    >
      <X size={16} strokeWidth={1.75} aria-hidden="true" />
      {t("chat.closePageProduct", { product: PRODUCT_NAME })}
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
        triggerLabel={sidepanel ? t("chat.openHistory") : t("chat.workbench")}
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
        onPin={onPinConversation}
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
          aria-label={docked ? t("chat.undockPanel") : t("chat.dockPanel")}
          data-tip={docked ? t("chat.undockPanel") : t("chat.dockPanel")}
          aria-pressed={docked === true}
          onClick={onToggleDocked}
        >
          <Pin size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
      {!sidepanel && wideHeader ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label={t("chat.openSettings")}
          data-tip={t("common.settings")}
          onClick={() => {
            setLibraryCloseRequest((current) => current + 1);
            onOpenSettings?.();
          }}
        >
          <Settings size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
      <ActionMenu
        label={t("chat.moreActions")}
        menuKind="conversation-actions"
        compact={sidepanel}
        inline={!sidepanel && expandedHeader}
        triggerRef={!sidepanel && !expandedHeader ? pageActionTrigger : undefined}
      >
        {!sidepanel && transferLabel && onTransferElsewhere ? (
          <button
            type="button"
            className="wa-r1-compact-header-item wa-r1-compact-switch"
            aria-label={t("chat.switchToSidebar")}
            onClick={onTransferElsewhere}
          >
            <ArrowRightLeft aria-hidden="true" size={16} />
            <span>{t("chat.switchToSidebar")}</span>
          </button>
        ) : null}
        {!sidepanel ? (
          <button
            type="button"
            className="wa-r1-compact-header-item wa-r1-compact-history"
            aria-label={t("chat.history")}
            onClick={() => setLibraryOpenRequest((current) => current + 1)}
          >
            <History aria-hidden="true" size={16} />
            <span>{t("chat.history")}</span>
          </button>
        ) : null}
        {sidepanel && onCaptureRegion ? (
          <SidePanelButton
            type="button"
            aria-label={t("chat.captureRegionLabel")}
            onClick={onCaptureRegion}
          >
            <Camera aria-hidden="true" size={16} />
            {t("chat.captureRegion")}
          </SidePanelButton>
        ) : null}
        {sidepanel && onOpenClips ? (
          <SidePanelButton
            type="button"
            aria-label={t("chat.clipsAndHighlights")}
            onClick={onOpenClips}
          >
            <Bookmark aria-hidden="true" size={16} />
            {t("chat.clipsAndHighlights")}
          </SidePanelButton>
        ) : null}
        {sidepanel && onOpenPageSource ? (
          <SidePanelButton
            type="button"
            aria-label={t("chat.pageSource")}
            onClick={onOpenPageSource}
          >
            <Code2 aria-hidden="true" size={16} />
            {t("chat.pageSource")}
          </SidePanelButton>
        ) : null}
        <button
          type="button"
          className={sidepanel ? undefined : "wa-r9-secondary-action"}
          aria-label={t("chat.openFileWorkspace")}
          disabled={!activeRunId}
          onClick={() => {
            if (!activeRunId) return;
            setLibraryCloseRequest((current) => current + 1);
            setFilesOpen(true);
            onOpenFiles?.();
          }}
        >
          <FolderOpen size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {sidepanel && onDetachTask && !isManualLiveMode ? (
          <SidePanelButton
            type="button"
            aria-label={t("chat.background.detach")}
            onClick={() => onDetachTask("tab")}
          >
            <ArrowRightLeft size={16} aria-hidden="true" />
            {t("chat.background.detach")}
          </SidePanelButton>
        ) : null}
        {sidepanel && onDetachTask && canMoveTask && !isManualLiveMode ? (
          <SidePanelButton
            type="button"
            aria-label={t("chat.background.window")}
            onClick={() => onDetachTask("window")}
          >
            <ExternalLink size={16} aria-hidden="true" />
            {t("chat.background.window")}
          </SidePanelButton>
        ) : null}
        {sidepanel && onOpenTasks ? (
          <SidePanelButton type="button" aria-label={t("common.tasks")} onClick={onOpenTasks}>
            <ListChecks aria-hidden="true" size={16} />
            {t("common.tasks")}
            <span className="wa-r9-menu-count">
              {runningConversationCount > 0
                ? t("chat.runningCount", { count: runningConversationCount })
                : ""}
            </span>
          </SidePanelButton>
        ) : null}
        {!sidepanel && !wideHeader && onToggleDocked ? (
          <button
            type="button"
            className="wa-header-button"
            aria-label={docked ? t("chat.undockPanel") : t("chat.dockPanel")}
            aria-pressed={docked === true}
            onClick={onToggleDocked}
          >
            <Pin size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
        {sidepanel && onOpenInNewTab ? (
          <SidePanelButton
            type="button"
            className="wa-r9-secondary-action"
            aria-label={t("chat.wideViewLabel")}
            onClick={onOpenInNewTab}
          >
            <ExternalLink aria-hidden="true" size={16} />
            {t("chat.wideView")}
          </SidePanelButton>
        ) : null}
        {sidepanel && transferLabel && onTransferElsewhere ? (
          <button
            type="button"
            className="wa-r9-secondary-action"
            aria-label={transferLabel}
            disabled={editorBusy}
            onClick={onTransferElsewhere}
          >
            <ArrowRightLeft size={16} aria-hidden="true" />
            <span>{transferLabel}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label={t("chat.compactContext")}
          disabled={messages.length === 0 || active.includes(status) || compacting}
          onClick={() => void handleCompact()}
        >
          <Archive size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label={t("chat.exportMarkdown")}
          disabled={messages.length === 0}
          onClick={() =>
            downloadText(
              `${exportFileBase(title ?? PRODUCT_NAME)}.md`,
              conversationMarkdown(
                title ?? t("chat.defaultExportTitle", { product: PRODUCT_NAME }),
                messages,
              ),
              "text/markdown",
            )
          }
        >
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label={t("chat.exportJson")}
          disabled={messages.length === 0}
          onClick={() => void exportConversationPayload()}
        >
          <FileJson size={16} aria-hidden="true" />
        </button>
        {sidepanel && onExportTrajectory ? (
          <button
            type="button"
            className="wa-r9-secondary-action"
            aria-label={t("chat.exportTrajectory")}
            disabled={!activeRunId || messages.length === 0}
            onClick={() => void exportTrajectoryPayload()}
          >
            <ScrollText size={16} aria-hidden="true" />
          </button>
        ) : null}
        {sidepanel && onOpenSettings ? (
          <SidePanelButton
            type="button"
            className="wa-menu-group-start"
            aria-label={t("common.settings")}
            onClick={onOpenSettings}
          >
            <Settings aria-hidden="true" size={16} />
            {t("common.settings")}
          </SidePanelButton>
        ) : null}
        {!sidepanel && !wideHeader ? (
          <button
            type="button"
            className="wa-header-button"
            aria-label={t("chat.openSettings")}
            onClick={() => {
              setLibraryCloseRequest((current) => current + 1);
              onOpenSettings?.();
            }}
          >
            <Settings size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
        {!sidepanel && !expandedHeader ? dismissPageAction : null}
      </ActionMenu>
      {!sidepanel && expandedHeader && dismissPageAction ? (
        <ActionMenu label={t("chat.morePageActions")} triggerRef={pageActionTrigger}>
          {dismissPageAction}
        </ActionMenu>
      ) : null}
      {!sidepanel && onSwitchToMiniHud ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label={t("chat.minimizeToMini")}
          data-tip={t("chat.minimize")}
          onClick={onSwitchToMiniHud}
        >
          <Minus size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
      {!sidepanel && onToggleMaximized ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label={maximized ? t("chat.restoreSizeLabel") : t("chat.maximizePanel")}
          data-tip={maximized ? t("chat.restoreSize") : t("chat.maximize")}
          aria-pressed={maximized === true}
          onClick={onToggleMaximized}
        >
          {maximized ? (
            <Minimize2 size={16} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Maximize2 size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      ) : null}
      {!sidepanel && onClose ? (
        <button
          type="button"
          className="wa-header-button"
          aria-label={t("chat.closeProduct", { product: PRODUCT_NAME })}
          data-tip={t("common.close")}
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
  return (
    <section
      className={`wa-chat-shell${sidepanel ? " is-sidepanel" : ""}${attachmentDrop.dragging ? " is-attachment-dragging" : ""}${providerNotConfigured ? " has-provider-onboarding" : ""}${showCompactStarters ? " has-compact-starters" : ""}`}
      aria-label={t("chat.dialogLabel", { product: PRODUCT_NAME })}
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
      {attachmentDrop.pending > 0 ? (
        <small className="wa-pdf-status" role="status">
          {t("attachments.pdf.pending")}
        </small>
      ) : null}
      {attachmentDrop.dragging ? <AttachmentDropOverlay /> : null}
      {!sidepanel && onSheetDrag ? (
        <button
          type="button"
          className="wa-sheet-handle"
          aria-label={t("chat.dragSheetHandle")}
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
              <Sparkles size={18} strokeWidth={1.75} aria-hidden="true" />
            </span>
          )}
          <h1 title={displayTitle}>
            {sidepanel ? (
              <button
                type="button"
                aria-label={t("chat.titleOpenHistory")}
                data-tip={t("chat.openHistoryShort")}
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
            providerNotConfigured && !extensionPaused && (onConnectModel || onOpenSettings) ? (
              <button
                type="button"
                className="wa-r9-run-state is-unconfigured is-clickable"
                onClick={onConnectModel ?? onOpenSettings}
              >
                <i aria-hidden="true" />
                {t("chat.unconfigured")}
              </button>
            ) : (
              <span
                className={`wa-r9-run-state${isManualLiveMode ? " is-live-session" : active.includes(status) ? " is-running" : ""}${awaitingApproval ? " is-approval" : ""}${recoveryPending ? " is-recovery" : ""}${extensionPaused ? " is-paused" : ""}${providerNotConfigured ? " is-unconfigured" : ""}`}
              >
                <i aria-hidden="true" />
                {extensionPaused
                  ? t("chat.paused")
                  : providerNotConfigured
                    ? t("chat.unconfigured")
                    : awaitingApproval
                      ? t("chat.waitingApproval")
                      : recoveryPending
                        ? t("chat.recoveryPending")
                        : isManualLiveMode
                          ? t("live.headerBadge")
                          : active.includes(status)
                            ? t("chat.running")
                            : t("chat.ready")}
                {extensionPaused && onResumeExtension ? (
                  <SidePanelButton
                    type="button"
                    aria-label={t("chat.resumeProduct", { product: PRODUCT_NAME })}
                    className="wa-r9-resume"
                    onClick={onResumeExtension}
                  >
                    {t("chat.resume")}
                  </SidePanelButton>
                ) : null}
              </span>
            )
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
          <span className="wa-selection-context-text">
            {t("chat.selectedContext", { text: selectionText })}
          </span>
          {onClearSelection ? (
            <button
              type="button"
              className="wa-selection-context-clear"
              data-tip={t("chat.clearSelectionContext")}
              aria-label={t("chat.clearSelectionContext")}
              onClick={onClearSelection}
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
      <MessageList
        compact={sidepanel}
        runStartedAt={runStartedAt}
        onTestRunSkill={onTestRunSkill}
        onPublishSkill={onPublishSkill}
        onRepairSkill={onRepairSkill}
        liveHandoffCardStates={liveHandoffCardStates}
        onAcceptLiveHandoff={onAcceptLiveHandoff}
        onDeclineLiveHandoff={onDeclineLiveHandoff}
        liveHandoffDisabled={liveHandoffDisabled || isManualLiveMode}
        emptyOverride={isManualLiveMode ? liveStage : undefined}
        footer={(() => {
          const approvalNode =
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
            ) : null;
          const liveNode = isManualLiveMode ? liveFooter : null;
          if (!approvalNode && !liveNode) return undefined;
          return (
            <>
              {approvalNode}
              {liveNode}
            </>
          );
        })()}
        onUserInputChange={onUserInputChange}
        conversationKey={conversationId}
        messages={messages}
        compactionFeedback={compactionFeedback}
        onRetryCompact={handleRetryCompact}
        onRegenerate={isManualLiveMode ? undefined : handleRegenerate}
        onToggleMessageCollapsed={onToggleMessageCollapsed}
        onDismissNotice={handleDismissNotice}
        onEdit={isManualLiveMode ? undefined : handleEdit}
        onFork={isManualLiveMode ? undefined : onFork}
        onQuoteReply={isManualLiveMode ? undefined : onQuoteReply}
        onLocateReference={onLocateReference}
        runStatus={status}
        pageUnavailable={pageUnavailable}
        completedTaskOrigin={completedTaskOrigin}
        speechPlayback={speechPlayback}
        onPreviewArtifact={onPreviewArtifact}
        onLoadArtifact={onLoadArtifact}
        onDownloadArtifact={onDownloadArtifact}
        followRequest={followRequest}
        searchTarget={searchTarget}
        streaming={isLiveRunning}
        stopping={stopping}
        {...(editorDisabled && isLiveRunning && onStop ? { onStop: handleStopClick } : {})}
        activity={recoveryPending || isManualLiveMode ? undefined : effectiveActivity}
        onOpenSettings={onOpenSettings}
        onConnectModel={onConnectModel}
        onManageStarterTemplates={onManageStarterTemplates}
        editStarterTemplatesInSettings={sidepanel}
        starterTemplates={starterTemplates}
        onSaveStarterTemplates={onSaveStarterTemplates}
        providerNotConfigured={providerNotConfigured}
        onEmptyPrompt={sendStarterPrompt}
      />
      {!providerNotConfigured && showCompactStarters && !(editorDisabled && !editorTransferring) ? (
        <div className="wa-compact-starters">
          {welcomeTemplates.map((template, index) => {
            const visual = starterTemplateVisual(template.label, template.prompt, index, t);
            const TemplateIcon = visual.icon;
            const identity = JSON.stringify([template.label, template.prompt]);
            const occurrence = welcomeTemplateOccurrences.get(identity) ?? 0;
            welcomeTemplateOccurrences.set(identity, occurrence + 1);
            return (
              <button
                key={JSON.stringify([identity, occurrence])}
                type="button"
                aria-label={visual.accessibleName}
                onClick={() => sendStarterPrompt(visual.displayPrompt)}
              >
                <TemplateIcon size={15} aria-hidden="true" />
                <span>{visual.displayLabel}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {/* R3-A/Q3: no separate "已停止" divider. Stop semantics live in the assistant trace chip
          (and RunList); when a stop happens before any output the composer simply re-enables. */}
      {recoveryPending ? (
        <div className="wa-recovery-prompt" role="alert">
          <div>
            <strong>{t("chat.recoveryTitle")}</strong>
            <span>{t("chat.recoveryDesc")}</span>
          </div>
          <div className="wa-recovery-actions">
            <button type="button" onClick={() => onResolveRecovery?.("discard")}>
              {t("chat.recoveryDiscard")}
            </button>
            {recoveryCanResume ? (
              <button type="button" onClick={() => onResolveRecovery?.("resume")}>
                {t("chat.recoveryResume")}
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
          onOpenLiveSettings={onOpenLiveSettings}
          onRetry={onRetryError}
          onDismiss={() => {
            setDismissedErrorKey(errorKey);
            onDismissError?.();
          }}
        />
      ) : null}

      {usage && usageLimits ? <UsageSummaryBar usage={usage} usageLimits={usageLimits} /> : null}
      {hasConversationProgress || recoveryPending || isManualLiveMode ? null : (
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
        {backgroundTabTasks.length > 0 ? (
          <div className="wa-bg-tab-tasks" role="status" aria-label={t("chat.background.tasks")}>
            {backgroundTabTasks.map((task) => (
              <div className="wa-bg-tab-task-row" key={task.id}>
                <span className="wa-bg-tab-task-dot" aria-hidden="true" />
                <span
                  className="wa-bg-tab-task-copy"
                  title={task.host || t("chat.background.unbound")}
                >
                  <span className="wa-bg-tab-task-label">
                    {task.channel === "a2a"
                      ? "A2A · "
                      : task.channel === "window"
                        ? t("chat.background.workWindow")
                        : task.channel === "remote"
                          ? t("chat.background.remote")
                          : ""}
                    {t(
                      `chat.background.${task.state ?? (task.status === "preparing" ? "preparing" : "working")}`,
                    )}
                  </span>
                  <span className="wa-bg-tab-task-host">
                    {task.host || t("chat.background.unbound")}
                  </span>
                </span>
                {(task.channel === "tab" ||
                  task.channel === "window" ||
                  ((task.channel === "a2a" || task.channel === "remote") &&
                    task.tabId === undefined)) &&
                onSelectConversation ? (
                  <button
                    type="button"
                    className="wa-bg-tab-task-btn"
                    onClick={() => onSelectConversation(task.sourceRunId)}
                  >
                    {t("chat.background.back")}
                  </button>
                ) : task.tabId !== undefined && onFocusBackgroundTabTask ? (
                  <button
                    type="button"
                    className="wa-bg-tab-task-btn"
                    onClick={() => onFocusBackgroundTabTask(task.tabId!)}
                  >
                    {t("chat.background.view")}
                  </button>
                ) : null}
                {onStopBackgroundTabTask ? (
                  <button
                    type="button"
                    className="wa-bg-tab-task-btn is-danger"
                    aria-label={`${t("chat.background.stop")} ${task.host}`}
                    onClick={() => onStopBackgroundTabTask(task.id)}
                  >
                    {t("chat.background.stop")}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {fallbackStop.open ? (
          <StopConfirmBar
            inputRef={fallbackStopInput}
            onCancel={fallbackStop.cancel}
            onConfirm={() =>
              void fallbackStop.confirm().catch((cause: unknown) =>
                pushChatToast({
                  kind: "error",
                  title: cause instanceof Error ? cause.message : t("chat.stopError"),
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
        {slashHelpOpen ? (
          <section className="wa-slash-help-sheet" aria-label={t("chat.slashHelpTitle")}>
            <header className="wa-slash-help-head">
              <strong>{t("chat.slashHelpTitle")}</strong>
              <button
                type="button"
                className="wa-slash-help-close"
                aria-label={t("common.close")}
                onClick={() => setSlashHelpOpen(false)}
              >
                <X size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </header>
            <ul className="wa-slash-help-list">
              {COMPOSER_SLASH_COMMANDS.filter((item) => !item.runningOnly || isLiveRunning).map(
                (item) => (
                  <li key={item.name}>
                    <button
                      type="button"
                      className="wa-slash-help-item"
                      onClick={() => {
                        setSlashHelpOpen(false);
                        void draftController
                          .setText(conversationId, `${item.name} `)
                          .catch(() => undefined);
                        setLocalFocusRequest((count) => count + 1);
                      }}
                    >
                      <span className="wa-slash-help-cmd">{item.name}</span>
                      <span className="wa-slash-help-desc">{t(item.descriptionKey)}</span>
                    </button>
                  </li>
                ),
              )}
            </ul>
          </section>
        ) : null}
        <div hidden={providerNotConfigured}>
          {isManualLiveMode && liveDock ? (
            <div className="wa-chat-live-dock-slot">{liveDock}</div>
          ) : (
            <>
              {beforeComposer && !(editorDisabled && !editorTransferring) ? (
                <div className="wa-chat-before-composer" inert={editorTransferring}>
                  {beforeComposer}
                </div>
              ) : null}
              {draftReady && !providerNotConfigured && sidepanel && targetChip ? (
                <div className="wa-r9-page-context">
                  {targetChip}
                  {sidebarChip}
                </div>
              ) : null}
              <div hidden={editorDisabled}>
                {(() => {
                  const queueStopped =
                    status === "completed" || status === "failed" || status === "aborted";
                  const queueCanSteer = active.includes(status);
                  return (
                    <MessageQueue
                      conversationId={conversationId}
                      stopped={queueStopped}
                      runningNext={runningQueued}
                      onRunNext={
                        queueStopped && activeRunId && onRunQueuedConversation
                          ? () => onRunQueuedConversation(activeRunId)
                          : undefined
                      }
                      items={queuedInstructions}
                      onSteer={queueCanSteer ? onSteerQueued : undefined}
                      onUpdate={onUpdateQueued}
                      onRemove={onRemoveQueued}
                      onReorder={onReorderQueue}
                    />
                  );
                })()}
                {pendingSteers.length > 0 && active.includes(status) ? (
                  <div
                    className={`wa-pending-steer-tray${pendingSteerExpanded ? " is-expanded" : ""}`}
                    role="status"
                    aria-label={t("chat.pendingSteerLabel")}
                  >
                    <div className="wa-pending-steer-head">
                      <span className="wa-pending-steer-title">
                        <Zap aria-hidden="true" size={12} />
                        <span>{t("chat.pendingSteerHeading")}</span>
                        {pendingSteers.length > 1 ? (
                          <span className="wa-pending-steer-count">{pendingSteers.length}</span>
                        ) : null}
                      </span>
                      <span className="wa-pending-steer-actions">
                        {pendingSteerExpandable ? (
                          <button
                            type="button"
                            className="wa-pending-steer-toggle"
                            aria-expanded={pendingSteerExpanded}
                            onClick={() => setPendingSteerExpanded((open) => !open)}
                          >
                            <span>
                              {pendingSteerExpanded
                                ? t("chat.pendingSteerCollapse")
                                : t("chat.pendingSteerExpand")}
                            </span>
                            {pendingSteerExpanded ? (
                              <ChevronUp aria-hidden="true" size={12} />
                            ) : (
                              <ChevronDown aria-hidden="true" size={12} />
                            )}
                          </button>
                        ) : null}
                        {onInterruptSteer &&
                        (status === "waiting_model" || status === "running") ? (
                          <button
                            type="button"
                            className="wa-pending-steer-interrupt"
                            onClick={onInterruptSteer}
                          >
                            {t("chat.pendingSteerInterrupt")}
                          </button>
                        ) : null}
                      </span>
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
                <div
                  className="wa-editor-transfer-status"
                  role="status"
                  aria-label={t("chat.transferringLabel")}
                >
                  <LoaderCircle size={14} aria-hidden="true" />
                  <span>{t("chat.transferringNotice")}</span>
                </div>
              ) : null}
              <div
                className="wa-chat-composer-content"
                hidden={editorDisabled && !editorTransferring}
                inert={editorTransferring}
              >
                <DraftComposerSlot
                  providerNotConfigured={providerNotConfigured}
                  onDraftReadyChange={setDraftReady}
                  focusRequest={(composerFocusRequest ?? 0) + localFocusRequest}
                  contextReferences={contextReferences}
                  onRemoveContextReference={onRemoveContextReference}
                  onPreviewAttachment={onPreviewArtifact}
                  disabled={Boolean(editorDisabled)}
                  pageUnavailable={pageUnavailable}
                  variant={sidepanel ? "sidepanel" : "page"}
                  onToggleLive={onToggleLive}
                  liveStatus={liveStatus}
                  liveConfigured={liveConfigured}
                  liveReadinessReason={liveReadinessReason}
                  onLoadArtifact={onLoadArtifact}
                  permission={permission}
                  modelControl={modelControl}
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
                    pushChatToast({ kind: "success", title: t("chat.exportSuccess", { format }) });
                  }}
                />
              </div>
            </>
          )}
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
