import type {
  AgentRun,
  AgentSessionSnapshot,
  CanonicalMessage,
  ToolCall,
} from "@web-assist/contracts";
import { ExternalLink, PanelLeft, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type AgentSource, createChromeAgentSource } from "../features/agent/source";
import { ApprovalPrompt } from "../features/chat/ApprovalPrompt";
import { MessageList } from "../features/chat/MessageList";
import { useConversationApprovalView } from "../features/chat/use-conversation-approval-view";
import { PageSourceView } from "../features/page-source/PageSourceView";
import { RunList, runStatusLabel } from "../features/runs/RunList";
import {
  type BrowserRunSource,
  chromeBrowserRunSource,
  mergeRunSnapshot,
} from "../features/runs/source";
import { chromeExtensionSource } from "../features/shell/source";
import {
  SidePanelChat,
  type SidePanelChatProps,
  type SidePanelChatRequest,
} from "../features/sidepanel/SidePanelChat";
import type { ApprovalScope } from "../features/tools/approval-scope";
import {
  chromeSidePanelBrowserActions,
  type SidePanelBrowserActions,
} from "../platform/side-panel-actions";
import {
  chromeSidePanelIntentSource,
  type SidePanelIntent,
  type SidePanelIntentSource,
} from "../platform/side-panel-intent";
import { Select } from "../platform/ui/Select";
import { ExtensionShell, type ExtensionView } from "./ExtensionShell";
import { OptionsApp } from "./OptionsApp";

function runHost(run: AgentRun): string {
  try {
    return run.target?.url ? new URL(run.target.url).hostname : "";
  } catch {
    return "";
  }
}

const RUNNING_STATUSES = ["running", "waiting_model", "waiting_tool", "waiting_document"];

/** Keep explicit titles and task goals, then summarize the user's first instruction. */
export function snapshotTaskTitle(
  snapshot: Pick<AgentSessionSnapshot, "conversation" | "messages">,
): string | undefined {
  const { conversation } = snapshot;
  if (conversation.titleSource === "manual") return conversation.title;
  const goal = conversation.agentStatus?.goal.trim();
  if (goal) return goal;
  const first = snapshot.messages.find(
    (message) => message.role === "user" && message.content.trim(),
  );
  const text = first?.content.replace(/\s+/g, " ").trim();
  if (!text)
    return conversation.titleSource && conversation.titleSource !== "default"
      ? conversation.title
      : undefined;
  const characters = Array.from(text);
  return characters.length > 20 ? `${characters.slice(0, 20).join("")}…` : text;
}

/** One row per conversation (latest run) and no empty never-started drafts. */
export function visibleTaskRuns(
  runs: AgentRun[],
  titles: ReadonlyMap<string, string>,
  selectedId?: string,
): AgentRun[] {
  const latest = new Map<string, AgentRun>();
  for (const run of runs) {
    const current = latest.get(run.conversationId);
    if (!current || run.updatedAt >= current.updatedAt) latest.set(run.conversationId, run);
  }
  return [...latest.values()]
    .filter((run) => run.status !== "created" || titles.has(run.id) || run.id === selectedId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function RunsView({
  initialRuns = [],
  runSource,
  agentSource,
  requestedRunId,
  onNewTask,
  onFocusTarget,
  onOpenConversation,
}: {
  initialRuns?: AgentRun[];
  runSource?: BrowserRunSource;
  agentSource?: Pick<AgentSource, "get"> &
    Partial<Pick<AgentSource, "getPendingApproval" | "resolveApproval" | "reportApprovalView">>;
  requestedRunId?: AgentRun["id"];
  onNewTask?: () => void | Promise<void>;
  onFocusTarget?: (run: AgentRun) => void | Promise<void>;
  onOpenConversation?: (run: AgentRun) => void | Promise<void>;
}) {
  const [runs, setRuns] = useState(initialRuns);
  const [selectedId, setSelectedId] = useState(initialRuns[0]?.id);
  const [messages, setMessages] = useState<CanonicalMessage[]>([]);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [approvalError, setApprovalError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [siteFilter, setSiteFilter] = useState("");
  useEffect(() => {
    if (requestedRunId) setSelectedId(requestedRunId);
  }, [requestedRunId]);
  useEffect(() => {
    const source = runSource ?? (initialRuns.length === 0 ? chromeBrowserRunSource : undefined);
    if (!source) return;
    let active = true;
    const applySnapshot = (snapshot: AgentRun) => {
      if (!active) return;
      setRuns((current) => mergeRunSnapshot(current, snapshot));
      setSelectedId((current) => current ?? snapshot.id);
    };
    const unsubscribe = source.subscribe(applySnapshot);
    void source
      .list()
      .then((loaded) => {
        if (!active) return;
        setRuns((current) => loaded.reduce(mergeRunSnapshot, current));
        setSelectedId((current) => current ?? loaded[0]?.id);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [initialRuns.length, runSource]);
  const allVisibleRuns = useMemo(
    () => visibleTaskRuns(runs, titles, selectedId),
    [runs, titles, selectedId],
  );
  // Round 2: one list across all sites, with a site filter (trusted extension page only).
  const sites = useMemo(
    () => [...new Set(allVisibleRuns.map((run) => runHost(run)).filter(Boolean))].sort(),
    [allVisibleRuns],
  );
  const visibleRuns = useMemo(
    () =>
      siteFilter ? allVisibleRuns.filter((run) => runHost(run) === siteFilter) : allVisibleRuns,
    [allVisibleRuns, siteFilter],
  );
  const selected = runs.find((run) => run.id === selectedId) ?? visibleRuns[0] ?? runs[0];
  const selectedRunId = useRef(selected?.id);
  selectedRunId.current = selected?.id;
  useEffect(() => {
    if (selected?.target?.tabId === undefined) return;
    const report = () => {
      const conversationIds = document.hidden ? [] : [selected.conversationId];
      void chromeExtensionSource
        .reportVisibleConversations?.(conversationIds, selected.target?.tabId)
        ?.catch(() => undefined);
    };
    document.addEventListener("visibilitychange", report);
    report();
    const heartbeat = window.setInterval(report, 20_000);
    return () => {
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", report);
      void chromeExtensionSource
        .reportVisibleConversations?.([], selected.target?.tabId)
        ?.catch(() => undefined);
    };
  }, [selected?.conversationId, selected?.target?.tabId]);
  const conversationSource = useMemo(
    () =>
      agentSource ??
      (typeof chrome === "undefined"
        ? undefined
        : createChromeAgentSource(selected?.target?.tabId)),
    [agentSource, selected?.target?.tabId],
  );
  useEffect(() => {
    if (!selected || !conversationSource) {
      setMessages([]);
      return;
    }
    let active = true;
    void conversationSource
      .get(selected.id)
      .then((snapshot) => {
        if (active) setMessages(snapshot?.messages ?? []);
      })
      .catch(() => {
        if (active) setMessages([]);
      });
    return () => {
      active = false;
    };
  }, [conversationSource, selected]);
  useEffect(() => {
    if (!selected || !conversationSource?.getPendingApproval) {
      setPendingApproval(undefined);
      return;
    }
    let active = true;
    void conversationSource
      .getPendingApproval(selected.id)
      .then((call) => {
        if (active) setPendingApproval(call);
      })
      .catch(() => {
        if (active) setPendingApproval(undefined);
      });
    return () => {
      active = false;
    };
  }, [conversationSource, selected]);
  const titleKey = runs.map((run) => `${run.id}:${run.revision}`).join(",");
  const [pageTitles, setPageTitles] = useState<ReadonlyMap<string, { url: string; title: string }>>(
    new Map(),
  );
  useEffect(() => {
    void titleKey;
    if (typeof chrome === "undefined" || !chrome.tabs?.get) return;
    let active = true;
    void Promise.all(
      runs.map(async (run) => {
        if (!run.target?.url) return undefined;
        try {
          const tab = await chrome.tabs.get(run.target.tabId);
          // A tab may have navigated since the task was created; don't use its new title.
          if (tab.url !== run.target.url || !tab.title?.trim()) return undefined;
          return [run.id, { url: run.target.url, title: tab.title.trim() }] as const;
        } catch {
          return undefined;
        }
      }),
    ).then((entries) => {
      if (active) setPageTitles(new Map(entries.filter((entry) => entry !== undefined)));
    });
    return () => {
      active = false;
    };
  }, [runs, titleKey]);
  const displayTitles = useMemo(() => {
    const result = new Map(titles);
    for (const run of runs) {
      const page = pageTitles.get(run.id);
      if (!result.has(run.id) && page && page.url === run.target?.url)
        result.set(run.id, page.title);
    }
    return result;
  }, [pageTitles, runs, titles]);
  useEffect(() => {
    void titleKey; // Refresh generated titles when the visible run revisions advance.
    const list = (conversationSource as Partial<Pick<AgentSource, "list">> | undefined)?.list;
    if (!list) return;
    let active = true;
    void list()
      .then((snapshots) => {
        if (!active) return;
        const next = new Map<string, string>();
        for (const snapshot of snapshots) {
          const title = snapshotTaskTitle(snapshot);
          if (title) next.set(snapshot.run.id, title);
        }
        setTitles(next);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [conversationSource, titleKey]);
  // Counts follow the visible list (latest run per conversation) so stale runs don't inflate 运行中.
  const counts = useMemo(
    () => ({
      running: visibleRuns.filter((run) => RUNNING_STATUSES.includes(run.status)).length,
      uncertain: visibleRuns.filter((run) => run.status === "uncertain").length,
      paused: visibleRuns.filter((run) => run.status === "paused").length,
      done: visibleRuns.filter((run) => ["completed", "failed", "aborted"].includes(run.status))
        .length,
    }),
    [visibleRuns],
  );
  const conversationApprovalView = useConversationApprovalView(
    conversationSource,
    (selected?.source ?? "user") === "user" ? selected?.conversationId : undefined,
  );
  const resolveApproval = (decision: "approve" | "reject", scope?: ApprovalScope) => {
    if (!selected || !conversationSource?.resolveApproval) return;
    const runId = selected.id,
      callId = pendingApproval?.id;
    setApprovalError(undefined);
    void conversationSource
      .resolveApproval(
        selected.id,
        decision,
        pendingApproval
          ? {
              callId: pendingApproval.id,
              ...(scope === "conversation" && conversationApprovalView !== undefined
                ? { conversationViewId: conversationApprovalView }
                : {}),
            }
          : undefined,
      )
      .then(() => setPendingApproval((current) => (current?.id === callId ? undefined : current)))
      .catch((error: unknown) =>
        selectedRunId.current === runId
          ? setApprovalError(error instanceof Error ? error.message : "无法处理此操作")
          : undefined,
      );
  };
  const runCommand = (
    command: (() => void | Promise<void>) | undefined,
    fallbackMessage: string,
  ) => {
    if (!command) return;
    setActionError(undefined);
    void Promise.resolve()
      .then(command)
      .catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : fallbackMessage),
      );
  };
  return (
    <main className="wa-surface wa-side-panel">
      <header className="wa-surface-bar">
        <h1>浏览器任务</h1>
        <button
          type="button"
          aria-label="新建浏览器任务"
          title="新建任务"
          onClick={() => runCommand(onNewTask, "无法在当前网页打开 Agent")}
        >
          <Plus aria-hidden="true" />
        </button>
      </header>
      {allVisibleRuns.length > 0 ? (
        <div className="wa-run-summary">
          <span>运行中 {counts.running}</span>
          <span>需要确认 {counts.uncertain}</span>
          <span>已暂停 {counts.paused}</span>
          <span>已结束 {counts.done}</span>
        </div>
      ) : null}
      {sites.length > 1 ? (
        <label className="wa-run-site-filter" htmlFor="wa-run-site-filter">
          <span>站点</span>
          <Select
            id="wa-run-site-filter"
            aria-label="按站点筛选任务"
            value={siteFilter}
            onChange={(value) => setSiteFilter(value)}
          >
            <option value="">全部站点（{allVisibleRuns.length}）</option>
            {sites.map((site) => (
              <option key={site} value={site}>
                {site}（{allVisibleRuns.filter((run) => runHost(run) === site).length}）
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      {actionError ? (
        <p className="wa-supervisor-error" role="alert">
          {actionError}
        </p>
      ) : null}
      {visibleRuns.length === 0 ? (
        <div className="wa-run-placeholder">
          <PanelLeft aria-hidden="true" />
          <p>{siteFilter ? "当前站点暂无任务" : "暂无浏览器任务"}</p>
          <p>在侧栏开始新对话，任务进度和结果会保留在这里。</p>
          <button type="button" onClick={() => runCommand(onNewTask, "无法新建任务")}>
            开始新任务
          </button>
        </div>
      ) : (
        <div className="wa-task-layout">
          <nav aria-label="运行列表">
            <RunList
              runs={visibleRuns}
              titles={displayTitles}
              {...(selected ? { selectedId: selected.id } : {})}
              onSelect={(run) => setSelectedId(run.id)}
            />
          </nav>
          <section className="wa-run-detail">
            {selected ? (
              <>
                <header>
                  <div>
                    <h2>{displayTitles.get(selected.id) ?? "未命名任务"}</h2>
                    <span>
                      {runStatusLabel(selected.status)}
                      {selected.target ? ` · Tab ${selected.target.tabId}` : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="聚焦目标网页"
                    title="聚焦目标网页"
                    onClick={() => runCommand(() => onFocusTarget?.(selected), "无法聚焦目标网页")}
                  >
                    <ExternalLink aria-hidden="true" size={16} />
                  </button>
                </header>
                {onOpenConversation ? (
                  <button
                    type="button"
                    onClick={() => runCommand(() => onOpenConversation(selected), "无法打开会话")}
                  >
                    在对话中打开
                  </button>
                ) : null}
                <dl>
                  <div className="wa-run-fact">
                    <dt>目标</dt>
                    <dd>{selected.target?.url ?? "等待用户选择网页"}</dd>
                  </div>
                  <div className="wa-run-fact">
                    <dt>模式</dt>
                    <dd>
                      {selected.mode === "autonomous"
                        ? "自动执行"
                        : selected.mode === "read_only"
                          ? "只读"
                          : "按需确认"}
                    </dd>
                  </div>
                </dl>
                {pendingApproval ? (
                  <ApprovalPrompt
                    call={pendingApproval}
                    allowConversation={conversationApprovalView !== undefined}
                    messages={messages}
                    error={approvalError}
                    onResolve={resolveApproval}
                  />
                ) : null}
                {messages.length > 0 ? (
                  <MessageList
                    messages={messages}
                    onUserInputChange={(snapshot) => {
                      if (
                        selectedRunId.current !== selected.id ||
                        selected.conversationId !== snapshot.conversation.id
                      )
                        return;
                      setMessages(snapshot.messages);
                      setRuns((current) => mergeRunSnapshot(current, snapshot.run));
                      setSelectedId(snapshot.run.id);
                    }}
                  />
                ) : (
                  <div className="wa-run-placeholder">
                    <PanelLeft aria-hidden="true" />
                    <p>这个任务还没有会话内容。</p>
                  </div>
                )}
              </>
            ) : (
              <div className="wa-run-placeholder">
                <PanelLeft aria-hidden="true" />
                <p>暂无运行记录。</p>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

export function SidePanelApp({
  intentSource,
  browserActions = chromeSidePanelBrowserActions,
  chatProps,
}: {
  intentSource?: SidePanelIntentSource;
  browserActions?: SidePanelBrowserActions;
  chatProps?: SidePanelChatProps;
}) {
  const [intent, setIntent] = useState<SidePanelIntent>();
  const [requestedView, setRequestedView] = useState<ExtensionView>();
  const [settingsFocus, setSettingsFocus] = useState<"model" | "page-source">("model");
  const [chatRequest, setChatRequest] = useState<SidePanelChatRequest>();
  const [readinessRevision, setReadinessRevision] = useState(0);
  const nextChatRequest = useRef(0);
  useEffect(() => {
    const source =
      intentSource ?? (typeof chrome === "undefined" ? undefined : chromeSidePanelIntentSource);
    if (!source) return;
    let active = true;
    const applyIntent = (nextIntent: SidePanelIntent) => {
      if (!active) return;
      setRequestedView(undefined);
      setIntent(nextIntent);
    };
    const unsubscribe = source.subscribe(applyIntent);
    void source.consume().then((pendingIntent) => {
      if (pendingIntent) applyIntent(pendingIntent);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [intentSource]);

  return (
    <ExtensionShell
      defaultView="chat"
      {...((requestedView ?? intent?.view) === undefined
        ? {}
        : { requestedView: (requestedView ?? intent?.view) as ExtensionView })}
      onViewChange={(view) => {
        setRequestedView(undefined);
        if (view === "chat") setReadinessRevision((current) => current + 1);
      }}
      renderSettings={(close) => (
        <OptionsApp surface="sidepanel" focus={settingsFocus} onClose={close} />
      )}
      chat={
        typeof chrome === "undefined" && !chatProps ? undefined : (
          <SidePanelChat
            {...chatProps}
            {...(chatRequest ? { request: chatRequest } : {})}
            readinessRevision={readinessRevision}
            onActivateChat={() => setRequestedView("chat")}
            onOpenSettings={() => {
              setSettingsFocus("model");
              setRequestedView("settings");
            }}
          />
        )
      }
      runs={
        <RunsView
          {...(intent?.runId === undefined ? {} : { requestedRunId: intent.runId })}
          onNewTask={() => {
            setChatRequest({ kind: "new", requestId: ++nextChatRequest.current });
            setRequestedView("chat");
          }}
          onOpenConversation={(run) => {
            setChatRequest({ kind: "open", requestId: ++nextChatRequest.current, run });
            setRequestedView("chat");
          }}
          onFocusTarget={(run) => browserActions.focusRunTarget(run)}
        />
      }
      source={
        <PageSourceView
          onOpenSettings={() => {
            setSettingsFocus("page-source");
            setRequestedView("settings");
          }}
        />
      }
    />
  );
}
