import type {
  AgentRun,
  AgentSessionSnapshot,
  CanonicalMessage,
  RuntimeTask,
  ToolCall,
} from "@duoflow/contracts";
import { ExternalLink, MoreHorizontal, PanelLeft, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Select } from "../../platform/ui/Select";
import { Delegation } from "../a2a/Delegation";
import { HostedTasks } from "../a2a/HostedTasks";
import { type AgentSource, createChromeAgentSource } from "../agent/source";
import { ApprovalPrompt } from "../chat/ApprovalPrompt";
import { displayConversationTitle } from "../chat/display-title";
import { useConversationApprovalView } from "../chat/use-conversation-approval-view";
import type { RuntimeTaskSource } from "../runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../runtime/source";
import { chromeExtensionSource } from "../shell/source";
import type { ApprovalScope } from "../tools/approval-scope";
import { PersistentTaskList } from "./PersistentTaskList";
import { RunList, runStatusLabel } from "./RunList";
import type { TaskRelations } from "./relations";
import { type BrowserRunSource, chromeBrowserRunSource, mergeRunSnapshot } from "./source";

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
  if (
    (conversation.titleSource === "manual" || conversation.titleSource === "auto") &&
    conversation.title.trim()
  ) {
    return conversation.title;
  }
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
    .sort((a, b) => {
      if (a.status === "uncertain" && b.status !== "uncertain") return -1;
      if (b.status === "uncertain" && a.status !== "uncertain") return 1;
      return b.updatedAt - a.updatedAt;
    });
}

function runElapsedLabel(
  run: AgentRun,
  messages: readonly CanonicalMessage[],
  isZh = true,
): string {
  const ended = ["completed", "failed", "aborted"].includes(run.status);
  const recorded = ended
    ? messages.findLast(
        (message) => message.role === "assistant" && message.runDurationMs !== undefined,
      )?.runDurationMs
    : undefined;
  const startedAt =
    messages.findLast((message) => message.role === "user")?.createdAt ?? run.createdAt;
  const ms = Math.max(0, recorded ?? (ended ? run.updatedAt : Date.now()) - startedAt);
  const elapsed = Math.floor(ms / 1000);
  if (elapsed < 1) return isZh ? "不到 1 秒" : "<1s";
  if (elapsed < 60) return isZh ? `${elapsed} 秒` : `${elapsed}s`;
  return isZh
    ? `${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒`
    : `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`;
}

function statusFilterLabel(filter: string, isZh = true): string {
  if (filter === "uncertain") return isZh ? "需确认" : "Needs confirmation";
  if (filter === "running") return isZh ? "运行中" : "Running";
  if (filter === "persistent") return isZh ? "持久" : "Scheduled";
  if (filter === "paused") return isZh ? "已暂停" : "Paused";
  if (filter === "done") return isZh ? "已结束" : "Completed";
  return isZh ? "全部" : "All";
}

export function RunsView({
  initialRuns = [],
  runSource,
  agentSource,
  requestedRunId,
  runtimeTaskSource = chromeRuntimeTaskSource,
  onNewTask,
  onFocusTarget,
  onOpenConversation,
  onStop,
}: {
  initialRuns?: AgentRun[];
  runSource?: BrowserRunSource;
  agentSource?: Pick<AgentSource, "get"> &
    Partial<
      Pick<AgentSource, "getPendingApproval" | "resolveApproval" | "reportApprovalView" | "stop">
    >;
  requestedRunId?: AgentRun["id"];
  runtimeTaskSource?: RuntimeTaskSource;
  onNewTask?: () => void | Promise<void>;
  onFocusTarget?: (run: AgentRun) => void | Promise<void>;
  onOpenConversation?: (run: AgentRun) => void | Promise<void>;
  onStop?: (run: AgentRun) => void | Promise<void>;
}) {
  const { locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [runtimeTasks, setRuntimeTasks] = useState<RuntimeTask[]>([]);
  const [runtimeError, setRuntimeError] = useState<string>();
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void runtimeTaskSource
        .list()
        .then((tasks) => {
          if (active) {
            setRuntimeTasks(tasks);
            setRuntimeError(undefined);
          }
        })
        .catch(() => {
          if (active) setRuntimeError("无法读取持久任务");
        });
    };
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [runtimeTaskSource]);
  const [runs, setRuns] = useState(initialRuns);
  const [relations, setRelations] = useState<TaskRelations>({ children: [], research: [] });
  const [relationError, setRelationError] = useState(false);
  useEffect(() => {
    const source =
      runSource ??
      (initialRuns.length === 0 && typeof chrome !== "undefined"
        ? chromeBrowserRunSource
        : undefined);
    if (!source?.relations) return;
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (busy || !source.relations) return;
      busy = true;
      try {
        const data = await source.relations();
        if (active) {
          setRelations(data);
          setRelationError(false);
        }
      } catch {
        if (active) setRelationError(true);
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [runSource, initialRuns.length]);
  const [selectedId, setSelectedId] = useState(initialRuns[0]?.id);
  const [messages, setMessages] = useState<CanonicalMessage[]>([]);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [approvalError, setApprovalError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [siteFilter, setSiteFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "uncertain" | "running" | "persistent" | "paused" | "done" | "attention" | "research" | ""
  >("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [summaryLong, setSummaryLong] = useState(false);
  const summaryText = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (requestedRunId) {
      setSelectedId(requestedRunId);
      setDetailOpen(true);
    }
  }, [requestedRunId]);

  useEffect(() => {
    if (selectedId !== undefined) setSummaryExpanded(false);
  }, [selectedId]);

  useEffect(() => {
    const source = runSource ?? (initialRuns.length === 0 ? chromeBrowserRunSource : undefined);
    if (!source) return;
    let active = true;
    const pendingSnapshots = new Map<AgentRun["id"], AgentRun>();
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flushPending = () => {
      flushTimer = undefined;
      if (!active || pendingSnapshots.size === 0) return;
      const batch = [...pendingSnapshots.values()];
      pendingSnapshots.clear();
      setRuns((current) => batch.reduce(mergeRunSnapshot, current));
      setSelectedId((current) => current ?? batch[0]?.id);
    };
    const applySnapshot = (snapshot: AgentRun) => {
      if (!active) return;
      if (flushTimer === undefined) {
        setRuns((current) => mergeRunSnapshot(current, snapshot));
        setSelectedId((current) => current ?? snapshot.id);
        flushTimer = setTimeout(flushPending, 250);
        return;
      }
      const existing = pendingSnapshots.get(snapshot.id);
      if (!existing || snapshot.revision >= existing.revision) {
        pendingSnapshots.set(snapshot.id, snapshot);
      }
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
      if (flushTimer !== undefined) clearTimeout(flushTimer);
      unsubscribe();
    };
  }, [initialRuns.length, runSource]);

  const allVisibleRuns = useMemo(
    () =>
      visibleTaskRuns([...runs, ...relations.children.map((item) => item.run)], titles, selectedId),
    [runs, relations, titles, selectedId],
  );

  // Round 2: one list across all sites, with a site filter (trusted extension page only).
  const sites = useMemo(
    () => [...new Set(allVisibleRuns.map((run) => runHost(run)).filter(Boolean))].sort(),
    [allVisibleRuns],
  );

  const runsMatchingSite = useMemo(
    () =>
      siteFilter ? allVisibleRuns.filter((run) => runHost(run) === siteFilter) : allVisibleRuns,
    [allVisibleRuns, siteFilter],
  );

  const counts = useMemo(
    () => ({
      attention: runsMatchingSite.filter(
        (run) => run.status === "paused" || run.status === "uncertain",
      ).length,
      uncertain: runsMatchingSite.filter((run) => run.status === "uncertain").length,
      running: runsMatchingSite.filter((run) => RUNNING_STATUSES.includes(run.status)).length,
      paused: runsMatchingSite.filter((run) => run.status === "paused").length,
      done: runsMatchingSite.filter((run) =>
        ["completed", "failed", "aborted"].includes(run.status),
      ).length,
      total: runsMatchingSite.length,
    }),
    [runsMatchingSite],
  );

  const visibleRuns = useMemo(() => {
    if (statusFilter === "attention")
      return runsMatchingSite.filter(
        (run) => run.status === "paused" || run.status === "uncertain",
      );
    if (statusFilter === "persistent" || statusFilter === "research") return [];
    if (!statusFilter) return runsMatchingSite;
    if (statusFilter === "uncertain") {
      return runsMatchingSite.filter((run) => run.status === "uncertain");
    }
    if (statusFilter === "running") {
      return runsMatchingSite.filter((run) => RUNNING_STATUSES.includes(run.status));
    }
    if (statusFilter === "paused") {
      return runsMatchingSite.filter((run) => run.status === "paused");
    }
    if (statusFilter === "done") {
      return runsMatchingSite.filter((run) =>
        ["completed", "failed", "aborted"].includes(run.status),
      );
    }
    return runsMatchingSite;
  }, [runsMatchingSite, statusFilter]);

  const selected = visibleRuns.find((run) => run.id === selectedId) ?? visibleRuns[0];
  const selectedRunId = useRef(selected?.id);
  selectedRunId.current = selected?.id;

  const lastAssistantMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg && msg.role === "assistant" && msg.content?.trim()) {
        return msg;
      }
    }
    return undefined;
  }, [messages]);

  useEffect(() => {
    const node = summaryText.current;
    if (!node || !lastAssistantMessage) return;
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight) || 18;
      setSummaryLong(node.scrollHeight > lineHeight * 6 + 1);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [lastAssistantMessage]);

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

  const activeSelectedRunId = selected?.id;
  const activeSelectedRevision = selected?.revision;
  const activeSelectedStatus = selected?.status;
  const activeSelectedActivityPhase = selected?.activity?.phase;

  useEffect(() => {
    if (!activeSelectedRunId || !conversationSource) {
      setMessages([]);
      return;
    }
    void activeSelectedRevision;
    let active = true;
    void conversationSource
      .get(activeSelectedRunId)
      .then((snapshot) => {
        if (active) setMessages(snapshot?.messages ?? []);
      })
      .catch(() => {
        if (active) setMessages([]);
      });
    return () => {
      active = false;
    };
  }, [conversationSource, activeSelectedRunId, activeSelectedRevision]);

  useEffect(() => {
    if (!activeSelectedRunId || !conversationSource?.getPendingApproval) {
      setPendingApproval(undefined);
      return;
    }
    setPendingApproval(undefined);
    setApprovalError(undefined);
    void activeSelectedStatus;
    void activeSelectedActivityPhase;
    let active = true;
    void conversationSource
      .getPendingApproval(activeSelectedRunId)
      .then((call) => {
        if (active) setPendingApproval(call);
      })
      .catch(() => {
        if (active) setPendingApproval(undefined);
      });
    return () => {
      active = false;
    };
  }, [conversationSource, activeSelectedRunId, activeSelectedStatus, activeSelectedActivityPhase]);

  const titleKey = runs.map((run) => `${run.id}:${run.status}:${run.target?.url ?? ""}`).join(",");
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
    const result = new Map([...titles].map(([id, title]) => [id, displayConversationTitle(title)]));
    // Page titles only fill the task that belongs to the page currently shown.
    // A cross-site row keeps its own title, or "未命名任务" when it has none.
    for (const run of runs) {
      const page = pageTitles.get(run.id);
      if (!result.has(run.id) && page && page.url === run.target?.url)
        result.set(run.id, displayConversationTitle(page.title));
    }
    return result;
  }, [pageTitles, runs, titles]);

  useEffect(() => {
    void titleKey; // Refresh generated titles when the visible run revisions advance.
    const listTitles = (
      conversationSource as Partial<Pick<AgentSource, "listTaskTitles" | "list">> | undefined
    )?.listTaskTitles;
    const list = (conversationSource as Partial<Pick<AgentSource, "list">> | undefined)?.list;
    if (!listTitles && !list) return;
    let active = true;
    const apply = (entries: Array<{ runId: string; title?: string }>) => {
      if (!active) return;
      const next = new Map<string, string>();
      for (const entry of entries) {
        if (entry.title) next.set(entry.runId, entry.title);
      }
      setTitles(next);
    };
    if (listTitles) {
      void listTitles()
        .then(apply)
        .catch(() => undefined);
    } else if (list) {
      void list()
        .then((snapshots) =>
          apply(
            snapshots.flatMap((snapshot) => {
              const title = snapshotTaskTitle(snapshot);
              return title ? [{ runId: snapshot.run.id, title }] : [];
            }),
          ),
        )
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [conversationSource, titleKey]);

  const conversationApprovalView = useConversationApprovalView(
    conversationSource,
    (selected?.source ?? "user") === "user" ? selected?.conversationId : undefined,
  );

  const resolveApproval = (decision: "approve" | "reject", scope?: ApprovalScope) => {
    if (!selected || !conversationSource?.resolveApproval || pendingApproval?.runId !== selected.id)
      return;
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

  const hasSelectedPendingApproval = Boolean(
    pendingApproval && selected && pendingApproval.runId === selected.id,
  );
  const prioritizeDetailFirst = Boolean(selected && (detailOpen || hasSelectedPendingApproval));

  const detailScrollKey = prioritizeDetailFirst
    ? `${selected?.id ?? ""}:${pendingApproval?.id ?? ""}`
    : "";

  useEffect(() => {
    if (!detailScrollKey) return;
    detailRef.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }, [detailScrollKey]);

  const taskListNav = (
    <nav aria-label={L("运行列表", "Task list")}>
      {([false, true] as const).map((ended) => {
        const group = visibleRuns.filter(
          (run) => ["completed", "failed", "aborted"].includes(run.status) === ended,
        );
        return group.length ? (
          <section key={String(ended)}>
            <h2 className="wa-r11-group">
              {ended ? L("已结束", "Completed") : L("进行中", "In progress")}
            </h2>
            <RunList
              {...(!ended && !statusFilter
                ? {
                    afterFirst: (
                      <PersistentTaskList
                        tasks={runtimeTasks}
                        onTasksChange={setRuntimeTasks}
                        embedded
                        {...(runtimeTaskSource ? { source: runtimeTaskSource } : {})}
                        runs={runs}
                        {...(onOpenConversation ? { onOpenConversation } : {})}
                      />
                    ),
                  }
                : {})}
              runs={group}
              titles={displayTitles}
              {...(selected ? { selectedId: selected.id } : {})}
              onSelect={(run) => {
                setSelectedId(run.id);
                setDetailOpen(true);
              }}
            />
          </section>
        ) : null;
      })}
    </nav>
  );

  return (
    <main className="wa-surface wa-side-panel wa-r11-tasks">
      <h1 className="wa-sr-only">{L("浏览器任务", "Browser tasks")}</h1>
      {typeof chrome !== "undefined" && chrome.runtime?.id ? (
        <>
          <Delegation />
          <HostedTasks />
        </>
      ) : null}
      <div
        className="wa-run-summary"
        role="toolbar"
        aria-label={L("按状态筛选", "Filter by status")}
      >
        {(
          [
            ["", L("全部", "All")],
            ["running", L("运行中", "Running")],
            ["attention", L("待处理", "Review")],
            ["research", L("子代理", "Subagents")],
            ["persistent", L("持久", "Scheduled")],
            ["done", L("已结束", "Completed")],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            hidden={
              (value === "attention" && !counts.attention && statusFilter !== value) ||
              (value === "research" && !relations.research.length && statusFilter !== value)
            }
            type="button"
            className={`wa-run-chip ${statusFilter === value ? "is-active" : ""}`}
            aria-pressed={statusFilter === value}
            onClick={() => setStatusFilter(value)}
          >
            {label}
            {value === ""
              ? ` ${runsMatchingSite.length}`
              : value === "attention"
                ? ` ${counts.attention}`
                : value === "research"
                  ? ` ${relations.research.length}`
                  : value === "running"
                    ? ` ${counts.running}`
                    : value === "persistent"
                      ? ` ${runtimeTasks.length}`
                      : value === "done"
                        ? ` ${counts.done}`
                        : ""}
          </button>
        ))}
      </div>
      {relationError ? (
        <p role="alert">{L("无法读取子任务", "Unable to load child tasks")}</p>
      ) : null}
      {statusFilter === "research" && relations.research.length === 0 ? (
        <p>{L("暂无研究子代理", "No research subagents")}</p>
      ) : null}
      {statusFilter === "research" ? (
        <ol className="wa-run-list">
          {relations.research.map((item) => {
            const parent = allVisibleRuns.find(
              (run) => run.id === item.parentRunId || run.conversationId === item.conversationId,
            );
            return (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={!parent}
                  onClick={() => {
                    if (parent) {
                      setStatusFilter("");
                      setSiteFilter("");
                      setSelectedId(parent.id);
                      setDetailOpen(true);
                    }
                  }}
                >
                  <span className="wa-run-copy">
                    <strong>{item.title}</strong>
                    <small>
                      {parent
                        ? (displayTitles.get(parent.id) ?? L("查看父任务", "View parent"))
                        : L("父任务不可用", "Parent unavailable")}
                    </small>
                  </span>
                  <span className="wa-r11-status">
                    {isZh
                      ? {
                          running: "运行中",
                          interrupted: "已中断",
                          partial: "部分完成",
                          completed: "已完成",
                          failed: "失败",
                          cancelled: "已取消",
                        }[item.status]
                      : item.status}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      ) : null}
      {statusFilter === "persistent" ||
      (statusFilter === "" &&
        !visibleRuns.some((run) => !["completed", "failed", "aborted"].includes(run.status))) ? (
        <PersistentTaskList
          tasks={runtimeTasks}
          onTasksChange={setRuntimeTasks}
          {...(runtimeTaskSource ? { source: runtimeTaskSource } : {})}
          runs={runs}
          {...(onOpenConversation ? { onOpenConversation } : {})}
        />
      ) : null}
      {runtimeError || actionError ? (
        <div className="wa-supervisor-error" role="alert">
          {runtimeError ? <p>{runtimeError}</p> : null}
          {actionError ? <p>{actionError}</p> : null}
        </div>
      ) : null}
      {statusFilter === "persistent" ||
      statusFilter === "research" ? null : allVisibleRuns.length === 0 ? (
        <div className="wa-run-placeholder">
          <PanelLeft aria-hidden="true" />
          <p>{L("还没有浏览器任务", "No browser tasks yet")}</p>
          <p>
            {L(
              "在任意网页的对话中让 Agent 动手（填表、抓取、监控），进度和结果会出现在这里。",
              "Ask the Agent to take action on any webpage (fill forms, extract data, monitor changes). Progress and results appear here.",
            )}
          </p>
          <button
            type="button"
            className="wa-run-primary"
            onClick={() =>
              runCommand(
                onNewTask,
                L("无法在当前网页打开 Agent", "Unable to open Agent on the current page"),
              )
            }
          >
            {L("在当前网页开始", "Start on current page")}
          </button>
        </div>
      ) : visibleRuns.length === 0 ? (
        <div className="wa-run-placeholder">
          <PanelLeft aria-hidden="true" />
          <p>
            {statusFilter
              ? isZh
                ? `没有『${statusFilterLabel(statusFilter, true)}』的任务`
                : `No "${statusFilterLabel(statusFilter, false)}" tasks`
              : siteFilter
                ? L("当前站点暂无任务", "No tasks on this site")
                : L("没有符合条件的任务", "No matching tasks")}
          </p>
          <button
            type="button"
            className="wa-run-secondary"
            onClick={() => {
              setStatusFilter("");
              setSiteFilter("");
            }}
          >
            {L("查看全部", "Show all")}
          </button>
        </div>
      ) : (
        <div
          className={`wa-task-layout ${detailOpen && selected ? "is-detail-view" : ""} ${hasSelectedPendingApproval ? "has-pending-approval" : ""}`}
        >
          {prioritizeDetailFirst ? null : taskListNav}
          <section ref={detailRef} className="wa-run-detail">
            {selected ? (
              <>
                <button
                  type="button"
                  className="wa-run-back-button"
                  onClick={() => setDetailOpen(false)}
                >
                  {L("‹ 全部任务", "‹ All tasks")}
                </button>
                <header>
                  <h2
                    aria-label={displayTitles.get(selected.id) ?? L("未命名任务", "Untitled task")}
                  >
                    {runStatusLabel(selected.status)} ·{" "}
                    <span>
                      {displayTitles.get(selected.id) ?? L("未命名任务", "Untitled task")}
                    </span>
                  </h2>
                </header>
                {pendingApproval && pendingApproval.runId === selected.id ? (
                  <ApprovalPrompt
                    call={pendingApproval}
                    allowConversation={conversationApprovalView !== undefined}
                    messages={messages}
                    error={approvalError}
                    onResolve={resolveApproval}
                  />
                ) : null}
                <div className="wa-r11-detail-card">
                  {" "}
                  <dl>
                    <div className="wa-run-fact">
                      <dt>{L("目标", "Target")}</dt>
                      <dd title={selected.target?.url ?? ""}>
                        {selected.target?.url ??
                          (["completed", "failed", "aborted", "uncertain"].includes(selected.status)
                            ? L("未绑定网页", "No linked page")
                            : L("等待用户选择网页", "Waiting for target page"))}
                      </dd>
                    </div>
                    <div className="wa-run-fact">
                      <dt>{L("模式", "Mode")}</dt>
                      <dd>
                        {selected.mode === "autonomous"
                          ? L("自动执行", "Autonomous")
                          : selected.mode === "read_only"
                            ? L("只读", "Read-only")
                            : L("按需确认", "Ask when needed")}
                        {isZh
                          ? ` · 已运行 ${runElapsedLabel(selected, messages, true)}`
                          : ` · Elapsed ${runElapsedLabel(selected, messages, false)}`}
                      </dd>
                    </div>
                  </dl>{" "}
                  <div className="wa-run-actions">
                    {relations.children.map(({ run, parentRunId }) => {
                      const parent = selected.id === run.id;
                      if (!parent && selected.id !== parentRunId) return null;
                      const related = allVisibleRuns.find(
                        (other) => other.id === (parent ? parentRunId : run.id),
                      );
                      return related ? (
                        <button
                          type="button"
                          key={run.id}
                          onClick={() => {
                            setStatusFilter("");
                            setSiteFilter("");
                            setSelectedId(related.id);
                          }}
                        >
                          {parent ? L("父任务", "Parent") : L("子任务", "Child")} ·{" "}
                          {runHost(related) || L("对话", "Chat")}
                        </button>
                      ) : null;
                    })}
                    {relations.research.some((item) => item.parentRunId === selected.id) ? (
                      <button type="button" onClick={() => setStatusFilter("research")}>
                        {L("研究子代理", "Research subagents")}
                      </button>
                    ) : null}
                    {onOpenConversation ? (
                      <button
                        type="button"
                        className="wa-run-primary"
                        aria-label={L("在对话中打开", "Open in chat")}
                        onClick={() =>
                          runCommand(
                            () => onOpenConversation(selected),
                            L("无法打开会话", "Unable to open chat"),
                          )
                        }
                      >
                        <ExternalLink aria-hidden="true" size={14} /> {L("打开会话", "Open chat")}
                      </button>
                    ) : null}

                    {RUNNING_STATUSES.includes(selected.status) ? (
                      <button
                        type="button"
                        className="wa-run-secondary is-danger"
                        aria-label={L("停止", "Stop")}
                        onClick={() =>
                          runCommand(
                            () =>
                              onStop ? onStop(selected) : conversationSource?.stop?.(selected.id),
                            L("无法停止任务", "Unable to stop task"),
                          )
                        }
                      >
                        {L("停止任务", "Stop task")}
                      </button>
                    ) : null}
                  </div>
                </div>
                <details className="wa-r11-task-more">
                  <summary
                    aria-label={L("更多任务操作与筛选", "More task actions & filters")}
                    data-tip={L("更多任务操作与筛选", "More task actions & filters")}
                  >
                    <MoreHorizontal aria-hidden="true" size={16} />
                  </summary>
                  <button
                    type="button"
                    className="wa-run-secondary"
                    aria-label={L("聚焦目标网页", "Focus target page")}
                    onClick={() =>
                      runCommand(
                        () => onFocusTarget?.(selected),
                        L("无法聚焦目标网页", "Unable to focus target page"),
                      )
                    }
                  >
                    <ExternalLink aria-hidden="true" size={14} />
                    <span>{L("聚焦网页", "Focus page")}</span>
                  </button>
                  <header className="wa-surface-bar">
                    <span>{L("浏览器任务", "Browser tasks")}</span>
                    <button
                      type="button"
                      className="wa-run-icon-button"
                      aria-label={L("新建浏览器任务", "New browser task")}
                      data-tip={L("新建任务", "New task")}
                      onClick={() =>
                        runCommand(
                          onNewTask,
                          L("无法在当前网页打开 Agent", "Unable to open Agent on current page"),
                        )
                      }
                    >
                      <Plus aria-hidden="true" />
                    </button>
                  </header>{" "}
                  <details className="wa-run-extra-filters">
                    <summary>{L("更多筛选", "More filters")}</summary>
                    <button
                      type="button"
                      className={`${counts.uncertain > 0 ? "is-highlight" : ""} ${statusFilter === "uncertain" ? "is-active" : ""}`}
                      aria-pressed={statusFilter === "uncertain"}
                      onClick={() => setStatusFilter("uncertain")}
                    >
                      {L("需确认", "Needs review")} {counts.uncertain}
                    </button>
                    <button
                      type="button"
                      aria-pressed={statusFilter === "paused"}
                      onClick={() => setStatusFilter("paused")}
                    >
                      {L("已暂停", "Paused")} {counts.paused}
                    </button>
                  </details>
                  {sites.length > 1 ? (
                    <label className="wa-run-site-filter" htmlFor="wa-run-site-filter">
                      <span>{L("站点", "Site")}</span>
                      <Select
                        id="wa-run-site-filter"
                        aria-label={L("按站点筛选任务", "Filter tasks by site")}
                        value={siteFilter}
                        onChange={(value) => setSiteFilter(value)}
                      >
                        <option value="">
                          {isZh
                            ? `全部站点（${allVisibleRuns.length}）`
                            : `All sites (${allVisibleRuns.length})`}
                        </option>
                        {sites.map((site) => (
                          <option key={site} value={site}>
                            {isZh
                              ? `${site}（${allVisibleRuns.filter((run) => runHost(run) === site).length}）`
                              : `${site} (${allVisibleRuns.filter((run) => runHost(run) === site).length})`}
                          </option>
                        ))}
                      </Select>
                    </label>
                  ) : null}
                  <details className="wa-run-result-summary">
                    <summary>{L("结果摘要", "Result summary")}</summary>
                    {lastAssistantMessage ? (
                      <>
                        <div
                          ref={summaryText}
                          className={`wa-run-summary-text ${summaryExpanded ? "is-expanded" : ""}`}
                        >
                          {lastAssistantMessage.content}
                        </div>
                        {summaryLong ? (
                          <button
                            type="button"
                            className="wa-run-text-toggle"
                            onClick={() => setSummaryExpanded((c) => !c)}
                          >
                            {summaryExpanded ? L("收起", "Show less") : L("展开全文", "Show more")}
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <div className="wa-run-empty-summary">
                        <p>{L("这个任务还没有输出。", "This task has no output yet.")}</p>
                      </div>
                    )}
                  </details>
                </details>
              </>
            ) : (
              <div className="wa-run-placeholder">
                <PanelLeft aria-hidden="true" />
                <p>{L("暂无运行记录。", "No task runs yet.")}</p>
              </div>
            )}
          </section>
          {prioritizeDetailFirst ? taskListNav : null}
        </div>
      )}
    </main>
  );
}
