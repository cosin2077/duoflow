import {
  type AgentRun,
  type AgentSessionSnapshot,
  type ArtifactId,
  type ConversationDraft,
  type ConversationId,
  ConversationIdSchema,
  createId,
  DEFAULT_STARTER_TEMPLATES,
  type QueuedInstruction,
  type RunMode,
  type StarterTemplate,
  type ToolCall,
} from "@web-assist/contracts";
import { CircleAlert } from "lucide-react";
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
import { createPortal, flushSync } from "react-dom";
import { ExtensionViewContext } from "../../app/ExtensionShell";
import { setRpcTargetTab } from "../../platform/messaging/client";
import { getActiveRun, setActiveRun, subscribeActiveRun } from "../agent/active-run";
import { type AgentSource, createChromeAgentSource } from "../agent/source";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../artifacts/preview";
import type { ResolvedArtifact } from "../artifacts/service";
import { type ArtifactSource, chromeArtifactSource } from "../artifacts/source";
import { ChatShell, type ChatShellProps } from "../chat/ChatShell";
import { ConversationDraftController } from "../chat/draft-controller";
import { type ConversationDraftSource, chromeConversationDraftSource } from "../chat/draft-source";
import type { EditorClientCallbacks, EditorHandoffClient } from "../chat/editor-handoff-client";
import { PAGE_CONTEXT_ERROR } from "../chat/error-presentation";
import { PROVIDER_NOT_CONFIGURED_ERROR } from "../chat/provider-onboarding";
import { useConversationApprovalView } from "../chat/use-conversation-approval-view";
import { useEditorHandoff } from "../chat/use-editor-handoff";
import type { Toast } from "../notifications/page-toasts";
import { chromePublicSettingsSource } from "../settings/public";
import { chromeExtensionSource } from "../shell/source";
import type { ApprovalScope } from "../tools/approval-scope";
import { chromeTrajectorySource } from "../trajectory/source";
import { type ActiveTabSource, chromeActiveTabSource, type FollowedTab } from "./active-tab";
import { pageIdentity } from "./target-identity";

const RESUMABLE = new Set(["created", "completed", "failed", "aborted"]);

function isTargetLocked(snapshot: AgentSessionSnapshot | undefined): boolean {
  return (
    !!snapshot &&
    (!RESUMABLE.has(snapshot.run.status) ||
      ["steering", "compacting", "stopping"].includes(snapshot.run.activity?.phase ?? ""))
  );
}

function sameTab(a: FollowedTab | undefined, b: FollowedTab | undefined): boolean {
  return a?.id === b?.id && a?.url === b?.url;
}

/**
 * `chrome-extension://` pages have a 32-char hostname that is the extension ID — showing it as a
 * site name is noise. The PDF viewer is an extension page too, but it has its own, more useful
 * explanation, so it keeps the generic path.
 */
const PDF_VIEWER_EXTENSION_ID = "mhjfbmdgcfjbbpaeojofohoefgiehjai";

export function isExtensionPageUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    return url.protocol === "chrome-extension:" && url.hostname !== PDF_VIEWER_EXTENSION_ID;
  } catch {
    return false;
  }
}

/** Friendly label for a page the Agent cannot run on; `undefined` means a readable page. */
export function extensionPageLabel(
  rawUrl: string | undefined,
  ownExtensionId: string | undefined,
): string | undefined {
  if (!isExtensionPageUrl(rawUrl)) return undefined;
  try {
    const { hostname, pathname } = new URL(rawUrl ?? "");
    if (ownExtensionId !== undefined && hostname === ownExtensionId) {
      return pathname.endsWith("/options.html") ? "Web Assist 设置" : "Web Assist 扩展页面";
    }
  } catch {
    // Fall through to the generic label; an unparsable extension URL is still an extension page.
  }
  return "扩展页面";
}

function pageLabel(tab: FollowedTab | undefined): string {
  return tab?.title?.trim() || tab?.url || "未命名页面";
}

/** R11: favicon 缺失/加载失败时的域名首字母占位（纯 span 文本，样式用 tokens）。 */
function TargetFavicon({ tab }: { tab: FollowedTab }) {
  const [failed, setFailed] = useState(false);
  const host = (() => {
    try {
      return new URL(tab.url ?? "").hostname;
    } catch {
      return "";
    }
  })();
  const letter = (host.replace(/^www\./u, "")[0] ?? "?").toUpperCase();
  if (!tab.favIconUrl || failed)
    return (
      <span aria-hidden="true" className="wa-target-favicon is-fallback">
        {letter}
      </span>
    );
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

function isUnavailableError(message: string | undefined): boolean {
  return !!message && /^(Chrome PDF 阅读器|Chrome 扩展商店|浏览器内部页)/u.test(message);
}
const chromePanelReadiness = {
  async load() {
    const readiness = await chromeExtensionSource.readiness();
    return {
      status: { providerConfigured: readiness.providerConfigured },
      starterTemplates: readiness.starterTemplates,
      executionMode:
        readiness.defaultConversationExecutionMode &&
        readiness.defaultConversationExecutionMode !== "inherit"
          ? readiness.defaultConversationExecutionMode
          : readiness.executionMode,
      runningSendMode: readiness.runningSendMode,
    };
  },
};

function newConversationId(): ConversationId {
  return ConversationIdSchema.parse(createId("conversation"));
}

export type SidePanelChatRequest =
  | { kind: "new"; requestId: number }
  | { kind: "open"; requestId: number; run: AgentRun };

function unavailablePageHint(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  const next = "请打开普通网页后重试；如需处理此页内容，请复制文字，在普通网页的对话中粘贴。";
  if (/\.pdf$/i.test(url.pathname) || url.hostname === "mhjfbmdgcfjbbpaeojofohoefgiehjai")
    return `Chrome PDF 阅读器不支持页面读取与操作。${next}`;
  if (
    url.hostname === "chromewebstore.google.com" ||
    (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore"))
  )
    return `Chrome 扩展商店禁止扩展读取和操作页面。${next}`;
  if (!["http:", "https:", "file:"].includes(url.protocol))
    return `浏览器内部页不支持页面读取与操作。${next}`;
  return undefined;
}

class DraftFlushError extends Error {
  constructor(cause: unknown) {
    super("Conversation draft flush failed", { cause });
  }
}

class DraftTaskCreationError extends Error {
  constructor(cause: unknown) {
    super("Conversation task creation failed", { cause });
  }
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof DraftFlushError) return "草稿保存失败，已保留原目标和输入，请重试。";
  if (error instanceof DraftTaskCreationError)
    return "草稿已保存，但创建任务失败；原目标和草稿均已保留，请重试。";
  const message = error instanceof Error ? error.message : "";
  if (/sender document is not registered|STALE_TARGET/i.test(message))
    return `${PAGE_CONTEXT_ERROR.summary}。${PAGE_CONTEXT_ERROR.hint}输入已保留。`;
  if (/no active provider|配置.*模型/i.test(message)) return "尚未配置模型，请先在设置中填写 API。";
  return message || fallback;
}

export interface SidePanelChatProps {
  agentSource?: AgentSource | undefined;
  draftSource?: ConversationDraftSource | undefined;
  artifactSource?: ArtifactSource | undefined;
  tabSource?: ActiveTabSource | undefined;
  onOpenSettings?: (() => void) | undefined;
  onOpenTasks?: (() => void) | undefined;
  onOpenPageSource?: (() => void) | undefined;
  onPinToTab?: (() => void | Promise<void>) | undefined;
  extensionPaused?: boolean;
  onResumeExtension?: (() => void) | undefined;
  request?: SidePanelChatRequest;
  readinessSource?: {
    load(): Promise<{
      status: { providerConfigured: boolean };
      starterTemplates?: readonly StarterTemplate[] | undefined;
      executionMode?: RunMode | undefined;
      runningSendMode?: "queue" | "steer";
    }>;
  };
  readinessRevision?: number;
  onActivateChat?: () => void;
  connectHandoff?: ((callbacks: EditorClientCallbacks) => EditorHandoffClient) | undefined;
  handoffEnabled?: boolean | undefined;
  onToastReady?: ChatShellProps["onToastReady"];
}

/**
 * Follow the active browser tab while idle; keep selected work and bind Agent
 * requests to its target while the user browses elsewhere.
 */
export function SidePanelChat({
  agentSource,
  draftSource,
  artifactSource,
  tabSource,
  onOpenSettings,
  onOpenTasks,
  onOpenPageSource,
  onPinToTab,
  extensionPaused,
  onResumeExtension,
  request,
  readinessSource,
  readinessRevision,
  onActivateChat,
  connectHandoff,
  handoffEnabled,
  onToastReady,
}: SidePanelChatProps) {
  const [tab, setTab] = useState<FollowedTab>();
  const [browsedTab, setBrowsedTab] = useState<FollowedTab>();
  const browsedTabRef = useRef<FollowedTab | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const switchingRef = useRef(false);
  const failedFollow = useRef<string | undefined>(undefined);
  const panelRef = useRef<HTMLElement>(null);
  const targetDescriptionId = useId();
  const [contextHost, setContextHost] = useState<HTMLElement>();
  const toastPush = useRef<((toast: Omit<Toast, "id">) => void) | undefined>(undefined);
  const captureToastPush = useCallback(
    (push: (toast: Omit<Toast, "id">) => void) => {
      toastPush.current = push;
      onToastReady?.(push);
    },
    [onToastReady],
  );
  const [confirmation, setConfirmation] = useState<{
    target: FollowedTab;
    browsed: FollowedTab;
    conversationId: ConversationId;
    runId: AgentRun["id"] | undefined;
    runStatus: AgentRun["status"] | undefined;
    expected: Pick<ConversationDraft, "text" | "artifactIds">;
    perform: (draft: ConversationDraft) => void;
  }>();
  const confirmationRef = useRef<typeof confirmation>(undefined);
  const [retarget, setRetarget] = useState<{
    previous: FollowedTab;
    next: FollowedTab;
    pending: {
      conversationId: ConversationId;
      runId: AgentRun["id"] | undefined;
      runStatus: AgentRun["status"] | undefined;
      expected: Pick<ConversationDraft, "text" | "artifactIds">;
      perform: (draft: ConversationDraft) => void;
    };
  }>();
  const retargetRef = useRef<typeof retarget>(undefined);
  const updateRetarget = useCallback((next: typeof retarget) => {
    retargetRef.current = next;
    setRetarget(next);
  }, []);
  const [retargetNotice, setRetargetNotice] = useState<string>();
  const [loadRequest, setLoadRequest] = useState<{
    tabId: number;
    runId?: AgentRun["id"];
    empty?: true;
  }>();
  const hasChrome = typeof chrome !== "undefined";
  const ownExtensionId = hasChrome ? chrome.runtime?.id : undefined;
  /** Set when the followed tab is an extension page; the Agent cannot run there. */
  const extensionPage = extensionPageLabel(tab?.url, ownExtensionId);
  const source = useMemo(
    () => agentSource ?? (hasChrome ? createChromeAgentSource(tab?.id) : undefined),
    [agentSource, hasChrome, tab?.id],
  );
  const tabs = tabSource ?? (hasChrome ? chromeActiveTabSource : undefined);
  const configuration = readinessSource ?? (hasChrome ? chromePanelReadiness : undefined);
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [runningSendMode, setRunningSendMode] = useState<"queue" | "steer">("queue");
  const [starterTemplates, setStarterTemplates] =
    useState<readonly StarterTemplate[]>(DEFAULT_STARTER_TEMPLATES);
  const [settingsRevision, setSettingsRevision] = useState(0);
  useEffect(() => {
    if (!hasChrome || !chrome.storage?.onChanged) return;
    const listener = (_changes: unknown, area: string) => {
      if (area === "local") setSettingsRevision((value) => value + 1);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [hasChrome]);
  useEffect(() => {
    // Returning from setup, storage changes, or changing browser context refreshes readiness.
    void browsedTab?.id;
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
          setInheritedExecutionMode(settings.executionMode);
          setRunningSendMode(settings.runningSendMode ?? "queue");
          if (settings.starterTemplates) setStarterTemplates(settings.starterTemplates);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [browsedTab?.id, configuration, readinessRevision, request, settingsRevision]);
  const drafts = draftSource ?? chromeConversationDraftSource;
  const artifacts = artifactSource ?? chromeArtifactSource;
  const loadArtifact = useCallback((id: string) => artifacts.get(id), [artifacts]);
  const [previewArtifact, setPreviewArtifact] = useState<ResolvedArtifact>();
  const draftController = useMemo(
    () => new ConversationDraftController(drafts, artifacts),
    [drafts, artifacts],
  );
  const [session, setSession] = useState<AgentSessionSnapshot>();
  const [history, setHistory] = useState<AgentSessionSnapshot[]>([]);
  // A fresh array here re-ran the menu's whole-library search scan on every parent render; the
  // streaming path used to hand it a new identity four times per second.
  const conversationItems = useMemo(
    () =>
      history.map(({ run: r, conversation, messages }) => ({
        runId: r.id,
        conversationId: conversation.id,
        title: conversation.title,
        status: r.status,
        updatedAt: conversation.updatedAt,
        messages,
      })),
    [history],
  );
  const [draftConversationId, setDraftConversationId] = useState(newConversationId);
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [loadRetry, setLoadRetry] = useState(0);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [approvalError, setApprovalError] = useState<string>();
  const [stopping, setStopping] = useState(false);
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
  // The page the user last accepted as the task target. Same-tab navigation keeps the old entry,
  // so the next send can ask again instead of silently running on the new page.
  const confirmedTarget = useRef<
    { tabId: number; identity: string | undefined; tab: FollowedTab } | undefined
  >(undefined);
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

  const acceptTarget = useCallback((next: FollowedTab | undefined) => {
    confirmedTarget.current = next
      ? { tabId: next.id, identity: pageIdentity(next.url), tab: next }
      : undefined;
    retargetRef.current = undefined;
    setRetarget(undefined);
    setRetargetNotice(undefined);
  }, []);

  /** The bound tab now shows a different page than the one the user accepted as the target. */
  const targetNeedsConfirmation = useCallback((live: FollowedTab | undefined): boolean => {
    const confirmed = confirmedTarget.current;
    const identity = pageIdentity(live?.url);
    return (
      !!confirmed &&
      confirmed.tabId === live?.id &&
      confirmed.identity !== undefined &&
      identity !== undefined &&
      confirmed.identity !== identity
    );
  }, []);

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
      // Choosing a target (a tab switch, an opened task) is the user's confirmation of that page.
      acceptTarget(next);
      sessionRef.current = saved?.session;
      setSession(saved?.session);
      setDraftConversationId(saved?.draftId ?? newConversationId());
      setPendingApproval(undefined);
      setError(undefined);
      setLoadRequest(undefined);
      setTab(next);
    },
    [acceptTarget],
  );

  useLayoutEffect(() => {
    setRpcTargetTab(tab?.id);
    return () => setRpcTargetTab(undefined);
  }, [tab?.id]);

  useEffect(() => {
    if (!tabs) return;
    return tabs.follow((next) => {
      const previousBrowse = browsedTabRef.current;
      browsedTabRef.current = next;
      setBrowsedTab(next);
      if (!sameTab(previousBrowse, next)) {
        failedFollow.current = undefined;
        confirmationRef.current = undefined;
        setConfirmation(undefined);
        if (retargetRef.current) updateRetarget(undefined);
        setError((current) => (isUnavailableError(current) ? undefined : current));
      }
      if (typeof targetRef.current?.id !== "number" || targetRef.current.id !== next?.id) return;
      // A bound tab that navigated elsewhere stays a candidate: keep the accepted page as the
      // target (and its label) until the user answers the confirmation.
      if (targetNeedsConfirmation(next)) {
        if (retargetRef.current) updateRetarget(undefined);
        return;
      }
      targetRef.current = next;
      setTab(next);
      if (confirmedTarget.current?.tabId === next?.id)
        confirmedTarget.current = { ...confirmedTarget.current, tab: next };
      setRetargetNotice(undefined);
    });
  }, [tabs, targetNeedsConfirmation, updateRetarget]);

  useLayoutEffect(() => {
    const slot = panelRef.current?.querySelector(".wa-chat-composer-slot");
    if (!slot) return;
    const host = document.createElement("div");
    slot.before(host);
    setContextHost(host);
    return () => host.remove();
  }, []);

  const refreshHistory = useCallback(
    async (tabId: number) => {
      if (!source) return;
      const listed = await source.list().catch(() => []);
      if (tabRef.current?.id !== tabId) return;
      setHistory(
        listed
          .filter((snapshot) => snapshot.run.target?.tabId === tabId)
          .sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt),
      );
    },
    [source],
  );
  /**
   * Streaming coalesces at 120ms; `source.list()` returns every snapshot with every message, so a
   * full refresh per delta is the expensive part of the loop, not the render. Replace only the
   * entry the flush already holds a fresh snapshot for.
   */
  const replaceHistoryEntry = useCallback((snapshot: AgentSessionSnapshot) => {
    setHistory((current) => {
      const index = current.findIndex((entry) => entry.run.id === snapshot.run.id);
      const next = index < 0 ? [...current, snapshot] : current.with(index, snapshot);
      return next.sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt);
    });
  }, []);

  // Keep selected tasks while browsing; explicit target changes restore cached drafts.
  useEffect(() => {
    // An explicit retry must reload even if the selected task has not changed.
    void loadRetry;
    const version = ++currentReadVersion.current;
    const readVersion = ++snapshotReadVersion.current;
    setError(undefined);
    setPendingApproval(undefined);
    setLoadError(undefined);
    if (!source || tab?.id === undefined) {
      return;
    }
    const tabId = tab.id;
    if (loadRequest?.tabId === tabId && loadRequest.empty) {
      return;
    }
    // Extension pages and unsupported pages never register a content executor, so every read here would reject and
    // paint a red "读不到这个标签页的会话" banner for a page the Agent was never able to use.
    if (extensionPage !== undefined || unavailablePageHint(tab.url) !== undefined) {
      sessionRef.current = undefined;
      setSession(undefined);
      setLoadError(undefined);
      return;
    }
    let active = true;
    const requestedRunId = loadRequest?.tabId === tabId ? loadRequest.runId : undefined;
    const saved = requestedRunId ? undefined : visitedTabs.current.get(tabId)?.session;
    void (async () => {
      const activeRunId =
        typeof chrome !== "undefined" && chrome.storage?.session
          ? await getActiveRun(tabId)
          : undefined;
      const runId = requestedRunId ?? activeRunId ?? saved?.run.id;
      return runId ? source.get(runId as AgentSessionSnapshot["run"]["id"]) : source.current();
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
        }
      })
      .catch(() => {
        // 读取失败保留存储的活动任务，只提示可重试，不当作空会话。
        if (
          active &&
          tabRef.current?.id === tabId &&
          currentReadVersion.current === version &&
          snapshotReadVersion.current === readVersion
        )
          setLoadError("读不到这个标签页的会话");
      });
    void refreshHistory(tabId);
    return () => {
      active = false;
    };
  }, [extensionPage, loadRequest, loadRetry, refreshHistory, source, tab?.id, tab?.url]);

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
  const rememberRun = useCallback((runId: string | undefined, tabId = tabRef.current?.id) => {
    if (typeof chrome !== "undefined" && chrome.storage?.session && tabId !== undefined)
      void setActiveRun(tabId, runId).catch(() => setError("无法同步当前会话"));
  }, []);

  // Stream run updates for the followed tab; coalesce snapshot reloads.
  useEffect(() => {
    if (!source) return;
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
      void source
        .get(run.id)
        .then((snapshot) => {
          if (!snapshot || snapshot.run.target?.tabId !== tabRef.current?.id) return;
          if (
            version !== currentReadVersion.current ||
            readVersion !== snapshotReadVersion.current ||
            snapshot.conversation.id !== conversation
          )
            return;
          const current = sessionRef.current;
          if (
            !current ||
            current.run.id === snapshot.run.id ||
            current.conversation.id === snapshot.conversation.id
          ) {
            sessionRef.current = snapshot;
            setSession(snapshot);
          }
          // The flush already holds an authoritative snapshot for this run: patching that one
          // entry keeps the menu current without re-reading and re-sorting the whole library.
          replaceHistoryEntry(snapshot);
        })
        .catch(() => undefined);
    };
    const unsubscribe = source.subscribe((run) => {
      if (run.target?.tabId === undefined || run.target.tabId !== tabRef.current?.id) return;
      if (run.conversationId !== (sessionRef.current?.conversation.id ?? draftIdRef.current))
        return;
      pendingRun = run;
      timer ??= setTimeout(flush, 120);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [replaceHistoryEntry, source]);

  useEffect(() => {
    if (!session || !source?.getPendingApproval) {
      setPendingApproval(undefined);
      return;
    }
    let active = true;
    void source
      .getPendingApproval(session.run.id)
      .then((call) => {
        if (active) setPendingApproval(call);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [session, source]);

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
   * the tab has since navigated to. What no longer gates a tab switch is the history
   * refresh at the end, which is a menu cache and a full snapshot fan-out.
   */
  const preserveCurrentDraft = useCallback(async () => {
    const id = conversationRef.current;
    const target = tabRef.current;
    const targetId = target?.id;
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
    }
    // The history list belongs to the tab we are leaving and is only a menu cache;
    // waiting for it here delayed every tab switch behind a full snapshot fan-out.
    // `refreshHistory` swallows its own errors and the load effect refreshes the new tab.
    if (targetId !== undefined) void refreshHistory(targetId);
    return view;
  }, [draftController, refreshHistory, source]);
  const selectBrowsedTab = useCallback(
    (copyDraft = false, automatic = false) => {
      const next = browsedTabRef.current;
      if (editorStatus.current.busy || switchingRef.current || !next) return;
      const previous = targetRef.current;
      if (previous?.id === next.id) return;
      if (automatic && (startingRef.current || isTargetLocked(sessionRef.current))) return;
      if (!previous) {
        switchTarget(next);
        return;
      }
      const version = ++currentReadVersion.current;
      switchingRef.current = true;
      setChangingTask(true);
      void (async () => {
        const view = await preserveCurrentDraft();
        let copiedId: ConversationId | undefined;
        if (copyDraft && (view.draft.text || view.draft.artifactIds.length)) {
          copiedId = newConversationId();
          const empty = await drafts.get(copiedId);
          await drafts.update(copiedId, empty.revision, {
            text: view.draft.text,
            artifactIds: view.draft.artifactIds,
          });
          await draftController.load(copiedId);
        }
        if (
          version !== currentReadVersion.current ||
          !sameTab(next, browsedTabRef.current) ||
          targetRef.current?.id !== previous.id ||
          (automatic && (startingRef.current || isTargetLocked(sessionRef.current)))
        )
          return;
        setLoadError(undefined);
        switchTarget(next);
        if (copiedId) {
          sessionRef.current = undefined;
          setSession(undefined);
          setDraftConversationId(copiedId);
          setLoadRequest({ tabId: next.id, empty: true });
        }
        confirmationRef.current = undefined;
        setConfirmation(undefined);
      })()
        .catch((cause: unknown) => {
          if (automatic) failedFollow.current = `${previous.id}:${next.id}`;
          setError(errorText(cause, "无法切换网页"));
        })
        .finally(() => {
          switchingRef.current = false;
          setChangingTask(false);
        });
    },
    [draftController, drafts, preserveCurrentDraft, switchTarget],
  );
  const handledRequest = useRef<SidePanelChatRequest | undefined>(undefined);
  useEffect(() => {
    if (!request || handledRequest.current === request) return;
    handledRequest.current = request;
    if (editorStatus.current.busy) {
      setError("正在交接草稿，请稍后再切换任务");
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
    if (!nextTab) {
      setError("请先选择一个可用的网页");
      return;
    }
    const version = ++currentReadVersion.current;
    setChangingTask(true);
    void (async () => {
      await preserveCurrentDraft();
      const scoped = agentSource ?? (hasChrome ? createChromeAgentSource(nextTab.id) : undefined);
      let snapshot: AgentSessionSnapshot | undefined;
      if (request.kind === "open") snapshot = await scoped?.get(request.run.id);
      else if (!unavailablePageHint(nextTab.url)) {
        try {
          snapshot = await scoped?.create();
        } catch (cause) {
          throw new DraftTaskCreationError(cause);
        }
      }
      if (request.kind === "open" && !snapshot) throw new Error("找不到这个会话");
      let resolvedTab: FollowedTab = nextTab;
      if (request.kind === "open") {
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
      switchTarget(resolvedTab);
      rememberRun(snapshot?.run.id, nextTab.id);
      setLoadRequest({ tabId: nextTab.id, empty: true });
      sessionRef.current = snapshot;
      setSession(snapshot);
      setDraftConversationId(snapshot?.conversation.id ?? newConversationId());
    })()
      .catch((cause: unknown) => setError(errorText(cause, "无法切换会话，原草稿仍保留")))
      .finally(() => setChangingTask(false));
  }, [
    agentSource,
    browsedTab,
    hasChrome,
    preserveCurrentDraft,
    request,
    switchTarget,
    rememberRun,
  ]);
  const permissionContext = useRef({ tabId: tab?.id, conversationId });
  permissionContext.current = { tabId: tab?.id, conversationId };
  // The side panel has no page document, so the background always rejects a
  // per-conversation approval view from it; don't ask (it only logged errors).
  const approvalView = useConversationApprovalView(undefined, session?.conversation.id);

  const permission = source?.setConversationPermission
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
          if (!source?.setConversationPermission) return;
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
            current = await source.create(target.conversationId);
            if (!isCurrent()) throw new Error("当前标签页或会话已切换，请重新选择权限");
            publish(current);
          }
          try {
            publish(await source.setConversationPermission(current.run.id, mode));
            if (isCurrent()) setDefaultConversationMode(mode);
          } catch (cause) {
            toastPush.current?.({ kind: "error", title: "会话权限保存失败，请重试" });
            const committed = await source.get(current.run.id).catch(() => undefined);
            if (committed) publish(committed);
            throw cause;
          }
        },
      }
    : undefined;

  const checkSendTarget = useCallback(
    (
      perform: (draft: ConversationDraft) => void,
      expected: Pick<ConversationDraft, "text" | "artifactIds">,
    ): boolean => {
      const target = targetRef.current;
      const browsed = browsedTabRef.current;
      const unavailable = unavailablePageHint(browsed?.url);
      if (unavailable) {
        confirmationRef.current = undefined;
        setConfirmation(undefined);
        updateRetarget(undefined);
        setError(unavailable);
        return false;
      }
      if (!target || !browsed) {
        setError("请先选择一个可用的网页");
        return false;
      }
      const confirmed = confirmedTarget.current;
      if (target.id === browsed.id && confirmed && targetNeedsConfirmation(browsed)) {
        // Same tab, new page: keep the accepted target and ask before running there.
        confirmationRef.current = undefined;
        setConfirmation(undefined);
        setRetargetNotice(undefined);
        updateRetarget({
          previous: confirmed.tab,
          next: browsed,
          pending: {
            conversationId: conversationRef.current,
            runId: sessionRef.current?.run.id,
            runStatus: sessionRef.current?.run.status,
            expected,
            perform,
          },
        });
        return false;
      }
      if (target.id !== browsed.id) {
        const pending = {
          target,
          browsed,
          conversationId: conversationRef.current,
          runId: sessionRef.current?.run.id,
          runStatus: sessionRef.current?.run.status,
          expected,
          perform,
        };
        // Only one pending question at a time.
        updateRetarget(undefined);
        confirmationRef.current = pending;
        setConfirmation(pending);
        return false;
      }
      return true;
    },
    [targetNeedsConfirmation, updateRetarget],
  );

  const confirmRetarget = (accept: boolean) => {
    const pending = retargetRef.current;
    if (!pending) return;
    updateRetarget(undefined);
    if (!accept) {
      // Keep the accepted target; the next send asks again while the tab stays on the new page.
      setRetargetNotice(
        `已保持原目标「${pageLabel(pending.previous)}」。如需在新页面执行，请再次发送并确认。`,
      );
      return;
    }
    setRetargetNotice(undefined);
    void (async () => {
      const { draft } = await draftController.flush(pending.pending.conversationId);
      if (
        retargetRef.current !== undefined ||
        confirmationRef.current !== undefined ||
        !sameTab(pending.next, browsedTabRef.current) ||
        targetRef.current?.id !== pending.next.id ||
        pending.pending.conversationId !== conversationRef.current ||
        pending.pending.runId !== sessionRef.current?.run.id ||
        pending.pending.runStatus !== sessionRef.current?.run.status
      ) {
        setError("任务目标或当前网页已变化，请重新发送");
        return;
      }
      if (
        draft.text !== pending.pending.expected.text ||
        draft.artifactIds.length !== pending.pending.expected.artifactIds.length ||
        draft.artifactIds.some((id, index) => id !== pending.pending.expected.artifactIds[index])
      ) {
        setError("草稿已更改，请重新发送");
        return;
      }
      targetRef.current = pending.next;
      acceptTarget(pending.next);
      setTab(pending.next);
      pending.pending.perform(draft);
    })().catch(() => setError("草稿尚未保存，请重试"));
  };

  const confirmSendTarget = () => {
    const pending = confirmationRef.current;
    confirmationRef.current = undefined;
    setConfirmation(undefined);
    if (!pending) return;
    void (async () => {
      const { draft } = await draftController.flush(pending.conversationId);
      if (
        confirmationRef.current !== undefined ||
        !sameTab(pending.target, targetRef.current) ||
        !sameTab(pending.browsed, browsedTabRef.current) ||
        pending.conversationId !== conversationRef.current ||
        pending.runId !== sessionRef.current?.run.id ||
        pending.runStatus !== sessionRef.current?.run.status
      ) {
        setError("任务目标或当前网页已变化，请重新发送");
        return;
      }
      const unavailable = unavailablePageHint(browsedTabRef.current?.url);
      if (unavailable) {
        setError(unavailable);
        return;
      }
      if (
        draft.text !== pending.expected.text ||
        draft.artifactIds.length !== pending.expected.artifactIds.length ||
        draft.artifactIds.some((id, index) => id !== pending.expected.artifactIds[index])
      ) {
        setError("草稿已更改，请重新发送");
        return;
      }
      pending.perform(draft);
    })().catch(() => setError("草稿尚未保存，请重试"));
  };

  const startDraft = useCallback(
    async (
      draft: ConversationDraft,
      relatedPages?: Array<{ title: string; url: string; text: string }>,
    ): Promise<boolean> => {
      if (
        !source ||
        editorStatus.current.busy ||
        editorStatus.current.readOnly ||
        startingRef.current
      )
        return false;
      if (draft.conversationId !== conversationRef.current) {
        setError("任务状态已变化，请重新发送");
        return false;
      }
      currentReadVersion.current += 1;
      setError(undefined);
      const targetId = targetRef.current?.id;
      startingRef.current = true;
      setStarting(true);
      try {
        const current = sessionRef.current;
        const started = await source.start(
          draft.text,
          current && RESUMABLE.has(current.run.status) ? current.run.id : undefined,
          draft.artifactIds,
          relatedPages?.length ? { relatedPages } : undefined,
          draft.conversationId,
        );
        rememberRun(started.run.id, targetId);
        if (tabRef.current?.id === targetId && conversationRef.current === draft.conversationId) {
          sessionRef.current = started;
          setSession(started);
        } else if (targetId !== undefined) {
          const previous = visitedTabs.current.get(targetId);
          if (previous) visitedTabs.current.set(targetId, { ...previous, session: started });
        }
        await draftController
          .consume(draft.conversationId, draft.revision, {
            text: draft.text,
            artifactIds: draft.artifactIds,
          })
          .catch(() => draftController.load(draft.conversationId).catch(() => undefined));
        return true;
      } catch (cause) {
        if (tabRef.current?.id === targetId && conversationRef.current === draft.conversationId)
          setError(errorText(cause, "无法启动 Agent"));
        return false;
      } finally {
        startingRef.current = false;
        setStarting(false);
      }
    },
    [draftController, source, rememberRun],
  );

  const onSend = useCallback(
    async (
      draft: ConversationDraft,
      relatedPages?: Array<{ title: string; url: string; text: string }>,
    ): Promise<boolean> => {
      if (!source || editorStatus.current.busy || editorStatus.current.readOnly) return false;
      const unavailable = unavailablePageHint(browsedTabRef.current?.url);
      if (unavailable) {
        setError(unavailable);
        return false;
      }
      if (providerConfigured === false) {
        setError(PROVIDER_NOT_CONFIGURED_ERROR);
        return false;
      }
      if (!checkSendTarget((confirmed) => void startDraft(confirmed, relatedPages), draft))
        return false;
      return startDraft(draft, relatedPages);
    },
    [checkSendTarget, providerConfigured, source, startDraft],
  );

  const [queued, setQueued] = useState<QueuedInstruction[]>([]);
  const queueRunId = session?.run.id;
  const queueVersion = session?.run.updatedAt;
  const reloadQueue = useCallback(() => {
    if (!queueRunId || !source) {
      setQueued([]);
      return;
    }
    void Promise.resolve()
      .then(() => source.listQueue(queueRunId))
      .then((items) => setQueued(Array.isArray(items) ? items : []))
      .catch(() => undefined);
  }, [queueRunId, source]);
  useEffect(() => {
    void queueVersion;
    reloadQueue();
  }, [reloadQueue, queueVersion]);
  const sendRunInstruction = async (
    message: string,
    kind: "queue" | "steer",
    artifactIds: readonly string[] = [],
  ) => {
    if (!session || !source || editorStatus.current.busy || editorStatus.current.readOnly)
      return false;
    const runId = session.run.id;
    const draftId = conversationRef.current;
    const execute = async () => {
      if (sessionRef.current?.run.id !== runId || conversationRef.current !== draftId) {
        throw new Error("任务状态已变化，请重新发送");
      }
      if (kind === "queue") {
        await source.enqueue(runId, message, undefined, artifactIds as ArtifactId[]);
        reloadQueue();
      } else {
        const accepted = await source.steer(runId, message, artifactIds as ArtifactId[]);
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
          if (accepted && kind === "steer")
            toastPush.current?.({
              kind: "success",
              title: "已插话，下一步生效",
            });
          return accepted;
        })
        .catch((cause: unknown) => {
          const messageText = errorText(cause, "无法发送补充指令");
          toastPush.current?.({ kind: "error", title: messageText });
          return false;
        });
    if (
      !checkSendTarget(
        () => {
          void report(execute()).then(async (accepted) => {
            if (accepted) await draftController.clearCommand(draftId, message);
          });
        },
        { text: message, artifactIds: [] },
      )
    )
      return false;
    return report(execute());
  };

  const queueAction = (action: (runId: AgentSessionSnapshot["run"]["id"]) => Promise<unknown>) =>
    session && source
      ? run(async () => {
          await action(session.run.id);
          reloadQueue();
        }, "无法更新待运行队列")
      : undefined;

  const resolveApproval = (decision: "approve" | "reject", scope?: ApprovalScope) => {
    if (!session || !source?.resolveApproval) return;
    const callId = pendingApproval?.id;
    setApprovalError(undefined);
    void source
      .resolveApproval(
        session.run.id,
        decision,
        pendingApproval
          ? {
              callId: pendingApproval.id,
              ...(scope === "conversation" && approvalView !== undefined
                ? { conversationViewId: approvalView }
                : {}),
            }
          : undefined,
      )
      .then(() => setPendingApproval((current) => (current?.id === callId ? undefined : current)))
      .catch((cause: unknown) => setApprovalError(errorText(cause, "无法处理此操作")));
  };

  const run = (action: () => Promise<unknown>, fallback: string) => {
    setError(undefined);
    void action().catch((cause: unknown) => setError(errorText(cause, fallback)));
  };

  const conversationTitle = session?.conversation.title;
  // R11: 无会话（或仍是占位标题）时头部显示「新对话」；目标网页 title 已由目标 chip 承载。
  const title = conversationTitle && conversationTitle !== "新对话" ? conversationTitle : "新对话";
  const activeView = useContext(ExtensionViewContext);
  const [startingHandoff, setStartingHandoff] = useState(false);
  const handoff = useEditorHandoff({
    surface: "sidepanel",
    run: session?.run,
    editing: activeView === "chat",
    // Custom AgentSources opt in via a separate bridge instead of publishing
    // their private/local run IDs into Chrome's conversation broker.
    enabled: handoffEnabled ?? agentSource === undefined,
    ...(connectHandoff ? { connect: connectHandoff } : {}),
    drafts: draftController,
    onError: setError,
    transferredAway() {},
    onReleased() {
      // R7/P3: the page released the editor, so this surface types again without a handoff.
      setStartingHandoff(false);
    },
    async prepareIncoming(conversation, revision, signal) {
      const previousTab = targetRef.current;
      let previousSession = sessionRef.current;
      const previousDraft = draftIdRef.current;
      const oldConversation = previousSession?.conversation.id ?? previousDraft;
      const oldDraft =
        oldConversation === conversation.conversationId &&
        previousSession &&
        !draftController.hasPendingChanges(oldConversation)
          ? undefined
          : await draftController.flush(oldConversation);
      signal.throwIfAborted();
      if (
        !previousSession &&
        oldDraft &&
        (oldDraft.draft.text || oldDraft.draft.artifactIds.length) &&
        source
      )
        previousSession = await source.create(oldConversation);
      signal.throwIfAborted();
      const incoming = await createChromeAgentSource(conversation.tabId).get(conversation.runId);
      if (!incoming || incoming.conversation.id !== conversation.conversationId)
        throw new Error("找不到要继续的会话");
      const view = await draftController.load(conversation.conversationId);
      if (view.draft.revision < revision) throw new Error("草稿尚未保存完成");
      signal.throwIfAborted();
      const nextTab = {
        id: conversation.tabId,
        windowId: conversation.windowId,
        url: incoming.run.target?.url,
        title: browsedTab?.id === conversation.tabId ? browsedTab.title : incoming.run.target?.url,
      };
      flushSync(() => {
        sessionRef.current = previousSession;
        switchTarget(nextTab);
        setLoadRequest({ tabId: conversation.tabId, empty: true });
        sessionRef.current = incoming;
        setSession(incoming);
        setDraftConversationId(conversation.conversationId);
        onActivateChat?.();
      });
      return {
        revision: view.draft.revision,
        restore() {
          if (sessionRef.current?.conversation.id !== conversation.conversationId) return;
          flushSync(() => {
            switchTarget(previousTab);
            sessionRef.current = previousSession;
            setSession(previousSession);
            setDraftConversationId(previousDraft);
            if (previousTab) setLoadRequest({ tabId: previousTab.id, empty: true });
          });
        },
      };
    },
  });
  editorStatus.current = {
    busy: handoff.busy || startingHandoff || changingTask,
    readOnly: handoff.readOnly,
  };
  // Follow the browsed tab only while the panel has nothing of its own to show. Once a
  // conversation is open, browsing is not an instruction to replace it: the side panel is
  // the surface that keeps working across tabs, and silently swapping its content is what
  // used to need a pile of locks (running, pinned, failed) to stay predictable. Switching
  // to another page's conversation stays available as an explicit action on the chip.
  //
  // `handoff.readOnly` is deliberately not a lock here: it says the page owns typing, which
  // is a statement about the input, not about which page the panel follows. Following is
  // already limited to a blank draft, and a draft the page owns is not blank for us.
  useEffect(() => {
    if (
      !browsedTab ||
      browsedTab.id === tab?.id ||
      session !== undefined ||
      changingTask ||
      starting ||
      handoff.busy ||
      startingHandoff ||
      failedFollow.current === `${tab?.id}:${browsedTab.id}`
    )
      return;
    selectBrowsedTab(false, true);
  }, [
    browsedTab,
    tab?.id,
    session,
    changingTask,
    starting,
    handoff.busy,
    startingHandoff,
    selectBrowsedTab,
  ]);

  // R7/P3: the follow card names the surface the user is looking at; the header action only
  // exists on the owner and names where typing moves next. They must never share one label —
  // a follower's only exit is the card.
  const continueLabel = "在侧栏输入";
  const transferLabel = "在页面输入";
  const continueElsewhere = () => {
    if (!source || editorStatus.current.busy || unavailablePageHint(targetRef.current?.url)) return;
    setStartingHandoff(true);
    setError(undefined);
    if (handoff.connectionLost || !handoff.connected) {
      handoff.reconnect();
    }
    void (async () => {
      const current = sessionRef.current ?? (await source.create(conversationRef.current));
      sessionRef.current = current;
      setSession(current);
      // Read-only means the page owns typing, so "(在侧栏输入)" takes it back here; otherwise the
      // side panel owns it and the action moves typing to the page.
      const owner = await handoff.transfer(current.run.id, handoff.readOnly ? "sidepanel" : "page");
      if (owner.surface === "page") {
        try {
          await chrome.windows.update(owner.windowId, { focused: true });
          await chrome.tabs.update(owner.tabId, { active: true });
        } catch {
          setError("草稿已交给页面，但无法切换到该网页。请手动打开目标标签页。");
        }
      }
    })()
      .catch((cause: unknown) => setError(errorText(cause, "无法交接草稿")))
      .finally(() => setStartingHandoff(false));
  };
  const pageUnavailableHint =
    extensionPage !== undefined
      ? `${extensionPage}不支持页面读取与操作。请打开普通网页后重试；如需处理此页内容，请复制文字，在普通网页的对话中粘贴。`
      : unavailablePageHint(tab?.url);
  const focusTarget = () => {
    const target = targetRef.current;
    if (!target || typeof chrome === "undefined" || !chrome.tabs?.update) {
      setError("无法切换到目标网页，请手动打开该标签页");
      return;
    }
    void (async () => {
      if (target.windowId !== undefined)
        await chrome.windows.update(target.windowId, { focused: true });
      await chrome.tabs.update(target.id, { active: true });
    })().catch(() => setError("无法切换到目标网页，请手动打开该标签页"));
  };
  // The panel keeps the open conversation while the user browses. Say so, and offer the
  // explicit switch, instead of silently following (the old behaviour) or silently
  // ignoring the user (the old locks). Skipped while a confirmation is on screen: that
  // card already explains the difference and owns the user's decision.
  const browsedElsewhere =
    session !== undefined && browsedTab !== undefined && browsedTab.id !== tab?.id && !starting;

  return (
    <section ref={panelRef} className="wa-sidepanel-chat" aria-label="侧边栏对话">
      {loadError !== undefined ? (
        <div className="wa-sidepanel-load-error" role="alert">
          <span>{loadError}</span>
          <button type="button" onClick={retryLoad}>
            重试
          </button>
        </div>
      ) : null}
      {contextHost && (confirmation || retarget || retargetNotice || isUnavailableError(error))
        ? createPortal(
            <section className="wa-task-context" aria-label="任务上下文">
              {confirmation ? (
                <section className="wa-editor-handoff-notice" aria-label="确认任务目标">
                  <span>当前浏览页面与任务目标不同，请确认执行页面。</span>
                  <button type="button" onClick={confirmSendTarget}>
                    在「{confirmation.target.title || confirmation.target.url || "目标页"}」上执行
                  </button>
                  <button type="button" onClick={() => selectBrowsedTab(true)}>
                    切换到当前页
                  </button>
                </section>
              ) : null}
              {retarget ? (
                <section className="wa-editor-handoff-notice" aria-label="确认新的执行页面">
                  <span>
                    这个标签页已从「{pageLabel(retarget.previous)}」导航到「
                    {pageLabel(retarget.next)}
                    」，本次指令要在新页面执行吗？
                  </span>
                  <span className="wa-target-retarget-urls">
                    {retarget.previous.url} → {retarget.next.url}
                  </span>
                  <button type="button" onClick={() => confirmRetarget(true)}>
                    在新页面执行
                  </button>
                  <button type="button" onClick={() => confirmRetarget(false)}>
                    保持原目标
                  </button>
                </section>
              ) : null}
              {retargetNotice ? (
                <div className="wa-target-retarget-kept" role="status">
                  {retargetNotice}
                </div>
              ) : null}
              {isUnavailableError(error) ? (
                <p className="wa-message-notice" role="alert">
                  {error}
                </p>
              ) : null}
            </section>,
            contextHost,
          )
        : null}
      {contextHost && browsedElsewhere && !confirmation && !retarget
        ? createPortal(
            <section className="wa-task-context">
              <section
                className="wa-editor-handoff-notice"
                aria-label="当前浏览页面另有会话"
                aria-live="polite"
              >
                <span>
                  正在查看「{pageLabel(tab)}」的会话；当前浏览的是「{pageLabel(browsedTab)}」。
                </span>
                <button type="button" onClick={() => selectBrowsedTab(true)}>
                  切换到当前页
                </button>
              </section>
            </section>,
            contextHost,
          )
        : null}
      <ChatShell
        runningSendMode={runningSendMode}
        runStartedAt={
          session?.messages.findLast((message) => message.role === "user")?.createdAt ??
          session?.run.activity?.startedAt
        }
        onLoadArtifact={loadArtifact}
        onPreviewArtifact={(id) => {
          void loadArtifact(id)
            .then(setPreviewArtifact)
            .catch(() => {
              toastPush.current?.({ kind: "error", title: "无法预览这个附件" });
            });
        }}
        onDownloadArtifact={(id) => {
          void loadArtifact(id)
            .then(downloadArtifactFile)
            .catch(() => {
              toastPush.current?.({ kind: "error", title: "无法下载这个附件" });
            });
        }}
        variant="sidepanel"
        onToastReady={captureToastPush}
        targetChip={
          <button
            type="button"
            className="wa-target-chip"
            aria-label={isTargetLocked(session) || starting ? "回到该页" : "切换到当前网页"}
            aria-describedby={targetDescriptionId}
            title={tab?.url || "未选择网页"}
            disabled={editorStatus.current.busy}
            onClick={() =>
              isTargetLocked(session) || starting ? focusTarget() : selectBrowsedTab()
            }
          >
            <span id={targetDescriptionId} className="wa-sr-only">
              任务目标：{extensionPage ?? pageLabel(tab)}
            </span>
            {tab?.url ? (
              <TargetFavicon key={`${tab.id}:${tab.url}:${tab.favIconUrl ?? ""}`} tab={tab} />
            ) : null}
            <span className="wa-target-label">
              {extensionPage !== undefined ? (
                <>
                  <span className="wa-target-context">当前页面 · </span>
                  {extensionPage}
                </>
              ) : tab?.url ? (
                <>
                  <span className="wa-target-context">当前页面 · </span>
                  {(() => {
                    try {
                      return new URL(tab.url).hostname || pageLabel(tab);
                    } catch {
                      return pageLabel(tab);
                    }
                  })()}
                </>
              ) : (
                pageLabel(tab)
              )}
            </span>
            {pageUnavailableHint ? (
              <span role="img" aria-label={pageUnavailableHint} title={pageUnavailableHint}>
                <CircleAlert aria-hidden="true" size={12} />
              </span>
            ) : null}
          </button>
        }
        starterTemplates={starterTemplates}
        onSaveStarterTemplates={
          hasChrome
            ? async (templates) => {
                const saved = await chromePublicSettingsSource.patch({
                  agent: { starterTemplates: templates },
                });
                setStarterTemplates(saved.agent.starterTemplates);
              }
            : undefined
        }
        editorDisabled={editorStatus.current.busy || handoff.readOnly}
        editorBusy={editorStatus.current.busy || handoff.pending}
        editorTransferring={
          (handoff.busy || startingHandoff) &&
          !handoff.readOnly &&
          !handoff.needsRecovery &&
          !handoff.connectionLost
        }
        {...(handoff.pending ? { editorNotice: "正在确认草稿归属，请稍候…" } : {})}
        {...(handoff.needsRecovery
          ? {
              editorNotice: "草稿归属尚未确认，原草稿已保留。",
              onRetryEditor: handoff.retryConfirmation,
            }
          : {})}
        {...(handoff.connectionLost
          ? {
              editorNotice: "与另一界面的草稿连接已断开。",
              onReconnectEditor: handoff.reconnect,
            }
          : {})}
        {...(handoff.available && !pageUnavailableHint
          ? { continueLabel, onContinueElsewhere: continueElsewhere }
          : {})}
        {...(handoff.available && !pageUnavailableHint && !handoff.readOnly
          ? { transferLabel, onTransferElsewhere: continueElsewhere }
          : {})}
        editorPeerOnline={handoff.peerVisible}
        {...(handoff.peerVisible ? { onFocusPeer: focusTarget } : {})}
        title={title}
        messages={session?.messages ?? []}
        status={session?.run.status ?? "created"}
        {...(error === undefined || isUnavailableError(error) ? {} : { error })}
        pendingApproval={pendingApproval}
        approvalError={approvalError}
        allowConversationApproval={approvalView !== undefined}
        onResolveApproval={resolveApproval}
        activeRunId={session?.run.id}
        activity={session?.run.activity}
        conversations={conversationItems}
        onSelectConversation={(runId) => {
          if (editorStatus.current.busy) return;
          const version = ++currentReadVersion.current;
          setChangingTask(true);
          void preserveCurrentDraft()
            .then(async () => {
              const snapshot = await source?.get(runId);
              if (version !== currentReadVersion.current) return;
              if (!snapshot) throw new Error("找不到这个会话");
              sessionRef.current = snapshot;
              setSession(snapshot);
              rememberRun(snapshot.run.id);
            })
            .catch((cause: unknown) =>
              setError(errorText(cause, "无法打开会话，原目标和草稿仍保留")),
            )
            .finally(() => setChangingTask(false));
        }}
        onNewConversation={() => {
          if (editorStatus.current.busy) return;
          const version = ++currentReadVersion.current;
          setChangingTask(true);
          void preserveCurrentDraft()
            .then(async () => {
              const unsupported = unavailablePageHint(tabRef.current?.url) !== undefined;
              let created: AgentSessionSnapshot | undefined;
              if (!unsupported) {
                try {
                  created = await source?.create(undefined, { reuseEmpty: true });
                } catch (cause) {
                  throw new DraftTaskCreationError(cause);
                }
              }
              if (version !== currentReadVersion.current) return;
              rememberRun(created?.run.id);
              sessionRef.current = created;
              setSession(created);
              setPendingApproval(undefined);
              setDraftConversationId(created?.conversation.id ?? newConversationId());
              if (tabRef.current) setLoadRequest({ tabId: tabRef.current.id, empty: true });
            })
            .catch((cause: unknown) =>
              setError(errorText(cause, "无法创建新会话，原目标和草稿仍保留")),
            )
            .finally(() => setChangingTask(false));
        }}
        onRenameConversation={(runId, value) =>
          run(async () => {
            await source?.rename(runId, value);
            if (tab?.id !== undefined) await refreshHistory(tab.id);
          }, "无法重命名会话")
        }
        onDeleteConversation={(runId) =>
          run(async () => {
            await source?.delete(runId);
            if (sessionRef.current?.run.id === runId) setSession(undefined);
            if (tab?.id !== undefined) await refreshHistory(tab.id);
          }, "无法删除会话")
        }
        // R3-A/Q4: the side panel never wired edit/regenerate/fork, so "保存并重新生成" closed
        // the editor without any new model request. Mirror the page-panel wiring: restart the
        // run from the edited message (backend truncates the messages after it).
        onEdit={(message, prompt) => {
          const current = sessionRef.current;
          if (!current || !source) return false;
          const targetTabId = current.run.target?.tabId;
          if (
            targetTabId !== undefined &&
            tabRef.current?.id !== undefined &&
            targetTabId !== tabRef.current.id
          ) {
            setError("请切回任务网页后再编辑或重新生成");
            return false;
          }
          return source
            .restart(current.run.id, message.id, { action: "edit", prompt })
            .then((snapshot) => {
              sessionRef.current = snapshot;
              setSession(snapshot);
              rememberRun(snapshot.run.id);
              if (tabRef.current?.id !== undefined) void refreshHistory(tabRef.current.id);
              return true;
            })
            .catch((cause: unknown) => {
              setError(errorText(cause, "无法编辑并重新生成"));
              return false;
            });
        }}
        onRegenerate={(message) => {
          const cur = sessionRef.current;
          if (!cur || !source) return false;
          const targetTabId = cur.run.target?.tabId;
          if (
            targetTabId !== undefined &&
            tabRef.current?.id !== undefined &&
            targetTabId !== tabRef.current.id
          ) {
            setError("请切回任务网页后再编辑或重新生成");
            return false;
          }
          return source
            .restart(cur.run.id, message.id, { action: "regenerate" })
            .then((snapshot) => {
              sessionRef.current = snapshot;
              setSession(snapshot);
              rememberRun(snapshot.run.id);
              if (tabRef.current?.id !== undefined) void refreshHistory(tabRef.current.id);
              return true;
            })
            .catch((cause: unknown) => {
              setError(errorText(cause, "无法重新生成回复"));
              return false;
            });
        }}
        onFork={(message) => {
          const current = sessionRef.current;
          if (!current || !source) return;
          source
            .fork(current.run.id, message.id)
            .then((snapshot) => {
              sessionRef.current = snapshot;
              setSession(snapshot);
              rememberRun(snapshot.run.id);
              if (tabRef.current?.id !== undefined) void refreshHistory(tabRef.current.id);
            })
            .catch((cause: unknown) => setError(errorText(cause, "无法分叉会话")));
        }}
        onStop={
          session
            ? () => {
                setStopping(true);
                void (source?.stop(session.run.id) ?? Promise.resolve())
                  .then(() => setError(undefined))
                  .catch((cause: unknown) => {
                    const message = errorText(cause, "无法停止任务");
                    if (/the run is not active|the run is not available/iu.test(message)) {
                      setError(undefined);
                      void source?.get(session.run.id).then((latest) => {
                        if (latest) setSession(latest);
                      });
                    } else setError(message);
                  })
                  .finally(() => setStopping(false));
              }
            : undefined
        }
        stopping={stopping}
        onSteer={session && source ? (message) => sendRunInstruction(message, "steer") : undefined}
        queuedInstructions={queued}
        onSteerQueued={(id) => queueAction((runId) => source!.steerQueued(runId, id))}
        onUpdateQueued={(id, content, researchMode) =>
          queueAction((runId) => source!.updateQueued(runId, id, content, researchMode))
        }
        onReorderQueue={(ids) => queueAction((runId) => source!.reorderQueue(runId, ids))}
        onRunQueuedConversation={(runId) => {
          if (source)
            run(async () => {
              const next = await source.runQueued(runId);
              sessionRef.current = next;
              setSession(next);
              reloadQueue();
            }, "无法运行队首消息");
        }}
        onRemoveQueued={(id) => queueAction((runId) => source!.removeQueued(runId, id))}
        onQueue={session && source ? (message) => sendRunInstruction(message, "queue") : undefined}
        onUserInputChange={(snapshot) => {
          if (snapshot.run.target?.tabId !== tabRef.current?.id) return;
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
        onOpenTasks={onOpenTasks}
        onOpenPageSource={onOpenPageSource}
        onPinToTab={
          onPinToTab ??
          (hasChrome && chrome.sidePanel?.setOptions
            ? async () => {
                if (tabRef.current?.id === undefined) {
                  toastPush.current?.({ kind: "error", title: "无法识别当前标签页" });
                  return;
                }
                try {
                  await chrome.sidePanel.setOptions({ tabId: tabRef.current.id, enabled: true });
                  toastPush.current?.({ kind: "success", title: "已固定到此标签页" });
                } catch {
                  toastPush.current?.({ kind: "error", title: "无法固定到此标签页" });
                }
              }
            : undefined)
        }
        extensionPaused={extensionPaused}
        onResumeExtension={onResumeExtension}
        onExportTrajectory={(runId) => chromeTrajectorySource.exportConversation(runId)}
        onExportLatestRequest={chromeTrajectorySource.exportLatestRequest}
        {...(providerConfigured === false ? { providerNotConfigured: true } : {})}
        onCompact={
          session
            ? async (mode) => {
                if (!source) throw new Error("当前无法压缩会话");
                const compacted = await source.compact(session.run.id, mode);
                sessionRef.current = compacted;
                setSession(compacted);
              }
            : undefined
        }
        onModel={
          session && source
            ? async (command) => {
                if (command.kind === "get") {
                  if (!source.getConversationModel) throw new Error("当前模型信息不可用");
                  const model = await source.getConversationModel(session.run.id);
                  toastPush.current?.({
                    kind: "info",
                    persistent: true,
                    title: `本会话模型：${model.model}（${model.source === "default" ? "默认" : "会话设置"}）`,
                  });
                  return true;
                }
                if (!source.setConversationModel) throw new Error("当前无法设置本会话模型");
                const updated = await source.setConversationModel(
                  session.run.id,
                  command.kind === "clear" ? undefined : command.model,
                );
                sessionRef.current = updated;
                setSession(updated);
                return true;
              }
            : undefined
        }
        onAutoSteerPrompt={
          session && source
            ? async (command) => {
                if (command.kind === "get") {
                  const current = await source.getAutoSteeringPrompt(session.run.id);
                  toastPush.current?.({
                    kind: "info",
                    persistent: true,
                    title: `自动续跑规则（${current.source}）：${current.text || "未设置"}`,
                  });
                  return true;
                }
                const updated = await source.setAutoSteeringPrompt(
                  session.run.id,
                  command.kind === "clear" ? undefined : command.prompt,
                );
                sessionRef.current = updated;
                setSession(updated);
                return true;
              }
            : undefined
        }
        conversationId={conversationId}
        draftController={draftController}
        permission={permission}
        onSend={onSend}
        onListContextTabs={source?.listContextTabs}
        onReadContextTab={source?.readContextTab}
      />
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
