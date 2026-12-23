import { deriveConversationActivity } from "@duoflow/agent-core";
import {
  type AgentContextReference,
  type CanonicalMessage,
  type ConversationActivityState,
  DEFAULT_STARTER_TEMPLATES,
  type RunStatus,
  type StarterTemplate,
} from "@duoflow/contracts";
import {
  ArrowDown,
  ArrowUpRight,
  Check,
  ChevronUp,
  Copy,
  CornerUpLeft,
  Download,
  GitFork,
  Globe,
  Image as ImageIcon,
  Link2,
  Pencil,
  Quote,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Button, Dialog } from "../../platform/ui";
import type { ResolvedArtifact } from "../artifacts/service";
import { SpeechPlaybackButtons } from "../audio/SpeechPlaybackButtons";
import type { SpeechPlaybackController } from "../audio/use-speech-playback";
import {
  extractSkillDraftFromToolResult,
  SkillDraftCard,
  type SkillDraftCardData,
} from "../skill-recording/SkillDraftCard";
import {
  extractLiveHandoffProposalFromToolResult,
  type LiveHandoffProposalPayload,
  REQUEST_LIVE_HANDOFF_TOOL_NAME,
} from "../vision-stream/live-handoff";
import { CollapsibleAssistantContent } from "./CollapsibleAssistantContent";
import {
  CompactionBoundaryMarker,
  CompactionFeedback,
  type CompactionFeedbackState,
  ContextSummaryCard,
} from "./CompactionFeedback";
import { ConversationEmptyState } from "./ConversationEmptyState";
import { ConversationProgressRow } from "./ConversationProgressRow";
import { copyText } from "./conversation-download";
import { ErrorNotice } from "./ErrorNotice";
import { LiveHandoffCard, type LiveHandoffCardStatus } from "./LiveHandoffCard";
import { MessageArtifactPreview } from "./MessageArtifactPreview";
import {
  type ConversationScrollState,
  deriveReplyPresentation,
  formatMessageTime,
  formatSkillRecordingUserSummary,
  formatUserInputAnswerSummary,
  groupCompactDisplayMessages,
  loadPersistedScrollStates,
  MAX_CONVERSATION_SCROLL_STATES,
  MESSAGE_RENDER_BATCH,
  persistScrollStates,
  projectMessagesForDisplay,
  replyCopyText,
  SHORT_TIME_FORMATTER,
  scrollMessageListToBottom,
  shouldShowAssistantTrace,
} from "./message-list-projection";
import { SafeMarkdown } from "./SafeMarkdown";
import { Trace } from "./Trace";
import { toolOutputSourceLabel } from "./tool-presentation";
import { UserInputCard, type UserInputChange } from "./UserInputCard";
import { ReplySelectionPopover, useReplySelection } from "./use-reply-selection";

export type MessageActionResult = Promise<boolean | undefined> | boolean | undefined;

export interface SubsequentDialogueImpact {
  /** Whether regenerating or saving edits from this message discards later conversation turns/replies. */
  hasSubsequentDialogue: boolean;
  /** Number of visible subsequent conversation messages (user turns & assistant replies) that will be discarded. */
  subsequentCount: number;
  /** Number of subsequent user turns that will be discarded. */
  subsequentUserTurns: number;
}

/**
 * Compute whether regenerating or saving an edited message will discard later conversation content
 * beyond the current turn. Mirrors backend truncation in `AgentWorkflow.restartConversation`:
 * - For an assistant reply: any later user turn or later visible assistant reply counts as subsequent dialogue.
 * - For a user message: only later user turns (and everything after the first later user turn) count as
 *   subsequent dialogue — regenerating/editing the latest user turn only replaces its own reply.
 */
export function computeSubsequentDialogueImpact(
  messages: readonly CanonicalMessage[],
  targetMessage: CanonicalMessage,
): SubsequentDialogueImpact {
  const targetIndex = messages.findIndex((item) => item.id === targetMessage.id);
  if (targetIndex < 0) {
    return { hasSubsequentDialogue: false, subsequentCount: 0, subsequentUserTurns: 0 };
  }
  const trailing = messages.slice(targetIndex + 1);
  if (trailing.length === 0) {
    return { hasSubsequentDialogue: false, subsequentCount: 0, subsequentUserTurns: 0 };
  }

  const isVisibleDialogueMessage = (msg: CanonicalMessage): boolean => {
    if (
      msg.kind === "notice" ||
      msg.contextSummary ||
      msg.role === "system" ||
      msg.role === "tool"
    ) {
      return false;
    }
    if (msg.role === "user") return true;
    return Boolean(msg.content.trim() || msg.artifactIds.length > 0);
  };

  if (targetMessage.role === "user") {
    const nextUserOffset = trailing.findIndex(
      (msg) => msg.role === "user" && msg.kind !== "notice" && !msg.contextSummary,
    );
    if (nextUserOffset < 0) {
      return { hasSubsequentDialogue: false, subsequentCount: 0, subsequentUserTurns: 0 };
    }
    const afterCurrentTurn = trailing.slice(nextUserOffset);
    let subsequentUserTurns = 0;
    let subsequentCount = 0;
    for (const msg of afterCurrentTurn) {
      if (!isVisibleDialogueMessage(msg)) continue;
      subsequentCount += 1;
      if (msg.role === "user") subsequentUserTurns += 1;
    }
    return {
      hasSubsequentDialogue: subsequentCount > 0,
      subsequentCount,
      subsequentUserTurns,
    };
  }

  let subsequentUserTurns = 0;
  let subsequentCount = 0;
  for (const msg of trailing) {
    if (!isVisibleDialogueMessage(msg)) continue;
    subsequentCount += 1;
    if (msg.role === "user") subsequentUserTurns += 1;
  }
  return {
    hasSubsequentDialogue: subsequentCount > 0,
    subsequentCount,
    subsequentUserTurns,
  };
}

export interface MessageListProps {
  compact?: boolean;
  footer?: ReactNode;
  runStartedAt?: number | undefined;
  compactionFeedback?: CompactionFeedbackState | undefined;
  onRetryCompact?: ((mode: "normal" | "super") => void) | undefined;
  onUserInputChange?: UserInputChange | undefined;
  messages: CanonicalMessage[];
  conversationKey?: string | undefined;
  onRegenerate?: ((message: CanonicalMessage) => MessageActionResult) | undefined;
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
  onEmptyPrompt?: ((prompt: string) => void) | undefined;
  starterTemplates?: readonly StarterTemplate[] | undefined;
  onSaveStarterTemplates?: ((templates: StarterTemplate[]) => Promise<void>) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onConnectModel?: (() => void) | undefined;
  onManageStarterTemplates?: (() => void) | undefined;
  editStarterTemplatesInSettings?: boolean;
  /** 未配置时快捷项改为打开设置而不是直接发送。 */
  providerNotConfigured?: boolean | undefined;
  followRequest?: number | undefined;
  searchTarget?: { messageId: CanonicalMessage["id"]; request: number } | undefined;
  streaming?: boolean | undefined;
  stopping?: boolean | undefined;
  /** R7/P3: the only stop entry on a read-only follow surface (its composer is replaced). */
  onStop?: (() => void) | undefined;
  activity?: ConversationActivityState | undefined;
  onTestRunSkill?: ((skill: SkillDraftCardData) => void) | undefined;
  onPublishSkill?: ((skill: SkillDraftCardData) => Promise<boolean>) | undefined;
  onRepairSkill?: ((skill: SkillDraftCardData) => void) | undefined;
  liveHandoffCardStates?:
    | Record<string, { status: LiveHandoffCardStatus; error?: string | undefined }>
    | undefined;
  onAcceptLiveHandoff?:
    | ((proposal: LiveHandoffProposalPayload) => void | Promise<void>)
    | undefined;
  onDeclineLiveHandoff?:
    | ((proposal: LiveHandoffProposalPayload) => void | Promise<void>)
    | undefined;
  liveHandoffDisabled?: boolean | undefined;
  onQuoteReply?: ((quote: { messageId: CanonicalMessage["id"]; text: string }) => void) | undefined;
  onLocateReference?: ((reference: AgentContextReference) => void) | undefined;
  runStatus?: RunStatus | undefined;
  pageUnavailable?: boolean | undefined;
  emptyOverride?: ReactNode;
}

export const MessageList = memo(function MessageList({
  compact = false,
  footer,
  runStartedAt,
  onUserInputChange,
  messages,
  conversationKey = "default",
  onRegenerate,
  onToggleMessageCollapsed,
  onDismissNotice,
  onEdit,
  onFork,
  speechPlayback,
  onPreviewArtifact,
  onLoadArtifact,
  onDownloadArtifact,
  onEmptyPrompt,
  starterTemplates = DEFAULT_STARTER_TEMPLATES,
  onSaveStarterTemplates,
  onOpenSettings,
  onConnectModel = onOpenSettings,
  onManageStarterTemplates,
  editStarterTemplatesInSettings = false,
  providerNotConfigured,
  followRequest,
  searchTarget,
  streaming = false,
  stopping = false,
  onStop,
  activity,
  onTestRunSkill,
  onPublishSkill,
  onRepairSkill,
  liveHandoffCardStates,
  onAcceptLiveHandoff,
  onDeclineLiveHandoff,
  liveHandoffDisabled,
  compactionFeedback,
  onRetryCompact,
  completedTaskOrigin,
  onQuoteReply,
  onLocateReference,
  runStatus,
  pageUnavailable = false,
  emptyOverride,
}: MessageListProps) {
  const [editingId, setEditingId] = useState<string>();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const [copiedId, setCopiedId] = useState<string>();
  const [copyFailedId, setCopyFailedId] = useState<string>();
  const [draft, setDraft] = useState("");
  const [editingPending, setEditingPending] = useState(false);
  const [editError, setEditError] = useState<string>();
  const [pendingTruncateConfirm, setPendingTruncateConfirm] = useState<
    | {
        kind: "regenerate";
        message: CanonicalMessage;
        impact: SubsequentDialogueImpact;
      }
    | {
        kind: "edit";
        message: CanonicalMessage;
        content: string;
        impact: SubsequentDialogueImpact;
      }
    | undefined
  >();
  useEffect(() => {
    void conversationKey;
    setPendingTruncateConfirm(undefined);
  }, [conversationKey]);
  useEffect(() => {
    if (streaming || stopping) {
      setPendingTruncateConfirm(undefined);
    }
  }, [streaming, stopping]);

  const commitEdit = useCallback(
    (message: CanonicalMessage, content: string) => {
      if (!content || editingPending) return;
      setEditingPending(true);
      setEditError(undefined);
      void Promise.resolve(onEdit?.(message, content))
        .then((accepted) => {
          if (accepted !== false) {
            setEditingId(undefined);
            setEditError(undefined);
          } else {
            // Keep the editor open (userscript parity); the concrete failure
            // is surfaced by the run error bar next to the composer.
            setEditError("保存失败，请查看错误提示后重试");
          }
        })
        .catch((cause: unknown) => {
          setEditError(
            cause instanceof Error && cause.message.trim()
              ? cause.message
              : "保存失败，请查看错误提示后重试",
          );
        })
        .finally(() => setEditingPending(false));
    },
    [editingPending, onEdit],
  );
  const [dismissingNoticeIds, setDismissingNoticeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const handleDismissNotice = useCallback(
    (message: CanonicalMessage) => {
      if (!onDismissNotice) return;
      setDismissingNoticeIds((current) => {
        if (current.has(message.id)) return current;
        const next = new Set(current);
        next.add(message.id);
        return next;
      });
      void Promise.resolve(onDismissNotice(message)).finally(() => {
        setDismissingNoticeIds((current) => {
          if (!current.has(message.id)) return current;
          const next = new Set(current);
          next.delete(message.id);
          return next;
        });
      });
    },
    [onDismissNotice],
  );
  const latestErrorNoticeId = useMemo(() => {
    const last = messages.at(-1);
    return last?.kind === "notice" && last.noticeLevel === "error" ? last.id : undefined;
  }, [messages]);
  const lastUserMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === "user" && message.content),
    [messages],
  );
  const streamingAssistantId = useMemo(() => {
    if (!streaming) return undefined;
    const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
    for (let index = messages.length - 1; index > lastUserIndex; index -= 1) {
      if (messages[index]?.role === "assistant") return messages[index]?.id;
    }
    return undefined;
  }, [messages, streaming]);
  const replyPresentation = useMemo(
    () => deriveReplyPresentation(messages, streamingAssistantId),
    [messages, streamingAssistantId],
  );
  const speakingId = speechPlayback?.state?.id;
  const stopSpeech = speechPlayback?.stop;
  useEffect(() => {
    if (speakingId && speakingId !== "selection" && !messages.some(({ id }) => id === speakingId))
      stopSpeech?.();
  }, [messages, speakingId, stopSpeech]);
  const [, setScrollRevision] = useState(0);
  const [highlightedMessageId, setHighlightedMessageId] = useState<CanonicalMessage["id"]>();
  const [localJumpTarget, setLocalJumpTarget] = useState<
    { messageId: CanonicalMessage["id"]; request: number } | undefined
  >();
  const [animatedMessageIds, setAnimatedMessageIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [scrollButtonVisible, setScrollButtonVisible] = useState(false);
  const [scrollButtonRendered, setScrollButtonRendered] = useState(false);
  const [newMessageCount, setNewMessageCount] = useState(0);
  const [streamingHasNewContent, setStreamingHasNewContent] = useState(false);
  const scrollWrapRef = useRef<HTMLDivElement>(null);
  const scrollBoundaryRef = useRef<HTMLDivElement>(null);
  const { replySelection, setReplySelection } = useReplySelection({
    scrollWrapRef,
    scrollBoundaryRef,
    conversationKey,
    onQuoteReply,
  });
  const localJumpCounterRef = useRef(0);
  const locateLocalMessage = useCallback((messageId: CanonicalMessage["id"]) => {
    localJumpCounterRef.current += 1;
    setLocalJumpTarget({ messageId, request: localJumpCounterRef.current });
  }, []);
  const scrollButtonExitTimer = useRef<number | undefined>(undefined);
  /** Bounded LRU: one entry per visited conversation, oldest evicted first. */
  const conversationScrollStates = useRef<Map<string, ConversationScrollState> | null>(null);
  if (conversationScrollStates.current === null) {
    conversationScrollStates.current = loadPersistedScrollStates();
  }
  const scrollStatesMap = conversationScrollStates.current;
  const scrollPersistTimer = useRef<number | undefined>(undefined);
  const schedulePersistScrollStates = useCallback(() => {
    window.clearTimeout(scrollPersistTimer.current);
    scrollPersistTimer.current = window.setTimeout(() => {
      scrollPersistTimer.current = undefined;
      persistScrollStates(scrollStatesMap);
    }, 150);
  }, [scrollStatesMap]);
  useEffect(
    () => () => {
      window.clearTimeout(scrollPersistTimer.current);
      persistScrollStates(scrollStatesMap);
    },
    [scrollStatesMap],
  );
  const pendingRestoreConversation = useRef<string | undefined>(conversationKey);
  const messageCountRef = useRef(messages.length);
  messageCountRef.current = messages.length;
  const pendingScrollAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const arrivalTracker = useRef({
    conversationKey,
    ids: new Set(messages.map(({ id }) => id)),
  });
  const arrivalTimer = useRef<number | undefined>(undefined);
  const detachedStreamingMessage = useRef(false);
  const latestMessage = messages.at(-1);
  const transcriptKey = `${messages[0]?.id ?? "empty"}:${latestMessage?.id ?? "empty"}:${messages.length}`;
  const [renderWindow, setRenderWindow] = useState({
    key: transcriptKey,
    count: MESSAGE_RENDER_BATCH,
  });
  useEffect(() => {
    const tracker = arrivalTracker.current;
    if (tracker.conversationKey !== conversationKey) {
      tracker.conversationKey = conversationKey;
      tracker.ids = new Set(messages.map(({ id }) => id));
      setAnimatedMessageIds(new Set());
      setNewMessageCount(0);
      setStreamingHasNewContent(false);
      detachedStreamingMessage.current = false;
      return;
    }

    const nextIds = new Set(messages.map(({ id }) => id));
    const lastKnownIndex = messages.reduce(
      (last, message, index) => (tracker.ids.has(message.id) ? index : last),
      -1,
    );
    const arrivedIds = messages
      .filter((message, index) => !tracker.ids.has(message.id) && index > lastKnownIndex)
      .map(({ id }) => id);
    tracker.ids = nextIds;
    const scrollState = scrollStatesMap.get(conversationKey);
    const detached = scrollState !== undefined && !scrollState.following;
    if (detached && arrivedIds.length > 0) {
      const countableArrivals = arrivedIds.filter((id) => id !== streamingAssistantId).length;
      if (countableArrivals > 0) {
        setNewMessageCount((count) => count + countableArrivals);
      }
      if (streamingAssistantId && arrivedIds.includes(streamingAssistantId)) {
        setStreamingHasNewContent(true);
      }
    }
    if (detached && streamingAssistantId) {
      setStreamingHasNewContent(true);
    }
    if (!streamingAssistantId && detachedStreamingMessage.current) {
      if (detached) setNewMessageCount((count) => count + 1);
      setStreamingHasNewContent(false);
    }
    detachedStreamingMessage.current = Boolean(detached && streamingAssistantId);
    if (arrivedIds.length === 0 || lastKnownIndex < 0) return;

    setAnimatedMessageIds((current) => new Set([...current, ...arrivedIds]));
    window.clearTimeout(arrivalTimer.current);
    arrivalTimer.current = window.setTimeout(() => {
      setAnimatedMessageIds(new Set());
      arrivalTimer.current = undefined;
    }, 280);
  }, [conversationKey, messages, scrollStatesMap, streamingAssistantId]);

  useEffect(() => () => window.clearTimeout(arrivalTimer.current), []);
  const configuredVisibleCount =
    renderWindow.key === transcriptKey ? renderWindow.count : MESSAGE_RENDER_BATCH;
  const leadingSummary = messages[0]?.contextSummary ? messages[0] : undefined;
  const transcript = leadingSummary ? messages.slice(1) : messages;
  const effectiveJumpTarget = useMemo(() => {
    if (!localJumpTarget) return searchTarget;
    if (!searchTarget) return localJumpTarget;
    return localJumpTarget;
  }, [localJumpTarget, searchTarget]);
  const lastSearchRequestRef = useRef(searchTarget?.request);
  useEffect(() => {
    if (searchTarget && searchTarget.request !== lastSearchRequestRef.current) {
      lastSearchRequestRef.current = searchTarget.request;
      setLocalJumpTarget(undefined);
    }
  }, [searchTarget]);
  const targetIndex = effectiveJumpTarget
    ? transcript.findIndex(({ id }) => id === effectiveJumpTarget.messageId)
    : -1;
  const visibleCount =
    targetIndex < 0
      ? configuredVisibleCount
      : Math.max(configuredVisibleCount, transcript.length - targetIndex);
  const visibleStart = Math.max(0, transcript.length - visibleCount);
  const visibleMessages = useMemo(
    () => [...(leadingSummary ? [leadingSummary] : []), ...transcript.slice(visibleStart)],
    [leadingSummary, transcript, visibleStart],
  );
  const renderedMessages = useMemo(
    () => projectMessagesForDisplay(visibleMessages),
    [visibleMessages],
  );
  const displayEntries = useMemo(
    () =>
      groupCompactDisplayMessages(
        renderedMessages,
        compact,
        streamingAssistantId,
        Boolean(onTestRunSkill && onPublishSkill),
      ),
    [renderedMessages, compact, streamingAssistantId, onTestRunSkill, onPublishSkill],
  );
  // In normal compaction mode, projectHistoryForDisplay hoists the summary card to index 0
  // above the retained recent tail. Render a lightweight boundary marker right after
  // sourceLastMessageId so users immediately see the compaction divider at the bottom.
  const trailingCompactionAfterId = useMemo(() => {
    if (
      !leadingSummary?.contextSummary ||
      leadingSummary.contextSummary.mode !== "normal" ||
      renderedMessages.length <= 1
    ) {
      return undefined;
    }
    const sourceLastId = leadingSummary.contextSummary.sourceLastMessageId;
    if (!sourceLastId) return undefined;
    const renderedIds = new Set(renderedMessages.map(({ message }) => message.id));
    if (renderedIds.has(sourceLastId)) return sourceLastId;
    const sourceIndex = visibleMessages.findIndex((item) => item.id === sourceLastId);
    if (sourceIndex < 0) return undefined;
    for (let index = sourceIndex - 1; index >= 0; index -= 1) {
      const candidate = visibleMessages[index];
      if (candidate && candidate.contextSummary === undefined && renderedIds.has(candidate.id)) {
        return candidate.id;
      }
    }
    return undefined;
  }, [leadingSummary, renderedMessages, visibleMessages]);

  let activeScrollState = scrollStatesMap.get(conversationKey);
  if (!activeScrollState) {
    activeScrollState = { scrollTop: 0, following: true };
    scrollStatesMap.set(conversationKey, activeScrollState);
  } else {
    // Re-insert on access so Map insertion order doubles as LRU order.
    scrollStatesMap.delete(conversationKey);
    scrollStatesMap.set(conversationKey, activeScrollState);
  }
  while (scrollStatesMap.size > MAX_CONVERSATION_SCROLL_STATES) {
    const oldest = scrollStatesMap.keys().next().value;
    if (oldest === undefined) break;
    scrollStatesMap.delete(oldest);
  }
  const isFollowing = activeScrollState.following;
  useLayoutEffect(() => {
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    const restoredTop = activeScrollState.following
      ? boundary.scrollHeight
      : activeScrollState.scrollTop;
    setScrollButtonVisible(boundary.scrollHeight - restoredTop - boundary.clientHeight > 120);
  }, [activeScrollState]);
  useLayoutEffect(() => {
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    if (
      compactionFeedback?.status !== "failed" &&
      !latestMessage?.contextSummary &&
      !trailingCompactionAfterId
    ) {
      boundary.style.removeProperty("--wa-compaction-toast-space");
      return;
    }
    const surface = boundary.closest(".wa-chat-shell, .wa-inline-agent");
    const toast = surface?.querySelector<HTMLElement>(".wa-page-toasts");
    const measure = () => {
      const height = toast?.isConnected ? toast.getBoundingClientRect().height : 0;
      boundary.style.setProperty("--wa-compaction-toast-space", `${height ? height + 20 : 0}px`);
      if (isFollowing) scrollMessageListToBottom(boundary, false);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    if (toast) observer?.observe(toast);
    return () => observer?.disconnect();
  }, [
    compactionFeedback?.status,
    latestMessage?.contextSummary,
    trailingCompactionAfterId,
    isFollowing,
  ]);
  const activityProjection = useMemo(
    () =>
      deriveConversationActivity({
        ...(activity === undefined ? {} : { activity }),
        streaming,
        stopping,
      }),
    [activity, streaming, stopping],
  );
  const showConversationProgress =
    compactionFeedback?.status !== "pending" &&
    activityProjection.active &&
    activityProjection.phase !== "completed" &&
    activityProjection.phase !== "failed";
  const { locale, t } = useI18n();
  const progressDetail = useMemo(
    () =>
      activityProjection.detail ||
      (activityProjection.phase === "streaming" ? t("activity.fallback.streaming") : ""),
    [activityProjection, t],
  );
  const progressKey = showConversationProgress
    ? `${activityProjection.phase}:${progressDetail}`
    : "";
  const progressElapsedLabel = ["requesting", "waiting", "retrying", "approval"].includes(
    activityProjection.phase,
  )
    ? "已等待"
    : "已用";

  useEffect(() => {
    window.clearTimeout(scrollButtonExitTimer.current);
    if (scrollButtonVisible) {
      setScrollButtonRendered(true);
      return;
    }
    if (scrollButtonRendered) {
      scrollButtonExitTimer.current = window.setTimeout(() => {
        setScrollButtonRendered(false);
        scrollButtonExitTimer.current = undefined;
      }, 120);
    }
    return () => window.clearTimeout(scrollButtonExitTimer.current);
  }, [scrollButtonRendered, scrollButtonVisible]);

  useLayoutEffect(() => {
    pendingRestoreConversation.current = conversationKey;
    const state = scrollStatesMap.get(conversationKey);
    return () => {
      const boundary = scrollBoundaryRef.current;
      if (
        boundary &&
        state &&
        messageCountRef.current > 0 &&
        pendingRestoreConversation.current !== conversationKey
      ) {
        state.scrollTop = boundary.scrollTop;
        const distanceFromBottom =
          boundary.scrollHeight - boundary.scrollTop - boundary.clientHeight;
        state.following = distanceFromBottom <= 40;
      }
      persistScrollStates(scrollStatesMap);
    };
  }, [conversationKey, scrollStatesMap]);

  useLayoutEffect(() => {
    if (pendingRestoreConversation.current !== conversationKey) return;
    if (messages.length === 0) return;
    const boundary = scrollBoundaryRef.current;
    const state = scrollStatesMap.get(conversationKey);
    if (!boundary || !state) return;
    const targetTop = state.following ? boundary.scrollHeight : state.scrollTop;
    boundary.scrollTop = targetTop;
    pendingRestoreConversation.current = undefined;
    setScrollButtonVisible(
      boundary.scrollHeight - boundary.scrollTop - boundary.clientHeight > 120,
    );
  }, [conversationKey, messages.length, scrollStatesMap]);

  useEffect(() => {
    if (!editingId) return;
    const editor = editorRef.current;
    if (!editor) return;
    const state = scrollStatesMap.get(conversationKey);
    if (state) state.following = false;
    if (typeof editor.scrollIntoView === "function") {
      editor.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    editor.focus({ preventScroll: true });
    const end = editor.value.length;
    try {
      editor.setSelectionRange(end, end);
    } catch {
      // Ignore selection errors on detached elements.
    }
  }, [conversationKey, editingId, scrollStatesMap]);

  const wasStreamingRef = useRef(streaming);
  const hasFooter = Boolean(footer);
  const wasFooterVisibleRef = useRef(hasFooter);

  useLayoutEffect(() => {
    const justFinishedStreaming = wasStreamingRef.current && !streaming;
    const footerJustAppeared = !wasFooterVisibleRef.current && hasFooter;
    wasStreamingRef.current = streaming;
    wasFooterVisibleRef.current = hasFooter;
    if ((!latestMessage && !hasFooter) || !activeScrollState.following) return;
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    const snapToBottom = () => {
      if (!activeScrollState.following) return;
      boundary.scrollTop = boundary.scrollHeight;
      activeScrollState.scrollTop = boundary.scrollTop;
    };
    snapToBottom();
    if (!justFinishedStreaming && !footerJustAppeared) return;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      snapToBottom();
      raf2 = window.requestAnimationFrame(snapToBottom);
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [activeScrollState, hasFooter, latestMessage, streaming]);

  useEffect(() => {
    const boundary = scrollBoundaryRef.current;
    if (!boundary || typeof document === "undefined") return;
    const onSelectionChange = () => {
      if (!activeScrollState.following) return;
      const rootNode = boundary.getRootNode();
      const shadowSelection =
        rootNode instanceof ShadowRoot &&
        typeof (rootNode as ShadowRoot & { getSelection?: () => Selection | null }).getSelection ===
          "function"
          ? (rootNode as ShadowRoot & { getSelection: () => Selection | null }).getSelection()
          : null;
      const selection = shadowSelection ?? document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      const anchorNode = selection.anchorNode;
      if (anchorNode && boundary.contains(anchorNode)) {
        activeScrollState.following = false;
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [activeScrollState]);

  useEffect(() => {
    void messages.length;
    const boundary = scrollBoundaryRef.current;
    if (!boundary || typeof ResizeObserver === "undefined") return;
    let lastWidth = boundary.clientWidth;
    let lastHeight = boundary.clientHeight;
    let lastScrollHeight = boundary.scrollHeight;
    const observer = new ResizeObserver(() => {
      const nextWidth = boundary.clientWidth;
      const nextHeight = boundary.clientHeight;
      const nextScrollHeight = boundary.scrollHeight;
      if (
        nextWidth === lastWidth &&
        nextHeight === lastHeight &&
        nextScrollHeight === lastScrollHeight
      ) {
        return;
      }
      lastWidth = nextWidth;
      lastHeight = nextHeight;
      lastScrollHeight = nextScrollHeight;
      if (!activeScrollState.following) return;
      boundary.scrollTop = boundary.scrollHeight;
      activeScrollState.scrollTop = boundary.scrollTop;
    });
    observer.observe(boundary);
    const listElement = boundary.querySelector<HTMLElement>(".wa-message-list");
    if (listElement) observer.observe(listElement);
    return () => observer.disconnect();
  }, [activeScrollState, messages.length]);

  useEffect(() => {
    if (!progressKey || !activeScrollState.following) return;
    const boundary = scrollBoundaryRef.current;
    if (boundary) {
      boundary.scrollTop = boundary.scrollHeight;
      activeScrollState.scrollTop = boundary.scrollTop;
    }
  }, [activeScrollState, progressKey]);

  const lastHandledFollowRequest = useRef<number | undefined>(followRequest);
  useEffect(() => {
    if (followRequest === undefined) return;
    if (followRequest === lastHandledFollowRequest.current) return;
    lastHandledFollowRequest.current = followRequest;
    activeScrollState.following = true;
    const boundary = scrollBoundaryRef.current;
    if (boundary) {
      scrollMessageListToBottom(boundary, !streaming);
      activeScrollState.scrollTop = boundary.scrollTop;
    }
    schedulePersistScrollStates();
    setScrollRevision((current) => current + 1);
  }, [activeScrollState, followRequest, schedulePersistScrollStates, streaming]);

  useLayoutEffect(() => {
    const anchor = pendingScrollAnchor.current;
    const boundary = scrollBoundaryRef.current;
    if (!anchor || !boundary) return;
    boundary.scrollTop = anchor.top + Math.max(0, boundary.scrollHeight - anchor.height);
    pendingScrollAnchor.current = undefined;
  });

  useLayoutEffect(() => {
    if (!effectiveJumpTarget || targetIndex < 0) return;
    const boundary = scrollBoundaryRef.current;
    if (!boundary) return;
    const target = [...boundary.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (element) => element.dataset.messageId === effectiveJumpTarget.messageId,
    );
    if (!target) return;
    activeScrollState.following = false;
    boundary.scrollTop = Math.max(
      0,
      target.offsetTop - Math.max(0, (boundary.clientHeight - target.offsetHeight) / 2),
    );
    activeScrollState.scrollTop = boundary.scrollTop;
    setScrollRevision((current) => current + 1);
    setHighlightedMessageId(effectiveJumpTarget.messageId);
    const timer = window.setTimeout(() => setHighlightedMessageId(undefined), 1_600);
    return () => window.clearTimeout(timer);
  }, [activeScrollState, effectiveJumpTarget, targetIndex]);

  return (
    <div ref={scrollWrapRef} className="wa-message-scroll-wrap">
      <div
        ref={scrollBoundaryRef}
        className="wa-message-scroll"
        data-testid="message-scroll-boundary"
        onScroll={(event) => {
          setReplySelection(undefined);
          if (messages.length === 0 || pendingRestoreConversation.current === conversationKey) {
            return;
          }
          const boundary = event.currentTarget;
          const distanceFromBottom =
            boundary.scrollHeight - boundary.scrollTop - boundary.clientHeight;
          const following = distanceFromBottom <= 40;
          setScrollButtonVisible((visible) =>
            visible ? distanceFromBottom > 40 : distanceFromBottom > 120,
          );
          activeScrollState.scrollTop = boundary.scrollTop;
          if (activeScrollState.following !== following) {
            activeScrollState.following = following;
            setScrollRevision((current) => current + 1);
          }
          schedulePersistScrollStates();
        }}
      >
        {messages.length === 0 && !showConversationProgress && !footer ? (
          emptyOverride ? (
            <>{emptyOverride}</>
          ) : (
            <ConversationEmptyState
              providerNotConfigured={providerNotConfigured}
              editStarterTemplatesInSettings={editStarterTemplatesInSettings}
              pageUnavailable={pageUnavailable}
              starterTemplates={starterTemplates}
              onConnectModel={onConnectModel}
              onManageStarterTemplates={onManageStarterTemplates}
              onSaveStarterTemplates={onSaveStarterTemplates}
              onEmptyPrompt={onEmptyPrompt}
            />
          )
        ) : (
          <>
            {visibleStart > 0 ? (
              <div className="wa-history-load-row">
                <button
                  type="button"
                  className="wa-history-load"
                  aria-label={`加载更早消息（${visibleStart}）`}
                  onClick={() => {
                    const boundary = scrollBoundaryRef.current;
                    if (boundary) {
                      pendingScrollAnchor.current = {
                        height: boundary.scrollHeight,
                        top: boundary.scrollTop,
                      };
                    }
                    setRenderWindow({
                      key: transcriptKey,
                      count: visibleCount + MESSAGE_RENDER_BATCH,
                    });
                  }}
                >
                  <ChevronUp aria-hidden="true" size={12} strokeWidth={2.25} />
                  <span>
                    加载更早消息<span className="wa-history-load-count">（{visibleStart}）</span>
                  </span>
                </button>
              </div>
            ) : null}
            <ol className="wa-message-list">
              {displayEntries.map(({ message, toolResults, mergedTrace }) => {
                const messageStreaming = mergedTrace
                  ? mergedTrace.streaming
                  : message.id === streamingAssistantId;
                const assistantTraceVisible = mergedTrace
                  ? true
                  : message.role === "assistant" &&
                    shouldShowAssistantTrace(message, messageStreaming);
                const artifactIds = [
                  ...message.artifactIds,
                  ...toolResults.flatMap((result) => result.artifactIds),
                ];
                const replySteps = replyPresentation.stepsByBarId.get(message.id);
                const replyBarText = replySteps ? replyCopyText(replySteps) : message.content;
                const speechId = replySteps?.[0]?.id ?? message.id;
                // R3-A/Q4: editing or regenerating truncates everything after the message, so both
                // need a finished run (userscript parity: "请先停止任务").
                const editLocked = streaming || stopping;
                const isEditingThis = editingId === message.id;
                const editorRemainingIndex = isEditingThis
                  ? messages.findIndex((item) => item.id === message.id)
                  : -1;
                const editorRemaining =
                  editorRemainingIndex < 0 ? 0 : messages.length - editorRemainingIndex - 1;
                const truncateImpact =
                  message.role === "user" || message.role === "assistant"
                    ? computeSubsequentDialogueImpact(messages, message)
                    : undefined;
                const isLatestErrorNotice =
                  message.kind === "notice" &&
                  message.noticeLevel === "error" &&
                  message.id === latestErrorNoticeId &&
                  !streaming;
                const item = message.contextSummary ? (
                  <li className="wa-summary-entry">
                    <ContextSummaryCard message={message} />
                  </li>
                ) : message.kind === "notice" ? (
                  <li
                    className={`wa-message-notice is-${message.noticeLevel ?? "info"}${
                      message.noticeLevel === "error" && !isLatestErrorNotice
                        ? " is-historical"
                        : ""
                    }`}
                    role={message.noticeLevel === "error" ? "alert" : "status"}
                  >
                    {message.userInput ? (
                      <UserInputCard message={message} onChange={onUserInputChange} />
                    ) : message.noticeLevel === "error" ? (
                      <ErrorNotice
                        message={message}
                        latest={isLatestErrorNotice}
                        onRetry={
                          lastUserMessage && onEdit
                            ? () => onEdit(lastUserMessage, lastUserMessage.content)
                            : undefined
                        }
                        onEditResend={
                          lastUserMessage && onEdit
                            ? () => {
                                setEditingId(lastUserMessage.id);
                                setDraft(lastUserMessage.content);
                              }
                            : undefined
                        }
                        onOpenSettings={onOpenSettings}
                        onDismiss={onDismissNotice ? () => onDismissNotice(message) : undefined}
                      />
                    ) : (
                      <div className={`wa-notice-body${onDismissNotice ? " has-dismiss" : ""}`}>
                        <span className="wa-notice-text">{message.content}</span>
                        {onDismissNotice ? (
                          <button
                            type="button"
                            className="wa-notice-dismiss"
                            aria-label={t("chat.noticeDismiss")}
                            title={t("chat.noticeDismiss")}
                            disabled={dismissingNoticeIds.has(message.id)}
                            onClick={() => handleDismissNotice(message)}
                          >
                            <X size={14} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                    )}
                  </li>
                ) : (
                  <li
                    data-message-id={message.id}
                    className={`wa-message wa-message-${message.role}${
                      message.kind === "background-tab-outcome" ? " wa-message-background-task" : ""
                    }${message.id === highlightedMessageId ? " wa-search-hit" : ""}${
                      animatedMessageIds.has(message.id) ? " wa-message-new" : ""
                    }${
                      assistantTraceVisible &&
                      !messageStreaming &&
                      !message.content &&
                      artifactIds.length === 0
                        ? " wa-message-trace-only"
                        : ""
                    }`}
                    key={message.id}
                  >
                    {message.role === "user" &&
                    message.references &&
                    message.references.length > 0 ? (
                      <section
                        className="wa-user-quote-row"
                        aria-label={t("chat.quoteTag.listAria")}
                      >
                        {message.references.map((refItem) => {
                          const snippet =
                            refItem.text?.trim() || refItem.label?.trim() || refItem.url || "";
                          if (!snippet) return null;
                          const isReply = refItem.kind === "reply";
                          const sourceMessageId = refItem.sourceMessageId;
                          const targetUrl = refItem.sourceUrl || refItem.url;
                          const canLocateWeb =
                            !isReply && Boolean(targetUrl) && Boolean(onLocateReference);
                          const LeadIcon = isReply
                            ? CornerUpLeft
                            : refItem.kind === "image"
                              ? ImageIcon
                              : refItem.kind === "link"
                                ? Link2
                                : refItem.kind === "page"
                                  ? Globe
                                  : Quote;
                          const fullTitle =
                            refItem.text?.trim() ||
                            refItem.sourceTitle ||
                            refItem.url ||
                            refItem.label ||
                            "";
                          const refKey = `${message.id}:${refItem.kind}:${sourceMessageId ?? ""}:${targetUrl ?? ""}:${snippet}`;
                          return (
                            <div
                              key={refKey}
                              className={`wa-user-quote-tag${isReply ? " is-reply" : ""}`}
                              title={fullTitle}
                            >
                              <span className="wa-user-quote-lead" aria-hidden="true">
                                <LeadIcon size={11} />
                              </span>
                              <span className="wa-user-quote-snippet">{snippet}</span>
                              {isReply && sourceMessageId ? (
                                <button
                                  type="button"
                                  className="wa-user-quote-locate"
                                  aria-label={t("chat.quoteTag.locateReply")}
                                  title={t("chat.quoteTag.locateReply")}
                                  onClick={() => locateLocalMessage(sourceMessageId)}
                                >
                                  <ChevronUp aria-hidden="true" size={11} />
                                </button>
                              ) : canLocateWeb ? (
                                <button
                                  type="button"
                                  className="wa-user-quote-locate"
                                  aria-label={t("chat.quoteTag.locateWeb")}
                                  title={t("chat.quoteTag.locateWeb")}
                                  onClick={() => onLocateReference?.(refItem)}
                                >
                                  <ArrowUpRight aria-hidden="true" size={11} />
                                </button>
                              ) : null}
                            </div>
                          );
                        })}
                      </section>
                    ) : null}
                    <div className="wa-message-bubble">
                      {replyPresentation.speakerIds.has(message.id) ? (
                        <span className="wa-message-speaker">Agent</span>
                      ) : null}
                      {message.kind === "background-tab-outcome" ? (
                        <span className="wa-message-source-tag">后台任务</span>
                      ) : null}
                      {editingId === message.id ? (
                        <form
                          className="wa-message-editor"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const content = draft.trim();
                            if (!content || editingPending) return;
                            if (truncateImpact?.hasSubsequentDialogue) {
                              setPendingTruncateConfirm({
                                kind: "edit",
                                message,
                                content,
                                impact: truncateImpact,
                              });
                              return;
                            }
                            commitEdit(message, content);
                          }}
                        >
                          <textarea
                            ref={editorRef}
                            aria-label="编辑消息"
                            value={draft}
                            rows={3}
                            onChange={(event) => setDraft(event.target.value)}
                          />
                          <p
                            className={`wa-message-editor-hint${
                              truncateImpact?.hasSubsequentDialogue ? " is-warning" : ""
                            }`}
                          >
                            {editorRemaining > 0
                              ? `保存后将丢弃这条之后的 ${editorRemaining} 条消息并重新生成`
                              : "保存后将重新生成这条消息"}
                          </p>
                          {editError ? (
                            <p className="wa-message-editor-error" role="alert">
                              {editError}
                            </p>
                          ) : null}
                          <div className="wa-message-editor-actions">
                            <button
                              type="button"
                              disabled={editingPending}
                              onClick={() => {
                                setEditingId(undefined);
                                setEditError(undefined);
                              }}
                            >
                              取消
                            </button>
                            <button type="submit" disabled={editingPending}>
                              保存并重新生成
                            </button>
                          </div>
                        </form>
                      ) : message.role === "tool" ? (
                        <details className="wa-tool-result">
                          <summary>
                            工具结果
                            {message.toolResult?.outputTrust === "trusted-status" ||
                            message.toolResult === undefined ? null : (
                              <span className="wa-tool-source">
                                {toolOutputSourceLabel(message.toolResult.outputTrust)}
                              </span>
                            )}
                          </summary>
                          <pre>{message.content}</pre>
                        </details>
                      ) : (
                        <>
                          {assistantTraceVisible ? (
                            <Trace
                              compact={compact}
                              reasoning={mergedTrace ? mergedTrace.reasoning : message.reasoning}
                              toolCalls={mergedTrace ? mergedTrace.toolCalls : message.toolCalls}
                              toolResults={mergedTrace ? mergedTrace.toolResults : toolResults}
                              segments={mergedTrace?.segments}
                              runOutcome={mergedTrace ? mergedTrace.runOutcome : message.runOutcome}
                              incompleteReason={
                                mergedTrace
                                  ? mergedTrace.incompleteReason
                                  : message.incompleteReason
                              }
                              traceError={mergedTrace ? mergedTrace.traceError : message.traceError}
                              traceDurationMs={
                                mergedTrace ? mergedTrace.traceDurationMs : message.traceDurationMs
                              }
                              runDurationMs={
                                mergedTrace ? mergedTrace.runDurationMs : message.runDurationMs
                              }
                              streaming={messageStreaming}
                              thinking={
                                mergedTrace
                                  ? mergedTrace.thinking
                                  : messageStreaming &&
                                    Boolean(message.reasoning?.trim()) &&
                                    !message.content.trim() &&
                                    !message.toolCalls?.length
                              }
                              activity={messageStreaming ? activity : undefined}
                            />
                          ) : null}
                          {onTestRunSkill && onPublishSkill && toolResults?.length
                            ? (() => {
                                const latestBySkill = new Map<
                                  string,
                                  { id: string; draft: SkillDraftCardData }
                                >();
                                for (const result of toolResults) {
                                  const matchedCall = message.toolCalls?.find(
                                    (call) =>
                                      call.id === result.toolResult?.toolCallId &&
                                      call.name === "manage_skills",
                                  );
                                  if (!matchedCall) continue;
                                  const draft = extractSkillDraftFromToolResult(
                                    result.content,
                                    matchedCall.arguments,
                                  );
                                  if (!draft) continue;
                                  const key = `${draft.scope}:${draft.site ?? ""}:${draft.name}`;
                                  latestBySkill.set(key, { id: result.id, draft });
                                }
                                return [...latestBySkill.values()].map(({ id, draft }) => (
                                  <SkillDraftCard
                                    key={id}
                                    skill={draft}
                                    onTestRun={onTestRunSkill}
                                    onPublish={onPublishSkill}
                                    onRepair={onRepairSkill}
                                  />
                                ));
                              })()
                            : null}
                          {onAcceptLiveHandoff &&
                          onDeclineLiveHandoff &&
                          ((mergedTrace ? mergedTrace.toolResults : toolResults)?.length ?? 0) > 0
                            ? (() => {
                                const effectiveToolResults = mergedTrace
                                  ? mergedTrace.toolResults
                                  : (toolResults ?? []);
                                const effectiveToolCalls = mergedTrace
                                  ? mergedTrace.toolCalls
                                  : (message.toolCalls ?? []);
                                const proposals: LiveHandoffProposalPayload[] = [];
                                const seenIds = new Set<string>();
                                for (const result of effectiveToolResults) {
                                  const matchedCall = effectiveToolCalls.find(
                                    (call) =>
                                      call.id === result.toolResult?.toolCallId &&
                                      call.name === REQUEST_LIVE_HANDOFF_TOOL_NAME,
                                  );
                                  const toolName =
                                    matchedCall?.name ?? result.toolResult?.name ?? "";
                                  if (toolName !== REQUEST_LIVE_HANDOFF_TOOL_NAME) continue;
                                  const proposal = extractLiveHandoffProposalFromToolResult(
                                    result.content,
                                  );
                                  if (!proposal || seenIds.has(proposal.proposalId)) continue;
                                  seenIds.add(proposal.proposalId);
                                  proposals.push(proposal);
                                }
                                return proposals.map((proposal) => {
                                  const cardState = liveHandoffCardStates?.[proposal.proposalId];
                                  return (
                                    <LiveHandoffCard
                                      key={proposal.proposalId}
                                      proposal={proposal}
                                      status={cardState?.status ?? "pending"}
                                      error={cardState?.error}
                                      disabled={liveHandoffDisabled}
                                      onAccept={onAcceptLiveHandoff}
                                      onDecline={onDeclineLiveHandoff}
                                    />
                                  );
                                });
                              })()
                            : null}
                          {message.content ? (
                            message.contextSummary ? (
                              <ContextSummaryCard message={message} />
                            ) : message.role === "user" &&
                              formatSkillRecordingUserSummary(message.content) ? (
                              <div className="wa-message-content wa-user-input-receipt">
                                {formatSkillRecordingUserSummary(message.content)}
                              </div>
                            ) : message.role === "user" &&
                              formatUserInputAnswerSummary(message.content, t) ? (
                              <div className="wa-message-content wa-user-input-receipt">
                                {formatUserInputAnswerSummary(message.content, t)}
                              </div>
                            ) : (
                              <CollapsibleAssistantContent
                                message={message}
                                streaming={messageStreaming}
                                onToggle={
                                  message.role === "assistant"
                                    ? onToggleMessageCollapsed
                                    : undefined
                                }
                              />
                            )
                          ) : null}
                        </>
                      )}
                      {message.role === "assistant" || artifactIds.length > 0 ? (
                        <div className="wa-message-shot-box">
                          {artifactIds.length > 0 ? (
                            <ul className="wa-message-artifacts" aria-label="消息附件">
                              {artifactIds.map((artifactId, index) => (
                                <li key={artifactId}>
                                  <MessageArtifactPreview
                                    artifactId={artifactId}
                                    index={index}
                                    onLoad={onLoadArtifact}
                                    onPreview={onPreviewArtifact}
                                  />
                                  <button
                                    type="button"
                                    aria-label={`下载附件 ${index + 1}`}
                                    onClick={() => onDownloadArtifact?.(artifactId)}
                                  >
                                    <Download aria-hidden="true" size={13} />
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    {message.role === "tool" ||
                    (message.role === "assistant" && !replySteps) ? null : (
                      <fieldset
                        className="wa-message-actions"
                        aria-label={
                          locale.toLowerCase().startsWith("zh") ? "消息操作" : "Message actions"
                        }
                      >
                        {message.role === "user" &&
                        message.kind !== "background-tab-outcome" &&
                        onEdit ? (
                          <button
                            type="button"
                            aria-label={
                              locale.toLowerCase().startsWith("zh")
                                ? "编辑这条消息"
                                : "Edit this message"
                            }
                            data-tip={
                              editLocked
                                ? locale.toLowerCase().startsWith("zh")
                                  ? "请先停止任务再编辑"
                                  : "Stop current task before editing"
                                : locale.toLowerCase().startsWith("zh")
                                  ? "编辑"
                                  : "Edit"
                            }
                            disabled={editLocked}
                            onClick={() => {
                              setDraft(message.content);
                              setEditError(undefined);
                              setEditingId(message.id);
                            }}
                          >
                            <Pencil aria-hidden="true" size={14} />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          aria-label={
                            copiedId === message.id
                              ? locale.toLowerCase().startsWith("zh")
                                ? "已复制"
                                : "Copied"
                              : copyFailedId === message.id
                                ? locale.toLowerCase().startsWith("zh")
                                  ? "复制失败，请手动选中文本复制"
                                  : "Copy failed; select text manually"
                                : locale.toLowerCase().startsWith("zh")
                                  ? "复制这条消息"
                                  : "Copy this message"
                          }
                          data-tip={
                            copiedId === message.id
                              ? locale.toLowerCase().startsWith("zh")
                                ? "已复制"
                                : "Copied"
                              : copyFailedId === message.id
                                ? locale.toLowerCase().startsWith("zh")
                                  ? "复制失败，请手动选中文本复制"
                                  : "Copy failed; select text manually"
                                : locale.toLowerCase().startsWith("zh")
                                  ? "复制"
                                  : "Copy"
                          }
                          className={
                            copiedId === message.id
                              ? "is-copied"
                              : copyFailedId === message.id
                                ? "is-copy-failed"
                                : undefined
                          }
                          onClick={() =>
                            void copyText(replyBarText).then((ok) => {
                              if (ok) {
                                setCopiedId(message.id);
                                setCopyFailedId(undefined);
                                window.setTimeout(() => setCopiedId(undefined), 1_500);
                              } else {
                                setCopiedId(undefined);
                                setCopyFailedId(message.id);
                                window.setTimeout(() => setCopyFailedId(undefined), 3_000);
                              }
                            })
                          }
                        >
                          {copiedId === message.id ? (
                            <Check aria-hidden="true" size={14} />
                          ) : (
                            <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
                          )}
                        </button>
                        {copyFailedId === message.id ? (
                          <span className="wa-copy-failed-hint" role="status">
                            {locale.toLowerCase().startsWith("zh")
                              ? "复制失败，请手动选中文本复制"
                              : "Copy failed; select text manually"}
                          </span>
                        ) : null}
                        {message.role === "assistant" && speechPlayback ? (
                          <SpeechPlaybackButtons
                            phase={
                              speechPlayback.state?.id === speechId
                                ? speechPlayback.state.phase
                                : undefined
                            }
                            onToggle={() => speechPlayback.toggle(speechId, replyBarText)}
                            onStop={speechPlayback.stop}
                          />
                        ) : null}
                        {onRegenerate && message.kind !== "background-tab-outcome" ? (
                          <button
                            type="button"
                            aria-label={
                              locale.toLowerCase().startsWith("zh")
                                ? "重新生成这条回复"
                                : "Regenerate this reply"
                            }
                            data-tip={
                              editLocked
                                ? locale.toLowerCase().startsWith("zh")
                                  ? "请先停止任务再重新生成"
                                  : "Stop current task before regenerating"
                                : truncateImpact?.hasSubsequentDialogue
                                  ? t("chat.regenerateTipTruncate", {
                                      count: truncateImpact.subsequentCount,
                                    })
                                  : locale.toLowerCase().startsWith("zh")
                                    ? "重新生成"
                                    : "Regenerate"
                            }
                            disabled={editLocked}
                            onClick={() => {
                              if (truncateImpact?.hasSubsequentDialogue) {
                                setPendingTruncateConfirm({
                                  kind: "regenerate",
                                  message,
                                  impact: truncateImpact,
                                });
                                return;
                              }
                              void Promise.resolve(onRegenerate(message)).catch(() => undefined);
                            }}
                          >
                            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        ) : null}
                        {message.role === "assistant" && onFork ? (
                          <button
                            type="button"
                            aria-label={
                              locale.toLowerCase().startsWith("zh")
                                ? "从这条消息分叉"
                                : "Branch from this message"
                            }
                            data-tip={locale.toLowerCase().startsWith("zh") ? "分叉" : "Branch"}
                            onClick={() => onFork(message)}
                          >
                            <GitFork size={14} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        ) : null}
                        {completedTaskOrigin &&
                        message.role === "assistant" &&
                        renderedMessages.findLast((entry) => entry.message.role === "assistant")
                          ?.message.id === message.id ? (
                          <button
                            type="button"
                            className="wa-message-origin-link"
                            data-testid="message-task-origin-link"
                            title={completedTaskOrigin.url}
                            aria-label={`查看任务来源页面：${completedTaskOrigin.label}`}
                            onClick={completedTaskOrigin.onOpen}
                          >
                            <ArrowUpRight aria-hidden="true" size={12} />
                            <span>{completedTaskOrigin.label}</span>
                          </button>
                        ) : null}
                        <time
                          className="wa-message-time"
                          title={formatMessageTime(message.createdAt)}
                        >
                          <span className="wa-message-time-full">
                            {formatMessageTime(message.createdAt)}
                          </span>
                          <span className="wa-message-time-short">
                            {message.createdAt
                              ? SHORT_TIME_FORMATTER.format(new Date(message.createdAt))
                              : ""}
                          </span>
                        </time>
                      </fieldset>
                    )}
                  </li>
                );
                return (
                  <Fragment key={message.id}>
                    {item}
                    {leadingSummary && trailingCompactionAfterId === message.id ? (
                      <li className="wa-compaction-marker-entry">
                        <CompactionBoundaryMarker
                          message={leadingSummary}
                          onJumpToSummary={() => {
                            const card = scrollBoundaryRef.current?.querySelector<HTMLElement>(
                              `[data-summary-id="${leadingSummary.id}"]`,
                            );
                            card?.scrollIntoView({ behavior: "smooth", block: "start" });
                          }}
                        />
                      </li>
                    ) : null}
                  </Fragment>
                );
              })}
              {compactionFeedback ? (
                <li>
                  <CompactionFeedback state={compactionFeedback} onRetry={onRetryCompact} />
                </li>
              ) : null}
              {runStatus === "aborted" &&
              !streaming &&
              lastUserMessage &&
              displayEntries.at(-1)?.message.role === "user" ? (
                <li className="wa-aborted-turn-row" role="status">
                  <span>{t("chat.abortedTurnLabel")}</span>
                  {onRegenerate ? (
                    <button
                      type="button"
                      className="wa-aborted-turn-retry"
                      onClick={() => void onRegenerate(lastUserMessage)}
                    >
                      <RotateCcw aria-hidden="true" size={12} />
                      <span>{t("chat.abortedTurnRetry")}</span>
                    </button>
                  ) : null}
                </li>
              ) : null}
              {footer ? <li className="wa-message-approval">{footer}</li> : null}
              {showConversationProgress ? (
                <ConversationProgressRow
                  activityProjection={activityProjection}
                  progressDetail={progressDetail}
                  progressElapsedLabel={progressElapsedLabel}
                  runStartedAt={runStartedAt}
                  compact={compact}
                  stopping={stopping}
                  onStop={onStop}
                />
              ) : null}
            </ol>
          </>
        )}
      </div>
      {replySelection && onQuoteReply ? (
        <ReplySelectionPopover
          replySelection={replySelection}
          onQuoteReply={onQuoteReply}
          onClear={() => setReplySelection(undefined)}
        />
      ) : null}
      {pendingTruncateConfirm ? (
        <Dialog
          open
          role="alertdialog"
          dismissOnBackdrop={false}
          showCloseButton={false}
          initialFocus="[data-dialog-cancel]"
          title={
            pendingTruncateConfirm.kind === "edit"
              ? t("chat.editConfirmTitle")
              : t("chat.regenerateConfirmTitle")
          }
          onClose={() => setPendingTruncateConfirm(undefined)}
          footer={
            <>
              <Button
                data-dialog-cancel=""
                variant="secondary"
                onClick={() => setPendingTruncateConfirm(undefined)}
              >
                {t("ui.confirm.cancel")}
              </Button>
              {pendingTruncateConfirm.kind === "regenerate" &&
              pendingTruncateConfirm.message.role === "assistant" &&
              onFork ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    const target = pendingTruncateConfirm.message;
                    setPendingTruncateConfirm(undefined);
                    onFork(target);
                  }}
                >
                  <GitFork size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t("chat.regenerateConfirmFork")}</span>
                </Button>
              ) : null}
              <Button
                variant="danger-solid"
                onClick={() => {
                  const action = pendingTruncateConfirm;
                  setPendingTruncateConfirm(undefined);
                  if (action.kind === "edit") {
                    commitEdit(action.message, action.content);
                  } else {
                    void Promise.resolve(onRegenerate?.(action.message)).catch(() => undefined);
                  }
                }}
              >
                {pendingTruncateConfirm.kind === "edit"
                  ? t("chat.editConfirmSubmit")
                  : t("chat.regenerateConfirmSubmit")}
              </Button>
            </>
          }
        >
          <p>
            {pendingTruncateConfirm.kind === "edit"
              ? t("chat.editConfirmDesc", {
                  count: pendingTruncateConfirm.impact.subsequentCount,
                  turns: pendingTruncateConfirm.impact.subsequentUserTurns,
                })
              : pendingTruncateConfirm.impact.subsequentUserTurns > 0
                ? t("chat.regenerateConfirmDesc", {
                    count: pendingTruncateConfirm.impact.subsequentCount,
                    turns: pendingTruncateConfirm.impact.subsequentUserTurns,
                  })
                : t("chat.regenerateConfirmDescSimple", {
                    count: pendingTruncateConfirm.impact.subsequentCount,
                  })}
          </p>
          {pendingTruncateConfirm.kind === "regenerate" &&
          pendingTruncateConfirm.message.role === "assistant" &&
          onFork ? (
            <p className="wa-ui-dialog-subhint">{t("chat.regenerateConfirmForkHint")}</p>
          ) : null}
        </Dialog>
      ) : null}
      {scrollButtonRendered ? (
        <button
          type="button"
          className={`wa-scroll-to-bottom${newMessageCount > 0 ? " has-new-messages" : ""}${scrollButtonVisible ? "" : " is-exiting"}`}
          aria-hidden={!scrollButtonVisible}
          tabIndex={scrollButtonVisible ? 0 : -1}
          aria-label={
            newMessageCount > 0
              ? t("chat.newMessagesScrollToBottom", { count: newMessageCount })
              : t("chat.scrollToBottom")
          }
          title={
            newMessageCount > 0
              ? t("chat.newMessagesScrollToBottom", { count: newMessageCount })
              : t("chat.scrollToBottom")
          }
          onClick={(event) => {
            event.currentTarget.blur();
            activeScrollState.following = true;
            setNewMessageCount(0);
            setStreamingHasNewContent(false);
            setScrollButtonVisible(false);
            const boundary = scrollBoundaryRef.current;
            if (boundary) {
              scrollMessageListToBottom(boundary, !streaming);
              activeScrollState.scrollTop = boundary.scrollTop;
            }
            setScrollRevision((current) => current + 1);
          }}
        >
          {streamingHasNewContent && newMessageCount === 0 ? (
            <span className="wa-scroll-to-bottom-dot" aria-hidden="true" />
          ) : null}
          <ArrowDown aria-hidden="true" size={16} />
          {newMessageCount > 0 ? (
            <span className="wa-scroll-to-bottom-count">
              {t("chat.newMessagesCount", { count: newMessageCount })}
            </span>
          ) : null}
        </button>
      ) : null}
    </div>
  );
});
