import {
  type AgentRun,
  type AgentSessionSnapshot,
  type ArtifactId,
  type CanonicalMessage,
  type ConversationDraft,
  type ConversationId,
  createId,
  type QueuedInstruction,
  type RunMode,
  type StarterTemplate,
  type ToolCall,
} from "@duoflow/contracts";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ExtensionViewContext } from "../../app/ExtensionShell";
import { useI18n } from "../../platform/i18n/I18nContext";
import { setRpcTargetTab } from "../../platform/messaging/client";
import type { ComposeContextSidePanelIntent } from "../../platform/side-panel-intent";
import { getActiveRun, setActiveRun, subscribeActiveRun } from "../agent/active-run";
import { shouldPreferConversationRun } from "../agent/canonical-run";
import {
  type AgentSource,
  createChromeAgentSource,
  MANUAL_LIVE_PORT,
  MANUAL_LIVE_STATE_BROADCAST_TYPE,
} from "../agent/source";
import { downloadArtifactFile } from "../artifacts/preview";
import type { ResolvedArtifact } from "../artifacts/service";
import { type ArtifactSource, chromeArtifactSource } from "../artifacts/source";
import { type SpeechPlaybackStarter, useSpeechPlayback } from "../audio/use-speech-playback";
import { ChatShell, type ChatShellProps } from "../chat/ChatShell";
import type { ComposerContextReference } from "../chat/Composer";
import { ConversationDraftController } from "../chat/draft-controller";
import { type ConversationDraftSource, chromeConversationDraftSource } from "../chat/draft-source";
import { projectHistoryForDisplay } from "../chat/history-display";
import { useInlineNotice } from "../chat/InlineNotice";
import type { LiveHandoffCardStatus } from "../chat/LiveHandoffCard";
import { LiveComposerDock, LiveStageCard, LiveTurnStreamFooter } from "../chat/LiveModeSurface";
import { PROVIDER_NOT_CONFIGURED_ERROR } from "../chat/provider-onboarding";
import { isOlderSnapshot } from "../chat/session-snapshots";
import { projectSessionUsage } from "../chat/session-usage";
import { useConversationApprovalView } from "../chat/use-conversation-approval-view";
import type { Toast } from "../notifications/page-toasts";
import { chromeExtensionSource } from "../shell/source";
import type { ApprovalScope } from "../tools/approval-scope";
import { chromeTrajectorySource } from "../trajectory/source";
import { LiveAudioPlayer, LiveMicrophoneCapture } from "../vision-stream/live-audio-io";
import type { LiveHandoffProposalPayload } from "../vision-stream/live-handoff";
import {
  classifyMicrophoneError,
  MIC_PERMISSION_GRANTED_MESSAGE,
  queryMicrophonePermissionState,
} from "../vision-stream/MicPermissionView";
import type { ManualLiveStateSnapshot } from "../vision-stream/manual-live-session";
import { getSidePanelActiveSession, setSidePanelActiveSession } from "./active-session";
import {
  type ActiveTabSource,
  chromeActiveTabSource,
  type FollowedTab,
  lookupLiveTab,
  queryCurrentActiveTab,
} from "./active-tab";
import type { PageSelectionSource } from "./chrome-panel-sources";
import { SidePanelInlineAlerts } from "./SidePanelInlineAlerts";
import { SidePanelTargetChip } from "./SidePanelTargetChip";
import {
  buildSendEnvironment,
  contextReferenceFromIntent,
  DraftFlushError,
  DraftTaskCreationError,
  errorText,
  extensionPageLabel,
  isExtensionPageUrl,
  isSavedPageAvailable,
  isStaleRunConflictError,
  isTargetLocked,
  isTargetUnavailableError,
  MAX_CONTEXT_REFERENCES,
  newConversationId,
  pageLabel,
  RESUMABLE,
  sameOrigin,
  sameTab,
  unavailablePageHint,
} from "./sidepanel-chat-helpers";
import { pageIdentity } from "./target-identity";
import { isActiveBackgroundStatus } from "./unread-completed";
import { useSidePanelHistory } from "./use-sidepanel-history";
import { useSidePanelPageSelection } from "./use-sidepanel-page-selection";
import { useSidePanelReadiness } from "./use-sidepanel-readiness";
import { useSidePanelSessionControls } from "./use-sidepanel-session-controls";
import { useSidePanelSkillTeaching } from "./use-sidepanel-skill-teaching";
import { useSidePanelTabNavigation } from "./use-sidepanel-tab-navigation";

export type { PageSelectionSource };
export { extensionPageLabel, isExtensionPageUrl };

export type SidePanelChatRequest =
  | { kind: "new"; requestId: number }
  | { kind: "open"; requestId: number; run: AgentRun }
  | { kind: "focus_run"; requestId: number; runId: AgentRun["id"] }
  | { kind: "compose_context"; requestId: number; intent: ComposeContextSidePanelIntent }
  | { kind: "send_prompt"; requestId: number; prompt: string };

export interface SidePanelChatProps {
  agentSource?: AgentSource | undefined;
  draftSource?: ConversationDraftSource | undefined;
  artifactSource?: ArtifactSource | undefined;
  tabSource?: ActiveTabSource | undefined;
  pageSelectionSource?: PageSelectionSource | undefined;
  ttsSource?: SpeechPlaybackStarter;
  onOpenSettings?: (() => void) | undefined;
  onOpenTasks?: (() => void) | undefined;
  onOpenClips?: (() => void) | undefined;
  onOpenPageSource?: (() => void) | undefined;
  extensionPaused?: boolean;
  onResumeExtension?: (() => void) | undefined;
  request?: SidePanelChatRequest;
  readinessSource?: {
    load(): Promise<{
      status: { providerConfigured: boolean };
      defaultModel?: string | undefined;
      availableModels?: readonly string[] | undefined;
      starterTemplates?: readonly StarterTemplate[] | undefined;
      executionMode?: RunMode | undefined;
      runningSendMode?: "queue" | "steer";
      historyDisplayMode?: "context" | "full";
      attachActivePageByDefault?: boolean;
      showUsageStats?: boolean;
      liveVideoEnabled?: boolean | undefined;
      liveConfigured?: boolean | undefined;
      liveReadinessReason?: "disabled" | "missing_api_key" | "unsupported_model" | undefined;
      maxTurns?: number;
      contextWindow?: number;
      compactTimeoutSec?: number;
    }>;
    listModels?: (options?: { refresh?: boolean }) => Promise<{
      defaultModel?: string | undefined;
      models: string[];
      providerName?: string | undefined;
      source: "remote" | "configured";
      error?: string | undefined;
    }>;
  };
  readinessRevision?: number;
  onActivateChat?: () => void;
  onToastReady?: ChatShellProps["onToastReady"];
}

function isLiveUserStopAbortError(cause: unknown): boolean {
  if (cause instanceof DOMException && cause.name === "AbortError") return true;
  if (typeof cause === "object" && cause !== null) {
    if ("code" in cause && (cause as { code?: unknown }).code === "ABORTED") return true;
    if (
      "message" in cause &&
      typeof (cause as { message?: unknown }).message === "string" &&
      /^(Live session stopped|Live 会话已(关闭|取消|结束))/iu.test(
        (cause as { message: string }).message.trim(),
      )
    ) {
      return true;
    }
  }
  if (
    typeof cause === "string" &&
    /^(Live session stopped|Live 会话已(关闭|取消|结束))/iu.test(cause.trim())
  ) {
    return true;
  }
  return false;
}

export function SidePanelChat({
  agentSource,
  draftSource,
  artifactSource,
  tabSource,
  pageSelectionSource,
  ttsSource,
  onOpenSettings,
  onOpenTasks,
  onOpenClips,
  onOpenPageSource,
  extensionPaused,
  onResumeExtension,
  request,
  readinessSource,
  readinessRevision,
  onActivateChat,
  onToastReady,
}: SidePanelChatProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<FollowedTab>();
  const [browsedTab, setBrowsedTab] = useState<FollowedTab>();
  const browsedTabRef = useRef<FollowedTab | undefined>(undefined);
  const consumedComposeIntentIds = useRef(new Set<string>());
  const [startingTarget, setStartingTarget] = useState<FollowedTab>();
  const [startingUnbound, setStartingUnbound] = useState(false);
  const startingRef = useRef(false);
  const toastPush = useRef<((toast: Omit<Toast, "id">) => void) | undefined>(undefined);
  const notifiedCrossTabCompletionRef = useRef(new Set<string>());
  const focusOrOpenTargetRef = useRef<
    (
      target:
        | { tabId?: number | undefined; windowId?: number | undefined; url?: string | undefined }
        | undefined,
    ) => void
  >(() => undefined);
  const openOptions = (focus: "model" | "starter-templates" | "live") => {
    void chromeExtensionSource.openSettings({ focus }).catch(() => {
      toastPush.current?.({ kind: "error", title: t("chat.error.openSettings") });
    });
  };
  const captureToastPush = useCallback(
    (push: (toast: Omit<Toast, "id">) => void) => {
      toastPush.current = push;
      onToastReady?.(push);
    },
    [onToastReady],
  );
  const {
    notice: pageNotice,
    show: setPageNotice,
    dismiss: dismissPageNotice,
  } = useInlineNotice("sidepanel-target");
  const [loadRequest, setLoadRequest] = useState<{
    tabId: number;
    runId?: AgentRun["id"];
    empty?: true;
  }>();
  const hasChrome = typeof chrome !== "undefined";
  const ownExtensionId = hasChrome ? chrome.runtime?.id : undefined;
  /** Set when the followed tab is an extension page; the Agent cannot run there. */
  const extensionPage = extensionPageLabel(tab?.url, ownExtensionId);
  const tabReadable =
    tab?.id !== undefined &&
    Boolean(tab.url) &&
    extensionPage === undefined &&
    unavailablePageHint(tab.url) === undefined;
  const source = useMemo(
    () =>
      agentSource ??
      (hasChrome ? createChromeAgentSource(tabReadable ? tab?.id : null) : undefined),
    [agentSource, hasChrome, tab?.id, tabReadable],
  );
  const browsedTabId = browsedTab?.id;
  const browsedTabUrl = browsedTab?.url;
  const browsedTabReadable = Boolean(browsedTabUrl) && !unavailablePageHint(browsedTabUrl);
  const {
    attachCurrentPage,
    inheritedExecutionMode,
    showUsageStats,
    liveVideoEnabled,
    liveConfigured,
    liveReadinessReason,
    usageLimits,
    providerConfigured,
    defaultModel,
    availableModels,
    runningSendMode,
    compactTimeoutSec,
    historyDisplayMode,
    starterTemplates,
  } = useSidePanelReadiness({
    hasChrome,
    readinessSource,
    readinessRevision,
    request,
  });
  const {
    contextReferences,
    setContextReferences,
    activeLiveSelection,
    liveSelectionReference,
    displayedContextReferences,
    dismissLiveSelection,
    composerFocusRequest,
    setComposerFocusRequest,
    onRemoveContextReference,
    onQuoteReply,
    onLocateReference,
  } = useSidePanelPageSelection({
    hasChrome,
    tabSource,
    pageSelectionSource,
    browsedTabId,
    browsedTabUrl,
    browsedTabReadable,
    browsedTabRef,
    attachCurrentPage,
    toastPush,
  });
  const contextSource = useMemo(
    () =>
      agentSource ??
      (hasChrome
        ? createChromeAgentSource(
            browsedTabReadable && browsedTabId !== undefined ? browsedTabId : null,
          )
        : undefined),
    [agentSource, hasChrome, browsedTabId, browsedTabReadable],
  );
  const historySource = useMemo(
    () => agentSource ?? (hasChrome ? createChromeAgentSource(null) : undefined),
    [agentSource, hasChrome],
  );
  const tabs = tabSource ?? (hasChrome ? chromeActiveTabSource : undefined);
  const drafts = draftSource ?? chromeConversationDraftSource;
  const artifacts = artifactSource ?? chromeArtifactSource;
  const loadArtifact = useCallback((id: string) => artifacts.get(id), [artifacts]);
  const [previewArtifact, setPreviewArtifact] = useState<ResolvedArtifact>();
  const draftController = useMemo(
    () => new ConversationDraftController(drafts, artifacts),
    [drafts, artifacts],
  );
  const [session, setSession] = useState<AgentSessionSnapshot>();
  const sessionRef = useRef<AgentSessionSnapshot | undefined>(undefined);
  sessionRef.current = session;
  const [draftConversationId, setDraftConversationId] = useState(newConversationId);
  const draftIdRef = useRef(draftConversationId);
  draftIdRef.current = draftConversationId;
  const messages = useMemo(
    () => projectHistoryForDisplay(session?.messages ?? [], historyDisplayMode),
    [session?.messages, historyDisplayMode],
  );
  const {
    history,
    setHistory,
    historyStatus,
    conversationItems,
    getOpenedHistory,
    setOpenedHistory,
    trackKnownActive,
    consumeKnownActive,
    markConversationUnreadCompleted,
    clearConversationUnreadCompleted,
    refreshHistory,
    replaceHistoryEntry,
    backgroundTabTasks,
    setBackgroundTabTasks,
    refreshBackgroundTabTasks,
  } = useSidePanelHistory({
    historySource,
    session,
    sessionRef,
    draftIdRef,
  });
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [closedTabRecovery, setClosedTabRecovery] = useState<
    | {
        kind: "edit";
        runId: AgentRun["id"];
        messageId: CanonicalMessage["id"];
        prompt: string;
      }
    | {
        kind: "regenerate";
        runId: AgentRun["id"];
        messageId: CanonicalMessage["id"];
      }
    | {
        kind: "queue.run";
        runId: AgentRun["id"];
      }
  >();
  const [loadRetry, setLoadRetry] = useState(0);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [approvalError, setApprovalError] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [liveState, setLiveState] = useState<ManualLiveStateSnapshot>({
    status: "idle",
    framesSent: 0,
    turnsCompleted: 0,
    toolCallsExecuted: 0,
    duplicateToolCallsSkipped: 0,
    microphoneEnabled: false,
  });
  const liveStateRef = useRef<ManualLiveStateSnapshot>(liveState);
  liveStateRef.current = liveState;
  const [liveFramePreview, setLiveFramePreview] = useState<string | undefined>();
  const [pendingCommittedLiveReply, setPendingCommittedLiveReply] = useState<
    { messageId: string; text: string } | undefined
  >();
  const [liveMicEnabled, setLiveMicEnabled] = useState(false);
  const [liveMicBusy, setLiveMicBusy] = useState(false);
  const [liveMicLevel, setLiveMicLevel] = useState(0);
  const [liveMicError, setLiveMicError] = useState<string | undefined>();
  const [liveSpeakerMuted, setLiveSpeakerMuted] = useState(false);
  const [liveSendingText, setLiveSendingText] = useState(false);
  const [liveHandoffCardStates, setLiveHandoffCardStates] = useState<
    Record<string, { status: LiveHandoffCardStatus; error?: string | undefined }>
  >({});
  const livePortRef = useRef<chrome.runtime.Port | undefined>(undefined);
  const liveAudioPlayerRef = useRef<LiveAudioPlayer | undefined>(undefined);
  const liveMicCaptureRef = useRef<LiveMicrophoneCapture | undefined>(undefined);
  const [defaultConversationMode, setDefaultConversationMode] = useState<RunMode | undefined>(
    undefined,
  );
  // The bound target tab, mirrored for async callbacks: RPC replies and the tab follower
  // resolve after the render that started them, so they must read the live value rather
  // than the closed-over one.
  const targetRef = useRef(tab);
  targetRef.current = tab;
  const tabRef = targetRef;
  const currentReadVersion = useRef(0);
  const snapshotReadVersion = useRef(0);
  const editorStatus = useRef({ busy: false, readOnly: false });
  const [changingTask, setChangingTask] = useState(false);
  const visitedTabs = useRef(
    new Map<
      number,
      {
        tab: FollowedTab;
        session: AgentSessionSnapshot | undefined;
        draftId: ConversationId;
      }
    >(),
  );

  const switchTarget = useCallback(
    (next: FollowedTab | undefined) => {
      const previous = targetRef.current;
      if (previous)
        visitedTabs.current.set(previous.id, {
          tab: previous,
          session: sessionRef.current,
          draftId: draftIdRef.current,
        });
      currentReadVersion.current += 1;
      const saved = next && visitedTabs.current.get(next.id);
      targetRef.current = next;
      setOpenedHistory(undefined);
      setPageNotice();
      sessionRef.current = saved?.session;
      setSession(saved?.session);
      setDraftConversationId(saved?.draftId ?? newConversationId());
      setPendingApproval(undefined);
      setError(undefined);
      setLoadError(undefined);
      setClosedTabRecovery(undefined);
      setLoadRequest(undefined);
      setTab(next);
    },
    [setOpenedHistory, setPageNotice],
  );

  const isUnboundSession =
    session !== undefined &&
    (session.run.contextScope === "unbound" || session.run.target === undefined);
  const activeSource = useMemo(
    () => (isUnboundSession ? (historySource ?? source) : (source ?? historySource)),
    [historySource, isUnboundSession, source],
  );

  useLayoutEffect(() => {
    const rpcTabId = !isUnboundSession && tabReadable && tab?.id !== undefined ? tab.id : undefined;
    setRpcTargetTab(rpcTabId);
    return () => setRpcTargetTab(undefined);
  }, [isUnboundSession, tab?.id, tabReadable]);

  useEffect(() => {
    if (!tabs) return;
    return tabs.follow((next) => {
      const previous = browsedTabRef.current;
      browsedTabRef.current = next;
      setBrowsedTab(next);
      if (
        next &&
        targetRef.current?.id === next.id &&
        targetRef.current.url !== next.url &&
        !isTargetLocked(sessionRef.current)
      ) {
        targetRef.current = next;
        setTab(next);
      }
      if (!sameTab(previous, next)) setPageNotice();
    });
  }, [tabs, setPageNotice]);

  const runId = session?.run.id;
  const runStatus = session?.run.status;
  const runActivityPhase = session?.run.activity?.phase;
  const pendingApprovalId = pendingApproval?.id;
  const [recoveryRunId, setRecoveryRunId] = useState<AgentRun["id"]>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: run status, live activity, and approval changes can change recovery eligibility.
  useEffect(() => {
    setRecoveryRunId(undefined);
    if (!runId || !activeSource?.recoveryPending) return;
    let active = true;
    void activeSource
      .recoveryPending(runId)
      .then((pending) => {
        if (active && pending) setRecoveryRunId(runId);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeSource, runId, runStatus, runActivityPhase, pendingApprovalId]);

  const applySessionReceipt = (snapshot: AgentSessionSnapshot) => {
    const current = sessionRef.current;
    if (current?.run.id === snapshot.run.id) {
      if (isOlderSnapshot(current, snapshot)) return;
      sessionRef.current = snapshot;
      setSession(snapshot);
    }
    replaceHistoryEntry(snapshot);
  };

  // Restore persisted Side Panel session across close/reopen, even on restricted pages.
  useEffect(() => {
    // An explicit retry must reload even if the selected task has not changed.
    void loadRetry;
    const tabId = tab?.id;
    const tabUrl = tab?.url;
    setLoadError(undefined);
    if (tabId !== undefined && loadRequest?.tabId === tabId && loadRequest.empty) return;
    const version = ++currentReadVersion.current;
    const readVersion = ++snapshotReadVersion.current;
    setError(undefined);
    setPendingApproval(undefined);
    if (!source && !historySource) {
      return;
    }
    const restrictedTab =
      tabId === undefined ||
      extensionPage !== undefined ||
      unavailablePageHint(tabUrl) !== undefined;
    if (restrictedTab) {
      if (!hasChrome || !chrome.storage?.session || !historySource) {
        if (!sessionRef.current) setLoadError(undefined);
        return;
      }
      let active = true;
      void (async () => {
        const persisted = await getSidePanelActiveSession();
        if (!persisted?.runId) return undefined;
        return historySource.getHistory?.(persisted.runId) ?? historySource.get(persisted.runId);
      })()
        .then((restored) => {
          if (
            active &&
            restored &&
            currentReadVersion.current === version &&
            snapshotReadVersion.current === readVersion
          ) {
            sessionRef.current = restored;
            setSession(restored);
            setDraftConversationId(restored.conversation.id);
          }
        })
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }
    if (!source || tabId === undefined) return;
    let active = true;
    const requestedRunId = loadRequest?.tabId === tabId ? loadRequest.runId : undefined;
    const saved = requestedRunId ? undefined : visitedTabs.current.get(tabId)?.session;
    void (async () => {
      const persistedPanel =
        !requestedRunId && typeof chrome !== "undefined" && chrome.storage?.session
          ? await getSidePanelActiveSession()
          : undefined;
      const activeRunId =
        typeof chrome !== "undefined" && chrome.storage?.session
          ? await getActiveRun(tabId)
          : undefined;
      const runId = requestedRunId ?? activeRunId ?? persistedPanel?.runId ?? saved?.run.id;
      if (runId) {
        const typedRunId = runId as AgentSessionSnapshot["run"]["id"];
        const usingHistory =
          persistedPanel?.runId === runId &&
          !activeRunId &&
          !requestedRunId &&
          Boolean(historySource?.getHistory);
        let loaded: AgentSessionSnapshot | undefined;
        try {
          loaded = usingHistory
            ? await historySource!.getHistory!(typedRunId)
            : await source.get(typedRunId);
        } catch (cause) {
          const code =
            typeof cause === "object" && cause !== null && "code" in cause
              ? String((cause as { code?: unknown }).code ?? "")
              : "";
          const msg = cause instanceof Error ? cause.message : String(cause ?? "");
          const isStaleMissing = code === "NOT_FOUND" || /\bnot found\b/iu.test(msg);
          if (!isStaleMissing) throw cause;
          // Self-heal stale run pointers in session storage so a deleted run never traps the tab.
          if (typeof chrome !== "undefined" && chrome.storage?.session) {
            if (activeRunId === runId) void setActiveRun(tabId, undefined).catch(() => undefined);
            if (persistedPanel?.runId === runId)
              void setSidePanelActiveSession(undefined).catch(() => undefined);
          }
          loaded = undefined;
        }
        if (loaded) return loaded;
      }
      return source.current();
    })()
      .then((current) => {
        if (
          active &&
          tabRef.current?.id === tabId &&
          currentReadVersion.current === version &&
          snapshotReadVersion.current === readVersion
        ) {
          sessionRef.current = current ?? saved;
          setSession(current ?? saved);
          if (current) {
            setDraftConversationId(current.conversation.id);
          }
        }
      })
      .catch((cause: unknown) => {
        // 读取失败保留存储的活动任务，只提示可重试，不当作空会话。
        if (
          active &&
          tabRef.current?.id === tabId &&
          currentReadVersion.current === version &&
          snapshotReadVersion.current === readVersion
        ) {
          const msg = cause instanceof Error ? cause.message : String(cause ?? "");
          setLoadError(
            /extension context invalidated|receiving end does not exist/iu.test(msg)
              ? "扩展已更新或后台已重启，请关闭并重新打开侧边栏后重试。"
              : "读不到这个标签页的会话",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [extensionPage, hasChrome, historySource, loadRequest, loadRetry, source, tab?.id, tab?.url]);

  const retryLoad = useCallback(() => {
    setLoadError(undefined);
    setLoadRetry((attempt) => attempt + 1);
  }, []);

  useEffect(() => {
    if (
      typeof chrome === "undefined" ||
      !chrome.runtime?.onMessage ||
      tab?.id === undefined ||
      !source
    )
      return;
    const tabId = tab.id;
    let active = true;
    let version = 0;
    const unsubscribe = subscribeActiveRun(tabId, (runId) => {
      const request = ++version;
      ++currentReadVersion.current;
      if (!runId) {
        sessionRef.current = undefined;
        setSession(undefined);
        setDraftConversationId(newConversationId());
        return;
      }
      void source
        .get(runId as AgentSessionSnapshot["run"]["id"])
        .then((snapshot) => {
          if (!active || request !== version || !snapshot) return;
          sessionRef.current = snapshot;
          setSession(snapshot);
        })
        .catch(() => {
          if (active) setError("无法打开当前会话");
        });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [source, tab?.id]);
  const rememberRun = useCallback(
    (
      runId: string | undefined,
      tabId: number | null | undefined = tabRef.current?.id,
      conversationId = sessionRef.current?.conversation.id,
    ) => {
      if (typeof chrome !== "undefined" && chrome.storage?.session) {
        void setSidePanelActiveSession(
          runId
            ? {
                runId: runId as AgentRun["id"],
                ...(conversationId === undefined ? {} : { conversationId }),
              }
            : undefined,
        );
        if (typeof tabId === "number")
          void setActiveRun(tabId, runId).catch(() => setError("无法同步当前会话"));
      }
    },
    [],
  );

  // Stream run updates for the active conversation (both page-bound and unbound runs); coalesce snapshot reloads.
  useEffect(() => {
    const streamSource = activeSource ?? source;
    if (!streamSource) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pendingRun: AgentSessionSnapshot["run"] | undefined;
    const flush = () => {
      timer = undefined;
      const run = pendingRun;
      pendingRun = undefined;
      const conversation = sessionRef.current?.conversation.id ?? draftIdRef.current;
      if (!run || run.conversationId !== conversation) return;
      const version = currentReadVersion.current;
      const readVersion = ++snapshotReadVersion.current;
      const reader =
        (run.target === undefined || run.target.tabId !== tabRef.current?.id) &&
        historySource?.getHistory
          ? historySource.getHistory(run.id)
          : streamSource.get(run.id);
      void reader
        .then((snapshot) => {
          if (
            !snapshot ||
            (snapshot.run.target?.tabId !== undefined &&
              tabRef.current?.id !== undefined &&
              snapshot.run.target.tabId !== tabRef.current.id &&
              snapshot.conversation.id !== sessionRef.current?.conversation.id)
          )
            return;
          if (
            version !== currentReadVersion.current ||
            readVersion !== snapshotReadVersion.current ||
            snapshot.conversation.id !== conversation
          )
            return;
          const current = sessionRef.current;
          if (
            !current ||
            (current.run.id === snapshot.run.id
              ? !isOlderSnapshot(current, snapshot)
              : current.conversation.id === snapshot.conversation.id &&
                shouldPreferConversationRun(snapshot.run, current.run))
          ) {
            sessionRef.current = snapshot;
            setSession(snapshot);
            if (current && current.run.id !== snapshot.run.id) {
              rememberRun(snapshot.run.id, snapshot.run.target?.tabId, snapshot.conversation.id);
            }
          }
          // The flush already holds an authoritative snapshot for this run: patching that one
          // entry keeps the menu current without re-reading and re-sorting the whole library.
          replaceHistoryEntry(snapshot);
        })
        .catch(() => undefined);
    };
    const notifyCrossTabCompleted = (run: AgentRun) => {
      if (run.status !== "completed" || !run.target?.tabId) return;
      const currentBrowsed = browsedTabRef.current;
      if (!currentBrowsed || currentBrowsed.id === run.target.tabId) return;
      if (notifiedCrossTabCompletionRef.current.has(run.id)) return;
      notifiedCrossTabCompletionRef.current.add(run.id);
      let hostLabel = `标签页 ${run.target.tabId}`;
      if (run.target.url) {
        try {
          hostLabel = new URL(run.target.url).hostname || hostLabel;
        } catch {
          // Keep fallback label when URL cannot be parsed.
        }
      }
      const targetSnapshot = run.target;
      toastPush.current?.({
        kind: "success",
        key: `bg-completed:${run.id}`,
        title: "后台任务已完成",
        description: hostLabel,
        durationMs: 6_000,
        action: {
          label: "去查看",
          onClick: () => focusOrOpenTargetRef.current(targetSnapshot),
        },
      });
    };
    const unsubscribe = streamSource.subscribe(
      (run) => {
        const activeConversationId = sessionRef.current?.conversation.id ?? draftIdRef.current;
        if (run.conversationId !== activeConversationId) {
          if (isActiveBackgroundStatus(run.status)) {
            trackKnownActive(run.conversationId);
            clearConversationUnreadCompleted(run.conversationId);
          } else if (run.status === "completed") {
            const wasKnownActive = consumeKnownActive(run.conversationId);
            setHistory((current) => {
              const index = current.findIndex(
                (entry) => entry.conversation.id === run.conversationId,
              );
              const existing = index >= 0 ? current[index] : undefined;
              const wasActive =
                wasKnownActive ||
                (existing !== undefined && isActiveBackgroundStatus(existing.run.status));
              if (wasActive) {
                markConversationUnreadCompleted(run.conversationId, run.id);
                notifyCrossTabCompleted(run);
              }
              if (index < 0 || !existing) return current;
              if (existing.run.id === run.id && existing.run.status === run.status) return current;
              const next = [...current];
              next[index] = {
                ...existing,
                run: { ...existing.run, ...run },
                conversation: {
                  ...existing.conversation,
                  updatedAt: Math.max(existing.conversation.updatedAt, run.updatedAt),
                },
              };
              return next;
            });
            return;
          }
          setHistory((current) => {
            const index = current.findIndex(
              (entry) => entry.conversation.id === run.conversationId,
            );
            if (index < 0) return current;
            const existing = current[index];
            if (!existing) return current;
            if (existing.run.id === run.id && existing.run.status === run.status) return current;
            const next = [...current];
            next[index] = {
              ...existing,
              run: { ...existing.run, ...run },
              conversation: {
                ...existing.conversation,
                updatedAt: Math.max(existing.conversation.updatedAt, run.updatedAt),
              },
            };
            return next;
          });
          return;
        }
        if (run.status === "completed") {
          const wasActive =
            consumeKnownActive(run.conversationId) ||
            (sessionRef.current?.run.status !== undefined &&
              isActiveBackgroundStatus(sessionRef.current.run.status));
          if (wasActive) {
            notifyCrossTabCompleted(run);
            if (typeof document !== "undefined" && document.visibilityState === "hidden") {
              markConversationUnreadCompleted(run.conversationId, run.id);
            }
          }
        } else if (isActiveBackgroundStatus(run.status)) {
          trackKnownActive(run.conversationId);
          clearConversationUnreadCompleted(run.conversationId);
        }
        if (
          run.target?.tabId !== undefined &&
          tabRef.current?.id !== undefined &&
          run.target.tabId !== tabRef.current.id &&
          run.conversationId !== sessionRef.current?.conversation.id
        )
          return;
        const currentRun = sessionRef.current?.run;
        if (
          currentRun &&
          currentRun.conversationId === run.conversationId &&
          !shouldPreferConversationRun(run, currentRun)
        )
          return;
        if (pendingRun && !shouldPreferConversationRun(run, pendingRun)) return;
        pendingRun = run;
        const delayMs =
          typeof document !== "undefined" && document.visibilityState === "hidden" ? 2000 : 120;
        timer ??= setTimeout(flush, delayMs);
      },
      (rawRun, eventType) => {
        if (rawRun.conversationId === (sessionRef.current?.conversation.id ?? draftIdRef.current)) {
          return true;
        }
        // Background conversations only affect history badges on status/completion transitions,
        // never on per-token transcript_updated deltas.
        if (eventType === "transcript_updated") return false;
        const status = rawRun.status;
        return (
          status === "completed" ||
          (typeof status === "string" && isActiveBackgroundStatus(status as AgentRun["status"]))
        );
      },
    );
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [
    activeSource,
    clearConversationUnreadCompleted,
    consumeKnownActive,
    historySource,
    markConversationUnreadCompleted,
    rememberRun,
    replaceHistoryEntry,
    setHistory,
    source,
    trackKnownActive,
  ]);

  const sessionRunId = session?.run.id;
  const sessionRunStatus = session?.run.status;
  const sessionActiveToolCallId = session?.run.activeToolCallId;
  useEffect(() => {
    if (
      !sessionRunId ||
      sessionRunStatus !== "paused" ||
      !sessionActiveToolCallId ||
      !activeSource?.getPendingApproval
    ) {
      setPendingApproval(undefined);
      setApprovalError(undefined);
      return;
    }
    let active = true;
    void activeSource
      .getPendingApproval(sessionRunId)
      .then((call) => {
        if (active) setPendingApproval(call);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeSource, sessionRunId, sessionRunStatus, sessionActiveToolCallId]);

  const syncLatestConversationRun = useCallback(
    async (conversationId: ConversationId) => {
      const listSource = historySource ?? activeSource ?? source;
      if (!listSource) return;
      const listed = await (listSource.listHistory?.() ?? listSource.list()).catch(() => undefined);
      if (!listed) return;
      const latestSummary = listed.find((entry) => entry.conversation.id === conversationId);
      if (!latestSummary) return;
      const current = sessionRef.current;
      if (!current || current.conversation.id !== conversationId) return;
      const reader =
        (latestSummary.run.target === undefined ||
          latestSummary.run.target.tabId !== tabRef.current?.id) &&
        historySource?.getHistory
          ? historySource.getHistory(latestSummary.run.id)
          : (activeSource ?? source ?? listSource).get(latestSummary.run.id);
      const full = await reader.catch(() => undefined);
      if (!full || sessionRef.current?.conversation.id !== conversationId) return;
      sessionRef.current = full;
      setSession(full);
      rememberRun(full.run.id, full.run.target?.tabId, full.conversation.id);
      replaceHistoryEntry(full);
    },
    [activeSource, historySource, rememberRun, replaceHistoryEntry, source],
  );

  // If history reports a newer (or non-terminal) run for the currently displayed conversation,
  // switch to that run so the panel never stays stuck on an older completed run while another
  // run in the same conversation is active or awaiting approval.
  useEffect(() => {
    const current = session;
    if (!current) return;
    const match = history.find((entry) => entry.conversation.id === current.conversation.id);
    if (!match || match.run.id === current.run.id) return;
    if (!shouldPreferConversationRun(match.run, current.run)) return;
    const reader =
      (match.run.target === undefined || match.run.target.tabId !== tabRef.current?.id) &&
      historySource?.getHistory
        ? historySource.getHistory(match.run.id)
        : (activeSource ?? source)?.get(match.run.id);
    if (!reader) return;
    let active = true;
    void reader
      .then((full) => {
        if (!active || !full || sessionRef.current?.conversation.id !== current.conversation.id)
          return;
        sessionRef.current = full;
        setSession(full);
        rememberRun(full.run.id, full.run.target?.tabId, full.conversation.id);
        replaceHistoryEntry(full);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeSource, history, historySource, rememberRun, replaceHistoryEntry, session, source]);

  // Resync active/paused runs when the Side Panel regains visibility (e.g., after an extension
  // reload or service worker restart) so interrupted runs surface recovery instead of stale cards.
  useEffect(() => {
    if (!activeSource || typeof document === "undefined") return;
    const resync = () => {
      if (document.visibilityState !== "visible") return;
      const current = sessionRef.current;
      if (!current) return;
      if (
        ["running", "waiting_model", "waiting_tool", "waiting_document", "paused"].includes(
          current.run.status,
        )
      ) {
        const reader =
          current.run.target === undefined && historySource?.getHistory
            ? historySource.getHistory(current.run.id)
            : activeSource.get(current.run.id);
        void reader
          .then((latest) => {
            if (!latest || sessionRef.current?.run.id !== latest.run.id) return;
            sessionRef.current = latest;
            setSession(latest);
            replaceHistoryEntry(latest);
          })
          .catch(() => undefined);
        return;
      }
      void syncLatestConversationRun(current.conversation.id);
    };
    document.addEventListener("visibilitychange", resync);
    return () => document.removeEventListener("visibilitychange", resync);
  }, [activeSource, historySource, replaceHistoryEntry, syncLatestConversationRun]);

  useEffect(() => {
    if (
      session &&
      !["running", "waiting_model", "waiting_tool", "waiting_document"].includes(session.run.status)
    )
      setStopping(false);
  }, [session]);

  const conversationId = session?.conversation.id ?? draftConversationId;
  const conversationRef = useRef(conversationId);
  conversationRef.current = conversationId;
  /**
   * Persist the draft we are leaving, and give an unsent draft a backend task so the old
   * tab keeps its conversation in history.
   *
   * Task creation stays awaited on both paths. It only runs for a non-empty draft with no
   * task yet, and skipping it would either drop that tab's history entry or — because the
   * target is resolved from the sending tab — risk binding the old conversation to a page
   * the tab has since navigated to.
   */
  const preserveCurrentDraft = useCallback(async () => {
    const id = conversationRef.current;
    const target = tabRef.current;
    const targetId = target?.id;
    // Fast-path: when leaving an existing persisted conversation with no unsaved local draft edits,
    // skip the blocking background draft flush so switching conversations is instantaneous.
    if (sessionRef.current && !draftController.hasPendingChanges(id)) {
      return;
    }
    let view: Awaited<ReturnType<ConversationDraftController["flush"]>>;
    try {
      view = await draftController.flush(id);
    } catch (cause) {
      throw new DraftFlushError(cause);
    }
    if (
      !sessionRef.current &&
      source &&
      (view.draft.text || view.draft.artifactIds.length) &&
      !unavailablePageHint(target?.url)
    ) {
      let created: AgentSessionSnapshot;
      try {
        created = await source.create(id);
      } catch (cause) {
        throw new DraftTaskCreationError(cause);
      }
      if (conversationRef.current === id && tabRef.current?.id === targetId) {
        sessionRef.current = created;
        setSession(created);
      }
      replaceHistoryEntry(created);
    }
    return view;
  }, [draftController, replaceHistoryEntry, source]);
  const onSendRef = useRef<
    | ((
        draft: ConversationDraft,
        relatedPages?: Array<{ title: string; url: string; text: string }>,
      ) => Promise<boolean>)
    | undefined
  >(undefined);
  const handledRequest = useRef<SidePanelChatRequest | undefined>(undefined);
  useEffect(() => {
    if (!request || handledRequest.current === request) return;
    handledRequest.current = request;
    if (request.kind === "send_prompt") {
      onActivateChat?.();
      const prompt = request.prompt.trim();
      if (prompt) {
        void onSendRef.current?.({
          conversationId: conversationRef.current,
          text: prompt,
          artifactIds: [],
          revision: 0,
          updatedAt: Date.now(),
        });
      }
      return;
    }
    if (request.kind === "compose_context") {
      const { intent } = request;
      if (!consumedComposeIntentIds.current.has(intent.intentId)) {
        consumedComposeIntentIds.current.add(intent.intentId);
        if (intent.context.kind === "artifact") {
          void draftController
            .addArtifactId(conversationRef.current, intent.context.artifactId)
            .catch(() => setError("无法附带截图附件，请重试"));
        } else if (intent.context.kind === "page" && intent.context.presetPrompt) {
          const preset = intent.context.presetPrompt;
          const currentText = draftController.getCurrentText(conversationRef.current)?.trim() ?? "";
          const nextText = currentText ? `${currentText}\n\n${preset}` : preset;
          void draftController.setText(conversationRef.current, nextText).catch(() => undefined);
        } else {
          const reference = contextReferenceFromIntent(intent);
          setContextReferences((current) => {
            const withoutDup = current.filter(
              (item) =>
                !(
                  item.kind === reference.kind &&
                  item.text === reference.text &&
                  item.url === reference.url
                ),
            );
            return [...withoutDup, reference].slice(-MAX_CONTEXT_REFERENCES);
          });
        }
      }
      setComposerFocusRequest((count) => count + 1);
      onActivateChat?.();
      return;
    }
    if (editorStatus.current.busy || startingRef.current) {
      setError("正在交接草稿，请稍后再切换任务");
      return;
    }
    if (request.kind === "focus_run") {
      const reader = historySource ?? source;
      if (!reader) return;
      const version = ++currentReadVersion.current;
      setChangingTask(true);
      void (async () => {
        await preserveCurrentDraft();
        const snapshot = await (reader.getHistory?.(request.runId) ?? reader.get(request.runId));
        if (version !== currentReadVersion.current) return;
        if (!snapshot) throw new Error("找不到这个会话");
        const savedTarget = snapshot.run.target;
        const nextTab = savedTarget
          ? browsedTabRef.current?.id === savedTarget.tabId &&
            browsedTabRef.current.url === savedTarget.url
            ? browsedTabRef.current
            : {
                id: savedTarget.tabId,
                windowId: savedTarget.windowId,
                url: savedTarget.url,
                title: savedTarget.url,
              }
          : browsedTabRef.current;
        if (nextTab && !sameTab(nextTab, targetRef.current)) switchTarget(nextTab);
        rememberRun(snapshot.run.id, savedTarget?.tabId ?? null, snapshot.conversation.id);
        if (nextTab) setLoadRequest({ tabId: nextTab.id, empty: true });
        sessionRef.current = snapshot;
        setSession(snapshot);
        replaceHistoryEntry(snapshot);
        setDraftConversationId(snapshot.conversation.id);
        if (snapshot.run.status === "paused" && reader.getPendingApproval) {
          void reader
            .getPendingApproval(snapshot.run.id)
            .then((call) => {
              if (sessionRef.current?.run.id === snapshot.run.id) setPendingApproval(call);
            })
            .catch(() => undefined);
        }
        onActivateChat?.();
      })()
        .catch((cause: unknown) => setError(errorText(cause, "无法打开目标会话，原草稿仍保留")))
        .finally(() => setChangingTask(false));
      return;
    }
    const nextTab =
      request.kind === "open" && request.run.target
        ? {
            id: request.run.target.tabId,
            windowId: request.run.target.windowId,
            url: request.run.target.url,
            title: request.run.target.url,
          }
        : browsedTab;
    if (!nextTab && request.kind !== "open") {
      setError("请先选择一个可用的网页");
      return;
    }
    const version = ++currentReadVersion.current;
    setChangingTask(true);
    void (async () => {
      await preserveCurrentDraft();
      const scoped =
        agentSource ??
        (hasChrome
          ? createChromeAgentSource(
              request.kind === "open" && !request.run.target ? null : (nextTab?.id ?? null),
            )
          : undefined);
      let snapshot: AgentSessionSnapshot | undefined;
      if (request.kind === "open")
        snapshot = await (scoped?.getHistory?.(request.run.id) ?? scoped?.get(request.run.id));
      else if (nextTab && !unavailablePageHint(nextTab.url)) {
        try {
          snapshot = await scoped?.create();
        } catch (cause) {
          throw new DraftTaskCreationError(cause);
        }
      }
      if (request.kind === "open" && !snapshot) throw new Error("找不到这个会话");
      let resolvedTab = nextTab;
      if (request.kind === "open" && nextTab) {
        const current = browsedTabRef.current;
        if (current?.id === nextTab.id && current.url === nextTab.url) {
          resolvedTab = current;
        } else if (nextTab.url && typeof chrome !== "undefined" && chrome.tabs?.get) {
          try {
            const live = await chrome.tabs.get(nextTab.id);
            // A reused or navigated tab must not lend an unrelated title to this task.
            if (live.url === nextTab.url) {
              resolvedTab = {
                ...nextTab,
                title: live.title || nextTab.url,
                windowId: live.windowId,
              };
            }
          } catch {
            // A closed or inaccessible tab keeps its saved URL as the label.
          }
        }
      }
      if (version !== currentReadVersion.current) return;
      if (resolvedTab) switchTarget(resolvedTab);
      rememberRun(
        snapshot?.run.id,
        request.kind === "open" && !request.run.target ? undefined : nextTab?.id,
        snapshot?.conversation.id,
      );
      if (nextTab) setLoadRequest({ tabId: nextTab.id, empty: true });
      sessionRef.current = snapshot;
      setSession(snapshot);
      setDraftConversationId(snapshot?.conversation.id ?? newConversationId());
    })()
      .catch((cause: unknown) => setError(errorText(cause, "无法切换会话，原草稿仍保留")))
      .finally(() => setChangingTask(false));
  }, [
    agentSource,
    browsedTab,
    draftController,
    hasChrome,
    historySource,
    onActivateChat,
    preserveCurrentDraft,
    rememberRun,
    replaceHistoryEntry,
    request,
    setComposerFocusRequest,
    setContextReferences,
    source,
    switchTarget,
  ]);
  const permissionContext = useRef({ tabId: tab?.id, conversationId });
  permissionContext.current = { tabId: tab?.id, conversationId };
  // The side panel has no page document, so the background always rejects a
  // per-conversation approval view from it; don't ask (it only logged errors).
  const approvalView = useConversationApprovalView(undefined, session?.conversation.id);

  const resolveLiveBrowsedTab = useCallback(async (): Promise<FollowedTab | undefined> => {
    const current = browsedTabRef.current;
    if (!hasChrome || tabSource !== undefined) return current;
    if (current !== undefined) {
      const alive = await lookupLiveTab(current.id);
      if (alive) {
        if (!sameTab(alive, current)) {
          browsedTabRef.current = alive;
          setBrowsedTab(alive);
        }
        return alive;
      }
    }
    const fresh = await queryCurrentActiveTab(current?.windowId ?? targetRef.current?.windowId);
    if (!sameTab(fresh, browsedTabRef.current)) {
      browsedTabRef.current = fresh;
      setBrowsedTab(fresh);
    }
    return fresh;
  }, [hasChrome, tabSource]);

  const createDraftSafely = useCallback(
    async (fallbackSource: AgentSource, convId: ConversationId): Promise<AgentSessionSnapshot> => {
      if (!hasChrome || agentSource !== undefined) {
        return fallbackSource.create(convId);
      }
      const live = attachCurrentPage ? await resolveLiveBrowsedTab() : undefined;
      const preferredSource =
        attachCurrentPage && live?.url && !unavailablePageHint(live.url)
          ? createChromeAgentSource(live.id)
          : (historySource ?? fallbackSource);
      try {
        return await preferredSource.create(convId);
      } catch (cause) {
        if (isTargetUnavailableError(cause) && historySource && preferredSource !== historySource) {
          return historySource.create(convId);
        }
        throw cause;
      }
    },
    [agentSource, attachCurrentPage, hasChrome, historySource, resolveLiveBrowsedTab],
  );

  const { permission, onModel, modelControl, onAutoSteerPrompt } = useSidePanelSessionControls({
    session,
    sessionRef,
    setSession,
    activeSource,
    source,
    historySource,
    attachCurrentPage,
    tabReadable,
    tab,
    providerConfigured,
    defaultModel,
    availableModels,
    defaultConversationMode,
    setDefaultConversationMode,
    inheritedExecutionMode,
    changingTask,
    editorBusy: editorStatus.current.busy,
    readinessSource,
    currentReadVersion,
    permissionContext,
    createDraftSafely,
    applySessionReceipt,
    toastPush,
  });

  const startDraft = useCallback(
    async (
      draft: ConversationDraft,
      relatedPages?: Array<{ title: string; url: string; text: string }>,
      destination?: FollowedTab,
      references: readonly ComposerContextReference[] = [],
    ): Promise<boolean> => {
      const boundSource = source ?? historySource;
      if (
        !boundSource ||
        editorStatus.current.busy ||
        editorStatus.current.readOnly ||
        startingRef.current
      )
        return false;
      if (draft.conversationId !== conversationRef.current) {
        setError("任务状态已变化，请重新发送");
        return false;
      }
      const boundTabId = targetRef.current?.id;
      const current = sessionRef.current;
      const previousTabId = current?.run.target?.tabId;
      if (isTargetLocked(current)) {
        setError("当前任务尚未结束，请使用排队或插话");
        return false;
      }
      currentReadVersion.current += 1;
      setError(undefined);
      startingRef.current = true;
      if (destination) {
        setStartingTarget(destination);
        setStartingUnbound(false);
      } else {
        setStartingTarget(undefined);
        setStartingUnbound(true);
      }
      const environment = buildSendEnvironment(relatedPages, references);
      const startWithDestination = async (nextDestination: FollowedTab | undefined) => {
        const nextMoving = nextDestination?.id !== undefined && nextDestination.id !== boundTabId;
        const destinationSource =
          nextDestination === undefined
            ? (historySource ?? boundSource)
            : !agentSource && (nextMoving || !tabReadable)
              ? createChromeAgentSource(nextDestination.id)
              : boundSource;
        return destinationSource.start(
          draft.text,
          current && RESUMABLE.has(current.run.status) ? current.run.id : undefined,
          draft.artifactIds,
          environment,
          draft.conversationId,
          nextDestination?.url
            ? {
                url: nextDestination.url,
                ...(previousTabId !== undefined && previousTabId !== nextDestination.id
                  ? { previousTabId }
                  : {}),
              }
            : undefined,
        );
      };
      try {
        let effectiveDestination = destination;
        let started: AgentSessionSnapshot;
        try {
          started = await startWithDestination(effectiveDestination);
        } catch (cause) {
          if (!isTargetUnavailableError(cause) || !hasChrome || agentSource !== undefined) {
            throw cause;
          }
          const fresh = await queryCurrentActiveTab(
            destination?.windowId ?? targetRef.current?.windowId,
          );
          if (!sameTab(fresh, browsedTabRef.current)) {
            browsedTabRef.current = fresh;
            setBrowsedTab(fresh);
          }
          const retryDestination =
            attachCurrentPage &&
            fresh &&
            fresh.id !== destination?.id &&
            fresh.url &&
            !unavailablePageHint(fresh.url)
              ? fresh
              : undefined;
          effectiveDestination = retryDestination;
          if (retryDestination) {
            setStartingTarget(retryDestination);
            setStartingUnbound(false);
          } else {
            setStartingTarget(undefined);
            setStartingUnbound(true);
          }
          started = await startWithDestination(retryDestination);
        }
        rememberRun(started.run.id, effectiveDestination?.id, started.conversation.id);
        if (tabRef.current?.id === boundTabId && conversationRef.current === draft.conversationId) {
          if (effectiveDestination && !sameTab(effectiveDestination, targetRef.current)) {
            targetRef.current = effectiveDestination;
            setOpenedHistory(undefined);
            setTab(effectiveDestination);
            setLoadRequest({ tabId: effectiveDestination.id, empty: true });
          } else if (effectiveDestination === undefined) {
            setOpenedHistory(undefined);
          }
          sessionRef.current = started;
          setSession(started);
          replaceHistoryEntry(started);
          if (references.length > 0) setContextReferences([]);
        } else if (effectiveDestination) {
          const previous = visitedTabs.current.get(effectiveDestination.id);
          if (previous)
            visitedTabs.current.set(effectiveDestination.id, { ...previous, session: started });
        }
        await draftController
          .consume(draft.conversationId, draft.revision, {
            text: draft.text,
            artifactIds: draft.artifactIds,
          })
          .catch(() => draftController.load(draft.conversationId).catch(() => undefined));
        return true;
      } catch (cause) {
        if (tabRef.current?.id === boundTabId && conversationRef.current === draft.conversationId) {
          if (isStaleRunConflictError(cause) && sessionRef.current) {
            void syncLatestConversationRun(sessionRef.current.conversation.id);
          }
          setError(errorText(cause, "无法启动 Agent"));
        }
        return false;
      } finally {
        startingRef.current = false;
        setStartingTarget(undefined);
        setStartingUnbound(false);
      }
    },
    [
      agentSource,
      attachCurrentPage,
      draftController,
      hasChrome,
      historySource,
      rememberRun,
      replaceHistoryEntry,
      setContextReferences,
      setOpenedHistory,
      source,
      syncLatestConversationRun,
      tabReadable,
    ],
  );

  const onSend = useCallback(
    async (
      draft: ConversationDraft,
      relatedPages?: Array<{ title: string; url: string; text: string }>,
    ): Promise<boolean> => {
      if ((!source && !historySource) || editorStatus.current.busy || editorStatus.current.readOnly)
        return false;
      setLoadError(undefined);
      setClosedTabRecovery(undefined);
      setPageNotice();
      if (liveStateRef.current.status === "active") {
        const liveSource = activeSource ?? source ?? historySource;
        if (!liveSource?.sendLive) return false;
        setError(undefined);
        try {
          const result = await liveSource.sendLive({
            text: draft.text,
            conversationId: liveStateRef.current.conversationId,
            runId: liveStateRef.current.runId,
          });
          setLiveState(result.live);
          sessionRef.current = result.snapshot;
          setSession(result.snapshot);
          rememberRun(
            result.snapshot.run.id,
            result.snapshot.run.target?.tabId,
            result.snapshot.conversation.id,
          );
          replaceHistoryEntry(result.snapshot);
          await draftController
            .consume(draft.conversationId, draft.revision, {
              text: draft.text,
              artifactIds: draft.artifactIds,
            })
            .catch(() => draftController.load(draft.conversationId).catch(() => undefined));
          return true;
        } catch (cause) {
          if (!isLiveUserStopAbortError(cause)) {
            setError(errorText(cause, t("chat.error.draftTaskCreate"), t));
          }
          if (liveSource.getLiveState) {
            void liveSource
              .getLiveState()
              .then((freshLive) => {
                if (freshLive) setLiveState(freshLive);
              })
              .catch(() => undefined);
          }
          return false;
        }
      }
      if (providerConfigured === false) {
        setError(PROVIDER_NOT_CONFIGURED_ERROR);
        return false;
      }
      if (!sameTab(browsedTab, browsedTabRef.current)) {
        setPageNotice("当前页面已切换，请重新发送。输入已保留。");
        return false;
      }
      const destination = hasChrome && !tabSource ? await resolveLiveBrowsedTab() : browsedTab;
      if (!destination?.url) {
        if (!attachCurrentPage || (hasChrome && !tabSource && destination === undefined)) {
          return startDraft(draft, relatedPages, undefined, contextReferences);
        }
        setPageNotice("当前页面尚未就绪，请稍后重试。输入已保留。");
        return false;
      }
      const unavailable = unavailablePageHint(destination.url);
      if (!attachCurrentPage || unavailable) {
        return startDraft(draft, relatedPages, undefined, contextReferences);
      }
      const shouldAttachLiveSelection =
        activeLiveSelection !== undefined &&
        liveSelectionReference !== undefined &&
        destination.id === activeLiveSelection.tabId &&
        !contextReferences.some((item) => item.kind === "selection" && item.text?.trim());
      const effectiveReferences: readonly ComposerContextReference[] = shouldAttachLiveSelection
        ? [...contextReferences, liveSelectionReference]
        : contextReferences;
      const accepted = await startDraft(draft, relatedPages, destination, effectiveReferences);
      if (accepted && shouldAttachLiveSelection) {
        dismissLiveSelection(activeLiveSelection);
      }
      return accepted;
    },
    [
      activeLiveSelection,
      activeSource,
      attachCurrentPage,
      browsedTab,
      contextReferences,
      dismissLiveSelection,
      draftController,
      hasChrome,
      historySource,
      liveSelectionReference,
      providerConfigured,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
      setPageNotice,
      source,
      startDraft,
      t,
      tabSource,
    ],
  );

  onSendRef.current = onSend;
  const [queued, setQueued] = useState<QueuedInstruction[]>([]);
  const [pendingSteers, setPendingSteers] = useState<
    Array<{ id: string; runId: AgentRun["id"]; text: string; baseUserCount: number }>
  >([]);
  const queueRunId = session?.run.id;
  const sessionStatus = session?.run.status;
  const sessionMessages = session?.messages;
  useEffect(() => {
    setPendingSteers((current) => {
      if (current.length === 0) return current;
      if (
        !queueRunId ||
        !sessionStatus ||
        !["running", "waiting_model", "waiting_tool", "waiting_document", "paused"].includes(
          sessionStatus,
        )
      ) {
        return [];
      }
      const userMessages = (sessionMessages ?? []).filter((m) => m.role === "user");
      const next = current.filter((item) => {
        if (item.runId !== queueRunId) return false;
        const addedAfter = userMessages.slice(item.baseUserCount);
        return !addedAfter.some((m) => m.content.trim() === item.text.trim());
      });
      return next.length === current.length ? current : next;
    });
  }, [queueRunId, sessionStatus, sessionMessages]);
  const reloadQueue = useCallback(() => {
    if (!queueRunId || !activeSource) {
      setQueued((current) => (current.length === 0 ? current : []));
      return;
    }
    void Promise.resolve()
      .then(() => activeSource.listQueue(queueRunId))
      .then((items) => {
        const next = Array.isArray(items) ? items : [];
        setQueued((current) => (current.length === 0 && next.length === 0 ? current : next));
      })
      .catch(() => undefined);
  }, [activeSource, queueRunId]);
  useEffect(() => {
    void sessionStatus;
    reloadQueue();
  }, [reloadQueue, sessionStatus]);

  const executeRestart = useCallback(
    async (
      current: AgentSessionSnapshot,
      messageId: CanonicalMessage["id"],
      input: { action: "edit"; prompt: string } | { action: "regenerate" },
      mode: "auto" | "current" | "unbound" = "auto",
    ): Promise<boolean> => {
      const isUnboundRun =
        current.run.contextScope === "unbound" || current.run.target === undefined;
      const targetTabId = current.run.target?.tabId;
      const liveTab =
        (hasChrome && !tabSource ? await resolveLiveBrowsedTab() : browsedTabRef.current) ??
        targetRef.current;
      const liveReadable = liveTab?.id !== undefined && !unavailablePageHint(liveTab.url);
      const liveSameOrigin = liveReadable && sameOrigin(current.run.target?.url, liveTab.url);
      let restartSource: AgentSource | undefined;
      let rebindTarget: FollowedTab | undefined;

      if (mode === "unbound") {
        restartSource = historySource ?? activeSource ?? source;
      } else if (mode === "current") {
        if (!liveReadable || !liveTab) {
          setError(t("errors.targetUnavailable"));
          return false;
        }
        restartSource =
          !agentSource && hasChrome
            ? createChromeAgentSource(liveTab.id)
            : (activeSource ?? source);
        rebindTarget = liveTab;
      } else {
        const needsReturnToPage =
          !isUnboundRun &&
          !liveSameOrigin &&
          ((targetTabId !== undefined && targetTabId !== tabRef.current?.id) ||
            (getOpenedHistory() === current.conversation.id &&
              (!current.run.target ||
                !(await isSavedPageAvailable(targetRef.current, browsedTabRef.current)))));
        if (!isUnboundRun && !liveSameOrigin) {
          const originalAlive =
            targetTabId !== undefined && hasChrome && !tabSource
              ? Boolean(await lookupLiveTab(targetTabId))
              : undefined;
          if (originalAlive === false) {
            setError(undefined);
            setClosedTabRecovery(
              input.action === "edit"
                ? { kind: "edit", runId: current.run.id, messageId, prompt: input.prompt }
                : { kind: "regenerate", runId: current.run.id, messageId },
            );
            return false;
          }
          if (needsReturnToPage) {
            setError(t("chat.error.returnBeforeEdit"));
            return false;
          }
        }
        if (
          !isUnboundRun &&
          liveSameOrigin &&
          liveTab?.id !== undefined &&
          liveTab.id !== targetTabId
        ) {
          restartSource =
            !agentSource && hasChrome
              ? createChromeAgentSource(liveTab.id)
              : (activeSource ?? source);
          rebindTarget = liveTab;
        } else {
          restartSource = activeSource ?? source;
        }
      }

      if (!restartSource) return false;
      if (sessionRef.current?.run.id !== current.run.id) return false;
      setError(undefined);
      setClosedTabRecovery(undefined);
      const fallbackError =
        input.action === "edit" ? t("chat.error.editRegenerate") : t("chat.error.regenerate");
      return restartSource
        .restart(current.run.id, messageId, input)
        .then((snapshot) => {
          if (rebindTarget && !sameTab(rebindTarget, targetRef.current)) {
            ++currentReadVersion.current;
            targetRef.current = rebindTarget;
            setOpenedHistory(undefined);
            setLoadRequest({ tabId: rebindTarget.id, empty: true });
            setTab(rebindTarget);
          } else if (mode === "unbound") {
            setOpenedHistory(undefined);
          }
          sessionRef.current = snapshot;
          setSession(snapshot);
          rememberRun(snapshot.run.id, snapshot.run.target?.tabId, snapshot.conversation.id);
          replaceHistoryEntry(snapshot);
          return true;
        })
        .catch((cause: unknown) => {
          if (isTargetUnavailableError(cause) && mode === "auto") {
            setError(undefined);
            setClosedTabRecovery(
              input.action === "edit"
                ? { kind: "edit", runId: current.run.id, messageId, prompt: input.prompt }
                : { kind: "regenerate", runId: current.run.id, messageId },
            );
            return false;
          }
          if (isStaleRunConflictError(cause)) {
            void syncLatestConversationRun(current.conversation.id);
          }
          setError(errorText(cause, fallbackError, t));
          return false;
        });
    },
    [
      activeSource,
      agentSource,
      getOpenedHistory,
      hasChrome,
      historySource,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
      setOpenedHistory,
      source,
      syncLatestConversationRun,
      t,
      tabSource,
    ],
  );

  const executeRunQueued = useCallback(
    async (runId: AgentRun["id"], mode: "auto" | "current" | "unbound" = "auto"): Promise<void> => {
      const current = sessionRef.current;
      const isUnboundRun =
        current !== undefined &&
        (current.run.contextScope === "unbound" || current.run.target === undefined);
      const targetTabId = current?.run.target?.tabId;
      let runSource = activeSource;
      let pageBinding: { url: string; previousTabId?: number } | undefined;
      let rebindTarget: FollowedTab | undefined;

      if (mode === "unbound") {
        runSource = historySource ?? activeSource;
      } else if (mode === "current") {
        const liveTab = await resolveLiveBrowsedTab();
        if (!liveTab?.url || unavailablePageHint(liveTab.url)) {
          setError(t("errors.targetUnavailable"));
          return;
        }
        runSource = !agentSource && hasChrome ? createChromeAgentSource(liveTab.id) : activeSource;
        pageBinding = {
          url: liveTab.url,
          ...(targetTabId !== undefined && targetTabId !== liveTab.id
            ? { previousTabId: targetTabId }
            : {}),
        };
        rebindTarget = liveTab;
      } else if (!isUnboundRun && targetTabId !== undefined && hasChrome && !tabSource) {
        const originalAlive = await lookupLiveTab(targetTabId);
        if (!originalAlive) {
          const liveTab = await resolveLiveBrowsedTab();
          if (
            liveTab?.url &&
            !unavailablePageHint(liveTab.url) &&
            sameOrigin(current?.run.target?.url, liveTab.url)
          ) {
            runSource = !agentSource ? createChromeAgentSource(liveTab.id) : activeSource;
            pageBinding = {
              url: liveTab.url,
              ...(targetTabId !== liveTab.id ? { previousTabId: targetTabId } : {}),
            };
            rebindTarget = liveTab;
          } else {
            setError(undefined);
            setClosedTabRecovery({ kind: "queue.run", runId });
            return;
          }
        }
      }

      if (!runSource) return;
      setError(undefined);
      setClosedTabRecovery(undefined);
      try {
        const next = await (pageBinding
          ? runSource.runQueued(runId, pageBinding)
          : runSource.runQueued(runId));
        if (rebindTarget && !sameTab(rebindTarget, targetRef.current)) {
          ++currentReadVersion.current;
          targetRef.current = rebindTarget;
          setOpenedHistory(undefined);
          setLoadRequest({ tabId: rebindTarget.id, empty: true });
          setTab(rebindTarget);
        } else if (mode === "unbound") {
          setOpenedHistory(undefined);
        }
        sessionRef.current = next;
        setSession(next);
        rememberRun(next.run.id, next.run.target?.tabId, next.conversation.id);
        replaceHistoryEntry(next);
        reloadQueue();
      } catch (cause) {
        if (isTargetUnavailableError(cause) && mode === "auto") {
          setError(undefined);
          setClosedTabRecovery({ kind: "queue.run", runId });
          return;
        }
        setError(errorText(cause, t("chat.error.runQueued"), t));
      }
    },
    [
      activeSource,
      agentSource,
      hasChrome,
      historySource,
      reloadQueue,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
      setOpenedHistory,
      t,
      tabSource,
    ],
  );

  const handleClosedTabRecovery = useCallback(
    async (mode: "current" | "unbound") => {
      const pending = closedTabRecovery;
      if (!pending) return;
      if (pending.kind === "queue.run") {
        await executeRunQueued(pending.runId, mode);
        return;
      }
      const current = sessionRef.current;
      if (!current || current.run.id !== pending.runId) {
        setClosedTabRecovery(undefined);
        return;
      }
      await executeRestart(
        current,
        pending.messageId,
        pending.kind === "edit"
          ? { action: "edit", prompt: pending.prompt }
          : { action: "regenerate" },
        mode,
      );
    },
    [closedTabRecovery, executeRestart, executeRunQueued],
  );
  const sendRunInstruction = async (
    message: string,
    kind: "queue" | "steer",
    artifactIds: readonly string[] = [],
  ) => {
    if (!session || !activeSource || editorStatus.current.busy || editorStatus.current.readOnly)
      return false;
    const runId = session.run.id;
    const draftId = conversationRef.current;
    const execute = async () => {
      if (sessionRef.current?.run.id !== runId || conversationRef.current !== draftId) {
        throw new Error("任务状态已变化，请重新发送");
      }
      if (kind === "queue") {
        try {
          await activeSource.enqueue(runId, message, undefined, artifactIds as ArtifactId[]);
          reloadQueue();
        } catch (cause) {
          const raw = cause instanceof Error ? cause.message : "";
          if (/Instructions can only queue for an active run/i.test(raw)) {
            const { draft } = await draftController.prepareSubmission(
              conversationRef.current,
              message,
            );
            return await onSend(draft);
          }
          throw cause;
        }
      } else {
        const accepted = await activeSource.steer(runId, message, artifactIds as ArtifactId[]);
        if (accepted === false) {
          toastPush.current?.({
            kind: "error",
            key: "steer",
            title: "插话失败：任务已结束",
            action: {
              label: "改为发送",
              onClick: () => {
                void draftController
                  .prepareSubmission(conversationRef.current, message)
                  .then(({ draft }) => onSend(draft));
              },
            },
          });
          return false;
        }
      }
      return true;
    };
    const report = (operation: Promise<boolean>) =>
      operation
        .then((accepted) => {
          if (accepted && kind === "steer") {
            const trimmed = message.trim();
            const attachmentBadge =
              artifactIds.length > 0
                ? t("queue.attachmentsCount", { count: artifactIds.length })
                : undefined;
            const pendingText = [trimmed, attachmentBadge].filter(Boolean).join(" · ");
            if (pendingText) {
              const baseUserCount = (sessionRef.current?.messages ?? []).filter(
                (m) => m.role === "user",
              ).length;
              setPendingSteers((current) => [
                ...current,
                { id: createId("message"), runId, text: pendingText, baseUserCount },
              ]);
            }
            toastPush.current?.({
              kind: "success",
              title: "已插话，下一步生效",
            });
          }
          return accepted;
        })
        .catch((cause: unknown) => {
          const messageText = errorText(cause, "无法发送补充指令");
          toastPush.current?.({ kind: "error", title: messageText });
          return false;
        });
    return report(execute());
  };

  const queueAction = (
    action: (
      runId: AgentSessionSnapshot["run"]["id"],
      currentSource: AgentSource,
    ) => Promise<unknown>,
  ) =>
    session && activeSource
      ? run(async () => {
          await action(session.run.id, activeSource);
          reloadQueue();
        }, "无法更新待运行队列")
      : undefined;

  const resolveApproval = (
    decision: "approve" | "reject",
    scope?: ApprovalScope,
    feedback?: string,
  ) => {
    if (!session || !activeSource?.resolveApproval) return;
    const currentPending = pendingApproval;
    const callId = currentPending?.id;
    const trimmedFeedback = feedback?.trim();
    setApprovalError(undefined);
    void activeSource
      .resolveApproval(
        session.run.id,
        decision,
        currentPending
          ? {
              callId: currentPending.id,
              ...(scope === "conversation" && approvalView !== undefined
                ? { conversationViewId: approvalView }
                : {}),
              ...(decision === "reject" && trimmedFeedback ? { feedback: trimmedFeedback } : {}),
            }
          : undefined,
      )
      .then(() => {
        setPendingApproval((current) => (current?.id === callId ? undefined : current));
      })
      .catch((cause: unknown) => {
        const raw = cause instanceof Error ? cause.message : "";
        const stale = /no pending approval exists|待审批调用已变化|任务正在停止/i.test(raw);
        if (stale) {
          setPendingApproval((current) => (current?.id === callId ? undefined : current));
          setApprovalError(undefined);
          toastPush.current?.({
            kind: "info",
            title: "该权限请求已失效或已处理，已同步最新状态",
          });
          const runIdToSync = session.run.id;
          void activeSource
            .get(runIdToSync)
            .then((latest) => {
              if (!latest || sessionRef.current?.run.id !== runIdToSync) return;
              sessionRef.current = latest;
              setSession(latest);
              replaceHistoryEntry(latest);
            })
            .catch(() => undefined);
          return;
        }
        setApprovalError(errorText(cause, t("chat.error.approvalAction"), t));
      });
  };

  const run = (action: () => Promise<unknown>, fallback: string) => {
    setError(undefined);
    void action().catch((cause: unknown) => {
      if (isStaleRunConflictError(cause) && sessionRef.current) {
        void syncLatestConversationRun(sessionRef.current.conversation.id);
      }
      setError(errorText(cause, fallback, t));
    });
  };

  const conversationTitle = session?.conversation.title;
  // R11: 无会话（或仍是占位标题）时头部显示「新对话」；目标网页 title 已由目标 chip 承载。
  const title =
    conversationTitle && conversationTitle !== "新对话"
      ? conversationTitle
      : t("chat.newConversation");
  const activeView = useContext(ExtensionViewContext);
  const speechPlayback = useSpeechPlayback({
    enabled: activeView === "chat",
    scope: `${tab?.id ?? ""}:${conversationId ?? ""}`,
    start: ttsSource,
  });
  editorStatus.current = {
    busy: changingTask,
    readOnly: false,
  };
  useEffect(() => {
    if (browsedTab && !targetRef.current && !request) switchTarget(browsedTab);
  }, [browsedTab, request, switchTarget]);

  const lockedUnboundTask =
    startingUnbound ||
    (isTargetLocked(session) &&
      (session?.run.contextScope === "unbound" || session?.run.target === undefined));
  const taskPage = lockedUnboundTask
    ? undefined
    : (startingTarget ?? (isTargetLocked(session) ? tab : undefined));
  const hasLockedTask = Boolean(taskPage || lockedUnboundTask);
  const isTaskSpinning =
    hasLockedTask &&
    (startingRef.current ||
      Boolean(startingTarget) ||
      startingUnbound ||
      (session?.run.status !== "paused" && isTargetLocked(session)));
  const displayedPage = taskPage ?? browsedTab;
  const { focusOrOpenTarget, focusPage, completedTaskOrigin, replyOriginPill } =
    useSidePanelTabNavigation({
      hasLockedTask,
      session,
      browsedTab,
      onError: setError,
    });
  focusOrOpenTargetRef.current = focusOrOpenTarget;

  const startNewConversation = () => {
    if (editorStatus.current.busy) return;
    setLoadError(undefined);
    setError(undefined);
    const target = browsedTabRef.current;
    const version = ++currentReadVersion.current;
    setChangingTask(true);
    void preserveCurrentDraft()
      .then(async () => {
        if (version !== currentReadVersion.current) return;
        const bound = tabRef.current;
        if (!sameTab(target, browsedTabRef.current)) {
          setPageNotice("当前页面已切换，请重新新建会话。");
          return;
        }
        let created: AgentSessionSnapshot | undefined;
        if (target?.url && !unavailablePageHint(target.url)) {
          const targetSource =
            target.id === bound?.id ? source : (agentSource ?? createChromeAgentSource(target.id));
          try {
            created = await targetSource?.create(undefined, { reuseEmpty: true });
          } catch (cause) {
            const msg = cause instanceof Error ? cause.message : String(cause ?? "");
            if (
              /sender document is not registered|page document is not registered|STALE_TARGET/iu.test(
                msg,
              ) &&
              historySource
            ) {
              try {
                created = await historySource.create(undefined, { reuseEmpty: true });
                setPageNotice("当前页面尚未就绪，已为你创建新对话；刷新网页后即可操作页面。");
              } catch (fallbackCause) {
                throw new DraftTaskCreationError(fallbackCause);
              }
            } else {
              throw new DraftTaskCreationError(cause);
            }
          }
        }
        if (version !== currentReadVersion.current) return;
        if (!sameTab(target, bound)) switchTarget(target);
        rememberRun(created?.run.id, target?.id, created?.conversation.id);
        setOpenedHistory(undefined);
        sessionRef.current = created;
        setSession(created);
        setContextReferences([]);
        setPendingApproval(undefined);
        setDraftConversationId(created?.conversation.id ?? newConversationId());
        if (tabRef.current) setLoadRequest({ tabId: tabRef.current.id, empty: true });
      })
      .catch((cause: unknown) => setError(errorText(cause, "无法创建新会话，原目标和草稿仍保留")))
      .finally(() => setChangingTask(false));
  };

  // Reconcile long-running active sessions periodically so dropped stream events never leave the UI stuck in Running.
  const activeRunId =
    session &&
    ["running", "waiting_model", "waiting_tool", "waiting_document"].includes(session.run.status)
      ? session.run.id
      : undefined;
  useEffect(() => {
    if (!activeRunId || !source) return;
    const timer = window.setInterval(() => {
      void source
        .get(activeRunId)
        .then((fresh) => {
          if (!fresh || fresh.run.id !== activeRunId) return;
          setSession((current) => {
            if (!current || current.run.id !== fresh.run.id) return current;
            return isOlderSnapshot(current, fresh) ? current : fresh;
          });
        })
        .catch(() => undefined);
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [activeRunId, source]);

  const { handleTestRunSkill, handlePublishSkill, handleRepairSkill } = useSidePanelSkillTeaching({
    conversationId,
    displayedPage,
    onSend,
    toastPush,
  });

  const applySessionReceiptRef = useRef(applySessionReceipt);
  applySessionReceiptRef.current = applySessionReceipt;

  const stopLocalLiveAudio = useCallback((notifyBackground = false) => {
    liveMicCaptureRef.current?.stop();
    liveMicCaptureRef.current = undefined;
    setLiveMicEnabled(false);
    setLiveMicBusy(false);
    setLiveMicLevel(0);
    liveAudioPlayerRef.current?.interrupt();
    if (notifyBackground) {
      try {
        livePortRef.current?.postMessage({ type: "live.mic.state", enabled: false });
      } catch {
        // Ignore disconnected port during teardown.
      }
    }
  }, []);

  const applyIncomingLiveState = useCallback(
    (next: ManualLiveStateSnapshot) => {
      const prevStatus = liveStateRef.current.status;
      const prevTabId = liveStateRef.current.tabId;
      const prevCompletedId = liveStateRef.current.lastCompletedMessageId;
      setLiveState(next);
      if (next.status === "idle" || next.status === "error") {
        stopLocalLiveAudio(false);
        setLiveFramePreview(undefined);
        setLiveMicError(undefined);
        setPendingCommittedLiveReply(undefined);
      } else {
        if (
          next.screenMode === "paused" ||
          next.screenMode === "unbound" ||
          (prevTabId !== undefined && next.tabId !== prevTabId)
        ) {
          setLiveFramePreview(undefined);
        }
        if (next.streamingText?.trim()) {
          setPendingCommittedLiveReply(undefined);
        } else if (
          next.lastCompletedMessageId &&
          next.lastCompletedText &&
          next.lastCompletedMessageId !== prevCompletedId
        ) {
          const alreadyPersisted = Boolean(
            sessionRef.current?.messages.some((m) => m.id === next.lastCompletedMessageId),
          );
          if (!alreadyPersisted) {
            setPendingCommittedLiveReply({
              messageId: next.lastCompletedMessageId,
              text: next.lastCompletedText,
            });
          }
          const liveRunId = next.runId ?? sessionRef.current?.run.id;
          const refreshSource = activeSource ?? historySource ?? source;
          if (liveRunId && refreshSource) {
            void refreshSource
              .get(liveRunId)
              .then((fresh) => {
                if (fresh) applySessionReceiptRef.current(fresh);
              })
              .catch(() => undefined);
          }
        }
      }
      if (
        (prevStatus === "active" || prevStatus === "connecting" || prevStatus === "stopping") &&
        (next.status === "idle" || next.status === "error")
      ) {
        if (next.stopReason === "user_stopped" && next.runId) {
          notifiedCrossTabCompletionRef.current.add(next.runId);
        }
        if (next.status === "error" && next.error && next.stopReason !== "user_stopped") {
          setError(next.error);
        }
        const stoppedRunId = next.runId ?? sessionRef.current?.run.id;
        const refreshSource = activeSource ?? historySource ?? source;
        if (stoppedRunId && refreshSource) {
          void refreshSource
            .get(stoppedRunId)
            .then((fresh) => {
              if (fresh) applySessionReceiptRef.current(fresh);
            })
            .catch(() => undefined);
        }
      }
    },
    [activeSource, historySource, source, stopLocalLiveAudio],
  );
  const applyIncomingLiveStateRef = useRef(applyIncomingLiveState);
  applyIncomingLiveStateRef.current = applyIncomingLiveState;

  useEffect(() => {
    if (!pendingCommittedLiveReply) return;
    if (session?.messages.some((m) => m.id === pendingCommittedLiveReply.messageId)) {
      setPendingCommittedLiveReply(undefined);
    }
  }, [pendingCommittedLiveReply, session?.messages]);

  useEffect(() => {
    const querySource = historySource ?? source;
    if (querySource?.getLiveState) {
      void querySource
        .getLiveState()
        .then((initialLive) => {
          if (initialLive) setLiveState(initialLive);
        })
        .catch(() => undefined);
    }
    if (!hasChrome || !chrome.runtime) return;

    // Persistent Live Port for low-latency streaming deltas, 24 kHz PCM voice out, 16 kHz mic in, and previews.
    let port: chrome.runtime.Port | undefined;
    if (typeof chrome.runtime.connect === "function") {
      try {
        port = chrome.runtime.connect({ name: MANUAL_LIVE_PORT });
        livePortRef.current = port;
        port.onMessage.addListener((raw: unknown) => {
          if (!raw || typeof raw !== "object") return;
          const msg = raw as {
            type?: unknown;
            state?: ManualLiveStateSnapshot;
            dataBase64?: unknown;
            sampleRate?: unknown;
            dataUrl?: unknown;
          };
          if (msg.type === "live.state" && msg.state) {
            applyIncomingLiveStateRef.current(msg.state);
          } else if (msg.type === "live.audio.out" && typeof msg.dataBase64 === "string") {
            if (!liveAudioPlayerRef.current) {
              liveAudioPlayerRef.current = new LiveAudioPlayer();
            }
            liveAudioPlayerRef.current.enqueuePcm16(
              msg.dataBase64,
              typeof msg.sampleRate === "number" ? msg.sampleRate : 24000,
            );
          } else if (msg.type === "live.audio.interrupt") {
            liveAudioPlayerRef.current?.interrupt();
          } else if (msg.type === "live.frame.preview") {
            setLiveFramePreview(typeof msg.dataUrl === "string" ? msg.dataUrl : undefined);
          }
        });
        port.onDisconnect.addListener(() => {
          if (livePortRef.current === port) {
            livePortRef.current = undefined;
          }
        });
      } catch {
        // Fallback cleanly to runtime.onMessage when port connect is unavailable (e.g. unit tests).
      }
    }

    const listener = (message: unknown) => {
      if (
        !message ||
        typeof message !== "object" ||
        (message as { type?: unknown }).type !== MANUAL_LIVE_STATE_BROADCAST_TYPE
      ) {
        return;
      }
      const next = (message as { state?: ManualLiveStateSnapshot }).state;
      if (!next) return;
      applyIncomingLiveStateRef.current(next);
    };
    chrome.runtime.onMessage?.addListener(listener);
    return () => {
      if (typeof chrome !== "undefined") {
        chrome.runtime?.onMessage?.removeListener(listener);
      }
      if (port) {
        if (livePortRef.current === port) livePortRef.current = undefined;
        try {
          port.disconnect();
        } catch {
          // Ignore already-disconnected port.
        }
      }
      liveMicCaptureRef.current?.stop();
      liveMicCaptureRef.current = undefined;
      liveAudioPlayerRef.current?.dispose();
      liveAudioPlayerRef.current = undefined;
    };
  }, [hasChrome, historySource, source]);

  const handleLiveSendText = useCallback(
    async (text: string): Promise<boolean> => {
      const trimmed = text.trim();
      if (!trimmed || liveStateRef.current.status !== "active") return false;
      const liveSource = activeSource ?? source ?? historySource;
      if (!liveSource?.sendLive) return false;
      setError(undefined);
      setLiveSendingText(true);
      try {
        const result = await liveSource.sendLive({
          text: trimmed,
          conversationId: liveStateRef.current.conversationId,
          runId: liveStateRef.current.runId,
        });
        setLiveState(result.live);
        sessionRef.current = result.snapshot;
        setSession(result.snapshot);
        rememberRun(
          result.snapshot.run.id,
          result.snapshot.run.target?.tabId,
          result.snapshot.conversation.id,
        );
        replaceHistoryEntry(result.snapshot);
        return true;
      } catch (cause) {
        if (!isLiveUserStopAbortError(cause)) {
          setError(errorText(cause, t("chat.error.draftTaskCreate"), t));
        }
        if (liveSource.getLiveState) {
          void liveSource
            .getLiveState()
            .then((freshLive) => {
              if (freshLive) setLiveState(freshLive);
            })
            .catch(() => undefined);
        }
        return false;
      } finally {
        setLiveSendingText(false);
      }
    },
    [activeSource, historySource, rememberRun, replaceHistoryEntry, source, t],
  );

  const openMicPermissionPopup = useCallback(() => {
    if (!hasChrome || !chrome.runtime?.getURL) return;
    const url = chrome.runtime.getURL("options.html?micPermission=1");
    // Always open in a normal browser tab (with a real address bar), NOT a frameless
    // `type: "popup"` window: Chrome anchors permission prompts to the tab omnibox and
    // users need the address bar / site settings link to unblock previously denied access.
    void (async () => {
      try {
        if (chrome.tabs?.query) {
          const existing = await chrome.tabs.query({ url });
          const reused = existing.find((tab) => typeof tab.id === "number");
          if (reused?.id !== undefined && chrome.tabs.update) {
            await chrome.tabs.update(reused.id, { active: true });
            if (typeof reused.windowId === "number" && chrome.windows?.update) {
              await chrome.windows
                .update(reused.windowId, { focused: true })
                .catch(() => undefined);
            }
            return;
          }
        }
      } catch {
        // Fall through to creating a new tab.
      }
      if (chrome.tabs?.create) {
        await chrome.tabs.create({ url, active: true }).catch(() => undefined);
      }
    })();
  }, [hasChrome]);

  const startLiveMicCapture = useCallback(async () => {
    if (liveStateRef.current.status !== "active") return;
    if (liveMicCaptureRef.current?.isActive()) return;
    setLiveMicError(undefined);
    setLiveMicBusy(true);
    try {
      const capture = new LiveMicrophoneCapture({
        onChunk: (dataBase64) => {
          try {
            livePortRef.current?.postMessage({ type: "live.audio.in", dataBase64 });
          } catch {
            // Ignore if port disconnected.
          }
        },
        onLevel: (level) => {
          setLiveMicLevel(level);
        },
      });
      await capture.start();
      if (liveStateRef.current.status !== "active") {
        capture.stop();
        return;
      }
      liveMicCaptureRef.current = capture;
      setLiveMicEnabled(true);
      try {
        livePortRef.current?.postMessage({ type: "live.mic.state", enabled: true });
      } catch {
        // Ignore if port disconnected.
      }
    } catch (cause) {
      const permState = await queryMicrophonePermissionState();
      const classified = classifyMicrophoneError(cause, permState);
      if (classified.kind === "dismissed" && hasChrome) {
        openMicPermissionPopup();
        setLiveMicError(t("live.micPermissionPromptOpened"));
      } else if (classified.kind === "blocked_system") {
        setLiveMicError(t("live.micPermissionBlockedBySystem"));
      } else if (classified.kind === "not_found") {
        setLiveMicError(t("live.micPermissionNotFound"));
      } else if (classified.kind === "device_busy") {
        setLiveMicError(t("live.micPermissionDeviceBusy"));
      } else if (classified.kind === "blocked_browser") {
        setLiveMicError(t("live.micPermissionDenied"));
      } else {
        setLiveMicError(classified.rawMessage || t("live.micPermissionDenied"));
      }
      stopLocalLiveAudio(true);
    } finally {
      setLiveMicBusy(false);
    }
  }, [hasChrome, openMicPermissionPopup, stopLocalLiveAudio, t]);

  const startLiveMicCaptureRef = useRef(startLiveMicCapture);
  startLiveMicCaptureRef.current = startLiveMicCapture;

  useEffect(() => {
    if (!hasChrome || !chrome.runtime?.onMessage) return;
    const onMicGranted = (message: unknown) => {
      if (
        !message ||
        typeof message !== "object" ||
        (message as { type?: unknown }).type !== MIC_PERMISSION_GRANTED_MESSAGE
      ) {
        return;
      }
      setLiveMicError(undefined);
      if (liveStateRef.current.status === "active" && !liveMicCaptureRef.current?.isActive()) {
        void startLiveMicCaptureRef.current();
      }
    };
    chrome.runtime.onMessage.addListener(onMicGranted);
    return () => {
      if (typeof chrome !== "undefined") {
        chrome.runtime?.onMessage?.removeListener(onMicGranted);
      }
    };
  }, [hasChrome]);

  const handleToggleLiveMic = useCallback(() => {
    void (async () => {
      if (liveStateRef.current.status !== "active") return;
      if (liveMicCaptureRef.current?.isActive()) {
        stopLocalLiveAudio(true);
        return;
      }
      // Chrome native Side Panel suppresses getUserMedia permission prompts ("Permission dismissed").
      // For both "prompt" and "denied" states, open the dedicated extension tab (with a real
      // omnibox) so Chrome can display the native prompt or provide a 1-click link to site settings.
      if (hasChrome) {
        const permState = await queryMicrophonePermissionState();
        if (permState === "prompt" || permState === "denied") {
          openMicPermissionPopup();
          setLiveMicError(
            permState === "denied"
              ? t("live.micPermissionDenied")
              : t("live.micPermissionPromptOpened"),
          );
          return;
        }
      }
      await startLiveMicCapture();
    })();
  }, [hasChrome, openMicPermissionPopup, startLiveMicCapture, stopLocalLiveAudio, t]);

  const handleToggleLiveSpeaker = useCallback(() => {
    setLiveSpeakerMuted((prev) => {
      const next = !prev;
      if (!liveAudioPlayerRef.current) {
        liveAudioPlayerRef.current = new LiveAudioPlayer();
      }
      liveAudioPlayerRef.current.setMuted(next);
      return next;
    });
  }, []);

  const liveUnconfiguredErrorMessage = useCallback(() => {
    if (liveReadinessReason === "unsupported_model") {
      return t("live.errorUnsupportedModel");
    }
    if (liveReadinessReason === "disabled") {
      return t("live.errorDisabled");
    }
    return t("live.errorMissingApiKey");
  }, [liveReadinessReason, t]);

  const handleToggleLive = useCallback(() => {
    void (async () => {
      const currentLive = liveStateRef.current;
      if (currentLive.status === "active" || currentLive.status === "connecting") {
        const stopSource = activeSource ?? historySource ?? source;
        if (!stopSource?.stopLive) return;
        const stoppingRunId = currentLive.runId ?? sessionRef.current?.run.id;
        if (stoppingRunId) {
          notifiedCrossTabCompletionRef.current.add(stoppingRunId);
        }
        stopLocalLiveAudio(true);
        setLiveFramePreview(undefined);
        setLiveMicError(undefined);
        setLiveState((prev) => ({ ...prev, status: "stopping" }));
        try {
          const stopped = await stopSource.stopLive("user_stopped");
          setLiveState(stopped);
          const targetRunId = stopped.runId ?? currentLive.runId ?? sessionRef.current?.run.id;
          if (targetRunId) {
            const fresh = await stopSource.get(targetRunId).catch(() => undefined);
            if (fresh) applySessionReceiptRef.current(fresh);
          }
          toastPush.current?.({ kind: "info", title: t("live.stoppedNotice") });
        } catch (cause) {
          setError(errorText(cause, t("chat.error.stop"), t));
          setLiveState((prev) => ({ ...prev, status: "idle" }));
        }
        return;
      }

      if (liveConfigured === false) {
        setPageNotice();
        setError(liveUnconfiguredErrorMessage());
        return;
      }

      setError(undefined);
      setPageNotice();
      const destination = hasChrome && !tabSource ? await resolveLiveBrowsedTab() : browsedTab;
      const hasWebPage = Boolean(
        attachCurrentPage &&
          destination?.id !== undefined &&
          destination.url &&
          !unavailablePageHint(destination.url),
      );
      const liveSource = hasWebPage
        ? !agentSource && hasChrome
          ? createChromeAgentSource(destination!.id)
          : (source ?? historySource)
        : !agentSource && hasChrome
          ? createChromeAgentSource(null)
          : (historySource ?? source);
      if (!liveSource?.startLive) return;

      setLiveState({
        status: "connecting",
        conversationId,
        ...(hasWebPage && destination?.id !== undefined ? { tabId: destination.id } : {}),
        ...(hasWebPage && destination?.url ? { pageUrl: destination.url } : {}),
        screenMode: hasWebPage ? "sharing" : "unbound",
        framesSent: 0,
        turnsCompleted: 0,
        toolCallsExecuted: 0,
        duplicateToolCallsSkipped: 0,
        microphoneEnabled: false,
      });
      try {
        const existingRun = sessionRef.current;
        const canReuse =
          existingRun &&
          (existingRun.run.status === "created" ||
            ["completed", "failed", "aborted"].includes(existingRun.run.status));
        const started = await liveSource.startLive({
          conversationId,
          ...(canReuse ? { runId: existingRun.run.id } : {}),
        });
        setLiveState(started.live);
        sessionRef.current = started.snapshot;
        setSession(started.snapshot);
        rememberRun(
          started.snapshot.run.id,
          started.snapshot.run.target?.tabId,
          started.snapshot.conversation.id,
        );
        replaceHistoryEntry(started.snapshot);
      } catch (cause) {
        if (
          isLiveUserStopAbortError(cause) ||
          liveStateRef.current.status === "stopping" ||
          liveStateRef.current.status === "idle"
        ) {
          setError(undefined);
          setLiveState((prev) => ({
            ...prev,
            status: "idle",
            stopReason: "user_stopped",
            error: undefined,
          }));
          return;
        }
        const message = errorText(cause, t("chat.error.draftTaskCreate"), t);
        setError(message);
        setLiveState({
          status: "idle",
          framesSent: 0,
          turnsCompleted: 0,
          toolCallsExecuted: 0,
          duplicateToolCallsSkipped: 0,
          microphoneEnabled: false,
          error: message,
        });
      }
    })();
  }, [
    activeSource,
    agentSource,
    attachCurrentPage,
    browsedTab,
    conversationId,
    hasChrome,
    historySource,
    liveConfigured,
    liveUnconfiguredErrorMessage,
    rememberRun,
    replaceHistoryEntry,
    resolveLiveBrowsedTab,
    setPageNotice,
    source,
    stopLocalLiveAudio,
    t,
    tabSource,
  ]);

  const handleAcceptLiveHandoff = useCallback(
    async (proposal: LiveHandoffProposalPayload) => {
      if (
        liveStateRef.current.status === "active" ||
        liveStateRef.current.status === "connecting"
      ) {
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "accepted" },
        }));
        return;
      }
      if (liveConfigured === false) {
        const message = liveUnconfiguredErrorMessage();
        setError(message);
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "pending", error: message },
        }));
        return;
      }

      setError(undefined);
      setPageNotice();
      setLiveHandoffCardStates((prev) => ({
        ...prev,
        [proposal.proposalId]: { status: "starting" },
      }));

      try {
        // 1. Ensure any still-settling normal run cleanly releases its active mutex before startLive.
        const currentSession = sessionRef.current;
        const stopSource = activeSource ?? source ?? historySource;
        const activeStatuses = new Set([
          "running",
          "waiting_model",
          "waiting_tool",
          "waiting_document",
          "paused",
        ]);
        if (currentSession && activeStatuses.has(currentSession.run.status) && stopSource) {
          const deadline = Date.now() + 2_500;
          let latest = await stopSource.get(currentSession.run.id).catch(() => currentSession);
          while (latest && activeStatuses.has(latest.run.status) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 120));
            latest = await stopSource.get(currentSession.run.id).catch(() => latest);
          }
          if (latest && activeStatuses.has(latest.run.status)) {
            await stopSource.stop(currentSession.run.id).catch(() => undefined);
            const stopDeadline = Date.now() + 2_500;
            while (Date.now() < stopDeadline) {
              const polled = await stopSource.get(currentSession.run.id).catch(() => undefined);
              if (!polled || !activeStatuses.has(polled.run.status)) {
                latest = polled;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 120));
            }
          }
          if (latest) {
            sessionRef.current = latest;
            setSession(latest);
          }
        }

        // 2. Resolve destination tab and start Live via the trusted agent.live.start path.
        const destination = hasChrome && !tabSource ? await resolveLiveBrowsedTab() : browsedTab;
        if (!destination?.id || !destination.url || unavailablePageHint(destination.url)) {
          throw new Error(t("live.pageUnavailable"));
        }
        const liveSource =
          !agentSource && hasChrome
            ? createChromeAgentSource(destination.id)
            : (source ?? historySource);
        if (!liveSource?.startLive) {
          throw new Error(t("chat.error.draftTaskCreate"));
        }

        setLiveState({
          status: "connecting",
          conversationId,
          tabId: destination.id,
          pageUrl: destination.url,
          model: proposal.recommendedModel,
          isDuplex: proposal.recommendedMode === "duplex",
          supportsTextInput: proposal.recommendedMode !== "duplex",
          framesSent: 0,
          turnsCompleted: 0,
          toolCallsExecuted: 0,
          duplicateToolCallsSkipped: 0,
          microphoneEnabled: false,
        });

        const existingRun = sessionRef.current;
        const canReuse =
          existingRun &&
          (existingRun.run.status === "created" ||
            ["completed", "failed", "aborted"].includes(existingRun.run.status));
        const started = await liveSource.startLive({
          conversationId,
          ...(canReuse ? { runId: existingRun.run.id } : {}),
          recommendedMode: proposal.recommendedMode,
        });
        liveStateRef.current = started.live;
        setLiveState(started.live);
        sessionRef.current = started.snapshot;
        setSession(started.snapshot);
        rememberRun(
          started.snapshot.run.id,
          started.snapshot.run.target?.tabId,
          started.snapshot.conversation.id,
        );
        replaceHistoryEntry(started.snapshot);
        if (started.live.status !== "active") {
          setLiveHandoffCardStates((prev) => ({
            ...prev,
            [proposal.proposalId]: { status: "pending" },
          }));
          return;
        }
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "accepted" },
        }));

        // 3. Seamless continuation:
        // - For duplex voice mode, trigger the user-gesture mic permission / capture flow.
        // - For live text+video mode, auto-forward `initialGoal` into Live via agent.live.send.
        if (started.live.isDuplex || proposal.recommendedMode === "duplex") {
          handleToggleLiveMic();
        } else if (proposal.initialGoal?.trim() && liveSource.sendLive) {
          const sent = await liveSource
            .sendLive({
              text: proposal.initialGoal.trim(),
              conversationId: started.snapshot.conversation.id,
              runId: started.snapshot.run.id,
            })
            .catch(() => undefined);
          if (sent) {
            liveStateRef.current = sent.live;
            setLiveState(sent.live);
            sessionRef.current = sent.snapshot;
            setSession(sent.snapshot);
            replaceHistoryEntry(sent.snapshot);
          }
        }
      } catch (cause) {
        if (
          isLiveUserStopAbortError(cause) ||
          liveStateRef.current.status === "stopping" ||
          liveStateRef.current.status === "idle"
        ) {
          setError(undefined);
          setLiveHandoffCardStates((prev) => ({
            ...prev,
            [proposal.proposalId]: { status: "pending" },
          }));
          setLiveState((prev) => ({
            ...prev,
            status: "idle",
            stopReason: "user_stopped",
            error: undefined,
          }));
          return;
        }
        const message = errorText(cause, t("chat.error.draftTaskCreate"), t);
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "pending", error: message },
        }));
        setLiveState((prev) =>
          prev.status === "connecting"
            ? {
                status: "idle",
                framesSent: 0,
                turnsCompleted: 0,
                toolCallsExecuted: 0,
                duplicateToolCallsSkipped: 0,
                microphoneEnabled: false,
                error: message,
              }
            : prev,
        );
      }
    },
    [
      activeSource,
      agentSource,
      browsedTab,
      conversationId,
      handleToggleLiveMic,
      hasChrome,
      historySource,
      liveConfigured,
      liveUnconfiguredErrorMessage,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
      setPageNotice,
      source,
      t,
      tabSource,
    ],
  );

  const handleDeclineLiveHandoff = useCallback(
    async (proposal: LiveHandoffProposalPayload) => {
      setLiveHandoffCardStates((prev) => ({
        ...prev,
        [proposal.proposalId]: { status: "declined" },
      }));
      const declineSource = activeSource ?? source ?? historySource;
      if (declineSource?.declineLiveHandoff) {
        await declineSource.declineLiveHandoff(conversationId).catch(() => undefined);
      }
    },
    [activeSource, conversationId, historySource, source],
  );

  const isManualLiveRunning =
    liveState.status === "connecting" ||
    liveState.status === "active" ||
    liveState.status === "stopping";
  const isManualLiveEngaged =
    isManualLiveRunning &&
    (!liveState.conversationId || liveState.conversationId === conversationId);
  const visiblePendingLiveReply =
    pendingCommittedLiveReply &&
    !session?.messages.some((m) => m.id === pendingCommittedLiveReply.messageId)
      ? pendingCommittedLiveReply.text
      : undefined;
  const hasManualLiveStreamFooter =
    isManualLiveEngaged &&
    Boolean(
      liveState.liveUserTranscript?.trim() ||
        liveState.streamingText?.trim() ||
        visiblePendingLiveReply ||
        liveState.turnPhase === "responding" ||
        liveState.turnPhase === "tool",
    );

  return (
    <section className="wa-sidepanel-chat" aria-label={t("chat.sidepanelAria")}>
      <ChatShell
        liveStage={
          isManualLiveEngaged ? (
            <LiveStageCard
              liveState={liveState}
              framePreviewUrl={liveFramePreview}
              micEnabled={liveMicEnabled}
            />
          ) : undefined
        }
        liveFooter={
          hasManualLiveStreamFooter ? (
            <LiveTurnStreamFooter
              liveState={liveState}
              pendingCommittedText={visiblePendingLiveReply}
            />
          ) : undefined
        }
        liveDock={
          isManualLiveEngaged ? (
            <LiveComposerDock
              liveState={liveState}
              framePreviewUrl={messages.length > 0 ? liveFramePreview : undefined}
              micEnabled={liveMicEnabled}
              micBusy={liveMicBusy}
              micLevel={liveMicLevel}
              micError={liveMicError}
              speakerMuted={liveSpeakerMuted}
              sendingText={liveSendingText}
              onSendText={handleLiveSendText}
              onToggleMic={handleToggleLiveMic}
              onToggleSpeaker={handleToggleLiveSpeaker}
              onStopLive={handleToggleLive}
              onDismissMicError={() => setLiveMicError(undefined)}
              onRequestMicPermission={hasChrome ? openMicPermissionPopup : undefined}
            />
          ) : undefined
        }
        onToggleLive={liveVideoEnabled || isManualLiveEngaged ? handleToggleLive : undefined}
        liveStatus={isManualLiveEngaged ? liveState.status : "idle"}
        liveConfigured={liveConfigured}
        liveHandoffCardStates={liveHandoffCardStates}
        onAcceptLiveHandoff={handleAcceptLiveHandoff}
        onDeclineLiveHandoff={handleDeclineLiveHandoff}
        onTestRunSkill={handleTestRunSkill}
        onPublishSkill={handlePublishSkill}
        onRepairSkill={handleRepairSkill}
        runningSendMode={runningSendMode}
        compactTimeoutSec={compactTimeoutSec}
        runStartedAt={
          session?.messages.findLast((message) => message.role === "user")?.createdAt ??
          session?.run.activity?.startedAt
        }
        onLoadArtifact={loadArtifact}
        onPreviewArtifact={(id) => {
          void loadArtifact(id)
            .then(setPreviewArtifact)
            .catch(() => {
              toastPush.current?.({ kind: "error", title: t("chat.error.previewAttachment") });
            });
        }}
        onDownloadArtifact={(id) => {
          void loadArtifact(id)
            .then(downloadArtifactFile)
            .catch(() => {
              toastPush.current?.({ kind: "error", title: t("chat.error.downloadAttachment") });
            });
        }}
        variant="sidepanel"
        pageUnavailable={!attachCurrentPage || !browsedTabReadable}
        onToastReady={captureToastPush}
        completedTaskOrigin={completedTaskOrigin}
        targetChip={
          <SidePanelTargetChip
            displayedPage={displayedPage}
            taskPage={taskPage}
            lockedUnboundTask={lockedUnboundTask}
            hasLockedTask={hasLockedTask}
            isTaskSpinning={isTaskSpinning}
            attachCurrentPage={attachCurrentPage}
            ownExtensionId={ownExtensionId}
            editorBusy={editorStatus.current.busy}
            replyOriginPill={replyOriginPill}
            pageNotice={pageNotice}
            onDismissPageNotice={dismissPageNotice}
            onFocusPage={focusPage}
          />
        }
        starterTemplates={starterTemplates}
        onManageStarterTemplates={hasChrome ? () => openOptions("starter-templates") : undefined}
        editorDisabled={editorStatus.current.busy}
        editorBusy={editorStatus.current.busy}
        {...(changingTask ? { editorNotice: "正在切换会话…" } : {})}
        title={title}
        messages={messages}
        status={session?.run.status ?? "created"}
        {...(error === undefined ? {} : { error })}
        onDismissError={() => setError(undefined)}
        pendingApproval={pendingApproval}
        approvalError={approvalError}
        allowConversationApproval={approvalView !== undefined}
        onResolveApproval={resolveApproval}
        activeRunId={session?.run.id}
        activity={session?.run.activity}
        conversations={conversationItems}
        onOpenConversationHistory={refreshHistory}
        onSearchConversationHistory={historySource?.searchHistory}
        conversationHistoryStatus={historySource ? historyStatus : "ready"}
        onSelectConversation={(runId) => {
          if (editorStatus.current.busy || !historySource) return;
          setLoadError(undefined);
          setError(undefined);
          setClosedTabRecovery(undefined);
          const selectedEntry = history.find((entry) => entry.run.id === runId);
          clearConversationUnreadCompleted(selectedEntry?.conversation.id);
          const version = ++currentReadVersion.current;
          setChangingTask(true);
          const loadSnapshot = historySource.getHistory?.(runId) ?? historySource.get(runId);
          void Promise.all([preserveCurrentDraft(), loadSnapshot])
            .then(([, snapshot]) => {
              if (version !== currentReadVersion.current) return;
              if (!snapshot) throw new Error("找不到这个会话");
              const savedTarget = snapshot.run.target;
              const browsed = browsedTabRef.current;
              const target = savedTarget
                ? browsed &&
                  browsed.id === savedTarget.tabId &&
                  pageIdentity(browsed.url) === pageIdentity(savedTarget.url)
                  ? browsed
                  : {
                      id: savedTarget.tabId,
                      windowId: savedTarget.windowId,
                      title: savedTarget.url,
                      url: savedTarget.url,
                    }
                : browsed;
              if (!sameTab(target, targetRef.current)) switchTarget(target);
              setOpenedHistory(snapshot.conversation.id);
              if (target) setLoadRequest({ tabId: target.id, empty: true });
              sessionRef.current = snapshot;
              setSession(snapshot);
              setDraftConversationId(snapshot.conversation.id);
              rememberRun(
                snapshot.run.id,
                target && target.id === browsed?.id && target.url === browsed.url
                  ? target.id
                  : undefined,
                snapshot.conversation.id,
              );
            })
            .catch((cause: unknown) =>
              setError(errorText(cause, "无法打开会话，原目标和草稿仍保留")),
            )
            .finally(() => setChangingTask(false));
        }}
        onNewConversation={startNewConversation}
        onRenameConversation={(runId, value) =>
          run(async () => {
            if (!historySource) return;
            const renamed = await (historySource.renameHistory?.(runId, value) ??
              historySource.rename(runId, value));
            replaceHistoryEntry(renamed);
            if (sessionRef.current?.run.id === runId) {
              sessionRef.current = renamed;
              setSession(renamed);
            }
          }, "无法重命名会话")
        }
        onPinConversation={(runId, pinned) =>
          run(
            async () => {
              if (!historySource) return;
              const updated = await (historySource.pinHistory?.(runId, pinned) ??
                historySource.pin?.(runId, pinned));
              if (!updated) return;
              replaceHistoryEntry(updated);
              if (sessionRef.current?.run.id === runId) {
                sessionRef.current = updated;
                setSession(updated);
              }
            },
            pinned ? "无法置顶会话" : "无法取消置顶",
          )
        }
        backgroundTabTasks={backgroundTabTasks}
        onFocusBackgroundTabTask={(tabId) => {
          if (typeof chrome !== "undefined" && chrome.tabs?.update) {
            void chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
          }
        }}
        onStopBackgroundTabTask={(id) => {
          void historySource
            ?.stopBackgroundTabTask?.(id)
            .then(() => {
              setBackgroundTabTasks((current) => current.filter((task) => task.id !== id));
              refreshBackgroundTabTasks();
            })
            .catch(() => undefined);
        }}
        onDeleteConversation={(runId) =>
          run(async () => {
            if (!historySource) return;
            await (historySource.deleteHistory?.(runId) ?? historySource.delete(runId));
            const deletedEntry = history.find((entry) => entry.run.id === runId);
            clearConversationUnreadCompleted(deletedEntry?.conversation.id);
            setHistory((current) => current.filter((entry) => entry.run.id !== runId));
            if (sessionRef.current?.run.id === runId) {
              sessionRef.current = undefined;
              setOpenedHistory(undefined);
              setSession(undefined);
              setDraftConversationId(newConversationId());
              const tabId = tabRef.current?.id;
              const activeTabRunMatches =
                tabId !== undefined &&
                typeof chrome !== "undefined" &&
                chrome.storage?.session &&
                (await getActiveRun(tabId)) === runId;
              rememberRun(undefined, activeTabRunMatches ? tabId : undefined, undefined);
            }
            await refreshHistory();
          }, t("chat.error.deleteConversation"))
        }
        // R3-A/Q4: the side panel never wired edit/regenerate/fork, so "保存并重新生成" closed
        // the editor without any new model request. Mirror the page-panel wiring: restart the
        // run from the edited message (backend truncates the messages after it).
        onEdit={async (message, prompt) => {
          const current = sessionRef.current;
          if (!current) return false;
          return executeRestart(current, message.id, { action: "edit", prompt }, "auto");
        }}
        onRegenerate={async (message) => {
          const cur = sessionRef.current;
          if (!cur) return false;
          return executeRestart(cur, message.id, { action: "regenerate" }, "auto");
        }}
        onFork={(message) => {
          const current = sessionRef.current;
          const forkSource = activeSource ?? source;
          if (!current || !forkSource) return;
          forkSource
            .fork(current.run.id, message.id)
            .then((snapshot) => {
              sessionRef.current = snapshot;
              setSession(snapshot);
              rememberRun(snapshot.run.id, snapshot.run.target?.tabId, snapshot.conversation.id);
              replaceHistoryEntry(snapshot);
            })
            .catch((cause: unknown) => setError(errorText(cause, t("chat.error.fork"), t)));
        }}
        onStop={
          isManualLiveEngaged
            ? handleToggleLive
            : session
              ? () => {
                  const stoppingRunId = session.run.id;
                  const stopSource = activeSource ?? historySource ?? source;
                  setStopping(true);
                  void (stopSource?.stop(stoppingRunId) ?? Promise.resolve())
                    .then(async () => {
                      setError(undefined);
                      const latest = await stopSource?.get(stoppingRunId).catch(() => undefined);
                      if (latest) applySessionReceipt(latest);
                    })
                    .catch((cause: unknown) => {
                      const message = errorText(cause, t("chat.error.stop"), t);
                      if (/the run is not active|the run is not available/iu.test(message)) {
                        setError(undefined);
                        void stopSource?.get(stoppingRunId).then((latest) => {
                          if (latest) applySessionReceipt(latest);
                        });
                      } else setError(message);
                    })
                    .finally(() => setStopping(false));
                }
              : undefined
        }
        stopping={stopping}
        onSteer={
          session && activeSource
            ? (message, artifactIds) => sendRunInstruction(message, "steer", artifactIds)
            : undefined
        }
        queuedInstructions={queued}
        pendingSteers={pendingSteers}
        onInterruptSteer={
          session && activeSource?.interruptSteer
            ? () => {
                void activeSource.interruptSteer?.(session.run.id).catch(() => undefined);
              }
            : undefined
        }
        onSteerQueued={(id) => {
          const item = queued.find((entry) => entry.id === id);
          return queueAction(async (runId, s) => {
            await s.steerQueued(runId, id);
            const attachmentBadge =
              item?.artifactIds && item.artifactIds.length > 0
                ? t("queue.attachmentsCount", { count: item.artifactIds.length })
                : undefined;
            const pendingText = [item?.content.trim(), attachmentBadge].filter(Boolean).join(" · ");
            if (pendingText) {
              const baseUserCount = (sessionRef.current?.messages ?? []).filter(
                (m) => m.role === "user",
              ).length;
              setPendingSteers((current) => [
                ...current,
                { id: createId("message"), runId, text: pendingText, baseUserCount },
              ]);
            }
          });
        }}
        onUpdateQueued={(id, content, researchMode) =>
          queueAction((runId, s) => s.updateQueued(runId, id, content, researchMode))
        }
        onReorderQueue={(ids) => queueAction((runId, s) => s.reorderQueue(runId, ids))}
        onRunQueuedConversation={(runId) => {
          void executeRunQueued(runId, "auto");
        }}
        onRemoveQueued={(id) => queueAction((runId, s) => s.removeQueued(runId, id))}
        onQueue={
          session && activeSource
            ? (message, artifactIds) => sendRunInstruction(message, "queue", artifactIds)
            : undefined
        }
        onUserInputChange={(snapshot) => {
          if (
            snapshot.run.target?.tabId !== undefined &&
            snapshot.run.target.tabId !== tabRef.current?.id &&
            snapshot.conversation.id !== sessionRef.current?.conversation.id
          )
            return;
          // The respond receipt is captured before the RPC returns; a streaming flush may commit a
          // newer snapshot meanwhile. `revision` is monotonic per run, so a lower one is a stale
          // receipt and must not rewind the transcript.
          const current = sessionRef.current;
          if (current?.run.id === snapshot.run.id && current.run.revision > snapshot.run.revision)
            return;
          sessionRef.current = snapshot;
          setSession(snapshot);
        }}
        onOpenSettings={onOpenSettings}
        onOpenLiveSettings={hasChrome ? () => openOptions("live") : onOpenSettings}
        onConnectModel={hasChrome ? () => openOptions("model") : undefined}
        onOpenTasks={onOpenTasks}
        onOpenClips={onOpenClips}
        onOpenPageSource={onOpenPageSource}
        onCaptureRegion={
          hasChrome && browsedTabReadable && browsedTab?.id !== undefined
            ? () => {
                const targetTabId = browsedTab.id;
                const captureId = crypto.randomUUID();
                void chrome.tabs
                  ?.sendMessage?.(
                    targetTabId,
                    {
                      type: "duoflow.shell.region-capture",
                      captureId,
                      conversationId: conversationRef.current,
                    },
                    { frameId: 0 },
                  )
                  .catch(() =>
                    toastPush.current?.({
                      kind: "error",
                      title: t("chat.error.regionCapture"),
                    }),
                  );
              }
            : undefined
        }
        onOpenInNewTab={
          hasChrome &&
          typeof chrome.tabs?.create === "function" &&
          typeof chrome.runtime?.getURL === "function"
            ? () => {
                const query = new URLSearchParams({ mode: "tab" });
                if (session?.run.id) query.set("runId", session.run.id);
                void chrome.tabs
                  .create({
                    url: `${chrome.runtime.getURL("sidepanel.html")}?${query.toString()}`,
                    active: true,
                  })
                  .catch(() =>
                    toastPush.current?.({ kind: "error", title: t("chat.error.openWideTab") }),
                  );
              }
            : undefined
        }
        extensionPaused={extensionPaused}
        onResumeExtension={onResumeExtension}
        usage={showUsageStats ? projectSessionUsage(session) : undefined}
        usageLimits={showUsageStats && session ? usageLimits : undefined}
        speechPlayback={speechPlayback}
        onToggleMessageCollapsed={
          session && activeSource?.setMessageCollapsed
            ? async (message, collapsed) => {
                const currentRunId = sessionRef.current?.run.id;
                if (!currentRunId) return false;
                try {
                  const snapshot = await activeSource.setMessageCollapsed(
                    currentRunId,
                    message.id,
                    collapsed,
                  );
                  applySessionReceipt(snapshot);
                  return true;
                } catch (cause) {
                  if (sessionRef.current?.run.id === currentRunId)
                    setError(errorText(cause, t("chat.error.saveCollapse"), t));
                  return false;
                }
              }
            : undefined
        }
        onDismissNotice={
          session && activeSource?.dismissNoticeMessage
            ? async (message) => {
                const currentRunId = sessionRef.current?.run.id;
                const dismissNotice = activeSource.dismissNoticeMessage;
                if (!currentRunId || !dismissNotice) return false;
                try {
                  const snapshot = await dismissNotice(currentRunId, message.id);
                  applySessionReceipt(snapshot);
                  setError((current) => (current === message.content ? undefined : current));
                  return true;
                } catch (cause) {
                  if (sessionRef.current?.run.id === currentRunId)
                    setError(errorText(cause, t("chat.error.dismissNotice"), t));
                  return false;
                }
              }
            : undefined
        }
        recoveryPending={runId !== undefined && recoveryRunId === runId}
        recoveryCanResume={runStatus !== "uncertain" && runStatus !== "paused"}
        onResolveRecovery={
          runId && activeSource?.resolveRecovery
            ? (decision) => {
                const currentRunId = sessionRef.current?.run.id;
                if (!currentRunId || currentRunId !== runId) return;
                setError(undefined);
                void activeSource
                  .resolveRecovery(currentRunId, decision)
                  .then((snapshot) => {
                    setRecoveryRunId((current) => (current === currentRunId ? undefined : current));
                    applySessionReceipt(snapshot);
                  })
                  .catch((cause) => {
                    const msg = cause instanceof Error ? cause.message : "";
                    if (/not waiting for recovery/iu.test(msg)) {
                      setRecoveryRunId((current) =>
                        current === currentRunId ? undefined : current,
                      );
                      void activeSource
                        .get(currentRunId)
                        .then((latest) => {
                          if (latest) applySessionReceipt(latest);
                        })
                        .catch(() => undefined);
                      return;
                    }
                    if (sessionRef.current?.run.id === currentRunId)
                      setError(errorText(cause, t("chat.error.recoverTask"), t));
                  });
              }
            : undefined
        }
        onPreviewLatestRequest={chromeTrajectorySource.previewLatestRequest}
        onStartTrajectoryRecording={(id) => chromeTrajectorySource.startRecording(id)}
        onManageTrajectory={
          hasChrome
            ? (conversationId) => {
                void chromeExtensionSource
                  .openSettings({
                    focus: "trajectory",
                    ...(conversationId === undefined ? {} : { conversationId }),
                  })
                  .catch((cause) => setError(errorText(cause, t("chat.error.openTrajectory"), t)));
              }
            : undefined
        }
        onExportTrajectory={(runId) => chromeTrajectorySource.exportConversation(runId)}
        onExportLatestRequest={chromeTrajectorySource.exportLatestRequest}
        {...(providerConfigured === false ? { providerNotConfigured: true } : {})}
        onCompact={
          session
            ? async (mode) => {
                if (!activeSource) throw new Error(t("chat.error.cannotCompact"));
                const runId = session.run.id;
                // Failures propagate to ChatShell's shared compaction feedback.
                const compacted = await activeSource.compact(runId, mode);
                // A late receipt must not switch the panel back to a task the user left.
                if (sessionRef.current?.run.id !== runId) return;
                applySessionReceipt(compacted);
              }
            : undefined
        }
        onModel={onModel}
        modelControl={modelControl}
        onAutoSteerPrompt={onAutoSteerPrompt}
        conversationId={conversationId}
        draftController={draftController}
        permission={permission}
        onSend={onSend}
        composerFocusRequest={composerFocusRequest}
        contextReferences={displayedContextReferences}
        onRemoveContextReference={onRemoveContextReference}
        onQuoteReply={onQuoteReply}
        onLocateReference={onLocateReference}
        onListContextTabs={contextSource?.listContextTabs}
        onReadContextTab={contextSource?.readContextTab}
      />
      <SidePanelInlineAlerts
        closedTabRecoveryActive={Boolean(closedTabRecovery)}
        browsedTab={browsedTab}
        onClosedTabRecovery={(mode) => void handleClosedTabRecovery(mode)}
        onDismissClosedTabRecovery={() => setClosedTabRecovery(undefined)}
        loadError={loadError}
        hasError={error !== undefined}
        onRetryLoad={retryLoad}
        onDismissLoadError={() => setLoadError(undefined)}
        previewArtifact={previewArtifact}
        onClosePreviewArtifact={() => setPreviewArtifact(undefined)}
      />
    </section>
  );
}
