import {
  type AgentContextReference,
  type AgentRun,
  type AgentSessionSnapshot,
  type ArtifactId,
  type CanonicalMessage,
  type ConversationDraft,
  type ConversationId,
  createId,
  DEFAULT_STARTER_TEMPLATES,
  type QueuedInstruction,
  type RunMode,
  type StarterTemplate,
  type ToolCall,
} from "@duoflow/contracts";
import { ArrowUpRight, CircleAlert, FileText, Globe, X } from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ExtensionViewContext } from "../../app/ExtensionShell";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient, setRpcTargetTab } from "../../platform/messaging/client";
import {
  isPageSelectionChangedMessage,
  type LivePageSelection,
  normalizeSelectionText,
  PAGE_SELECTION_READ_MESSAGE,
  type PageSelectionSnapshot,
} from "../../platform/page-selection";
import type { ComposeContextSidePanelIntent } from "../../platform/side-panel-intent";
import { getActiveRun, setActiveRun, subscribeActiveRun } from "../agent/active-run";
import { shouldPreferConversationRun } from "../agent/canonical-run";
import { type AgentSource, createChromeAgentSource } from "../agent/source";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../artifacts/preview";
import type { ResolvedArtifact } from "../artifacts/service";
import { type ArtifactSource, chromeArtifactSource } from "../artifacts/source";
import { type SpeechPlaybackStarter, useSpeechPlayback } from "../audio/use-speech-playback";
import { ChatShell, type ChatShellProps } from "../chat/ChatShell";
import type { ComposerContextReference } from "../chat/Composer";
import { ConversationDraftController } from "../chat/draft-controller";
import { type ConversationDraftSource, chromeConversationDraftSource } from "../chat/draft-source";
import { projectHistoryForDisplay } from "../chat/history-display";
import { InlineNotice, useInlineNotice } from "../chat/InlineNotice";
import { PROVIDER_NOT_CONFIGURED_ERROR } from "../chat/provider-onboarding";
import {
  isOlderSnapshot,
  mergeSnapshotIntoList,
  mergeSnapshotLists,
} from "../chat/session-snapshots";
import { DEFAULT_USAGE_LIMITS, projectSessionUsage } from "../chat/session-usage";
import { useConversationApprovalView } from "../chat/use-conversation-approval-view";
import type { Toast } from "../notifications/page-toasts";
import { isPdfViewerUrl } from "../pdf/url";
import { chromeExtensionSource } from "../shell/source";
import type { SkillDraftCardData } from "../skill-recording/SkillDraftCard";
import { SkillRecordingPanel } from "../skill-recording/SkillRecordingPanel";
import { buildSkillRepairPrompt } from "../skill-recording/synthesis-prompt";
import { useSkillRecording } from "../skill-recording/use-skill-recording";
import type { ApprovalScope } from "../tools/approval-scope";
import { chromeTrajectorySource } from "../trajectory/source";
import { getSidePanelActiveSession, setSidePanelActiveSession } from "./active-session";
import {
  type ActiveTabSource,
  chromeActiveTabSource,
  type FollowedTab,
  lookupLiveTab,
  queryCurrentActiveTab,
} from "./active-tab";
import {
  buildSendEnvironment,
  buildTextFragmentUrl,
  contextReferenceFromIntent,
  DraftFlushError,
  DraftTaskCreationError,
  errorText,
  extensionPageLabel,
  historySourceLabel,
  isExtensionPageUrl,
  isStaleRunConflictError,
  isTargetLocked,
  MAX_CONTEXT_REFERENCES,
  newConversationId,
  pageLabel,
  RESUMABLE,
  sameOrigin,
  sameTab,
  truncateLabel,
  unavailablePageHint,
} from "./sidepanel-chat-helpers";
import { pageIdentity } from "./target-identity";
import {
  isActiveBackgroundStatus,
  readStoredUnreadCompleted,
  writeStoredUnreadCompleted,
} from "./unread-completed";

export { extensionPageLabel, isExtensionPageUrl };

async function isSavedPageAvailable(
  target: FollowedTab | undefined,
  browsed: FollowedTab | undefined,
) {
  const identity = pageIdentity(target?.url);
  if (!target || !identity) return false;
  if (typeof chrome !== "undefined" && chrome.tabs?.get) {
    const live = await chrome.tabs.get(target.id).catch(() => undefined);
    return !!live && pageIdentity(live.url) === identity;
  }
  return browsed?.id === target.id && pageIdentity(browsed.url) === identity;
}

/** R11: favicon 缺失/加载失败时的域名首字母占位（纯 span 文本，样式用 tokens）。
 *  IP 字面量与 localhost 取首字符只会显示成一个无意义的数字，改用中性图标。 */
function TargetFavicon({ tab }: { tab: FollowedTab }) {
  const [failed, setFailed] = useState(false);
  const host = (() => {
    try {
      return new URL(tab.url ?? "").hostname;
    } catch {
      return "";
    }
  })();
  // Only a real registrable-looking hostname reads as a letter; IPs, localhost and
  // single-label hosts would render as "1", "L" or "?" — noise next to the page title.
  const label = host.replace(/^www\./u, "");
  const isWordHost = /[a-z]/iu.test(label) && label.includes(".");
  const letter = isWordHost ? label[0]!.toUpperCase() : "";
  if (!tab.favIconUrl || failed) {
    if (!letter)
      return (
        <span aria-hidden="true" className="wa-target-favicon is-fallback">
          <Globe size={12} strokeWidth={1.75} />
        </span>
      );
    return (
      <span aria-hidden="true" className="wa-target-favicon is-fallback">
        {letter}
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="wa-target-favicon">
      <img
        src={tab.favIconUrl}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </span>
  );
}

const chromePanelReadiness = {
  async load() {
    const readiness = await chromeExtensionSource.readiness();
    return {
      status: { providerConfigured: readiness.providerConfigured },
      defaultModel: readiness.defaultModel,
      availableModels: readiness.availableModels,
      starterTemplates: readiness.starterTemplates,
      executionMode:
        readiness.defaultConversationExecutionMode &&
        readiness.defaultConversationExecutionMode !== "inherit"
          ? readiness.defaultConversationExecutionMode
          : readiness.executionMode,
      runningSendMode: readiness.runningSendMode,
      historyDisplayMode: readiness.historyDisplayMode,
      attachActivePageByDefault: readiness.attachActivePageByDefault,
      showUsageStats: readiness.showUsageStats,
      maxTurns: readiness.maxTurns,
      contextWindow: readiness.contextWindow,
      compactTimeoutSec: readiness.compactTimeoutSec,
    };
  },
  listModels: chromeExtensionSource.listModels,
};

export type SidePanelChatRequest =
  | { kind: "new"; requestId: number }
  | { kind: "open"; requestId: number; run: AgentRun }
  | { kind: "focus_run"; requestId: number; runId: AgentRun["id"] }
  | { kind: "compose_context"; requestId: number; intent: ComposeContextSidePanelIntent }
  | { kind: "send_prompt"; requestId: number; prompt: string };

export interface PageSelectionSource {
  read(tabId: number): Promise<PageSelectionSnapshot | undefined>;
  subscribe(listener: (selection: LivePageSelection) => void): () => void;
}

const chromePageSelectionSource: PageSelectionSource = {
  async read(tabId) {
    if (typeof chrome === "undefined" || !chrome.tabs?.sendMessage) return undefined;
    try {
      const response = (await chrome.tabs.sendMessage(
        tabId,
        { type: PAGE_SELECTION_READ_MESSAGE },
        { frameId: 0 },
      )) as PageSelectionSnapshot | undefined;
      if (
        response &&
        typeof response === "object" &&
        typeof response.text === "string" &&
        typeof response.url === "string"
      ) {
        return response;
      }
      return undefined;
    } catch {
      return undefined;
    }
  },
  subscribe(listener) {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) {
      return () => undefined;
    }
    const handleMessage = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (
        sender.id !== chrome.runtime.id ||
        sender.tab?.id === undefined ||
        (sender.frameId !== undefined && sender.frameId !== 0) ||
        !isPageSelectionChangedMessage(message)
      ) {
        return;
      }
      listener({
        tabId: sender.tab.id,
        text: message.text,
        url: message.url,
        ...(message.title === undefined ? {} : { title: message.title }),
        ...(message.prefix === undefined ? {} : { prefix: message.prefix }),
        ...(message.suffix === undefined ? {} : { suffix: message.suffix }),
      });
    };
    chrome.runtime.onMessage.addListener(handleMessage);
    return () => chrome.runtime.onMessage.removeListener(handleMessage);
  },
};

function liveSelectionKey(selection: LivePageSelection): string {
  return `${selection.tabId}\0${selection.url}\0${selection.text}`;
}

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

function isTargetUnavailableError(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes("The followed tab is not available");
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
  const [attachCurrentPage, setAttachCurrentPage] = useState(true);
  const attachCurrentPageManualRef = useRef(false);
  const [contextReferences, setContextReferences] = useState<ComposerContextReference[]>([]);
  const [liveSelection, setLiveSelection] = useState<LivePageSelection | undefined>(undefined);
  const dismissedSelectionKeyRef = useRef<string | undefined>(undefined);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const consumedComposeIntentIds = useRef(new Set<string>());
  const [startingTarget, setStartingTarget] = useState<FollowedTab>();
  const [startingUnbound, setStartingUnbound] = useState(false);
  const startingRef = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  const targetDescriptionId = useId();
  const toastPush = useRef<((toast: Omit<Toast, "id">) => void) | undefined>(undefined);
  const notifiedCrossTabCompletionRef = useRef(new Set<string>());
  const focusOrOpenTargetRef = useRef<
    (
      target:
        | { tabId?: number | undefined; windowId?: number | undefined; url?: string | undefined }
        | undefined,
    ) => void
  >(() => undefined);
  const openOptions = (focus: "model" | "starter-templates") => {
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
  const resolvedPageSelectionSource =
    pageSelectionSource ?? (hasChrome && !tabSource ? chromePageSelectionSource : undefined);
  useEffect(() => {
    if (!resolvedPageSelectionSource) {
      setLiveSelection(undefined);
      return;
    }
    return resolvedPageSelectionSource.subscribe((incoming) => {
      if (browsedTabRef.current?.id !== incoming.tabId) return;
      if (!incoming.text.trim()) {
        dismissedSelectionKeyRef.current = undefined;
        setLiveSelection((current) => (current?.tabId === incoming.tabId ? undefined : current));
        return;
      }
      const key = liveSelectionKey(incoming);
      if (dismissedSelectionKeyRef.current === key) return;
      setLiveSelection(incoming);
    });
  }, [resolvedPageSelectionSource]);
  useEffect(() => {
    if (!resolvedPageSelectionSource || browsedTabId === undefined || !browsedTabReadable) {
      setLiveSelection(undefined);
      return;
    }
    let cancelled = false;
    setLiveSelection((current) =>
      current && current.tabId === browsedTabId && current.url === browsedTabUrl
        ? current
        : undefined,
    );
    void resolvedPageSelectionSource.read(browsedTabId).then((snapshot) => {
      if (cancelled || browsedTabRef.current?.id !== browsedTabId) return;
      if (!snapshot?.text.trim()) {
        setLiveSelection(undefined);
        return;
      }
      const next: LivePageSelection = { tabId: browsedTabId, ...snapshot };
      if (dismissedSelectionKeyRef.current === liveSelectionKey(next)) {
        setLiveSelection(undefined);
        return;
      }
      setLiveSelection(next);
    });
    return () => {
      cancelled = true;
    };
  }, [browsedTabId, browsedTabReadable, browsedTabUrl, resolvedPageSelectionSource]);
  const activeLiveSelection =
    attachCurrentPage &&
    browsedTabReadable &&
    liveSelection &&
    liveSelection.tabId === browsedTabId &&
    liveSelection.text.trim().length > 0 &&
    !contextReferences.some(
      (item) =>
        item.kind === "selection" &&
        item.text !== undefined &&
        normalizeSelectionText(item.text) === normalizeSelectionText(liveSelection.text),
    )
      ? liveSelection
      : undefined;
  const liveSelectionReference: ComposerContextReference | undefined = useMemo(
    () =>
      activeLiveSelection
        ? {
            id: `live-selection:${activeLiveSelection.tabId}`,
            kind: "selection",
            label: t("chat.ref.selection", {
              text: truncateLabel(activeLiveSelection.text, 34),
            }),
            text: activeLiveSelection.text,
            ...(activeLiveSelection.prefix ? { prefix: activeLiveSelection.prefix } : {}),
            ...(activeLiveSelection.suffix ? { suffix: activeLiveSelection.suffix } : {}),
            sourceUrl: activeLiveSelection.url,
            ...(activeLiveSelection.title ? { sourceTitle: activeLiveSelection.title } : {}),
          }
        : undefined,
    [activeLiveSelection, t],
  );
  const displayedContextReferences = useMemo(
    () =>
      liveSelectionReference ? [...contextReferences, liveSelectionReference] : contextReferences,
    [contextReferences, liveSelectionReference],
  );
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
  const configuration = readinessSource ?? (hasChrome ? chromePanelReadiness : undefined);
  const [showUsageStats, setShowUsageStats] = useState(false);
  const [usageLimits, setUsageLimits] = useState(DEFAULT_USAGE_LIMITS);
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [defaultModel, setDefaultModel] = useState<string>();
  const [availableModels, setAvailableModels] = useState<readonly string[]>([]);
  const [runningSendMode, setRunningSendMode] = useState<"queue" | "steer">("queue");
  const [compactTimeoutSec, setCompactTimeoutSec] = useState<number>();
  const [historyDisplayMode, setHistoryDisplayMode] = useState<"context" | "full">("context");
  const [starterTemplates, setStarterTemplates] =
    useState<readonly StarterTemplate[]>(DEFAULT_STARTER_TEMPLATES);
  const [settingsRevision, setSettingsRevision] = useState(0);
  useEffect(() => {
    if (!hasChrome || !chrome.storage?.onChanged) return;
    const listener = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && (!changes || "settings.v1" in changes)) {
        setSettingsRevision((value) => value + 1);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [hasChrome]);
  useEffect(() => {
    // Returning from setup or changing settings refreshes readiness.
    void settingsRevision;
    void readinessRevision;
    void request;
    if (!configuration) return;
    let active = true;
    void configuration
      .load()
      .then((settings) => {
        if (active) {
          setProviderConfigured(settings.status.providerConfigured);
          setDefaultModel(settings.defaultModel);
          setAvailableModels(settings.availableModels ?? []);
          setInheritedExecutionMode(settings.executionMode);
          setRunningSendMode(settings.runningSendMode ?? "queue");
          setCompactTimeoutSec(settings.compactTimeoutSec);
          setHistoryDisplayMode(settings.historyDisplayMode ?? "context");
          if (
            typeof settings.attachActivePageByDefault === "boolean" &&
            !attachCurrentPageManualRef.current
          ) {
            setAttachCurrentPage(settings.attachActivePageByDefault);
          }
          setShowUsageStats(settings.showUsageStats ?? false);
          setUsageLimits({
            maxTurns: settings.maxTurns ?? DEFAULT_USAGE_LIMITS.maxTurns,
            contextWindow: settings.contextWindow ?? DEFAULT_USAGE_LIMITS.contextWindow,
          });
          if (settings.starterTemplates) setStarterTemplates(settings.starterTemplates);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [configuration, readinessRevision, request, settingsRevision]);
  const drafts = draftSource ?? chromeConversationDraftSource;
  const artifacts = artifactSource ?? chromeArtifactSource;
  const loadArtifact = useCallback((id: string) => artifacts.get(id), [artifacts]);
  const [previewArtifact, setPreviewArtifact] = useState<ResolvedArtifact>();
  const draftController = useMemo(
    () => new ConversationDraftController(drafts, artifacts),
    [drafts, artifacts],
  );
  const [session, setSession] = useState<AgentSessionSnapshot>();
  const messages = useMemo(
    () => projectHistoryForDisplay(session?.messages ?? [], historyDisplayMode),
    [session?.messages, historyDisplayMode],
  );
  const [history, setHistory] = useState<AgentSessionSnapshot[]>([]);
  const [historyStatus, setHistoryStatus] = useState<"loading" | "ready" | "error">("loading");
  const [unreadCompleted, setUnreadCompleted] =
    useState<Record<string, string>>(readStoredUnreadCompleted);
  const knownActiveConversationsRef = useRef<Set<string>>(new Set());
  const markConversationUnreadCompleted = useCallback(
    (conversationId: string, completedRunId: string) => {
      setUnreadCompleted((current) => {
        if (current[conversationId] === completedRunId) return current;
        const next = { ...current, [conversationId]: completedRunId };
        writeStoredUnreadCompleted(next);
        return next;
      });
    },
    [],
  );
  const clearConversationUnreadCompleted = useCallback((conversationId: string | undefined) => {
    if (!conversationId) return;
    setUnreadCompleted((current) => {
      if (!(conversationId in current)) return current;
      const { [conversationId]: _removed, ...rest } = current;
      writeStoredUnreadCompleted(rest);
      return rest;
    });
  }, []);
  const historyReadVersion = useRef(0);
  const openedHistory = useRef<ConversationId | undefined>(undefined);
  const activeConversationIdForUnread = session?.conversation.id;
  useEffect(() => {
    if (!activeConversationIdForUnread) return;
    const clearIfVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      clearConversationUnreadCompleted(activeConversationIdForUnread);
    };
    clearIfVisible();
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", clearIfVisible);
    window.addEventListener("focus", clearIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", clearIfVisible);
      window.removeEventListener("focus", clearIfVisible);
    };
  }, [activeConversationIdForUnread, clearConversationUnreadCompleted]);
  // A fresh array here re-ran the menu's whole-library search scan on every parent render; the
  // streaming path used to hand it a new identity four times per second.
  const conversationItems = useMemo(
    () =>
      history.map(({ run: r, conversation, messages }) => ({
        runId: r.id,
        conversationId: conversation.id,
        title: conversation.title,
        sourceLabel: historySourceLabel(conversation.siteOrigin ?? r.target?.url, t),
        status: r.status,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        ...(conversation.lastUserMessageAt === undefined
          ? {}
          : { lastUserMessageAt: conversation.lastUserMessageAt }),
        ...(conversation.pinnedAt === undefined ? {} : { pinnedAt: conversation.pinnedAt }),
        hasMessages: conversation.messageIds.length > 0 || messages.length > 0,
        unreadCompleted:
          r.status === "completed" &&
          unreadCompleted[conversation.id] !== undefined &&
          conversation.id !== activeConversationIdForUnread,
        ...(messages.length > 0 ? { messages } : {}),
      })),
    [activeConversationIdForUnread, history, t, unreadCompleted],
  );
  const [draftConversationId, setDraftConversationId] = useState(newConversationId);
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
  const [backgroundTabTasks, setBackgroundTabTasks] = useState<
    import("../agent/source").ActiveBackgroundTabTask[]
  >([]);
  const refreshBackgroundTabTasks = useCallback(() => {
    const loader = historySource?.listBackgroundTabTasks;
    if (!loader) return;
    void loader()
      .then((tasks) => setBackgroundTabTasks(tasks))
      .catch(() => undefined);
  }, [historySource]);
  useEffect(() => {
    refreshBackgroundTabTasks();
    const shouldPoll =
      backgroundTabTasks.length > 0 ||
      session?.run.status === "running" ||
      session?.run.status === "waiting_tool" ||
      session?.run.status === "waiting_model" ||
      session?.run.status === "waiting_document";
    if (!shouldPoll) return;
    const timer = window.setInterval(refreshBackgroundTabTasks, 3_000);
    return () => window.clearInterval(timer);
  }, [backgroundTabTasks.length, refreshBackgroundTabTasks, session?.run.status]);
  const [defaultConversationMode, setDefaultConversationMode] = useState<RunMode | undefined>(
    undefined,
  );
  const [inheritedExecutionMode, setInheritedExecutionMode] = useState<RunMode>();
  // The bound target tab, mirrored for async callbacks: RPC replies and the tab follower
  // resolve after the render that started them, so they must read the live value rather
  // than the closed-over one. One mirror, not two — `tabRef` and `targetRef` were always
  // the same value.
  const targetRef = useRef(tab);
  targetRef.current = tab;
  const tabRef = targetRef;
  const sessionRef = useRef<AgentSessionSnapshot | undefined>(undefined);
  sessionRef.current = session;
  const currentReadVersion = useRef(0);
  const snapshotReadVersion = useRef(0);
  const editorStatus = useRef({ busy: false, readOnly: false });
  const [changingTask, setChangingTask] = useState(false);
  const draftIdRef = useRef(draftConversationId);
  draftIdRef.current = draftConversationId;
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
      openedHistory.current = undefined;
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
    [setPageNotice],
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

  const refreshHistory = useCallback(async () => {
    if (!historySource) return;
    const version = ++historyReadVersion.current;
    setHistoryStatus("loading");
    const listed = await (historySource.listHistory?.() ?? historySource.list()).catch(
      () => undefined,
    );
    if (historyReadVersion.current !== version) return;
    setHistoryStatus(listed ? "ready" : "error");
    if (!listed) return;
    setHistory((current) => {
      const merged = mergeSnapshotLists(current, listed);
      const activeConvId = sessionRef.current?.conversation.id ?? draftIdRef.current;
      const previousByConv = new Map(current.map((entry) => [entry.conversation.id, entry]));
      for (const entry of merged) {
        const convId = entry.conversation.id;
        if (isActiveBackgroundStatus(entry.run.status)) {
          knownActiveConversationsRef.current.add(convId);
          clearConversationUnreadCompleted(convId);
          continue;
        }
        if (entry.run.status === "completed") {
          const prevStatus = previousByConv.get(convId)?.run.status;
          const wasActive =
            knownActiveConversationsRef.current.has(convId) ||
            (prevStatus !== undefined && isActiveBackgroundStatus(prevStatus));
          if (wasActive) {
            knownActiveConversationsRef.current.delete(convId);
            if (
              convId !== activeConvId ||
              (typeof document !== "undefined" && document.visibilityState === "hidden")
            ) {
              markConversationUnreadCompleted(convId, entry.run.id);
            }
          }
        }
      }
      return merged;
    });
  }, [clearConversationUnreadCompleted, historySource, markConversationUnreadCompleted]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing the source invalidates its in-flight history reads.
  useEffect(
    () => () => {
      historyReadVersion.current++;
    },
    [historySource],
  );
  /**
   * Streaming coalesces at 120ms; `source.list()` returns every snapshot with every message, so a
   * full refresh per delta is the expensive part of the loop, not the render. Replace only the
   * entry the flush already holds a fresh snapshot for.
   */
  const replaceHistoryEntry = useCallback(
    (snapshot: AgentSessionSnapshot) => {
      if (isActiveBackgroundStatus(snapshot.run.status)) {
        knownActiveConversationsRef.current.add(snapshot.conversation.id);
        clearConversationUnreadCompleted(snapshot.conversation.id);
      }
      const summary: AgentSessionSnapshot =
        snapshot.messages.length === 0 ? snapshot : { ...snapshot, messages: [] };
      setHistory((current) => {
        const existing = current.find((entry) => entry.conversation.id === summary.conversation.id);
        if (
          existing &&
          existing.run.id === summary.run.id &&
          existing.run.status === summary.run.status &&
          existing.conversation.title === summary.conversation.title &&
          existing.run.target?.url === summary.run.target?.url &&
          existing.run.taskError?.message === summary.run.taskError?.message &&
          existing.run.activity?.phase === summary.run.activity?.phase
        ) {
          return current;
        }
        return mergeSnapshotIntoList(current, summary);
      });
    },
    [clearConversationUnreadCompleted],
  );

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
            knownActiveConversationsRef.current.add(run.conversationId);
            clearConversationUnreadCompleted(run.conversationId);
          } else if (run.status === "completed") {
            const wasKnownActive = knownActiveConversationsRef.current.delete(run.conversationId);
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
            knownActiveConversationsRef.current.delete(run.conversationId) ||
            (sessionRef.current?.run.status !== undefined &&
              isActiveBackgroundStatus(sessionRef.current.run.status));
          if (wasActive) {
            notifyCrossTabCompleted(run);
            if (typeof document !== "undefined" && document.visibilityState === "hidden") {
              markConversationUnreadCompleted(run.conversationId, run.id);
            }
          }
        } else if (isActiveBackgroundStatus(run.status)) {
          knownActiveConversationsRef.current.add(run.conversationId);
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
    historySource,
    markConversationUnreadCompleted,
    rememberRun,
    replaceHistoryEntry,
    source,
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
    replaceHistoryEntry,
    request,
    source,
    switchTarget,
    rememberRun,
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

  const permissionSource = activeSource ?? source;
  const permission = permissionSource?.setConversationPermission
    ? {
        mode: session ? session.conversation.executionMode : defaultConversationMode,
        // R11: 触发器视觉呈现真实继承的模式；可访问名称仍为「跟随全局设置」。
        effectiveMode: session?.run.mode ?? defaultConversationMode ?? inheritedExecutionMode,
        disabled:
          providerConfigured !== true ||
          session?.run.activity?.phase === "steering" ||
          session?.run.activity?.phase === "compacting",
        ...(providerConfigured !== true
          ? {
              disabledDescription:
                providerConfigured === false
                  ? "请先连接模型后再设置会话权限。"
                  : "正在检查模型连接状态，请稍候。",
            }
          : {}),
        onChange: async (mode: RunMode | undefined) => {
          const targetSource = sessionRef.current
            ? (activeSource ?? source)
            : attachCurrentPage && tabReadable
              ? source
              : (historySource ?? source);
          if (!targetSource?.setConversationPermission) return;
          currentReadVersion.current += 1;
          const target = permissionContext.current;
          const isCurrent = () =>
            permissionContext.current.tabId === target.tabId &&
            permissionContext.current.conversationId === target.conversationId;
          const publish = (updated: AgentSessionSnapshot) => {
            if (!isCurrent()) return;
            sessionRef.current = updated;
            setSession(updated);
          };
          let current = sessionRef.current;
          if (!current) {
            current = await createDraftSafely(targetSource, target.conversationId);
            if (!isCurrent()) throw new Error("当前标签页或会话已切换，请重新选择权限");
            publish(current);
          }
          try {
            publish(await targetSource.setConversationPermission(current.run.id, mode));
            if (isCurrent()) setDefaultConversationMode(mode);
          } catch (cause) {
            toastPush.current?.({ kind: "error", title: "会话权限保存失败，请重试" });
            const committed = await targetSource.get(current.run.id).catch(() => undefined);
            if (committed) publish(committed);
            throw cause;
          }
        },
      }
    : undefined;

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
            openedHistory.current = undefined;
            setTab(effectiveDestination);
            setLoadRequest({ tabId: effectiveDestination.id, empty: true });
          } else if (effectiveDestination === undefined) {
            openedHistory.current = undefined;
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
      source,
      rememberRun,
      replaceHistoryEntry,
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
        dismissedSelectionKeyRef.current = liveSelectionKey(activeLiveSelection);
        setLiveSelection(undefined);
      }
      return accepted;
    },
    [
      activeLiveSelection,
      attachCurrentPage,
      browsedTab,
      contextReferences,
      hasChrome,
      historySource,
      liveSelectionReference,
      providerConfigured,
      resolveLiveBrowsedTab,
      setPageNotice,
      source,
      startDraft,
      tabSource,
    ],
  );

  onSendRef.current = onSend;
  const [queued, setQueued] = useState<QueuedInstruction[]>([]);
  const [pendingSteers, setPendingSteers] = useState<
    Array<{ id: string; runId: AgentRun["id"]; text: string; baseUserCount: number }>
  >([]);
  const queueRunId = session?.run.id;
  const queueVersion = session?.run.updatedAt;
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
            (openedHistory.current === current.conversation.id &&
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
            openedHistory.current = undefined;
            setLoadRequest({ tabId: rebindTarget.id, empty: true });
            setTab(rebindTarget);
          } else if (mode === "unbound") {
            openedHistory.current = undefined;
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
      hasChrome,
      historySource,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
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
          openedHistory.current = undefined;
          setLoadRequest({ tabId: rebindTarget.id, empty: true });
          setTab(rebindTarget);
        } else if (mode === "unbound") {
          openedHistory.current = undefined;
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

  const reopenedTabsRef = useRef<Map<string, number>>(new Map());
  const [, setReopenedTabsVersion] = useState(0);
  const rememberReopenedTab = (url: string, tabId: number) => {
    if (reopenedTabsRef.current.get(url) === tabId) return;
    reopenedTabsRef.current.set(url, tabId);
    setReopenedTabsVersion((v) => v + 1);
  };
  const sameOriginUrl = (a: string | undefined, b: string | undefined): boolean => {
    if (!a || !b) return false;
    if (a === b) return true;
    try {
      const originA = new URL(a).origin;
      const originB = new URL(b).origin;
      return originA !== "null" && originA === originB;
    } catch {
      return false;
    }
  };
  const matchTargetUrl = (
    candidateUrl: string | undefined,
    targetUrl: string,
  ): "exact" | "canonical" | false => {
    if (!candidateUrl) return false;
    if (candidateUrl === targetUrl) return "exact";
    try {
      const cand = new URL(candidateUrl);
      const targ = new URL(targetUrl);
      if (cand.origin !== targ.origin || cand.pathname !== targ.pathname) return false;
      if (cand.search === targ.search) return "exact";
      // 搜索结果页（如 Google /search?q=...&sei=...）重开或刷新后会变化追踪参数，按同路径 + 同 q 复用。
      const targQ = targ.searchParams.get("q");
      if (targQ && cand.searchParams.get("q") === targQ) return "canonical";
      return false;
    } catch {
      return false;
    }
  };
  const focusOrOpenTarget = (
    target:
      | { tabId?: number | undefined; windowId?: number | undefined; url?: string | undefined }
      | undefined,
  ) => {
    if (
      !target ||
      typeof chrome === "undefined" ||
      (!chrome.tabs?.update && !chrome.tabs?.create)
    ) {
      setError(t("chat.error.focusTab"));
      return;
    }
    const isReopenableUrl = (url: string | undefined): url is string => {
      if (!url) return false;
      try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    };
    const focusTab = async (tabId: number, windowId?: number) => {
      if (windowId !== undefined && chrome.windows?.update) {
        await chrome.windows.update(windowId, { focused: true });
      }
      await chrome.tabs.update(tabId, { active: true });
    };
    const tryFocusTabId = async (
      tabId: number | undefined,
      fallbackWindowId?: number,
    ): Promise<boolean> => {
      if (tabId === undefined || !chrome.tabs?.update) return false;
      try {
        const liveTab = chrome.tabs.get ? await chrome.tabs.get(tabId) : undefined;
        const liveUrl = liveTab?.url || liveTab?.pendingUrl;
        const canFocusOriginal =
          liveTab === undefined
            ? !chrome.tabs.get
            : !target.url || sameOriginUrl(liveUrl, target.url);
        if (canFocusOriginal) {
          await focusTab(tabId, liveTab?.windowId ?? fallbackWindowId);
          return true;
        }
      } catch {
        // 原标签页已关闭或不可访问。
      }
      return false;
    };
    void (async () => {
      // 1. 优先聚焦任务记录的原标签页。
      if (await tryFocusTabId(target.tabId, target.windowId)) return;

      // 2. 若之前已为该任务 URL 重开过标签页，优先复用它，避免重复点一次开一个。
      const rememberedTabId = target.url ? reopenedTabsRef.current.get(target.url) : undefined;
      if (
        rememberedTabId !== undefined &&
        rememberedTabId !== target.tabId &&
        (await tryFocusTabId(rememberedTabId))
      ) {
        return;
      }
      if (target.url && rememberedTabId !== undefined) {
        reopenedTabsRef.current.delete(target.url);
      }

      // 3. 在当前已打开标签页中查找同 URL（或同搜索词）的标签页，避免重复打开。
      if (
        isReopenableUrl(target.url) &&
        typeof chrome.tabs?.query === "function" &&
        typeof chrome.tabs?.update === "function"
      ) {
        try {
          const openTabs = await chrome.tabs.query({});
          let canonicalMatch: chrome.tabs.Tab | undefined;
          let exactMatch: chrome.tabs.Tab | undefined;
          for (const candidate of openTabs) {
            if (candidate.id === undefined) continue;
            const kind = matchTargetUrl(candidate.url || candidate.pendingUrl, target.url);
            if (kind === "exact") {
              exactMatch = candidate;
              break;
            }
            if (kind === "canonical" && !canonicalMatch) {
              canonicalMatch = candidate;
            }
          }
          const matched = exactMatch ?? canonicalMatch;
          if (matched?.id !== undefined) {
            rememberReopenedTab(target.url, matched.id);
            await focusTab(matched.id, matched.windowId);
            return;
          }
        } catch {
          // 查询失败时回退到新建标签页。
        }
      }

      // 4. 确实没有对应页面时，按原 URL 打开新标签页并记住 tabId。
      if (isReopenableUrl(target.url) && chrome.tabs?.create) {
        const created = await chrome.tabs.create({ url: target.url, active: true });
        if (created?.id !== undefined) {
          rememberReopenedTab(target.url, created.id);
        }
        return;
      }
      throw new Error("tab-unavailable");
    })().catch(() => setError(t("chat.error.focusTab")));
  };
  const focusPage = (target: FollowedTab | undefined) => {
    focusOrOpenTarget(
      target ? { tabId: target.id, windowId: target.windowId, url: target.url } : undefined,
    );
  };
  focusOrOpenTargetRef.current = focusOrOpenTarget;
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
  const displayedExtensionPage = extensionPageLabel(displayedPage?.url, ownExtensionId, t);
  const displayedPageUnavailable = displayedExtensionPage
    ? t("chat.extensionPageUnsupported", {
        label: displayedExtensionPage,
        fallback: t("chat.pureChatFallback"),
      })
    : unavailablePageHint(displayedPage?.url, t);
  const displayedPageIsPdf = Boolean(
    !lockedUnboundTask &&
      attachCurrentPage &&
      displayedPageUnavailable === undefined &&
      isPdfViewerUrl(displayedPage?.url),
  );
  const displayedPageRestricted = Boolean(
    !lockedUnboundTask && attachCurrentPage && displayedPageUnavailable !== undefined,
  );
  const pureChatIdle =
    !taskPage &&
    !lockedUnboundTask &&
    (!attachCurrentPage || displayedPageUnavailable !== undefined);
  const displayedPageLabel = lockedUnboundTask
    ? t("chat.pureChatTask")
    : !attachCurrentPage && !taskPage
      ? t("chat.pureChat")
      : (displayedExtensionPage ??
        (displayedPage ? pageLabel(displayedPage, t) : t("chat.readingCurrentPage")));
  const pageLabelPrefix = lockedUnboundTask
    ? t("chat.pureChat")
    : taskPage
      ? t("chat.taskPage")
      : displayedPageRestricted
        ? t("chat.restrictedPage")
        : pureChatIdle
          ? t("chat.pureChat")
          : displayedPageIsPdf
            ? t("chat.pdfPage")
            : t("chat.currentPage");
  const targetChipTitle = displayedPageRestricted
    ? [displayedPageUnavailable, t("chat.clickToReturnTab"), displayedPage?.url]
        .filter(Boolean)
        .join("\n")
    : displayedPageIsPdf
      ? [t("chat.pdfNativeHint"), displayedPage?.url].filter(Boolean).join("\n")
      : displayedPage?.url;
  const completedTaskOrigin = (() => {
    if (hasLockedTask || !session || session.messages.length === 0) return undefined;
    const target = session.run.target;
    if (!target?.url || !browsedTab) return undefined;
    const rememberedTabId = reopenedTabsRef.current.get(target.url);
    const alreadyOnReplyTab =
      browsedTab.id === target.tabId ||
      (rememberedTabId !== undefined &&
        browsedTab.id === rememberedTabId &&
        sameOriginUrl(browsedTab.url, target.url)) ||
      matchTargetUrl(browsedTab.url, target.url) !== false;
    if (alreadyOnReplyTab) return undefined;
    try {
      const parsed = new URL(target.url);
      const label =
        parsed.hostname ||
        (parsed.protocol === "file:"
          ? decodeURIComponent(parsed.pathname.split("/").filter(Boolean).at(-1) ?? "") ||
            t("chat.localFile")
          : "");
      if (!label) return undefined;
      return {
        label,
        url: target.url,
        onOpen: () => focusOrOpenTarget(target),
      };
    } catch {
      return undefined;
    }
  })();
  const replyOriginPill =
    completedTaskOrigin && session?.messages.some((message) => message.role === "assistant")
      ? {
          ...completedTaskOrigin,
          tooltip: t("chat.jumpToReplyTab", { label: completedTaskOrigin.label }),
        }
      : undefined;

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
        openedHistory.current = undefined;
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

  const skillRpc = useMemo(() => createChromeRpcClient(), []);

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

  const lastEpisodeArtifactPathRef = useRef<string | undefined>(undefined);

  const triggerSkillSynthesis = useCallback(
    (
      synthesisPrompt: string,
      recordedSession?: { episodeArtifact?: { path?: string | undefined } | undefined },
    ) => {
      if (recordedSession?.episodeArtifact?.path) {
        lastEpisodeArtifactPathRef.current = recordedSession.episodeArtifact.path;
      }
      void onSend({
        conversationId,
        text: synthesisPrompt,
        artifactIds: [],
        revision: 0,
        updatedAt: Date.now(),
      });
    },
    [conversationId, onSend],
  );

  const handleTeachingError = useCallback(
    (message: string) => {
      toastPush.current?.({
        kind: "error",
        title: t("teach.startFailed", { error: message }),
      });
    },
    [t],
  );

  const skillRecording = useSkillRecording({
    conversationId,
    targetTabId: displayedPage?.id,
    targetPageUrl: displayedPage?.url,
    onSynthesisReady: triggerSkillSynthesis,
    onError: handleTeachingError,
  });

  const handleStartTeaching = useCallback(
    (goal?: string) => {
      if (skillRecording.session) {
        if (skillRecording.session.status === "paused") {
          void skillRecording.resume();
        } else {
          void skillRecording.pause();
        }
        return;
      }
      void skillRecording.start(goal);
    },
    [skillRecording],
  );

  const handleTestRunSkill = useCallback(
    (skill: SkillDraftCardData) => {
      const prompt = `请直接调用 \`run_skill_guide\`（传入 \`allowDraft: true\` 试跑草稿，不要在试跑前自动发布）试跑技能「${skill.name}」（scope: ${skill.scope}${skill.site ? `, site: ${skill.site}` : ""}），并在关键提交步骤前向我确认。`;
      void onSend({
        conversationId,
        text: prompt,
        artifactIds: [],
        revision: 0,
        updatedAt: Date.now(),
      });
    },
    [conversationId, onSend],
  );

  const handlePublishSkill = useCallback(
    async (skill: SkillDraftCardData): Promise<boolean> => {
      try {
        await skillRpc.call("settings.skills.publish", {
          name: skill.name,
          scope: skill.scope,
          ...(skill.site ? { site: skill.site } : {}),
        });
        toastPush.current?.({
          kind: "success",
          title: `${skill.name} · ${t("teach.publishedBadge")}`,
        });
        return true;
      } catch (cause) {
        toastPush.current?.({
          kind: "error",
          title: errorText(cause, "发布技能失败"),
        });
        return false;
      }
    },
    [skillRpc, t],
  );

  const handleRepairSkill = useCallback(
    (skill: SkillDraftCardData) => {
      const prompt = buildSkillRepairPrompt({
        skillName: skill.name,
        scope: skill.scope,
        site: skill.site,
        failureSummary: "部分步骤未按预期命中或筛选条件需要调整",
        episodeArtifactPath: lastEpisodeArtifactPathRef.current,
      });
      void onSend({
        conversationId,
        text: prompt,
        artifactIds: [],
        revision: 0,
        updatedAt: Date.now(),
      });
    },
    [conversationId, onSend],
  );

  return (
    <section ref={panelRef} className="wa-sidepanel-chat" aria-label={t("chat.sidepanelAria")}>
      <ChatShell
        beforeComposer={
          skillRecording.session || skillRecording.analysis ? (
            <SkillRecordingPanel
              session={skillRecording.session}
              analysis={skillRecording.analysis}
              busy={skillRecording.busy}
              onPause={() => void skillRecording.pause()}
              onResume={() => void skillRecording.resume()}
              onFinish={(options) => void skillRecording.finish(options)}
              onCancel={() => void skillRecording.cancel()}
              onCancelAnalysis={() => void skillRecording.cancelAnalysis()}
              onUpdateGoal={(goal) => void skillRecording.updateGoal(goal)}
              onUpdateStep={(stepId, patch) => void skillRecording.updateStep(stepId, patch)}
              onDeleteStep={(stepId) => void skillRecording.deleteStep(stepId)}
            />
          ) : null
        }
        onStartTeaching={handleStartTeaching}
        teachingActive={Boolean(skillRecording.session || skillRecording.analysis)}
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
          <>
            <div className="wa-target-chips-row">
              {replyOriginPill ? (
                <button
                  type="button"
                  className="wa-target-reply-pill"
                  aria-label={replyOriginPill.tooltip}
                  data-tip={replyOriginPill.tooltip}
                  disabled={editorStatus.current.busy}
                  onClick={replyOriginPill.onOpen}
                >
                  <ArrowUpRight aria-hidden="true" size={11} strokeWidth={2.25} />
                  <span>{t("chat.replyTabBadge")}</span>
                </button>
              ) : null}
              <button
                type="button"
                className={`wa-target-chip${hasLockedTask ? " is-task-pill" : ""}${isTaskSpinning ? " is-running" : ""}${displayedPageIsPdf && !hasLockedTask ? " is-pdf" : ""}${displayedPageRestricted && !hasLockedTask ? " is-restricted" : ""}`}
                aria-label={t("chat.returnToPage")}
                aria-describedby={targetDescriptionId}
                title={targetChipTitle}
                disabled={!displayedPage || lockedUnboundTask || editorStatus.current.busy}
                onClick={() => focusPage(displayedPage)}
              >
                <span id={targetDescriptionId} className="wa-sr-only">
                  {pageLabelPrefix}：{displayedPageLabel}
                  {displayedPageRestricted ? `。${displayedPageUnavailable}` : ""}
                </span>
                {hasLockedTask ? (
                  <span
                    className={`wa-target-run-indicator${isTaskSpinning ? " is-spinning" : ""}`}
                    aria-hidden="true"
                  />
                ) : null}
                {displayedPage?.url && !lockedUnboundTask && attachCurrentPage ? (
                  displayedPageIsPdf ? (
                    <span className="wa-target-pdf-icon" aria-hidden="true">
                      <FileText size={12} strokeWidth={2.1} />
                    </span>
                  ) : (
                    <TargetFavicon
                      key={`${displayedPage.id}:${displayedPage.url}:${displayedPage.favIconUrl ?? ""}`}
                      tab={displayedPage}
                    />
                  )
                ) : null}
                <span className="wa-target-label">
                  {displayedPage?.url && !lockedUnboundTask && attachCurrentPage ? (
                    displayedPageIsPdf && !hasLockedTask ? (
                      <span className="wa-target-context is-pdf-badge">{pageLabelPrefix}</span>
                    ) : displayedPageRestricted && !hasLockedTask ? (
                      <span className="wa-target-context is-restricted-badge">
                        {pageLabelPrefix}
                      </span>
                    ) : (
                      <span className="wa-target-context">{pageLabelPrefix} · </span>
                    )
                  ) : null}
                  {displayedPageLabel}
                </span>
                {displayedPageRestricted ? (
                  <span className="wa-target-restricted-icon" aria-hidden="true">
                    <CircleAlert size={12} strokeWidth={2.1} />
                  </span>
                ) : null}
              </button>
            </div>
            {pageNotice ? (
              <InlineNotice notice={pageNotice} onDismiss={dismissPageNotice} role="alert" />
            ) : null}
          </>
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
              openedHistory.current = snapshot.conversation.id;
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
              openedHistory.current = undefined;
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
          session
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
        onModel={
          (
            session
              ? (activeSource ?? source)
              : attachCurrentPage && tabReadable
                ? source
                : (historySource ?? source)
          )
            ? async (command) => {
                const targetSource = sessionRef.current
                  ? (activeSource ?? source)
                  : attachCurrentPage && tabReadable
                    ? source
                    : (historySource ?? source);
                if (!targetSource) throw new Error(t("chat.error.cannotSetModel"));
                const target = permissionContext.current;
                const isCurrent = () =>
                  permissionContext.current.tabId === target.tabId &&
                  permissionContext.current.conversationId === target.conversationId;
                let current = sessionRef.current;
                if (!current) {
                  current = await createDraftSafely(targetSource, target.conversationId);
                  if (!isCurrent()) return true;
                  sessionRef.current = current;
                  setSession(current);
                }
                const runId = current.run.id;
                if (command.kind === "get") {
                  if (!targetSource.getConversationModel)
                    throw new Error(t("chat.error.modelUnavailable"));
                  const model = await targetSource.getConversationModel(runId);
                  if (sessionRef.current?.run.id !== runId) return true;
                  toastPush.current?.({
                    kind: "info",
                    persistent: true,
                    title: t("chat.toast.sessionModel", {
                      model: model.model,
                      source:
                        model.source === "default"
                          ? t("chat.toast.sessionModelDefault")
                          : t("chat.toast.sessionModelOverride"),
                    }),
                  });
                  return true;
                }
                if (!targetSource.setConversationModel)
                  throw new Error(t("chat.error.cannotSetModel"));
                const updated = await targetSource.setConversationModel(
                  runId,
                  command.kind === "clear" ? undefined : command.model,
                );
                if (sessionRef.current?.run.id !== runId) return true;
                applySessionReceipt(updated);
                toastPush.current?.({
                  kind: "success",
                  title:
                    command.kind === "clear"
                      ? t("chat.toast.modelRestored")
                      : t("chat.toast.modelSwitched", { model: command.model ?? "" }),
                });
                return true;
              }
            : undefined
        }
        modelControl={
          providerConfigured !== false &&
          (session
            ? (activeSource ?? source)
            : attachCurrentPage && tabReadable
              ? source
              : (historySource ?? source))
            ? {
                modelOverride: session?.conversation.modelOverride,
                defaultModel,
                availableModels,
                reasoningEffort: session?.conversation.reasoningEffort,
                disabled: changingTask || editorStatus.current.busy,
                ...((readinessSource ?? chromePanelReadiness).listModels
                  ? {
                      onLoadModels: (options?: { refresh?: boolean }) => {
                        const listModels = (readinessSource ?? chromePanelReadiness).listModels;
                        if (!listModels) {
                          return Promise.resolve({
                            models: availableModels ? [...availableModels] : [],
                            source: "configured" as const,
                          });
                        }
                        const effectiveSite =
                          session?.run.target?.url ??
                          (attachCurrentPage && tabReadable ? tab?.url : undefined);
                        return listModels({
                          ...(options?.refresh ? { refresh: true } : {}),
                          ...(effectiveSite ? { site: effectiveSite } : {}),
                        });
                      },
                    }
                  : {}),
                providerScopeKey:
                  session?.run.target?.url ??
                  (attachCurrentPage && tabReadable ? tab?.url : undefined) ??
                  defaultModel ??
                  "default",
                onChangeModel: async (nextModel) => {
                  const targetSource = sessionRef.current
                    ? (activeSource ?? source)
                    : attachCurrentPage && tabReadable
                      ? source
                      : (historySource ?? source);
                  if (!targetSource?.setConversationModel)
                    throw new Error(t("chat.error.cannotSetModel"));
                  const target = permissionContext.current;
                  const isCurrent = () =>
                    permissionContext.current.tabId === target.tabId &&
                    permissionContext.current.conversationId === target.conversationId;
                  let current = sessionRef.current;
                  if (!current) {
                    current = await createDraftSafely(targetSource, target.conversationId);
                    if (!isCurrent()) return;
                    sessionRef.current = current;
                    setSession(current);
                  }
                  const runId = current.run.id;
                  const updated = await targetSource.setConversationModel(runId, nextModel);
                  if (sessionRef.current?.run.id !== runId) return;
                  applySessionReceipt(updated);
                },
                onChangeReasoningEffort: async (nextEffort) => {
                  const targetSource = sessionRef.current
                    ? (activeSource ?? source)
                    : attachCurrentPage && tabReadable
                      ? source
                      : (historySource ?? source);
                  if (!targetSource?.setConversationReasoningEffort)
                    throw new Error(t("chat.error.cannotSetModel"));
                  const target = permissionContext.current;
                  const isCurrent = () =>
                    permissionContext.current.tabId === target.tabId &&
                    permissionContext.current.conversationId === target.conversationId;
                  let current = sessionRef.current;
                  if (!current) {
                    current = await createDraftSafely(targetSource, target.conversationId);
                    if (!isCurrent()) return;
                    sessionRef.current = current;
                    setSession(current);
                  }
                  const runId = current.run.id;
                  const updated = await targetSource.setConversationReasoningEffort(
                    runId,
                    nextEffort,
                  );
                  if (sessionRef.current?.run.id !== runId) return;
                  applySessionReceipt(updated);
                },
              }
            : undefined
        }
        onAutoSteerPrompt={
          (
            session
              ? (activeSource ?? source)
              : attachCurrentPage && tabReadable
                ? source
                : (historySource ?? source)
          )
            ? async (command) => {
                const targetSource = sessionRef.current
                  ? (activeSource ?? source)
                  : attachCurrentPage && tabReadable
                    ? source
                    : (historySource ?? source);
                if (!targetSource) return false;
                const target = permissionContext.current;
                const isCurrent = () =>
                  permissionContext.current.tabId === target.tabId &&
                  permissionContext.current.conversationId === target.conversationId;
                let current = sessionRef.current;
                if (!current) {
                  current = await createDraftSafely(targetSource, target.conversationId);
                  if (!isCurrent()) return true;
                  sessionRef.current = current;
                  setSession(current);
                }
                const runId = current.run.id;
                if (command.kind === "get") {
                  const promptState = await targetSource.getAutoSteeringPrompt(runId);
                  if (sessionRef.current?.run.id !== runId) return true;
                  toastPush.current?.({
                    kind: "info",
                    persistent: true,
                    title: t("chat.toast.autoSteerCurrent", {
                      source: promptState.source,
                      text: promptState.text || t("chat.toast.autoSteerUnset"),
                    }),
                  });
                  return true;
                }
                const updated = await targetSource.setAutoSteeringPrompt(
                  runId,
                  command.kind === "clear" ? undefined : command.prompt,
                );
                if (sessionRef.current?.run.id !== runId) return true;
                applySessionReceipt(updated);
                toastPush.current?.({
                  kind: "success",
                  title:
                    command.kind === "clear"
                      ? t("chat.toast.autoSteerCleared")
                      : t("chat.toast.autoSteerUpdated"),
                });
                return true;
              }
            : undefined
        }
        conversationId={conversationId}
        draftController={draftController}
        permission={permission}
        onSend={onSend}
        composerFocusRequest={composerFocusRequest}
        contextReferences={displayedContextReferences}
        onRemoveContextReference={(id) => {
          if (liveSelectionReference && id === liveSelectionReference.id && activeLiveSelection) {
            dismissedSelectionKeyRef.current = liveSelectionKey(activeLiveSelection);
            setLiveSelection(undefined);
            return;
          }
          setContextReferences((current) => current.filter((item) => item.id !== id));
        }}
        onQuoteReply={({ messageId, text }) => {
          const normalized = normalizeSelectionText(text);
          if (!normalized) return;
          const reference: ComposerContextReference = {
            id: `reply:${messageId}:${crypto.randomUUID()}`,
            kind: "reply",
            label: t("chat.ref.reply", { text: truncateLabel(normalized, 34) }),
            text: normalized,
            sourceMessageId: messageId,
          };
          setContextReferences((current) => {
            const withoutDup = current.filter(
              (item) =>
                !(
                  item.kind === "reply" &&
                  item.sourceMessageId === messageId &&
                  item.text !== undefined &&
                  normalizeSelectionText(item.text) === normalized
                ),
            );
            return [...withoutDup, reference].slice(-MAX_CONTEXT_REFERENCES);
          });
          setComposerFocusRequest((count) => count + 1);
        }}
        onLocateReference={(reference: AgentContextReference) => {
          const targetUrl = reference.sourceUrl || reference.url;
          if (!targetUrl || typeof chrome === "undefined") return;
          const normalizedTarget = (() => {
            try {
              const u = new URL(targetUrl);
              if (!["http:", "https:", "file:"].includes(u.protocol)) return undefined;
              u.hash = "";
              return u.href;
            } catch {
              return undefined;
            }
          })();
          if (!normalizedTarget) return;
          const revealText = reference.text?.trim();
          void (async () => {
            const openTabs = chrome.tabs?.query ? await chrome.tabs.query({}).catch(() => []) : [];
            const match =
              openTabs.find((item) => item.id !== undefined && item.url === targetUrl) ??
              openTabs.find((item) => {
                if (item.id === undefined || !item.url) return false;
                try {
                  const u = new URL(item.url);
                  u.hash = "";
                  return u.href === normalizedTarget;
                } catch {
                  return false;
                }
              });
            if (match?.id !== undefined && chrome.tabs?.update) {
              if (match.windowId !== undefined && chrome.windows?.update) {
                await chrome.windows
                  .update(match.windowId, { focused: true })
                  .catch(() => undefined);
              }
              await chrome.tabs.update(match.id, { active: true }).catch(() => undefined);
              if (
                revealText &&
                chrome.tabs?.sendMessage &&
                !isPdfViewerUrl(match.url ?? targetUrl)
              ) {
                const payload = {
                  type: "duoflow.shell.reveal-text",
                  text: revealText,
                  ...(reference.prefix ? { prefix: reference.prefix } : {}),
                  ...(reference.suffix ? { suffix: reference.suffix } : {}),
                };
                const readFound = (response: unknown): boolean =>
                  typeof response === "object" &&
                  response !== null &&
                  "found" in response &&
                  (response as { found?: unknown }).found === true;
                let found = readFound(
                  await chrome.tabs
                    .sendMessage(match.id, payload, { frameId: 0 })
                    .catch(() => undefined),
                );
                if (!found && chrome.webNavigation?.getAllFrames) {
                  const frames = await chrome.webNavigation
                    .getAllFrames({ tabId: match.id })
                    .catch(() => []);
                  for (const frame of frames ?? []) {
                    if (frame.frameId === 0) continue;
                    const frameResponse = await chrome.tabs
                      .sendMessage(match.id, payload, { frameId: frame.frameId })
                      .catch(() => undefined);
                    if (readFound(frameResponse)) {
                      found = true;
                      break;
                    }
                  }
                }
                if (!found) {
                  toastPush.current?.({
                    kind: "info",
                    title: t("chat.quoteTag.notFound"),
                  });
                }
              }
              return;
            }
            if (chrome.tabs?.create) {
              const openUrl = revealText ? buildTextFragmentUrl(targetUrl, revealText) : targetUrl;
              await chrome.tabs.create({ url: openUrl, active: true }).catch(() => undefined);
            }
          })();
        }}
        onListContextTabs={contextSource?.listContextTabs}
        onReadContextTab={contextSource?.readContextTab}
      />
      {closedTabRecovery ? (
        <div className="wa-sidepanel-load-error is-inline is-recovery" role="alert">
          <span>{t("chat.closedTabRecovery.prompt")}</span>
          <div className="wa-sidepanel-load-error-actions">
            {browsedTab?.url && !unavailablePageHint(browsedTab.url) ? (
              <button type="button" onClick={() => void handleClosedTabRecovery("current")}>
                {t("chat.closedTabRecovery.continueOnCurrent")}
              </button>
            ) : null}
            <button type="button" onClick={() => void handleClosedTabRecovery("unbound")}>
              {t("chat.closedTabRecovery.continueUnbound")}
            </button>
            <button
              type="button"
              className="wa-sidepanel-load-error-dismiss"
              aria-label={t("common.close")}
              onClick={() => setClosedTabRecovery(undefined)}
            >
              <X aria-hidden="true" size={14} />
            </button>
          </div>
        </div>
      ) : null}
      {loadError !== undefined && error === undefined ? (
        <div className="wa-sidepanel-load-error is-inline" role="alert">
          <span>{loadError}</span>
          <div className="wa-sidepanel-load-error-actions">
            <button type="button" onClick={retryLoad}>
              {t("common.retry")}
            </button>
            <button
              type="button"
              className="wa-sidepanel-load-error-dismiss"
              aria-label={t("common.close")}
              onClick={() => setLoadError(undefined)}
            >
              <X aria-hidden="true" size={14} />
            </button>
          </div>
        </div>
      ) : null}
      {previewArtifact ? (
        <ArtifactPreviewDialog
          artifact={previewArtifact}
          onClose={() => setPreviewArtifact(undefined)}
          onDownload={() => downloadArtifactFile(previewArtifact)}
        />
      ) : null}
    </section>
  );
}
