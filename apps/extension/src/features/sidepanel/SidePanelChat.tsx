import { PRODUCT_NAME } from "@web-assist/brand";
import {
  type AgentEnvironmentContext,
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
import { CircleAlert, Globe, Link2, X } from "lucide-react";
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
import { setRpcTargetTab } from "../../platform/messaging/client";
import type { ComposeContextSidePanelIntent } from "../../platform/side-panel-intent";
import { getActiveRun, setActiveRun, subscribeActiveRun } from "../agent/active-run";
import { type AgentSource, createChromeAgentSource } from "../agent/source";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../artifacts/preview";
import type { ResolvedArtifact } from "../artifacts/service";
import { type ArtifactSource, chromeArtifactSource } from "../artifacts/source";
import { type SpeechPlaybackStarter, useSpeechPlayback } from "../audio/use-speech-playback";
import { ChatShell, type ChatShellProps } from "../chat/ChatShell";
import type { ComposerContextReference } from "../chat/Composer";
import { ConversationDraftController } from "../chat/draft-controller";
import { type ConversationDraftSource, chromeConversationDraftSource } from "../chat/draft-source";
import { PAGE_CONTEXT_ERROR } from "../chat/error-presentation";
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
import { chromeExtensionSource } from "../shell/source";
import type { ApprovalScope } from "../tools/approval-scope";
import { chromeTrajectorySource } from "../trajectory/source";
import { getSidePanelActiveSession, setSidePanelActiveSession } from "./active-session";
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

function sameOrigin(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function historySourceLabel(rawUrl: string | undefined): string {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return "纯对话";
  const url = URL.parse(trimmed);
  if (!url || url.protocol === "chrome-extension:" || url.protocol === "about:") return "纯对话";
  return url.hostname || (url.protocol === "file:" ? "本地文件" : "纯对话");
}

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
      return pathname.endsWith("/options.html")
        ? `${PRODUCT_NAME} 设置`
        : `${PRODUCT_NAME} 扩展页面`;
    }
  } catch {
    // Fall through to the generic label; an unparsable extension URL is still an extension page.
  }
  return "扩展页面";
}

function pageLabel(tab: FollowedTab | undefined): string {
  return tab?.title?.trim() || tab?.url || "未命名页面";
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
    };
  },
};

function newConversationId(): ConversationId {
  return ConversationIdSchema.parse(createId("conversation"));
}

export type SidePanelChatRequest =
  | { kind: "new"; requestId: number }
  | { kind: "open"; requestId: number; run: AgentRun }
  | { kind: "focus_run"; requestId: number; runId: AgentRun["id"] }
  | { kind: "compose_context"; requestId: number; intent: ComposeContextSidePanelIntent };

const MAX_CONTEXT_REFERENCES = 5;

function truncateLabel(value: string, maxChars = 42): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  const chars = Array.from(normalized);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join("")}…` : normalized;
}

function compactUrlLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}` || rawUrl;
  } catch {
    return rawUrl;
  }
}

function imageLabelFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segment = parsed.pathname.split("/").filter(Boolean).at(-1);
    if (segment) return decodeURIComponent(segment);
    return parsed.host || rawUrl;
  } catch {
    return rawUrl;
  }
}

function contextReferenceFromIntent(
  intent: ComposeContextSidePanelIntent,
): ComposerContextReference {
  const { context, sourceTitle, sourceUrl } = intent;
  const sourceFields = {
    ...(sourceTitle ? { sourceTitle } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  };
  if (context.kind === "selection") {
    return {
      id: intent.intentId,
      kind: "selection",
      label: `选中：${truncateLabel(context.text, 34)}`,
      text: context.text,
      ...sourceFields,
    };
  }
  if (context.kind === "translation_followup") {
    const modeLabel = context.mode === "explanation" ? "解释" : "译文";
    return {
      id: intent.intentId,
      kind: "selection",
      label: `${modeLabel}续聊：${truncateLabel(context.selectedText, 28)}`,
      text: `原文：${context.selectedText}\n\n${modeLabel}：${context.resultText}`,
      ...sourceFields,
    };
  }
  if (context.kind === "image") {
    return {
      id: intent.intentId,
      kind: "image",
      label: `图片：${truncateLabel(imageLabelFromUrl(context.srcUrl), 34)}`,
      url: context.srcUrl,
      ...sourceFields,
    };
  }
  if (context.kind === "link") {
    return {
      id: intent.intentId,
      kind: "link",
      label: `链接：${truncateLabel(context.label || compactUrlLabel(context.url), 34)}`,
      url: context.url,
      ...sourceFields,
    };
  }
  return {
    id: intent.intentId,
    kind: "page",
    label: `页面：${truncateLabel(sourceTitle || historySourceLabel(sourceUrl), 34)}`,
    ...(sourceUrl ? { url: sourceUrl } : {}),
    ...sourceFields,
  };
}

function buildSendEnvironment(
  relatedPages: Array<{ title: string; url: string; text: string }> | undefined,
  references: readonly ComposerContextReference[],
): AgentEnvironmentContext | undefined {
  const selectionRef = references.find((item) => item.kind === "selection" && item.text?.trim());
  const parsedSource = selectionRef?.sourceUrl ? URL.parse(selectionRef.sourceUrl) : null;
  const environment: AgentEnvironmentContext = {
    ...(relatedPages?.length ? { relatedPages } : {}),
    ...(selectionRef?.text
      ? {
          selection: {
            text: selectionRef.text,
            ...(parsedSource?.host ? { sourceHost: parsedSource.host.slice(0, 180) } : {}),
            ...(parsedSource?.pathname ? { sourcePath: parsedSource.pathname.slice(0, 600) } : {}),
          },
        }
      : {}),
    ...(references.length
      ? {
          references: references.slice(0, MAX_CONTEXT_REFERENCES).map((item) => ({
            kind: item.kind,
            label: item.label,
            ...(item.text === undefined ? {} : { text: item.text }),
            ...(item.url === undefined ? {} : { url: item.url }),
            ...(item.sourceTitle === undefined ? {} : { sourceTitle: item.sourceTitle }),
            ...(item.sourceUrl === undefined ? {} : { sourceUrl: item.sourceUrl }),
          })),
        }
      : {}),
  };
  return Object.keys(environment).length > 0 ? environment : undefined;
}

function unavailablePageHint(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  const next = "当前将使用纯对话模式；如需处理此页内容，也可以复制文字粘贴到这里。";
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

const STALE_RUN_CONFLICT_PATTERN =
  /the conversation already has an active run|only an idle conversation can be continued|the active conversation cannot be changed/i;

function isStaleRunConflictError(error: unknown): boolean {
  return error instanceof Error && STALE_RUN_CONFLICT_PATTERN.test(error.message);
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof DraftFlushError) return "草稿保存失败，已保留原目标和输入，请重试。";
  if (error instanceof DraftTaskCreationError)
    return "草稿已保存，但创建任务失败；原目标和草稿均已保留，请重试。";
  const message = error instanceof Error ? error.message : "";
  if (message.includes("The followed tab is not available"))
    return "执行目标已关闭或不可用。输入已保留，请选择新的执行目标。";
  if (/sender document is not registered|STALE_TARGET/i.test(message))
    return `${PAGE_CONTEXT_ERROR.summary}。${PAGE_CONTEXT_ERROR.hint}输入已保留。`;
  if (/no active provider|配置.*模型/i.test(message)) return "尚未配置模型，请先在设置中填写 API。";
  if (/no pending approval exists/i.test(message)) return "该权限请求已失效或已处理";
  if (STALE_RUN_CONFLICT_PATTERN.test(message))
    return "当前会话已有进行中或待确认的任务，已为你同步最新状态，请先处理或停止后再继续。";
  return message || fallback;
}

export interface SidePanelChatProps {
  agentSource?: AgentSource | undefined;
  draftSource?: ConversationDraftSource | undefined;
  artifactSource?: ArtifactSource | undefined;
  tabSource?: ActiveTabSource | undefined;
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
      starterTemplates?: readonly StarterTemplate[] | undefined;
      executionMode?: RunMode | undefined;
      runningSendMode?: "queue" | "steer";
      historyDisplayMode?: "context" | "full";
      attachActivePageByDefault?: boolean;
      showUsageStats?: boolean;
      maxTurns?: number;
      contextWindow?: number;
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
  const [tab, setTab] = useState<FollowedTab>();
  const [browsedTab, setBrowsedTab] = useState<FollowedTab>();
  const browsedTabRef = useRef<FollowedTab | undefined>(undefined);
  const [attachCurrentPage, setAttachCurrentPage] = useState(true);
  const attachCurrentPageManualRef = useRef(false);
  const [contextReferences, setContextReferences] = useState<ComposerContextReference[]>([]);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const consumedComposeIntentIds = useRef(new Set<string>());
  const [startingTarget, setStartingTarget] = useState<FollowedTab>();
  const [startingUnbound, setStartingUnbound] = useState(false);
  const startingRef = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  const targetDescriptionId = useId();
  const toastPush = useRef<((toast: Omit<Toast, "id">) => void) | undefined>(undefined);
  const openOptions = (focus: "model" | "starter-templates") => {
    void chromeExtensionSource.openSettings({ focus }).catch(() => {
      toastPush.current?.({ kind: "error", title: "无法打开设置，请重试" });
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
  const browsedTabReadable = Boolean(browsedTab?.url) && !unavailablePageHint(browsedTab?.url);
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
  const [runningSendMode, setRunningSendMode] = useState<"queue" | "steer">("queue");
  const [historyDisplayMode, setHistoryDisplayMode] = useState<"context" | "full">("context");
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
          setInheritedExecutionMode(settings.executionMode);
          setRunningSendMode(settings.runningSendMode ?? "queue");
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
  const historyReadVersion = useRef(0);
  const openedHistory = useRef<ConversationId | undefined>(undefined);
  // A fresh array here re-ran the menu's whole-library search scan on every parent render; the
  // streaming path used to hand it a new identity four times per second.
  const conversationItems = useMemo(
    () =>
      history.map(({ run: r, conversation, messages }) => ({
        runId: r.id,
        conversationId: conversation.id,
        title: conversation.title,
        sourceLabel: historySourceLabel(conversation.siteOrigin ?? r.target?.url),
        status: r.status,
        updatedAt: conversation.updatedAt,
        hasMessages: conversation.messageIds.length > 0 || messages.length > 0,
        ...(messages.length > 0 ? { messages } : {}),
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
    setHistory((current) => mergeSnapshotLists(current, listed));
  }, [historySource]);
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
  const replaceHistoryEntry = useCallback((snapshot: AgentSessionSnapshot) => {
    const summary: AgentSessionSnapshot =
      snapshot.messages.length === 0 ? snapshot : { ...snapshot, messages: [] };
    setHistory((current) => mergeSnapshotIntoList(current, summary));
  }, []);

  const runId = session?.run.id;
  const runStatus = session?.run.status;
  const pendingApprovalId = pendingApproval?.id;
  const [recoveryRunId, setRecoveryRunId] = useState<AgentRun["id"]>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: run status and approval resolution changes can change recovery eligibility.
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
  }, [activeSource, runId, runStatus, pendingApprovalId]);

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
    if (tabId !== undefined && loadRequest?.tabId === tabId && loadRequest.empty) return;
    const version = ++currentReadVersion.current;
    const readVersion = ++snapshotReadVersion.current;
    setError(undefined);
    setPendingApproval(undefined);
    setLoadError(undefined);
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
        const loaded =
          persistedPanel?.runId === runId &&
          !activeRunId &&
          !requestedRunId &&
          historySource?.getHistory
            ? await historySource.getHistory(typedRunId)
            : await source.get(typedRunId);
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
    const isTerminalStatus = (status: AgentRun["status"]) =>
      ["completed", "failed", "aborted", "uncertain"].includes(status);
    const shouldPreferRun = (candidate: AgentRun, existing: AgentRun): boolean => {
      if (candidate.id === existing.id) {
        if (candidate.revision !== existing.revision) return candidate.revision > existing.revision;
        if (candidate.eventSequence !== existing.eventSequence)
          return candidate.eventSequence > existing.eventSequence;
        return candidate.updatedAt >= existing.updatedAt;
      }
      const existingNonTerminal = !isTerminalStatus(existing.status);
      const candidateNonTerminal = !isTerminalStatus(candidate.status);
      if (existingNonTerminal && !candidateNonTerminal) return false;
      if (!existingNonTerminal && candidateNonTerminal) return true;
      if (candidate.updatedAt !== existing.updatedAt)
        return candidate.updatedAt > existing.updatedAt;
      return candidate.createdAt > existing.createdAt;
    };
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
                shouldPreferRun(snapshot.run, current.run))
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
    const unsubscribe = streamSource.subscribe(
      (run) => {
        const activeConversationId = sessionRef.current?.conversation.id ?? draftIdRef.current;
        if (run.conversationId !== activeConversationId) return;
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
          !shouldPreferRun(run, currentRun)
        )
          return;
        if (pendingRun && !shouldPreferRun(run, pendingRun)) return;
        pendingRun = run;
        timer ??= setTimeout(flush, 120);
      },
      (rawRun) =>
        rawRun.conversationId === (sessionRef.current?.conversation.id ?? draftIdRef.current),
    );
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [activeSource, historySource, replaceHistoryEntry, source]);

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
    const currentNonTerminal = !["completed", "failed", "aborted", "uncertain"].includes(
      current.run.status,
    );
    const matchNonTerminal = !["completed", "failed", "aborted", "uncertain"].includes(
      match.run.status,
    );
    if (currentNonTerminal && !matchNonTerminal) return;
    if (!matchNonTerminal && match.run.updatedAt <= current.run.updatedAt) return;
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
  const handledRequest = useRef<SidePanelChatRequest | undefined>(undefined);
  useEffect(() => {
    if (!request || handledRequest.current === request) return;
    handledRequest.current = request;
    if (request.kind === "compose_context") {
      const { intent } = request;
      if (!consumedComposeIntentIds.current.has(intent.intentId)) {
        consumedComposeIntentIds.current.add(intent.intentId);
        if (intent.context.kind === "artifact") {
          void draftController
            .addArtifactId(conversationRef.current, intent.context.artifactId)
            .catch(() => setError("无法附带截图附件，请重试"));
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
            current = await targetSource.create(target.conversationId);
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
      const targetId = destination?.id;
      const moving = targetId !== undefined && targetId !== boundTabId;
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
      try {
        const destinationSource =
          destination === undefined
            ? (historySource ?? boundSource)
            : !agentSource && (moving || !tabReadable)
              ? createChromeAgentSource(destination.id)
              : boundSource;
        const started = await destinationSource.start(
          draft.text,
          current && RESUMABLE.has(current.run.status) ? current.run.id : undefined,
          draft.artifactIds,
          environment,
          draft.conversationId,
          destination?.url
            ? {
                url: destination.url,
                ...(previousTabId !== undefined && previousTabId !== destination.id
                  ? { previousTabId }
                  : {}),
              }
            : undefined,
        );
        rememberRun(started.run.id, destination?.id, started.conversation.id);
        if (tabRef.current?.id === boundTabId && conversationRef.current === draft.conversationId) {
          if (destination && !sameTab(destination, targetRef.current)) {
            targetRef.current = destination;
            openedHistory.current = undefined;
            setTab(destination);
            setLoadRequest({ tabId: destination.id, empty: true });
          }
          sessionRef.current = started;
          setSession(started);
          replaceHistoryEntry(started);
          if (references.length > 0) setContextReferences([]);
        } else if (destination) {
          const previous = visitedTabs.current.get(destination.id);
          if (previous) visitedTabs.current.set(destination.id, { ...previous, session: started });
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
      draftController,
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
      setPageNotice();
      if (providerConfigured === false) {
        setError(PROVIDER_NOT_CONFIGURED_ERROR);
        return false;
      }
      const destination = browsedTab;
      if (!sameTab(destination, browsedTabRef.current)) {
        setPageNotice("当前页面已切换，请重新发送。输入已保留。");
        return false;
      }
      if (!destination?.url) {
        if (!attachCurrentPage) {
          return startDraft(draft, relatedPages, undefined, contextReferences);
        }
        setPageNotice("当前页面尚未就绪，请稍后重试。输入已保留。");
        return false;
      }
      const unavailable = unavailablePageHint(destination.url);
      if (!attachCurrentPage || unavailable) {
        return startDraft(draft, relatedPages, undefined, contextReferences);
      }
      return startDraft(draft, relatedPages, destination, contextReferences);
    },
    [
      attachCurrentPage,
      browsedTab,
      contextReferences,
      historySource,
      providerConfigured,
      setPageNotice,
      source,
      startDraft,
    ],
  );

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
      setQueued([]);
      return;
    }
    void Promise.resolve()
      .then(() => activeSource.listQueue(queueRunId))
      .then((items) => setQueued(Array.isArray(items) ? items : []))
      .catch(() => undefined);
  }, [activeSource, queueRunId]);
  useEffect(() => {
    void queueVersion;
    reloadQueue();
  }, [reloadQueue, queueVersion]);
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
        await activeSource.enqueue(runId, message, undefined, artifactIds as ArtifactId[]);
        reloadQueue();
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
            if (trimmed) {
              const baseUserCount = (sessionRef.current?.messages ?? []).filter(
                (m) => m.role === "user",
              ).length;
              setPendingSteers((current) => [
                ...current,
                { id: createId("message"), runId, text: trimmed, baseUserCount },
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

  const resolveApproval = (decision: "approve" | "reject", scope?: ApprovalScope) => {
    if (!session || !activeSource?.resolveApproval) return;
    const callId = pendingApproval?.id;
    setApprovalError(undefined);
    void activeSource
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
        setApprovalError(errorText(cause, "无法处理此操作"));
      });
  };

  const run = (action: () => Promise<unknown>, fallback: string) => {
    setError(undefined);
    void action().catch((cause: unknown) => {
      if (isStaleRunConflictError(cause) && sessionRef.current) {
        void syncLatestConversationRun(sessionRef.current.conversation.id);
      }
      setError(errorText(cause, fallback));
    });
  };

  const conversationTitle = session?.conversation.title;
  // R11: 无会话（或仍是占位标题）时头部显示「新对话」；目标网页 title 已由目标 chip 承载。
  const title = conversationTitle && conversationTitle !== "新对话" ? conversationTitle : "新对话";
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

  const focusPage = (target: FollowedTab | undefined) => {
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
  const lockedUnboundTask =
    startingUnbound ||
    (isTargetLocked(session) &&
      (session?.run.contextScope === "unbound" || session?.run.target === undefined));
  const taskPage = lockedUnboundTask
    ? undefined
    : (startingTarget ?? (isTargetLocked(session) ? tab : undefined));
  const displayedPage = taskPage ?? browsedTab;
  const displayedExtensionPage = extensionPageLabel(displayedPage?.url, ownExtensionId);
  const displayedPageUnavailable = displayedExtensionPage
    ? `${displayedExtensionPage}不支持页面读取与操作。当前将使用纯对话模式；如需处理此页内容，也可以复制文字粘贴到这里。`
    : unavailablePageHint(displayedPage?.url);
  const pureChatIdle =
    !taskPage &&
    !lockedUnboundTask &&
    (!attachCurrentPage || displayedPageUnavailable !== undefined);
  const displayedPageLabel = lockedUnboundTask
    ? "纯对话任务"
    : !attachCurrentPage && !taskPage
      ? "纯对话（未附带当前页）"
      : (displayedExtensionPage ?? (displayedPage ? pageLabel(displayedPage) : "正在读取当前页面"));
  const pageLabelPrefix = lockedUnboundTask
    ? "纯对话"
    : taskPage
      ? "任务页面"
      : pureChatIdle
        ? "纯对话"
        : "当前页面";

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
          <>
            <button
              type="button"
              className="wa-target-chip"
              aria-label="回到该页"
              aria-describedby={targetDescriptionId}
              title={displayedPage?.url}
              disabled={!displayedPage || lockedUnboundTask || editorStatus.current.busy}
              onClick={() => focusPage(displayedPage)}
            >
              <span id={targetDescriptionId} className="wa-sr-only">
                {pageLabelPrefix}：{displayedPageLabel}
              </span>
              {displayedPage?.url && !lockedUnboundTask && attachCurrentPage ? (
                <TargetFavicon
                  key={`${displayedPage.id}:${displayedPage.url}:${displayedPage.favIconUrl ?? ""}`}
                  tab={displayedPage}
                />
              ) : null}
              <span className="wa-target-label">
                {displayedPage?.url && !lockedUnboundTask && attachCurrentPage ? (
                  <span className="wa-target-context">{pageLabelPrefix} · </span>
                ) : null}
                {displayedPageLabel}
              </span>
              {displayedPageUnavailable && attachCurrentPage && !lockedUnboundTask ? (
                <span
                  role="img"
                  aria-label={displayedPageUnavailable}
                  title={displayedPageUnavailable}
                >
                  <CircleAlert aria-hidden="true" size={12} />
                </span>
              ) : null}
            </button>
            {!taskPage && !lockedUnboundTask && displayedPage?.url && !displayedPageUnavailable ? (
              <button
                type="button"
                className={`wa-target-attach-toggle ${attachCurrentPage ? "is-detach" : "is-attach"}`}
                aria-label={attachCurrentPage ? "取消附带当前页" : "重新附带当前页"}
                title={attachCurrentPage ? "切换为纯对话（不读取当前页）" : "附带当前页上下文"}
                disabled={editorStatus.current.busy}
                onClick={() => {
                  attachCurrentPageManualRef.current = true;
                  setAttachCurrentPage((current) => !current);
                }}
              >
                {attachCurrentPage ? (
                  <X aria-hidden="true" size={12} />
                ) : (
                  <>
                    <Link2 aria-hidden="true" size={12} />
                    <span>附带当前页</span>
                  </>
                )}
              </button>
            ) : null}
            {pageNotice ? (
              <InlineNotice notice={pageNotice} onDismiss={dismissPageNotice} role="alert" />
            ) : null}
          </>
        }
        starterTemplates={starterTemplates}
        onManageStarterTemplates={hasChrome ? () => openOptions("starter-templates") : undefined}
        editorDisabled={editorStatus.current.busy}
        editorBusy={editorStatus.current.busy}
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
          const version = ++currentReadVersion.current;
          setChangingTask(true);
          void preserveCurrentDraft()
            .then(async () => {
              const snapshot = await (historySource.getHistory?.(runId) ??
                historySource.get(runId));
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
        onNewConversation={() => {
          if (editorStatus.current.busy) return;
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
                  target.id === bound?.id
                    ? source
                    : (agentSource ?? createChromeAgentSource(target.id));
                try {
                  created = await targetSource?.create(undefined, { reuseEmpty: true });
                } catch (cause) {
                  throw new DraftTaskCreationError(cause);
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
            .catch((cause: unknown) =>
              setError(errorText(cause, "无法创建新会话，原目标和草稿仍保留")),
            )
            .finally(() => setChangingTask(false));
        }}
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
        onDeleteConversation={(runId) =>
          run(async () => {
            if (!historySource) return;
            await (historySource.deleteHistory?.(runId) ?? historySource.delete(runId));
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
          }, "无法删除会话")
        }
        // R3-A/Q4: the side panel never wired edit/regenerate/fork, so "保存并重新生成" closed
        // the editor without any new model request. Mirror the page-panel wiring: restart the
        // run from the edited message (backend truncates the messages after it).
        onEdit={async (message, prompt) => {
          const current = sessionRef.current;
          if (!current) return false;
          const isUnboundRun =
            current.run.contextScope === "unbound" || current.run.target === undefined;
          const targetTabId = current.run.target?.tabId;
          const liveTab = browsedTabRef.current ?? targetRef.current;
          const liveSameOrigin =
            liveTab?.id !== undefined &&
            !unavailablePageHint(liveTab.url) &&
            sameOrigin(current.run.target?.url, liveTab.url);
          const needsReturnToPage =
            !isUnboundRun &&
            !liveSameOrigin &&
            ((targetTabId !== undefined && targetTabId !== tabRef.current?.id) ||
              (openedHistory.current === current.conversation.id &&
                (!current.run.target ||
                  !(await isSavedPageAvailable(targetRef.current, browsedTabRef.current)))));
          if (needsReturnToPage) {
            setError("请切回任务网页后再编辑或重新生成");
            return false;
          }
          const rebindingToLiveTab =
            !isUnboundRun &&
            liveSameOrigin &&
            liveTab?.id !== undefined &&
            liveTab.id !== targetRef.current?.id;
          const editSource =
            !isUnboundRun &&
            liveSameOrigin &&
            liveTab?.id !== undefined &&
            liveTab.id !== targetTabId &&
            !agentSource &&
            hasChrome
              ? createChromeAgentSource(liveTab.id)
              : (activeSource ?? source);
          if (!editSource) return false;
          if (sessionRef.current?.run.id !== current.run.id) return false;
          setError(undefined);
          return editSource
            .restart(current.run.id, message.id, { action: "edit", prompt })
            .then((snapshot) => {
              if (rebindingToLiveTab && liveTab) {
                ++currentReadVersion.current;
                targetRef.current = liveTab;
                openedHistory.current = undefined;
                setLoadRequest({ tabId: liveTab.id, empty: true });
                setTab(liveTab);
              }
              sessionRef.current = snapshot;
              setSession(snapshot);
              rememberRun(snapshot.run.id, snapshot.run.target?.tabId, snapshot.conversation.id);
              replaceHistoryEntry(snapshot);
              return true;
            })
            .catch((cause: unknown) => {
              if (isStaleRunConflictError(cause)) {
                void syncLatestConversationRun(current.conversation.id);
              }
              setError(errorText(cause, "无法编辑并重新生成"));
              return false;
            });
        }}
        onRegenerate={async (message) => {
          const cur = sessionRef.current;
          if (!cur) return false;
          const isUnboundRun = cur.run.contextScope === "unbound" || cur.run.target === undefined;
          const targetTabId = cur.run.target?.tabId;
          const liveTab = browsedTabRef.current ?? targetRef.current;
          const liveSameOrigin =
            liveTab?.id !== undefined &&
            !unavailablePageHint(liveTab.url) &&
            sameOrigin(cur.run.target?.url, liveTab.url);
          const needsReturnToPage =
            !isUnboundRun &&
            !liveSameOrigin &&
            ((targetTabId !== undefined && targetTabId !== tabRef.current?.id) ||
              (openedHistory.current === cur.conversation.id &&
                (!cur.run.target ||
                  !(await isSavedPageAvailable(targetRef.current, browsedTabRef.current)))));
          if (needsReturnToPage) {
            setError("请切回任务网页后再编辑或重新生成");
            return false;
          }
          const rebindingToLiveTab =
            !isUnboundRun &&
            liveSameOrigin &&
            liveTab?.id !== undefined &&
            liveTab.id !== targetRef.current?.id;
          const regenSource =
            !isUnboundRun &&
            liveSameOrigin &&
            liveTab?.id !== undefined &&
            liveTab.id !== targetTabId &&
            !agentSource &&
            hasChrome
              ? createChromeAgentSource(liveTab.id)
              : (activeSource ?? source);
          if (!regenSource) return false;
          if (sessionRef.current?.run.id !== cur.run.id) return false;
          setError(undefined);
          return regenSource
            .restart(cur.run.id, message.id, { action: "regenerate" })
            .then((snapshot) => {
              if (rebindingToLiveTab && liveTab) {
                ++currentReadVersion.current;
                targetRef.current = liveTab;
                openedHistory.current = undefined;
                setLoadRequest({ tabId: liveTab.id, empty: true });
                setTab(liveTab);
              }
              sessionRef.current = snapshot;
              setSession(snapshot);
              rememberRun(snapshot.run.id, snapshot.run.target?.tabId, snapshot.conversation.id);
              replaceHistoryEntry(snapshot);
              return true;
            })
            .catch((cause: unknown) => {
              if (isStaleRunConflictError(cause)) {
                void syncLatestConversationRun(cur.conversation.id);
              }
              setError(errorText(cause, "无法重新生成回复"));
              return false;
            });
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
            .catch((cause: unknown) => setError(errorText(cause, "无法分叉会话")));
        }}
        onStop={
          session
            ? () => {
                setStopping(true);
                void (activeSource?.stop(session.run.id) ?? Promise.resolve())
                  .then(() => setError(undefined))
                  .catch((cause: unknown) => {
                    const message = errorText(cause, "无法停止任务");
                    if (/the run is not active|the run is not available/iu.test(message)) {
                      setError(undefined);
                      void activeSource?.get(session.run.id).then((latest) => {
                        if (latest) setSession(latest);
                      });
                    } else setError(message);
                  })
                  .finally(() => setStopping(false));
              }
            : undefined
        }
        stopping={stopping}
        onSteer={
          session && activeSource ? (message) => sendRunInstruction(message, "steer") : undefined
        }
        queuedInstructions={queued}
        pendingSteers={pendingSteers}
        onSteerQueued={(id) => {
          const item = queued.find((entry) => entry.id === id);
          return queueAction(async (runId, s) => {
            await s.steerQueued(runId, id);
            if (item?.content.trim()) {
              const baseUserCount = (sessionRef.current?.messages ?? []).filter(
                (m) => m.role === "user",
              ).length;
              setPendingSteers((current) => [
                ...current,
                { id: createId("message"), runId, text: item.content.trim(), baseUserCount },
              ]);
            }
          });
        }}
        onUpdateQueued={(id, content, researchMode) =>
          queueAction((runId, s) => s.updateQueued(runId, id, content, researchMode))
        }
        onReorderQueue={(ids) => queueAction((runId, s) => s.reorderQueue(runId, ids))}
        onRunQueuedConversation={(runId) => {
          if (activeSource)
            run(async () => {
              const next = await activeSource.runQueued(runId);
              sessionRef.current = next;
              setSession(next);
              reloadQueue();
            }, "无法运行队首消息");
        }}
        onRemoveQueued={(id) => queueAction((runId, s) => s.removeQueued(runId, id))}
        onQueue={
          session && activeSource ? (message) => sendRunInstruction(message, "queue") : undefined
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
                      type: "web-assist.shell.region-capture",
                      captureId,
                      conversationId: conversationRef.current,
                    },
                    { frameId: 0 },
                  )
                  .catch(() =>
                    toastPush.current?.({
                      kind: "error",
                      title: "当前页面无法发起框选截图，请刷新网页后重试",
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
                    toastPush.current?.({ kind: "error", title: "无法打开宽屏只读视图" }),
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
                    setError(errorText(cause, "无法保存消息展开状态"));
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
                    if (sessionRef.current?.run.id === currentRunId)
                      setError(errorText(cause, "无法恢复未完成任务"));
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
                  .catch((cause) => setError(errorText(cause, "无法打开执行轨迹管理")));
              }
            : undefined
        }
        onExportTrajectory={(runId) => chromeTrajectorySource.exportConversation(runId)}
        onExportLatestRequest={chromeTrajectorySource.exportLatestRequest}
        {...(providerConfigured === false ? { providerNotConfigured: true } : {})}
        onCompact={
          session
            ? async (mode) => {
                if (!activeSource) throw new Error("当前无法压缩会话");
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
          session && activeSource
            ? async (command) => {
                const runId = session.run.id;
                if (command.kind === "get") {
                  if (!activeSource.getConversationModel) throw new Error("当前模型信息不可用");
                  const model = await activeSource.getConversationModel(runId);
                  if (sessionRef.current?.run.id !== runId) return true;
                  toastPush.current?.({
                    kind: "info",
                    persistent: true,
                    title: `本会话模型：${model.model}（${model.source === "default" ? "默认" : "会话设置"}）`,
                  });
                  return true;
                }
                if (!activeSource.setConversationModel) throw new Error("当前无法设置本会话模型");
                const updated = await activeSource.setConversationModel(
                  runId,
                  command.kind === "clear" ? undefined : command.model,
                );
                if (sessionRef.current?.run.id !== runId) return true;
                applySessionReceipt(updated);
                return true;
              }
            : undefined
        }
        onAutoSteerPrompt={
          session && activeSource
            ? async (command) => {
                const runId = session.run.id;
                if (command.kind === "get") {
                  const current = await activeSource.getAutoSteeringPrompt(runId);
                  if (sessionRef.current?.run.id !== runId) return true;
                  toastPush.current?.({
                    kind: "info",
                    persistent: true,
                    title: `自动续跑规则（${current.source}）：${current.text || "未设置"}`,
                  });
                  return true;
                }
                const updated = await activeSource.setAutoSteeringPrompt(
                  runId,
                  command.kind === "clear" ? undefined : command.prompt,
                );
                if (sessionRef.current?.run.id !== runId) return true;
                applySessionReceipt(updated);
                return true;
              }
            : undefined
        }
        conversationId={conversationId}
        draftController={draftController}
        permission={permission}
        onSend={onSend}
        composerFocusRequest={composerFocusRequest}
        contextReferences={contextReferences}
        onRemoveContextReference={(id) =>
          setContextReferences((current) => current.filter((item) => item.id !== id))
        }
        onListContextTabs={contextSource?.listContextTabs}
        onReadContextTab={contextSource?.readContextTab}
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
