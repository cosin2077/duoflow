import {
  type AgentRun,
  type AgentSessionSnapshot,
  type CanonicalMessage,
  type ConversationDraft,
  type ConversationId,
  createId,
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
import {
  ASSISTANT_PROGRESS_PORT,
  decodeProgress,
} from "../../platform/messaging/assistant-progress";
import { setRpcTargetTab } from "../../platform/messaging/client";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import type { ComposeContextSidePanelIntent } from "../../platform/side-panel-intent";
import { getActiveRun, setActiveRun, subscribeActiveRun } from "../agent/active-run";
import { shouldPreferConversationRun } from "../agent/canonical-run";
import { type AgentSource, createChromeAgentSource } from "../agent/source";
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
import { LiveComposerDock, LiveStageCard, LiveTurnStreamFooter } from "../chat/LiveModeSurface";
import { PROVIDER_NOT_CONFIGURED_ERROR } from "../chat/provider-onboarding";
import { isOlderSnapshot } from "../chat/session-snapshots";
import { projectSessionUsage } from "../chat/session-usage";
import { useConversationApprovalView } from "../chat/use-conversation-approval-view";
import type { Toast } from "../notifications/page-toasts";
import { chromeExtensionSource } from "../shell/source";
import { chromeTrajectorySource } from "../trajectory/source";
import {
  getSidePanelActiveSession,
  hasSidePanelActiveSessionStorage,
  setSidePanelActiveSession,
} from "./active-session";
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
  isStaleRunConflictError,
  isTargetLocked,
  isTargetUnavailableError,
  MAX_CONTEXT_REFERENCES,
  newConversationId,
  RESUMABLE,
  sameTab,
  unavailablePageHint,
} from "./sidepanel-chat-helpers";
import { pageIdentity } from "./target-identity";
import { isActiveBackgroundStatus } from "./unread-completed";
import { type ClosedTabRecoveryState, useSidePanelChatActions } from "./use-sidepanel-chat-actions";
import { useSidePanelHistory } from "./use-sidepanel-history";
import { useSidePanelLiveSession } from "./use-sidepanel-live-session";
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
  const { t, locale } = useI18n();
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
  const source = useMemo(
    () =>
      agentSource ??
      (hasChrome
        ? createChromeAgentSource(tabReadable ? tab?.id : null, historyDisplayMode === "context")
        : undefined),
    [agentSource, hasChrome, tab?.id, tabReadable, historyDisplayMode],
  );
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
    () =>
      agentSource ??
      (hasChrome ? createChromeAgentSource(null, historyDisplayMode === "context") : undefined),
    [agentSource, hasChrome, historyDisplayMode],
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
  const mintFreshDraftId = useCallback(() => {
    const id = newConversationId();
    draftController.seedEmpty(id);
    return id;
  }, [draftController]);
  const [session, setSession] = useState<AgentSessionSnapshot>();
  const sessionRef = useRef<AgentSessionSnapshot | undefined>(undefined);
  sessionRef.current = session;
  const [draftConversationId, setDraftConversationId] = useState(() => {
    const id = newConversationId();
    draftController.seedEmpty(id);
    return id;
  });
  const draftIdRef = useRef(draftConversationId);
  draftIdRef.current = draftConversationId;
  const [progress, setProgress] = useState<{ runId: string; message: CanonicalMessage }>();
  const displayed = useMemo(
    () => projectHistoryForDisplay(session?.messages ?? [], historyDisplayMode),
    [session?.messages, historyDisplayMode],
  );
  const messages = useMemo(() => {
    if (
      !progress ||
      !session ||
      session.run.id !== progress.runId ||
      !["running", "waiting_model"].includes(session.run.status) ||
      progress.message.conversationId !== session.conversation.id
    )
      return displayed;
    const i = displayed.findLastIndex((m) => m.id === progress.message.id);
    if (i < 0)
      return session.conversation.messageIds.includes(progress.message.id)
        ? displayed
        : [...displayed, progress.message];
    const current = displayed[i];
    if (
      !current ||
      current.status !== "streaming" ||
      current.updatedAt > progress.message.updatedAt
    )
      return displayed;
    const next = displayed.slice();
    next[i] = progress.message;
    return next;
  }, [displayed, session, progress]);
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
    refreshBackgroundTabTasks,
  } = useSidePanelHistory({
    historySource,
    session,
    sessionRef,
    draftIdRef,
  });
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [closedTabRecovery, setClosedTabRecovery] = useState<ClosedTabRecoveryState>();
  const [loadRetry, setLoadRetry] = useState(0);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [approvalError, setApprovalError] = useState<string>();
  const [stopping, setStopping] = useState(false);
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
      setDraftConversationId(
        saved?.draftId ?? (previous ? mintFreshDraftId() : draftIdRef.current),
      );
      setPendingApproval(undefined);
      setError(undefined);
      setLoadError(undefined);
      setClosedTabRecovery(undefined);
      setLoadRequest(undefined);
      setTab(next);
    },
    [mintFreshDraftId, setOpenedHistory, setPageNotice],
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
  useEffect(() => {
    setProgress(undefined);
    if (
      !hasChrome ||
      !chrome.runtime?.connect ||
      !runId ||
      !runStatus ||
      !["running", "waiting_model"].includes(runStatus)
    )
      return;
    const port = chrome.runtime.connect({ name: ASSISTANT_PROGRESS_PORT });
    let previous: CanonicalMessage | undefined;
    let active = true;
    port.onMessage.addListener((frame) => {
      if (!active || frame?.runId !== runId || sessionRef.current?.run.id !== runId) return;
      const message = decodeProgress(frame, previous);
      if (!message || message.conversationId !== sessionRef.current.conversation.id) {
        previous = undefined;
        port.postMessage(runId);
        return;
      }
      previous = message;
      setProgress({ runId, message });
    });
    onPortDisconnect(port, () => {
      if (active) setProgress(undefined);
    });
    port.postMessage(runId);
    return () => {
      active = false;
      port.disconnect();
    };
  }, [hasChrome, runId, runStatus]);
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
      if (!hasSidePanelActiveSessionStorage() || !historySource) {
        if (!sessionRef.current) setLoadError(undefined);
        return;
      }
      let active = true;
      void (async (): Promise<
        | { session: AgentSessionSnapshot; conversationId: ConversationId }
        | { session: undefined; conversationId: ConversationId }
        | undefined
      > => {
        const persisted = await getSidePanelActiveSession();
        if (persisted?.runId) {
          const restored = await (
            historySource.getHistory?.(persisted.runId) ?? historySource.get(persisted.runId)
          ).catch(() => undefined);
          if (restored) {
            await draftController.load(restored.conversation.id).catch(() => undefined);
            return { session: restored, conversationId: restored.conversation.id };
          }
        }
        if (persisted?.conversationId) {
          const draftView = await draftController
            .load(persisted.conversationId)
            .catch(() => undefined);
          if (
            draftView &&
            (draftView.draft.text.length > 0 || draftView.draft.artifactIds.length > 0)
          ) {
            return { session: undefined, conversationId: persisted.conversationId };
          }
        }
        return undefined;
      })()
        .then((restored) => {
          if (
            active &&
            restored &&
            currentReadVersion.current === version &&
            snapshotReadVersion.current === readVersion
          ) {
            if (restored.session) {
              const earlyText = !sessionRef.current
                ? draftController.getCurrentText(draftIdRef.current)
                : undefined;
              const restoredDraft = draftController.getCachedView(restored.conversationId)?.draft;
              if (
                earlyText &&
                draftIdRef.current !== restored.conversationId &&
                !restoredDraft?.text &&
                !restoredDraft?.artifactIds.length
              ) {
                void draftController
                  .setText(restored.conversationId, earlyText)
                  .catch(() => undefined);
                void draftController.setText(draftIdRef.current, "").catch(() => undefined);
              }
              sessionRef.current = restored.session;
              setSession(restored.session);
              setDraftConversationId(restored.conversationId);
            } else if (
              !sessionRef.current &&
              !draftController.hasPendingChanges(draftIdRef.current) &&
              !(draftController.getCurrentText(draftIdRef.current)?.length ?? 0)
            ) {
              setDraftConversationId(restored.conversationId);
            }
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
    void (async (): Promise<{
      session: AgentSessionSnapshot | undefined;
      conversationId?: ConversationId | undefined;
      preferUnsentDraft?: boolean | undefined;
    }> => {
      const persistedPanel =
        !requestedRunId && hasSidePanelActiveSessionStorage()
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
        const getHistory = usingHistory ? historySource?.getHistory : undefined;
        let loaded: AgentSessionSnapshot | undefined;
        try {
          loaded = getHistory ? await getHistory(typedRunId) : await source.get(typedRunId);
        } catch (cause) {
          const code =
            typeof cause === "object" && cause !== null && "code" in cause
              ? String((cause as { code?: unknown }).code ?? "")
              : "";
          const msg = cause instanceof Error ? cause.message : String(cause ?? "");
          const isStaleMissing = code === "NOT_FOUND" || /\bnot found\b/iu.test(msg);
          if (!isStaleMissing) throw cause;
          // Self-heal stale run pointers in session/local storage so a deleted run never traps the tab.
          if (typeof chrome !== "undefined" && chrome.storage?.session && activeRunId === runId) {
            void setActiveRun(tabId, undefined).catch(() => undefined);
          }
          if (hasSidePanelActiveSessionStorage() && persistedPanel?.runId === runId) {
            void setSidePanelActiveSession(undefined).catch(() => undefined);
          }
          loaded = undefined;
        }
        if (loaded) {
          await draftController.load(loaded.conversation.id).catch(() => undefined);
          return { session: loaded, conversationId: loaded.conversation.id };
        }
      }
      if (!runId && persistedPanel?.conversationId) {
        const persistedDraftView = await draftController
          .load(persistedPanel.conversationId)
          .catch(() => undefined);
        if (
          persistedDraftView &&
          (persistedDraftView.draft.text.length > 0 ||
            persistedDraftView.draft.artifactIds.length > 0)
        ) {
          return {
            session: undefined,
            conversationId: persistedPanel.conversationId,
            preferUnsentDraft: true,
          };
        }
      }
      const current = await source.current();
      if (current) {
        await draftController.load(current.conversation.id).catch(() => undefined);
        return { session: current, conversationId: current.conversation.id };
      }
      return {
        session: undefined,
      };
    })()
      .then((resolved) => {
        if (
          active &&
          tabRef.current?.id === tabId &&
          currentReadVersion.current === version &&
          snapshotReadVersion.current === readVersion
        ) {
          if (resolved.preferUnsentDraft && resolved.conversationId) {
            sessionRef.current = undefined;
            setSession(undefined);
            setDraftConversationId(resolved.conversationId);
            return;
          }
          const earlyText = !sessionRef.current
            ? draftController.getCurrentText(draftIdRef.current)
            : undefined;
          const nextSession = resolved.session ?? saved;
          if (earlyText && nextSession && draftIdRef.current !== nextSession.conversation.id) {
            const targetDraft = draftController.getCachedView(nextSession.conversation.id)?.draft;
            if (!targetDraft?.text && !targetDraft?.artifactIds.length) {
              void draftController
                .setText(nextSession.conversation.id, earlyText)
                .catch(() => undefined);
              void draftController.setText(draftIdRef.current, "").catch(() => undefined);
            }
          }
          sessionRef.current = nextSession;
          setSession(nextSession);
          if (resolved.session) {
            setDraftConversationId(resolved.session.conversation.id);
          } else if (
            resolved.conversationId &&
            !saved &&
            !draftController.hasPendingChanges(draftIdRef.current) &&
            !(draftController.getCurrentText(draftIdRef.current)?.length ?? 0)
          ) {
            setDraftConversationId(resolved.conversationId);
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
  }, [
    draftController,
    extensionPage,
    historySource,
    loadRequest,
    loadRetry,
    source,
    tab?.id,
    tab?.url,
  ]);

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
        setDraftConversationId(mintFreshDraftId());
        return;
      }
      void source
        .get(runId as AgentSessionSnapshot["run"]["id"])
        .then(async (snapshot) => {
          if (!active || request !== version || !snapshot) return;
          await draftController.load(snapshot.conversation.id).catch(() => undefined);
          if (!active || request !== version) return;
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
  }, [draftController, mintFreshDraftId, source, tab?.id]);
  const rememberRun = useCallback(
    (
      runId: string | undefined,
      tabId: number | null | undefined = tabRef.current?.id,
      conversationId = sessionRef.current?.conversation.id,
    ) => {
      if (hasSidePanelActiveSessionStorage()) {
        void setSidePanelActiveSession(
          runId || conversationId
            ? {
                ...(runId ? { runId: runId as AgentRun["id"] } : {}),
                ...(conversationId === undefined ? {} : { conversationId }),
              }
            : undefined,
        );
      }
      if (typeof chrome !== "undefined" && chrome.storage?.session && typeof tabId === "number") {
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
      let hostLabel = locale.toLowerCase().startsWith("zh")
        ? `标签页 ${run.target.tabId}`
        : `Tab ${run.target.tabId}`;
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
        title: t("chat.backgroundTaskDone"),
        description: hostLabel,
        durationMs: 6_000,
        action: {
          label: t("chat.backgroundTaskView"),
          onClick: () => focusOrOpenTargetRef.current(targetSnapshot),
        },
      });
    };
    const unsubscribe = streamSource.subscribe(
      (run, eventType) => {
        if (
          run.source === "server-remote" &&
          eventType &&
          [
            "started",
            "paused",
            "resumed",
            "uncertain",
            "completed",
            "aborted",
            "failed",
            "runtime_recovered",
          ].includes(eventType)
        ) {
          refreshBackgroundTabTasks();
        }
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
          if (wasActive && sessionRef.current?.run.id === run.id) {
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
        if (
          "source" in rawRun &&
          rawRun.source === "server-remote" &&
          ["aborted", "failed", "uncertain"].includes(String(eventType))
        )
          return true;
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
    locale,
    markConversationUnreadCompleted,
    refreshBackgroundTabTasks,
    rememberRun,
    replaceHistoryEntry,
    setHistory,
    source,
    t,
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
  // Persist the active unsent draft conversation ID so switching/closing Side Panel
  // or disabling/re-enabling/reloading the extension restores unsent composer content.
  useEffect(() => {
    if (!hasSidePanelActiveSessionStorage()) return;
    return draftController.subscribe(conversationId, (view) => {
      const hasContent = view.draft.text.length > 0 || view.draft.artifactIds.length > 0;
      if (!hasContent) return;
      const activeSession = sessionRef.current;
      if (activeSession && activeSession.conversation.id === conversationId) {
        void setSidePanelActiveSession({
          runId: activeSession.run.id,
          conversationId,
        });
      } else if (!activeSession) {
        void setSidePanelActiveSession({ conversationId });
      }
    });
  }, [conversationId, draftController]);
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
        const msg = cause instanceof Error ? cause.message : String(cause ?? "");
        const canFallbackToUnbound =
          historySource &&
          historySource !== source &&
          (isTargetUnavailableError(cause) ||
            /sender document is not registered|page document is not registered|STALE_TARGET|not an ordinary web page/iu.test(
              msg,
            ));
        if (canFallbackToUnbound) {
          try {
            created = await historySource.create(id);
          } catch (fallbackCause) {
            throw new DraftTaskCreationError(fallbackCause);
          }
        } else {
          throw new DraftTaskCreationError(cause);
        }
      }
      if (conversationRef.current === id && tabRef.current?.id === targetId) {
        sessionRef.current = created;
        setSession(created);
      }
      replaceHistoryEntry(created);
    }
    return view;
  }, [draftController, historySource, replaceHistoryEntry, source]);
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
      if (snapshot) {
        await draftController.load(snapshot.conversation.id).catch(() => undefined);
        if (version !== currentReadVersion.current) return;
      }
      if (resolvedTab) switchTarget(resolvedTab);
      const nextConversationId = snapshot?.conversation.id ?? mintFreshDraftId();
      rememberRun(
        snapshot?.run.id,
        request.kind === "open" && !request.run.target ? undefined : nextTab?.id,
        nextConversationId,
      );
      if (nextTab) setLoadRequest({ tabId: nextTab.id, empty: true });
      sessionRef.current = snapshot;
      setSession(snapshot);
      setDraftConversationId(nextConversationId);
    })()
      .catch((cause: unknown) => setError(errorText(cause, "无法切换会话，原草稿仍保留")))
      .finally(() => setChangingTask(false));
  }, [
    agentSource,
    browsedTab,
    draftController,
    hasChrome,
    historySource,
    mintFreshDraftId,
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

  const {
    liveState,
    trySendLiveDraft,
    liveFramePreview,
    liveMicEnabled,
    liveMicBusy,
    liveMicLevel,
    liveMicError,
    setLiveMicError,
    liveSpeakerMuted,
    liveSendingText,
    liveHandoffCardStates,
    isManualLiveEngaged,
    visiblePendingLiveReply,
    hasManualLiveStreamFooter,
    handleLiveSendText,
    handleToggleLiveMic,
    handleToggleLiveSpeaker,
    handleToggleLive,
    liveRetryError,
    clearLiveRetryError,
    handleRetryLive,
    handleAcceptLiveHandoff,
    handleDeclineLiveHandoff,
    openMicPermissionPopup,
  } = useSidePanelLiveSession({
    hasChrome,
    agentSource,
    tabSource,
    source,
    activeSource,
    historySource,
    attachCurrentPage,
    browsedTab,
    conversationId,
    session,
    sessionRef,
    setSession,
    setError,
    setPageNotice,
    liveConfigured,
    liveReadinessReason,
    notifiedCrossTabCompletionRef,
    toastPush,
    applySessionReceipt,
    rememberRun,
    replaceHistoryEntry,
    resolveLiveBrowsedTab,
  });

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
      const liveSendOutcome = await trySendLiveDraft(draft.text);
      if (liveSendOutcome !== "not-live") {
        if (liveSendOutcome === "sent") {
          await draftController
            .consume(draft.conversationId, draft.revision, {
              text: draft.text,
              artifactIds: draft.artifactIds,
            })
            .catch(() => draftController.load(draft.conversationId).catch(() => undefined));
          return true;
        }
        return false;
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
      attachCurrentPage,
      browsedTab,
      contextReferences,
      dismissLiveSelection,
      draftController,
      hasChrome,
      historySource,
      liveSelectionReference,
      providerConfigured,
      resolveLiveBrowsedTab,
      setPageNotice,
      source,
      startDraft,
      tabSource,
      trySendLiveDraft,
    ],
  );

  onSendRef.current = onSend;
  const {
    queued,
    runningQueued,
    pendingSteers,
    setPendingSteers,
    executeRestart,
    executeRunQueued,
    handleClosedTabRecovery,
    sendRunInstruction,
    queueAction,
    resolveApproval,
    run,
  } = useSidePanelChatActions({
    hasChrome,
    agentSource,
    tabSource,
    source,
    activeSource,
    historySource,
    session,
    sessionRef,
    setSession,
    targetRef,
    tabRef,
    browsedTabRef,
    conversationRef,
    currentReadVersion,
    editorStatus,
    toastPush,
    draftController,
    closedTabRecovery,
    setClosedTabRecovery,
    setError,
    setTab,
    setLoadRequest,
    getOpenedHistory,
    setOpenedHistory,
    rememberRun,
    replaceHistoryEntry,
    resolveLiveBrowsedTab,
    syncLatestConversationRun,
    onSend,
    pendingApproval,
    setPendingApproval,
    setApprovalError,
    approvalView,
  });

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
              (isTargetUnavailableError(cause) ||
                /sender document is not registered|page document is not registered|STALE_TARGET|not an ordinary web page/iu.test(
                  msg,
                )) &&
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
        if (created) {
          await draftController.load(created.conversation.id).catch(() => undefined);
          if (version !== currentReadVersion.current) return;
        }
        if (!sameTab(target, bound)) switchTarget(target);
        const nextConversationId = created?.conversation.id ?? mintFreshDraftId();
        rememberRun(created?.run.id, target?.id, nextConversationId);
        setOpenedHistory(undefined);
        sessionRef.current = created;
        setSession(created);
        setContextReferences([]);
        setPendingApproval(undefined);
        setDraftConversationId(nextConversationId);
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
        liveReadinessReason={liveReadinessReason}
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
        onRetryError={
          liveRetryError && error === liveRetryError && !isManualLiveEngaged
            ? handleRetryLive
            : undefined
        }
        onDismissError={() => {
          setError(undefined);
          clearLiveRetryError();
        }}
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
          const preloadDraft = selectedEntry?.conversation.id
            ? draftController.load(selectedEntry.conversation.id).catch(() => undefined)
            : Promise.resolve(undefined);
          void Promise.all([preserveCurrentDraft(), loadSnapshot, preloadDraft])
            .then(async ([, snapshot]) => {
              if (version !== currentReadVersion.current) return;
              if (!snapshot) throw new Error("找不到这个会话");
              if (snapshot.conversation.id !== selectedEntry?.conversation.id) {
                await draftController.load(snapshot.conversation.id).catch(() => undefined);
                if (version !== currentReadVersion.current) return;
              }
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
        canMoveTask={Boolean(session?.run.target?.documentId)}
        onDetachTask={
          activeRunId &&
          session &&
          (session.run.source ?? "user") === "user" &&
          historySource?.detachTask &&
          !changingTask &&
          !isManualLiveEngaged &&
          !backgroundTabTasks.some((task) => task.childRunId === activeRunId)
            ? (environment) => {
                const current = session.run;
                setChangingTask(true);
                void (async () => {
                  await preserveCurrentDraft();
                  if (sessionRef.current?.run.id !== current.id) return;
                  await historySource.detachTask?.(current, environment);
                  refreshBackgroundTabTasks();
                  if (sessionRef.current?.run.id === current.id) {
                    const created = await historySource.create();
                    if (sessionRef.current?.run.id !== current.id) return;
                    await draftController.load(created.conversation.id).catch(() => undefined);
                    if (sessionRef.current?.run.id !== current.id) return;
                    currentReadVersion.current++;
                    sessionRef.current = created;
                    setSession(created);
                    setOpenedHistory(undefined);
                    setDraftConversationId(created.conversation.id);
                    setContextReferences([]);
                    setPendingApproval(undefined);
                    rememberRun(created.run.id, null, created.conversation.id);
                  }
                })()
                  .catch(() => setError(t("chat.background.detachError")))
                  .finally(() => setChangingTask(false));
              }
            : undefined
        }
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
            .then((stopped) => {
              if (!stopped) setError(t("chat.stopError"));
            })
            .catch(() => setError(t("chat.stopError")))
            .finally(refreshBackgroundTabTasks);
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
              setDraftConversationId(mintFreshDraftId());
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
          void preserveCurrentDraft()
            .catch(() => undefined)
            .then(() => forkSource.fork(current.run.id, message.id))
            .then(async (snapshot) => {
              await draftController.load(snapshot.conversation.id).catch(() => undefined);
              sessionRef.current = snapshot;
              setSession(snapshot);
              setDraftConversationId(snapshot.conversation.id);
              rememberRun(
                snapshot.run.id,
                snapshot.run.target?.tabId ?? tabRef.current?.id,
                snapshot.conversation.id,
              );
              replaceHistoryEntry(snapshot);
              toastPush.current?.({
                kind: "success",
                title: t("chat.toast.forked"),
              });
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
        runningQueued={runningQueued}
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
