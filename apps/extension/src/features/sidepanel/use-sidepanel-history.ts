import type { AgentSessionSnapshot, ConversationId } from "@duoflow/contracts";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { ActiveBackgroundTabTask, AgentSource } from "../agent/source";
import { mergeSnapshotIntoList, mergeSnapshotLists } from "../chat/session-snapshots";
import { historySourceLabel } from "./sidepanel-chat-helpers";
import {
  isActiveBackgroundStatus,
  readStoredUnreadCompleted,
  writeStoredUnreadCompleted,
} from "./unread-completed";

export function useSidePanelHistory({
  historySource,
  session,
  sessionRef,
  draftIdRef,
}: {
  historySource: AgentSource | undefined;
  session: AgentSessionSnapshot | undefined;
  sessionRef: RefObject<AgentSessionSnapshot | undefined>;
  draftIdRef: RefObject<ConversationId>;
}) {
  const { t } = useI18n();
  const [history, setHistory] = useState<AgentSessionSnapshot[]>([]);
  const [historyStatus, setHistoryStatus] = useState<"loading" | "ready" | "error">("loading");
  const [unreadCompleted, setUnreadCompleted] =
    useState<Record<string, string>>(readStoredUnreadCompleted);
  const knownActiveConversationsRef = useRef<Set<string>>(new Set());
  const historyReadVersion = useRef(0);
  const openedHistory = useRef<ConversationId | undefined>(undefined);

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
        sourceLabel: historySourceLabel(
          conversation.siteOrigin ?? r.target?.url,
          t,
          conversation.origin,
        ),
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

  const [backgroundTabTasks, setBackgroundTabTasks] = useState<ActiveBackgroundTabTask[]>([]);
  const backgroundVersion = useRef(0);
  const refreshBackgroundTabTasks = useCallback(() => {
    const loader = historySource?.listBackgroundTabTasks;
    if (!loader) return;
    const version = ++backgroundVersion.current;
    void loader()
      .then((tasks) => {
        if (version === backgroundVersion.current) setBackgroundTabTasks(tasks);
      })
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
    if (!historySource?.listBackgroundTabTasks) return;
    // Idle side panels receive run transitions through the existing snapshot port.
    // Avoid waking a dormant MV3 worker solely to check an empty list.
    const timer = shouldPoll
      ? window.setInterval(() => {
          if (!document.hidden) refreshBackgroundTabTasks();
        }, 3_000)
      : undefined;
    const visible = () => {
      if (!document.hidden) refreshBackgroundTabTasks();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      backgroundVersion.current++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [backgroundTabTasks.length, refreshBackgroundTabTasks, session?.run.status, historySource]);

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
  }, [
    clearConversationUnreadCompleted,
    draftIdRef,
    historySource,
    markConversationUnreadCompleted,
    sessionRef,
  ]);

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
          existing.conversation.pinnedAt === summary.conversation.pinnedAt &&
          existing.conversation.revision === summary.conversation.revision &&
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

  const getOpenedHistory = useCallback(() => openedHistory.current, []);
  const setOpenedHistory = useCallback((id: ConversationId | undefined) => {
    openedHistory.current = id;
  }, []);
  const trackKnownActive = useCallback((conversationId: string) => {
    knownActiveConversationsRef.current.add(conversationId);
  }, []);
  const consumeKnownActive = useCallback(
    (conversationId: string) => knownActiveConversationsRef.current.delete(conversationId),
    [],
  );

  return {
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
  };
}
