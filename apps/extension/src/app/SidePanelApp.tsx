import type { AgentRun, CanonicalMessage, ToolCall } from "@web-assist/contracts";
import { AlertTriangle, ExternalLink, PanelLeft, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type AgentSource, chromeAgentSource } from "../features/agent/source";
import { MessageList } from "../features/chat/MessageList";
import { RunList, runStatusLabel } from "../features/runs/RunList";
import {
  type BrowserRunSource,
  chromeBrowserRunSource,
  mergeRunSnapshot,
} from "../features/runs/source";
import {
  chromeSidePanelBrowserActions,
  type SidePanelBrowserActions,
} from "../platform/side-panel-actions";
import {
  chromeSidePanelIntentSource,
  type SidePanelIntent,
  type SidePanelIntentSource,
} from "../platform/side-panel-intent";
import { ExtensionShell } from "./ExtensionShell";

export function RunsView({
  initialRuns = [],
  runSource,
  agentSource,
  requestedRunId,
  onNewTask,
  onFocusTarget,
}: {
  initialRuns?: AgentRun[];
  runSource?: BrowserRunSource;
  agentSource?: Pick<AgentSource, "get"> &
    Partial<Pick<AgentSource, "getPendingApproval" | "resolveApproval">>;
  requestedRunId?: AgentRun["id"];
  onNewTask?: () => void | Promise<void>;
  onFocusTarget?: (run: AgentRun) => void | Promise<void>;
}) {
  const [runs, setRuns] = useState(initialRuns);
  const [selectedId, setSelectedId] = useState(initialRuns[0]?.id);
  const [messages, setMessages] = useState<CanonicalMessage[]>([]);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [approvalError, setApprovalError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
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
  const selected = runs.find((run) => run.id === selectedId) ?? runs[0];
  const conversationSource =
    agentSource ?? (typeof chrome === "undefined" ? undefined : chromeAgentSource);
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
  const counts = useMemo(
    () => ({
      running: runs.filter((run) =>
        ["running", "waiting_model", "waiting_tool", "waiting_document"].includes(run.status),
      ).length,
      uncertain: runs.filter((run) => run.status === "uncertain").length,
      paused: runs.filter((run) => run.status === "paused").length,
      done: runs.filter((run) => ["completed", "failed", "aborted"].includes(run.status)).length,
    }),
    [runs],
  );
  const resolveApproval = (decision: "approve" | "reject") => {
    if (!selected || !conversationSource?.resolveApproval) return;
    setApprovalError(undefined);
    void conversationSource
      .resolveApproval(selected.id, decision)
      .then(() => setPendingApproval(undefined))
      .catch((error: unknown) =>
        setApprovalError(error instanceof Error ? error.message : "无法处理此操作"),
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
        <div>
          <span>WEB ASSIST / SUPERVISOR</span>
          <h1>浏览器任务</h1>
        </div>
        <button
          type="button"
          aria-label="新建浏览器任务"
          title="新建任务"
          onClick={() => runCommand(onNewTask, "无法在当前网页打开 Agent")}
        >
          <Plus aria-hidden="true" />
        </button>
      </header>
      <div className="wa-run-summary">
        <span>运行中 {counts.running}</span>
        <span>需要确认 {counts.uncertain}</span>
        <span>已暂停 {counts.paused}</span>
        <span>已结束 {counts.done}</span>
      </div>
      {actionError ? (
        <p className="wa-supervisor-error" role="alert">
          {actionError}
        </p>
      ) : null}
      <div className="wa-task-layout">
        <nav aria-label="运行列表">
          <RunList
            runs={runs}
            {...(selected ? { selectedId: selected.id } : {})}
            onSelect={(run) => setSelectedId(run.id)}
          />
        </nav>
        <section className="wa-run-detail">
          {selected ? (
            <>
              <header>
                <div>
                  <span>{selected.target ? `Tab ${selected.target.tabId}` : "未绑定 Tab"}</span>
                  <h2>{runStatusLabel(selected.status)}</h2>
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
              <dl>
                <div className="wa-run-fact">
                  <dt>目标</dt>
                  <dd>{selected.target?.url ?? "等待用户选择网页"}</dd>
                </div>
                <div className="wa-run-fact">
                  <dt>模式</dt>
                  <dd>
                    {selected.mode === "autonomous"
                      ? "自主"
                      : selected.mode === "full-control"
                        ? "全权"
                        : "观察"}
                  </dd>
                </div>
                <div className="wa-run-fact">
                  <dt>审计序号</dt>
                  <dd>{selected.eventSequence}</dd>
                </div>
              </dl>
              {pendingApproval ? (
                <section className="wa-approval-prompt" aria-labelledby="approval-title">
                  <AlertTriangle aria-hidden="true" />
                  <div>
                    <h3 id="approval-title">需要批准的操作</h3>
                    <strong>{pendingApproval.name}</strong>
                    <p>
                      {pendingApproval.capability.risk} · {pendingApproval.capability.effect} · 当前
                      Run 与站点
                    </p>
                    <pre>{JSON.stringify(pendingApproval.arguments, null, 2)}</pre>
                    {approvalError ? <p role="alert">{approvalError}</p> : null}
                    <div className="wa-approval-actions">
                      <button type="button" onClick={() => resolveApproval("reject")}>
                        拒绝
                      </button>
                      <button type="button" onClick={() => resolveApproval("approve")}>
                        批准并继续
                      </button>
                    </div>
                  </div>
                </section>
              ) : null}
              {messages.length > 0 ? (
                <MessageList messages={messages} />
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
    </main>
  );
}

export function SidePanelApp({
  intentSource,
  browserActions = chromeSidePanelBrowserActions,
}: {
  intentSource?: SidePanelIntentSource;
  browserActions?: SidePanelBrowserActions;
}) {
  const [intent, setIntent] = useState<SidePanelIntent>();
  useEffect(() => {
    const source =
      intentSource ?? (typeof chrome === "undefined" ? undefined : chromeSidePanelIntentSource);
    if (!source) return;
    let active = true;
    const applyIntent = (nextIntent: SidePanelIntent) => {
      if (active) setIntent(nextIntent);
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
      {...(intent?.view === undefined ? {} : { requestedView: intent.view })}
      runs={
        <RunsView
          {...(intent?.runId === undefined ? {} : { requestedRunId: intent.runId })}
          onNewTask={() => browserActions.openPageAgent()}
          onFocusTarget={(run) => browserActions.focusRunTarget(run)}
        />
      }
    />
  );
}
