import {
  type AgentRun,
  type AgentSessionSnapshot,
  type ArtifactId,
  type CanonicalMessage,
  type ConversationDraft,
  type ConversationId,
  createId,
  type QueuedInstruction,
} from "@duoflow/contracts";
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { type AgentSource, createChromeAgentSource } from "../agent/source";
import type { ConversationDraftController } from "../chat/draft-controller";
import type { Toast } from "../notifications/page-toasts";
import type { ApprovalScope } from "../tools/approval-scope";
import { type ActiveTabSource, type FollowedTab, lookupLiveTab } from "./active-tab";
import {
  errorText,
  isSavedPageAvailable,
  isStaleRunConflictError,
  isTargetUnavailableError,
  sameOrigin,
  sameTab,
  unavailablePageHint,
} from "./sidepanel-chat-helpers";

export type ClosedTabRecoveryState =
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
    };

export interface UseSidePanelChatActionsOptions {
  hasChrome: boolean;
  agentSource: AgentSource | undefined;
  tabSource: ActiveTabSource | undefined;
  source: AgentSource | undefined;
  activeSource: AgentSource | undefined;
  historySource: AgentSource | undefined;
  session: AgentSessionSnapshot | undefined;
  sessionRef: MutableRefObject<AgentSessionSnapshot | undefined>;
  setSession: Dispatch<SetStateAction<AgentSessionSnapshot | undefined>>;
  targetRef: MutableRefObject<FollowedTab | undefined>;
  tabRef: MutableRefObject<FollowedTab | undefined>;
  browsedTabRef: MutableRefObject<FollowedTab | undefined>;
  conversationRef: MutableRefObject<ConversationId>;
  currentReadVersion: MutableRefObject<number>;
  editorStatus: MutableRefObject<{ busy: boolean; readOnly: boolean }>;
  toastPush: MutableRefObject<((toast: Omit<Toast, "id">) => void) | undefined>;
  draftController: ConversationDraftController;
  closedTabRecovery: ClosedTabRecoveryState | undefined;
  setClosedTabRecovery: Dispatch<SetStateAction<ClosedTabRecoveryState | undefined>>;
  setError: Dispatch<SetStateAction<string | undefined>>;
  setTab: Dispatch<SetStateAction<FollowedTab | undefined>>;
  setLoadRequest: Dispatch<
    SetStateAction<{ tabId: number; runId?: AgentRun["id"]; empty?: true } | undefined>
  >;
  getOpenedHistory: () => ConversationId | undefined;
  setOpenedHistory: (value: ConversationId | undefined) => void;
  rememberRun: (runId: AgentRun["id"], tabId?: number, convId?: ConversationId) => void;
  replaceHistoryEntry: (snapshot: AgentSessionSnapshot) => void;
  resolveLiveBrowsedTab: () => Promise<FollowedTab | undefined>;
  syncLatestConversationRun: (conversationId: ConversationId) => Promise<void>;
  onSend: (
    draft: ConversationDraft,
    relatedPages?: Array<{ title: string; url: string; text: string }>,
  ) => Promise<boolean>;
  pendingApproval: AgentSessionSnapshot["run"]["activeToolCallId"] extends unknown
    ? import("@duoflow/contracts").ToolCall | undefined
    : never;
  setPendingApproval: Dispatch<SetStateAction<import("@duoflow/contracts").ToolCall | undefined>>;
  setApprovalError: Dispatch<SetStateAction<string | undefined>>;
  approvalView: string | undefined;
}

export function useSidePanelChatActions({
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
}: UseSidePanelChatActionsOptions) {
  const { t } = useI18n();
  const [queued, setQueued] = useState<QueuedInstruction[]>([]);
  const [runningQueued, setRunningQueued] = useState(false);
  const runningQueuedRef = useRef(false);
  const queueLoadVersionRef = useRef(0);
  const [pendingSteers, setPendingSteers] = useState<
    Array<{ id: string; runId: AgentRun["id"]; text: string; baseUserCount: number }>
  >([]);
  const queueRunId = session?.run.id;
  const sessionStatus = session?.run.status;
  const sessionConversationRevision = session?.conversation.revision;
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
    const version = ++queueLoadVersionRef.current;
    if (!queueRunId || !activeSource) {
      setQueued((current) => (current.length === 0 ? current : []));
      return;
    }
    const targetRunId = queueRunId;
    void Promise.resolve()
      .then(() => activeSource.listQueue(targetRunId))
      .then((items) => {
        if (queueLoadVersionRef.current !== version) return;
        const next = Array.isArray(items) ? items : [];
        setQueued((current) => (current.length === 0 && next.length === 0 ? current : next));
      })
      .catch(() => undefined);
  }, [activeSource, queueRunId]);

  useEffect(() => {
    void sessionStatus;
    void sessionConversationRevision;
    reloadQueue();
  }, [reloadQueue, sessionStatus, sessionConversationRevision]);

  const run = useCallback(
    (action: () => Promise<unknown>, fallback: string) => {
      setError(undefined);
      void action().catch((cause: unknown) => {
        if (isStaleRunConflictError(cause) && sessionRef.current) {
          void syncLatestConversationRun(sessionRef.current.conversation.id);
        }
        setError(errorText(cause, fallback, t));
      });
    },
    [sessionRef, setError, syncLatestConversationRun, t],
  );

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
      browsedTabRef,
      currentReadVersion,
      getOpenedHistory,
      hasChrome,
      historySource,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
      sessionRef,
      setClosedTabRecovery,
      setError,
      setLoadRequest,
      setOpenedHistory,
      setSession,
      setTab,
      source,
      syncLatestConversationRun,
      t,
      tabRef,
      tabSource,
      targetRef,
    ],
  );

  const executeRunQueued = useCallback(
    async (runId: AgentRun["id"], mode: "auto" | "current" | "unbound" = "auto"): Promise<void> => {
      if (runningQueuedRef.current) return;
      runningQueuedRef.current = true;
      setRunningQueued(true);
      try {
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
          runSource =
            !agentSource && hasChrome ? createChromeAgentSource(liveTab.id) : activeSource;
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
          reloadQueue();
          setError(errorText(cause, t("chat.error.runQueued"), t));
        }
      } finally {
        runningQueuedRef.current = false;
        setRunningQueued(false);
      }
    },
    [
      activeSource,
      agentSource,
      currentReadVersion,
      hasChrome,
      historySource,
      reloadQueue,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
      sessionRef,
      setClosedTabRecovery,
      setError,
      setLoadRequest,
      setOpenedHistory,
      setSession,
      setTab,
      t,
      tabSource,
      targetRef,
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
    [closedTabRecovery, executeRestart, executeRunQueued, sessionRef, setClosedTabRecovery],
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

  return {
    queued,
    runningQueued,
    pendingSteers,
    setPendingSteers,
    reloadQueue,
    executeRestart,
    executeRunQueued,
    handleClosedTabRecovery,
    sendRunInstruction,
    queueAction,
    resolveApproval,
    run,
  };
}
