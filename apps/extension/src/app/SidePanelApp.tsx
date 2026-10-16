import type { AgentRun, CanonicalMessage, ToolCall } from "@web-assist/contracts";
import { ExternalLink, PanelLeft, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type AgentSource, chromeAgentSource } from "../features/agent/source";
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
import { SidePanelChat } from "../features/sidepanel/SidePanelChat";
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
import { ExtensionShell, type ExtensionView } from "./ExtensionShell";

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
    Partial<Pick<AgentSource, "getPendingApproval" | "resolveApproval" | "reportApprovalView">>;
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
                      ? "自动执行"
                      : selected.mode === "read_only"
                        ? "只读"
                        : "智能保护"}
                  </dd>
                </div>
                <div className="wa-run-fact">
                  <dt>审计序号</dt>
                  <dd>{selected.eventSequence}</dd>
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
  const [requestedView, setRequestedView] = useState<ExtensionView>();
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
      onViewChange={() => setRequestedView(undefined)}
      chat={
        typeof chrome === "undefined" ? undefined : (
          <SidePanelChat onOpenSettings={() => setRequestedView("settings")} />
        )
      }
      runs={
        <RunsView
          {...(intent?.runId === undefined ? {} : { requestedRunId: intent.runId })}
          onNewTask={() => browserActions.openPageAgent()}
          onFocusTarget={(run) => browserActions.focusRunTarget(run)}
        />
      }
      source={<PageSourceView />}
    />
  );
}
