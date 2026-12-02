import { conversationActivityLabels, deriveConversationActivity } from "@duoflow/agent-core";
import {
  type AgentRun,
  type AgentTaskError,
  type CanonicalMessage,
  type ConversationActivityState,
  MAX_PINNED_CONVERSATIONS,
  type RunStatus,
  type RuntimeTask,
} from "@duoflow/contracts";
import {
  Activity,
  ArrowLeft,
  Check,
  Clock3,
  Download,
  Eye,
  FileText,
  Pencil,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { deepActiveElement } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { ClipLibrary } from "../research/ClipLibrary";
import type { ClipEntry, ClipFilterState } from "../research/clips";
import { runtimeTaskStatusLabel } from "../runtime/RuntimeTasksView";
import { ActionMenu } from "./ActionMenu";
import { DuoFlowIcon } from "./DuoFlowIcon";
import { displayConversationTitle } from "./display-title";
import { RequestPreview } from "./RequestPreview";
import "./sidepanel-menus.css";

export interface ConversationListItem {
  runId: AgentRun["id"];
  conversationId?: string;
  title: string;
  sourceLabel?: string;
  status: RunStatus;
  createdAt?: number;
  updatedAt: number;
  lastUserMessageAt?: number;
  pinnedAt?: number;
  activity?: ConversationActivityState;
  messages?: CanonicalMessage[];
  hasMessages?: boolean;
  queueCount?: number;
  fileCount?: number;
  storageStatus?: "saved" | "dirty" | "saving";
  taskError?: AgentTaskError;
  recoveryPending?: boolean;
  unreadCompleted?: boolean;
}

export interface ConversationMenuProps {
  sidepanel?: boolean;
  triggerLabel?: string;
  closeRequest?: number;
  openRequest?: number;
  onNewConversation?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onOpenTasks?: (() => void) | undefined;
  onOpenHistory?: (() => void) | undefined;
  onSearchHistory?:
    | ((query: string) => Promise<
        Array<{
          runId: AgentRun["id"];
          messageId?: CanonicalMessage["id"] | undefined;
          snippet: string;
        }>
      >)
    | undefined;
  historyStatus?: "loading" | "ready" | "error" | undefined;
  conversations: ConversationListItem[];
  activeRunId?: string | undefined;
  onStartTrajectoryRecording?: ((runId: AgentRun["id"]) => Promise<boolean> | boolean) | undefined;
  onPreviewLatestRequest?: ((runId: AgentRun["id"]) => Promise<{ record: unknown }>) | undefined;
  onExportLatestRequest?:
    | ((runId: AgentRun["id"]) => Promise<{ messageCount: number }>)
    | undefined;
  onExportTrajectory?: ((runId: AgentRun["id"]) => Promise<{ traceCount: number }>) | undefined;
  onManageTrajectory?: ((conversationId?: string) => void) | undefined;
  onSelect?: ((runId: AgentRun["id"], messageId?: CanonicalMessage["id"]) => void) | undefined;
  onRename?: ((runId: AgentRun["id"], title: string) => void) | undefined;
  onPin?: ((runId: AgentRun["id"], pinned: boolean) => void) | undefined;
  onDelete?: ((runId: AgentRun["id"]) => void) | undefined;
  onStop?: ((runId: AgentRun["id"]) => void) | undefined;
  onRunQueued?: ((runId: AgentRun["id"]) => void) | undefined;
  onRetryTask?: ((runId: AgentRun["id"], messageId: CanonicalMessage["id"]) => void) | undefined;
  onRetrySave?: ((runId: AgentRun["id"]) => void) | undefined;
  onDismissTaskError?: ((runId: AgentRun["id"]) => void) | undefined;
  onResolveRecovery?: ((runId: AgentRun["id"], decision: "resume" | "discard") => void) | undefined;
  runtimeTasks?: RuntimeTask[];
  onDisableRuntimeTask?: ((id: RuntimeTask["id"]) => void) | undefined;
  clipEntries?: readonly ClipEntry[];
  onLocateClip?: ((entry: ClipEntry) => void) | undefined;
  onEditClipAnnotation?: ((entry: ClipEntry) => void) | undefined;
  onCycleClipColor?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipTranslation?: ((entry: ClipEntry) => void) | undefined;
  onRetranslateClip?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipConversation?: ((entry: ClipEntry) => void) | undefined;
  onDeleteClip?: ((entry: ClipEntry) => void) | undefined;
}

interface ConversationSearchResult {
  conversation: ConversationListItem;
  snippet: string;
  messageId?: CanonicalMessage["id"] | undefined;
}

interface TaskConversationItem {
  conversation: ConversationListItem;
  recoveryPending: boolean;
  taskError?: AgentTaskError | undefined;
  activity?: ReturnType<typeof deriveConversationActivity> | undefined;
}

const activeStatuses: RunStatus[] = [
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
];
const conversationListBatchSize = 100;

export const ConversationMenu = memo(function ConversationMenu({
  sidepanel = false,
  triggerLabel = "工作台",
  closeRequest = 0,
  openRequest = 0,
  onNewConversation,
  onOpenSettings,
  onOpenTasks,
  onOpenHistory,
  onSearchHistory,
  historyStatus,
  conversations,
  activeRunId,
  onStartTrajectoryRecording,
  onExportTrajectory,
  onExportLatestRequest,
  onPreviewLatestRequest,
  onManageTrajectory,
  onSelect,
  onRename,
  onPin,
  onDelete,
  onStop,
  onRunQueued,
  onRetryTask,
  onRetrySave,
  onDismissTaskError,
  onResolveRecovery,
  runtimeTasks = [],
  onDisableRuntimeTask,
  clipEntries = [],
  onLocateClip,
  onEditClipAnnotation,
  onCycleClipColor,
  onOpenClipTranslation,
  onRetranslateClip,
  onOpenClipConversation,
  onDeleteClip,
}: ConversationMenuProps) {
  const [open, setOpen] = useState(false);
  // The overlay belongs to this tab: close it when the user switches away so it
  // never lingers (stale) when they come back.
  useEffect(() => {
    if (!open) return;
    const close = () => {
      if (document.visibilityState === "hidden") setOpen(false);
    };
    document.addEventListener("visibilitychange", close);
    return () => document.removeEventListener("visibilitychange", close);
  }, [open]);
  const [view, setView] = useState<"conversations" | "clips" | "tasks">("conversations");
  const [conversationQuery, setConversationQuery] = useState("");
  const [conversationStatus, setConversationStatus] = useState<
    "all" | "running" | "completed" | "unsaved"
  >("all");
  const [conversationSearchState, setConversationSearchState] = useState<{
    query: string;
    results: ConversationSearchResult[];
    searching: boolean;
  }>({ query: "", results: [], searching: false });
  const [conversationListLimit, setConversationListLimit] = useState(conversationListBatchSize);
  const [clipState, setClipState] = useState<ClipFilterState>({
    scope: "page",
    kind: "all",
    query: "",
  });
  const [renamingId, setRenamingId] = useState<string>();
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string>();
  const [trajectoryBusy, setTrajectoryBusy] = useState<"start" | "export">();
  const [trajectoryRecordingRunId, setTrajectoryRecordingRunId] = useState<string>();
  const [trajectoryMessage, setTrajectoryMessage] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useManagedDialog<HTMLDivElement>(
    () => setOpen(false),
    ".wa-conversation-search",
    {
      enabled: open,
    },
  );

  useEffect(() => {
    if (closeRequest > 0) setOpen(false);
  }, [closeRequest]);
  useEffect(() => {
    if (openRequest > 0) setOpen(true);
  }, [openRequest]);
  useEffect(() => {
    if (open && view === "conversations") onOpenHistory?.();
  }, [open, view, onOpenHistory]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      if (
        !event.composedPath().includes(root) &&
        !event
          .composedPath()
          .some((node) => node instanceof HTMLElement && node.hasAttribute("data-action-menu"))
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  // The hook owns the ref lifecycle; opening is the render signal that makes the node available.
  // View changes keep focus on the selected tab, so content search does not steal it afterward.
  // biome-ignore lint/correctness/useExhaustiveDependencies: menuRef is populated after this render.
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const active = deepActiveElement(menu?.ownerDocument ?? document);
    if (menu && active instanceof Node && menu.contains(active)) return;
    const target =
      view === "clips"
        ? (menu?.querySelector<HTMLElement>(".wa-clip-search") ??
          menu?.querySelector<HTMLElement>(".wa-clip-action"))
        : view === "tasks"
          ? menu?.querySelector<HTMLElement>(".wa-task-action")
          : menu?.querySelector<HTMLElement>(".wa-conversation-search");
    (target ?? menu?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
  }, [open]);

  const normalizedConversationQuery = conversationQuery.trim().toLocaleLowerCase();
  useEffect(() => {
    setConversationListLimit(conversationListBatchSize);
    if (!open || view !== "conversations") {
      setConversationSearchState({
        query: "",
        results: [],
        searching: false,
      });
      return;
    }

    const matchesStatus = (conversation: ConversationListItem) =>
      conversationStatus === "all" ||
      (conversationStatus === "running" && activeStatuses.includes(conversation.status)) ||
      (conversationStatus === "completed" && conversation.status === "completed") ||
      (conversationStatus === "unsaved" &&
        (conversation.storageStatus === "dirty" || conversation.storageStatus === "saving"));
    const candidates = conversations.filter(matchesStatus);
    if (!normalizedConversationQuery) {
      setConversationSearchState({
        query: "",
        results: candidates.map((conversation) => ({ conversation, snippet: "" })),
        searching: false,
      });
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const results: ConversationSearchResult[] = [];
    setConversationSearchState({
      query: normalizedConversationQuery,
      results: [],
      searching: true,
    });

    timer = setTimeout(() => {
      void (async () => {
        if (onSearchHistory) {
          try {
            const remoteHits = await onSearchHistory(normalizedConversationQuery);
            if (cancelled) return;
            const candidatesByRunId = new Map(
              candidates.map((conversation) => [conversation.runId, conversation]),
            );
            const matchedRunIds = new Set<string>();
            for (const hit of remoteHits) {
              const conversation = candidatesByRunId.get(hit.runId);
              if (!conversation || matchedRunIds.has(hit.runId)) continue;
              matchedRunIds.add(hit.runId);
              results.push({
                conversation,
                ...(hit.messageId === undefined ? {} : { messageId: hit.messageId }),
                snippet: hit.snippet,
              });
            }
            if (!cancelled) {
              setConversationSearchState({
                query: normalizedConversationQuery,
                results,
                searching: false,
              });
            }
            return;
          } catch {
            if (cancelled) return;
            // Fall through to local metadata/message scan when remote search is unavailable.
          }
        }
        for (let index = 0; index < candidates.length; index++) {
          if (cancelled) return;
          const conversation = candidates[index];
          if (!conversation) continue;
          if (
            [conversation.title, conversation.sourceLabel].some((label) =>
              label?.toLocaleLowerCase().includes(normalizedConversationQuery),
            )
          ) {
            results.push({ conversation, snippet: "" });
          } else {
            for (const message of conversation.messages ?? []) {
              if (message.role !== "user" && message.role !== "assistant") continue;
              const text = message.content.replace(/\s+/gu, " ").trim();
              const matchIndex = text.toLocaleLowerCase().indexOf(normalizedConversationQuery);
              if (matchIndex < 0) continue;
              const start = Math.max(0, matchIndex - 14);
              const end = Math.min(
                text.length,
                matchIndex + normalizedConversationQuery.length + 48,
              );
              results.push({
                conversation,
                messageId: message.id,
                snippet: `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`,
              });
              break;
            }
          }

          if ((index + 1) % 12 === 0) {
            setConversationSearchState({
              query: normalizedConversationQuery,
              results: [...results],
              searching: true,
            });
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }

        if (!cancelled) {
          setConversationSearchState({
            query: normalizedConversationQuery,
            results,
            searching: false,
          });
        }
      })();
    }, 180);

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [conversations, conversationStatus, normalizedConversationQuery, onSearchHistory, open, view]);

  const visibleConversations = useMemo<ConversationSearchResult[]>(() => {
    if (!open) return [];
    return normalizedConversationQuery
      ? conversationSearchState.query === normalizedConversationQuery
        ? conversationSearchState.results
        : []
      : conversations
          .filter((conversation) => !isEmptyDraftConversation(conversation, activeRunId))
          .filter(
            (conversation) =>
              conversationStatus === "all" ||
              (conversationStatus === "running" && activeStatuses.includes(conversation.status)) ||
              (conversationStatus === "completed" && conversation.status === "completed") ||
              (conversationStatus === "unsaved" &&
                (conversation.storageStatus === "dirty" ||
                  conversation.storageStatus === "saving")),
          )
          .map((conversation) => ({ conversation, snippet: "" }));
  }, [
    open,
    normalizedConversationQuery,
    conversationSearchState,
    conversations,
    activeRunId,
    conversationStatus,
  ]);
  const conversationSearchPending =
    normalizedConversationQuery &&
    (conversationSearchState.query !== normalizedConversationQuery ||
      conversationSearchState.searching);
  const pagedConversations = useMemo(
    () => (open ? visibleConversations.slice(0, conversationListLimit) : []),
    [open, visibleConversations, conversationListLimit],
  );
  const pinnedCount = useMemo(
    () => conversations.filter((conversation) => conversation.pinnedAt !== undefined).length,
    [conversations],
  );
  const { t, formatDay } = useI18n();
  // Side panel history groups rows by calendar day so each header can stick inside its own group;
  // one sticky header at the top of the whole list would end up layered over the next day's.
  // Pinned conversations get their own dedicated sticky group at the very top.
  const historyRenderGroups = useMemo(() => {
    const groups: Array<{
      key: string;
      day: string | null;
      pinned?: boolean;
      items: typeof pagedConversations;
    }> = [];
    if (!open) return groups;
    if (sidepanel) {
      const pinnedItems = pagedConversations.filter(
        (item) => item.conversation.pinnedAt !== undefined,
      );
      const unpinnedItems = pagedConversations.filter(
        (item) => item.conversation.pinnedAt === undefined,
      );
      if (pinnedItems.length > 0) {
        groups.push({
          key: "__pinned__",
          day: t("history.pinnedGroup", {
            count: pinnedCount,
            max: MAX_PINNED_CONVERSATIONS,
          }),
          pinned: true,
          items: pinnedItems,
        });
      }
      const dayNow = Date.now();
      for (const item of unpinnedItems) {
        const day = formatDay(
          item.conversation.lastUserMessageAt ??
            item.conversation.createdAt ??
            item.conversation.updatedAt,
          dayNow,
        );
        const current = groups[groups.length - 1];
        if (current && !current.pinned && current.day === day) current.items.push(item);
        else groups.push({ key: day, day, items: [item] });
      }
    } else {
      groups.push({ key: "ungrouped", day: null, items: pagedConversations });
    }
    return groups;
  }, [formatDay, open, pagedConversations, pinnedCount, sidepanel, t]);
  const taskConversations = useMemo(() => {
    if (!open) return [];
    return conversations.flatMap<TaskConversationItem>((conversation) => {
      if (conversation.recoveryPending) {
        return [
          {
            conversation,
            recoveryPending: true,
            taskError: undefined,
            activity: undefined,
          },
        ];
      }
      if (conversation.taskError) {
        return [
          {
            conversation,
            recoveryPending: false,
            taskError: conversation.taskError,
            activity: undefined,
          },
        ];
      }
      if (conversation.activity) {
        const activity = deriveConversationActivity({ activity: conversation.activity });
        return activity.active
          ? [{ conversation, activity, recoveryPending: false, taskError: undefined }]
          : [];
      }
      if (activeStatuses.includes(conversation.status)) {
        const phase =
          conversation.status === "waiting_model"
            ? "requesting"
            : conversation.status === "waiting_tool"
              ? "tool"
              : conversation.status === "waiting_document"
                ? "waiting"
                : "streaming";
        return [
          {
            conversation,
            recoveryPending: false,
            taskError: undefined,
            activity: deriveConversationActivity({
              activity: { phase, detail: "", startedAt: conversation.updatedAt },
            }),
          },
        ];
      }
      if ((conversation.queueCount ?? 0) > 0) {
        return [
          {
            conversation,
            recoveryPending: false,
            taskError: undefined,
            activity: deriveConversationActivity({ queuedCount: conversation.queueCount ?? 0 }),
          },
        ];
      }
      return [];
    });
  }, [open, conversations]);
  const selectedConversation = useMemo(
    () =>
      open ? conversations.find((conversation) => conversation.runId === activeRunId) : undefined,
    [open, conversations, activeRunId],
  );
  const selectedRunActive =
    selectedConversation !== undefined && activeStatuses.includes(selectedConversation.status);

  const startSelectedTrajectory = async () => {
    if (!selectedConversation || !onStartTrajectoryRecording || trajectoryBusy) return;
    setTrajectoryBusy("start");
    setTrajectoryMessage("");
    try {
      const started = await onStartTrajectoryRecording(selectedConversation.runId);
      if (started) {
        setTrajectoryRecordingRunId(selectedConversation.runId);
        setTrajectoryMessage("已开始记录当前运行");
      } else {
        setTrajectoryMessage("未开始记录，请确认轨迹已启用且会话仍在运行");
      }
    } catch (error) {
      setTrajectoryMessage(error instanceof Error ? error.message : "开始记录失败");
    } finally {
      setTrajectoryBusy(undefined);
    }
  };

  const exportSelectedTrajectory = async () => {
    if (!selectedConversation || !onExportTrajectory || trajectoryBusy) return;
    setTrajectoryBusy("export");
    setTrajectoryMessage("");
    try {
      const result = await onExportTrajectory(selectedConversation.runId);
      setTrajectoryMessage(`已导出 ${result.traceCount} 条轨迹`);
    } catch (error) {
      setTrajectoryMessage(error instanceof Error ? error.message : "会话轨迹导出失败");
    } finally {
      setTrajectoryBusy(undefined);
    }
  };
  const [preview, setPreview] = useState<{ record: unknown }>();
  const [requestBusyId, setRequestBusyId] = useState<string>();
  const exportLatestRequest = async (conversation: ConversationListItem) => {
    if (!onExportLatestRequest || requestBusyId) return;
    setRequestBusyId(conversation.runId);
    setTrajectoryMessage("");
    try {
      const result = await onExportLatestRequest(conversation.runId);
      setTrajectoryMessage(`已导出最新实际请求（${result.messageCount}条消息）`);
    } catch (error) {
      setTrajectoryMessage(error instanceof Error ? error.message : "请求导出失败");
    } finally {
      setRequestBusyId(undefined);
    }
  };
  const visibleRuntimeTasks = runtimeTasks.filter((task) => task.enabled || task.monitor);
  const historyTitle =
    triggerLabel === "打开历史会话" || triggerLabel === t("chat.openHistory")
      ? t("history.title")
      : t("history.workspace");

  const closeAndRestoreFocus = () => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  return (
    <div className="wa-conversation-menu" ref={rootRef}>
      {preview ? (
        <RequestPreview value={preview.record} onClose={() => setPreview(undefined)} />
      ) : null}
      <button
        ref={triggerRef}
        type="button"
        className="wa-header-button"
        aria-label={triggerLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip={triggerLabel}
        onClick={() => setOpen((current) => !current)}
      >
        {sidepanel ? (
          <DuoFlowIcon name="menu" aria-hidden="true" />
        ) : (
          <Clock3 aria-hidden="true" size={16} />
        )}
      </button>
      {open ? (
        <div
          ref={menuRef}
          className={`wa-conversation-popover${sidepanel ? " is-sidepanel-history" : " is-workbench"}`}
          role="dialog"
          aria-label={historyTitle}
          onKeyDown={(event) => {
            if (event.target instanceof HTMLInputElement) return;
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                '[role="menuitem"]:not([hidden]), [role="tab"], .wa-clip-segment, .wa-clip-action, .wa-task-action',
              ),
            ];
            if (items.length === 0) return;
            event.preventDefault();
            const currentIndex = Math.max(
              0,
              items.indexOf(deepActiveElement(event.currentTarget.ownerDocument) as HTMLElement),
            );
            const nextIndex =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : event.key === "ArrowDown"
                    ? (currentIndex + 1) % items.length
                    : (currentIndex - 1 + items.length) % items.length;
            items[nextIndex]?.focus();
          }}
        >
          <div className="wa-conversation-popover-title">
            {sidepanel ? (
              <button
                type="button"
                className="wa-history-back"
                aria-label="返回对话"
                data-tip="返回对话"
                onClick={closeAndRestoreFocus}
              >
                <ArrowLeft aria-hidden="true" size={18} />
              </button>
            ) : null}
            <h2>{historyTitle}</h2>
            {sidepanel ? (
              <div className="wa-history-header-actions">
                <button
                  type="button"
                  className="wa-header-button"
                  aria-label={t("chat.newConversation")}
                  data-tip={t("chat.newConversation")}
                  onClick={() => {
                    setOpen(false);
                    onNewConversation?.();
                  }}
                >
                  <Pencil aria-hidden="true" size={16} />
                </button>
                <ActionMenu label="更多历史操作">
                  {onOpenTasks ? (
                    <button type="button" aria-label={t("common.tasks")} onClick={onOpenTasks}>
                      {t("common.tasks")}
                    </button>
                  ) : null}
                  {onOpenSettings ? (
                    <button
                      type="button"
                      aria-label={t("common.settings")}
                      onClick={() => {
                        setOpen(false);
                        onOpenSettings();
                      }}
                    >
                      {t("common.settings")}
                    </button>
                  ) : null}
                </ActionMenu>
              </div>
            ) : null}
            <button
              type="button"
              className="is-close"
              aria-label={t("history.closeTitle", { title: historyTitle })}
              data-tip={t("common.close")}
              onClick={closeAndRestoreFocus}
            >
              <X aria-hidden="true" size={15} />
            </button>
          </div>
          {!sidepanel ? (
            <div
              className="wa-library-tabs"
              role="tablist"
              aria-label={t("history.viewsAria")}
              onKeyDown={(event) => {
                const tabs = [
                  ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
                ];
                const current = tabs.indexOf(event.target as HTMLButtonElement);
                if (current < 0) return;
                const next =
                  event.key === "ArrowRight" || event.key === "ArrowDown"
                    ? (current + 1) % tabs.length
                    : event.key === "ArrowLeft" || event.key === "ArrowUp"
                      ? (current - 1 + tabs.length) % tabs.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? tabs.length - 1
                          : undefined;
                if (next === undefined) return;
                event.preventDefault();
                event.stopPropagation();
                const tablist = event.currentTarget;
                flushSync(() =>
                  setView(next === 0 ? "conversations" : next === 1 ? "clips" : "tasks"),
                );
                const focusSelectedTab = () => {
                  const currentTabs = [
                    ...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
                  ];
                  const currentTab = currentTabs[next];
                  if (!currentTab) return;
                  currentTab.focus();
                  currentTab.ownerDocument.defaultView?.requestAnimationFrame(() => {
                    const refreshedTabs = [
                      ...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
                    ];
                    refreshedTabs[next]?.focus();
                  });
                };
                focusSelectedTab();
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={view === "conversations"}
                tabIndex={view === "conversations" ? 0 : -1}
                aria-controls="wa-conversation-library-panel"
                className={view === "conversations" ? "is-active" : ""}
                onClick={() => setView("conversations")}
              >
                会话
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "clips"}
                tabIndex={view === "clips" ? 0 : -1}
                aria-controls="wa-clip-library-panel"
                className={view === "clips" ? "is-active" : ""}
                onClick={() => setView("clips")}
              >
                摘录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "tasks"}
                tabIndex={view === "tasks" ? 0 : -1}
                aria-controls="wa-task-library-panel"
                className={view === "tasks" ? "is-active" : ""}
                onClick={() => setView("tasks")}
              >
                任务
              </button>
            </div>
          ) : null}
          <div
            id="wa-conversation-library-panel"
            className="wa-conversation-pane"
            {...(sidepanel ? {} : { role: "tabpanel", "aria-label": "会话" })}
            hidden={!sidepanel && view !== "conversations"}
          >
            <div className="wa-conversation-tools">
              {sidepanel ? (
                <Search className="wa-history-search-icon" size={16} aria-hidden="true" />
              ) : null}
              <div className="wa-conversation-search-wrap">
                {!sidepanel ? (
                  <Search className="wa-history-search-icon" size={16} aria-hidden="true" />
                ) : null}
                <input
                  type="search"
                  className="wa-conversation-search"
                  aria-label={t("history.searchLabel")}
                  placeholder={t("history.searchPlaceholder")}
                  value={conversationQuery}
                  onChange={(event) => setConversationQuery(event.target.value)}
                />
              </div>
              <fieldset className="wa-conversation-filters">
                <legend className="wa-sr-only">按会话状态筛选</legend>
                {(
                  [
                    ["all", "全部"],
                    ["running", "运行中"],
                    ["completed", "已完成"],
                    ["unsaved", "未保存"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={conversationStatus === value}
                    className={conversationStatus === value ? "is-active" : ""}
                    onClick={() => setConversationStatus(value)}
                  >
                    {value === "running" || value === "completed" ? (
                      <span
                        className={`wa-conversation-filter-dot is-${value}`}
                        aria-hidden="true"
                      />
                    ) : null}
                    {label}
                  </button>
                ))}
              </fieldset>
              {!sidepanel && selectedRunActive && onStartTrajectoryRecording ? (
                <button
                  type="button"
                  className="wa-trajectory-record-btn"
                  disabled={
                    trajectoryBusy !== undefined ||
                    trajectoryRecordingRunId === selectedConversation?.runId
                  }
                  onClick={() => void startSelectedTrajectory()}
                >
                  <Activity aria-hidden="true" size={14} />
                  {trajectoryRecordingRunId === selectedConversation?.runId
                    ? "正在记录"
                    : trajectoryBusy === "start"
                      ? "正在启动"
                      : "从现在开始记录"}
                </button>
              ) : null}
              {trajectoryMessage ? (
                <p className="wa-trajectory-menu-status" role="status">
                  {trajectoryMessage}
                </p>
              ) : null}
            </div>
            <div
              className="wa-conversation-list"
              aria-busy={Boolean(conversationSearchPending || historyStatus === "loading")}
            >
              {visibleConversations.length === 0 ? (
                <div
                  className={`wa-conversation-empty${!conversationSearchPending && !normalizedConversationQuery ? " is-tab-empty" : ""}`}
                >
                  {historyStatus === "loading" ? (
                    "正在读取历史会话…"
                  ) : historyStatus === "error" ? (
                    <>
                      <span>读不到历史会话</span>
                      <button type="button" onClick={onOpenHistory}>
                        重试
                      </button>
                    </>
                  ) : !conversationSearchPending && !normalizedConversationQuery && sidepanel ? (
                    <>
                      <span className="wa-history-empty-icon">
                        <Clock3 aria-hidden="true" size={24} />
                      </span>
                      <strong>{t("history.empty")}</strong>
                    </>
                  ) : conversationSearchPending ? (
                    "正在搜索会话正文…"
                  ) : normalizedConversationQuery ? (
                    "没有匹配的会话"
                  ) : (
                    "此标签页还没有会话（历史按标签页保存，其他页面的会话请在对应标签页打开）"
                  )}
                </div>
              ) : (
                <>
                  {historyRenderGroups.map((group) => {
                    const rows = group.items.map(({ conversation, snippet, messageId }) => (
                      <div className="wa-conversation-row" key={conversation.runId}>
                        {renamingId === conversation.runId ? (
                          <form
                            className="wa-conversation-rename"
                            onSubmit={(event) => {
                              event.preventDefault();
                              const title = renameDraft.trim();
                              if (!title) return;
                              onRename?.(conversation.runId, title);
                              setRenamingId(undefined);
                            }}
                          >
                            <input
                              aria-label="重命名会话"
                              value={renameDraft}
                              onChange={(event) => setRenameDraft(event.target.value)}
                            />
                            <button type="submit" aria-label="保存会话名称" data-tip="保存会话名称">
                              <Check aria-hidden="true" size={14} />
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              role="menuitem"
                              className={`wa-conversation-item${conversation.runId === activeRunId ? " is-active" : ""}`}
                              aria-current={conversation.runId === activeRunId ? "true" : undefined}
                              aria-label={`切换到 ${conversation.title}`}
                              aria-description={conversation.sourceLabel}
                              onClick={() => {
                                onSelect?.(conversation.runId, messageId);
                                setOpen(false);
                              }}
                            >
                              <span className="wa-conversation-item-copy">
                                <span className="wa-conversation-title-line">
                                  {!sidepanel &&
                                  (activeStatuses.includes(conversation.status) ||
                                    conversation.status === "completed") ? (
                                    <span
                                      className={`wa-conversation-state-dot is-${activeStatuses.includes(conversation.status) ? "running" : "completed"}`}
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {conversation.pinnedAt !== undefined ? (
                                    <Pin
                                      className="wa-conversation-pin-indicator"
                                      size={12}
                                      aria-label={t("history.pinnedBadge")}
                                    />
                                  ) : null}
                                  <strong title={displayConversationTitle(conversation.title)}>
                                    {displayConversationTitle(conversation.title)}
                                  </strong>
                                  {conversation.fileCount && conversation.fileCount > 0 ? (
                                    <span
                                      className="wa-conversation-files"
                                      role="img"
                                      aria-label={`文件工作区：${conversation.fileCount} 个文件`}
                                      title={`文件工作区：${conversation.fileCount} 个文件`}
                                    >
                                      <FileText aria-hidden="true" size={12} />
                                      <span>{conversation.fileCount}</span>
                                    </span>
                                  ) : null}
                                </span>
                                <small className="wa-conversation-metadata">
                                  {sidepanel && activeStatuses.includes(conversation.status) ? (
                                    <span
                                      className="wa-history-running-dot"
                                      role="img"
                                      aria-label="运行中"
                                    />
                                  ) : sidepanel && conversation.unreadCompleted ? (
                                    <span
                                      className="wa-history-completed-dot"
                                      role="img"
                                      aria-label="已完成（未读）"
                                    />
                                  ) : null}
                                  {conversation.sourceLabel ? (
                                    <span
                                      className="wa-conversation-domain"
                                      title={conversation.sourceLabel}
                                    >
                                      {conversation.sourceLabel}
                                    </span>
                                  ) : null}
                                  <time
                                    className="wa-conversation-time"
                                    dateTime={new Date(
                                      conversation.lastUserMessageAt ??
                                        conversation.createdAt ??
                                        conversation.updatedAt,
                                    ).toISOString()}
                                  >
                                    {sidepanel
                                      ? formatConversationClock(
                                          conversation.lastUserMessageAt ??
                                            conversation.createdAt ??
                                            conversation.updatedAt,
                                        )
                                      : formatWorkbenchDate(
                                          conversation.lastUserMessageAt ??
                                            conversation.createdAt ??
                                            conversation.updatedAt,
                                        )}
                                  </time>
                                  <span
                                    className={`wa-history-status-text${conversation.storageStatus === "dirty" || conversation.storageStatus === "saving" ? " is-unsaved" : conversation.status === "completed" ? " is-completed" : ""}`}
                                  >
                                    {conversation.storageStatus === "dirty" ||
                                    conversation.storageStatus === "saving"
                                      ? " · 未保存"
                                      : activeStatuses.includes(conversation.status)
                                        ? " · 运行中"
                                        : conversation.status === "completed"
                                          ? " · 已完成"
                                          : ""}
                                  </span>
                                </small>
                                {snippet ? (
                                  <small className="wa-conversation-snippet">
                                    {(() => {
                                      const matchIndex = normalizedConversationQuery
                                        ? snippet
                                            .toLocaleLowerCase()
                                            .indexOf(normalizedConversationQuery)
                                        : -1;
                                      if (matchIndex < 0) return snippet;
                                      const matchEnd =
                                        matchIndex + normalizedConversationQuery.length;
                                      return (
                                        <>
                                          {snippet.slice(0, matchIndex)}
                                          <mark>{snippet.slice(matchIndex, matchEnd)}</mark>
                                          {snippet.slice(matchEnd)}
                                        </>
                                      );
                                    })()}
                                  </small>
                                ) : null}
                              </span>
                              {conversation.runId === activeRunId ? (
                                <Check
                                  className="wa-history-current-check"
                                  aria-hidden="true"
                                  size={15}
                                />
                              ) : null}
                            </button>
                            <ActionMenu label={`会话操作：${conversation.title}`}>
                              {onPreviewLatestRequest ? (
                                <button
                                  type="button"
                                  className="wa-conversation-action"
                                  aria-label={`查看会话 ${conversation.title} 的最新请求`}
                                  onClick={() => {
                                    void onPreviewLatestRequest(conversation.runId)
                                      .then((value) => {
                                        setOpen(false);
                                        setPreview(value);
                                      })
                                      .catch((error) =>
                                        setTrajectoryMessage(
                                          error instanceof Error ? error.message : "请求预览失败",
                                        ),
                                      );
                                  }}
                                >
                                  查看请求
                                </button>
                              ) : null}

                              {onExportLatestRequest ? (
                                <button
                                  type="button"
                                  className="wa-conversation-action"
                                  aria-label="导出会话"
                                  disabled={requestBusyId !== undefined}
                                  onClick={() => void exportLatestRequest(conversation)}
                                >
                                  <Download aria-hidden="true" size={13} />
                                </button>
                              ) : null}

                              {sidepanel && onManageTrajectory ? (
                                <button
                                  type="button"
                                  className="wa-conversation-action"
                                  aria-label="管理会话"
                                  onClick={() => {
                                    setOpen(false);
                                    onManageTrajectory(conversation.conversationId);
                                  }}
                                >
                                  <Activity aria-hidden="true" size={13} />
                                </button>
                              ) : null}

                              {onPin ? (
                                conversation.pinnedAt !== undefined ? (
                                  <button
                                    type="button"
                                    className="wa-conversation-action"
                                    aria-label={t("history.unpin")}
                                    onClick={() => onPin(conversation.runId, false)}
                                  >
                                    <PinOff aria-hidden="true" size={13} />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="wa-conversation-action"
                                    aria-label={
                                      pinnedCount >= MAX_PINNED_CONVERSATIONS
                                        ? t("history.pinLimitReached", {
                                            max: MAX_PINNED_CONVERSATIONS,
                                          })
                                        : t("history.pin")
                                    }
                                    disabled={pinnedCount >= MAX_PINNED_CONVERSATIONS}
                                    onClick={() => onPin(conversation.runId, true)}
                                  >
                                    <Pin aria-hidden="true" size={13} />
                                  </button>
                                )
                              ) : null}

                              <button
                                type="button"
                                className="wa-conversation-action"
                                aria-label={t("history.renameItem", { title: conversation.title })}
                                onClick={() => {
                                  setDeletingId(undefined);
                                  setRenameDraft(conversation.title);
                                  setRenamingId(conversation.runId);
                                }}
                              >
                                <Pencil aria-hidden="true" size={13} />
                              </button>
                              <button
                                type="button"
                                className="wa-conversation-action wa-conversation-delete"
                                aria-label={t("history.deleteItem", { title: conversation.title })}
                                onClick={() => {
                                  setRenamingId(undefined);
                                  setDeletingId(conversation.runId);
                                }}
                              >
                                <Trash2 aria-hidden="true" size={13} />
                              </button>
                            </ActionMenu>
                          </>
                        )}
                        {deletingId === conversation.runId ? (
                          <div className="wa-conversation-confirm" role="alert">
                            <span>{t("history.deleteConfirmNote")}</span>
                            <button type="button" onClick={() => setDeletingId(undefined)}>
                              {t("common.cancel")}
                            </button>
                            <button
                              type="button"
                              aria-label={t("history.deleteConfirmItem", {
                                title: conversation.title,
                              })}
                              onClick={() => {
                                onDelete?.(conversation.runId);
                                setDeletingId(undefined);
                              }}
                            >
                              {t("common.delete")}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ));
                    return group.day === null ? (
                      <Fragment key={group.key}>{rows}</Fragment>
                    ) : (
                      <div className="wa-r9-history-group" key={group.key}>
                        <h3 className={`wa-r9-history-day${group.pinned ? " is-pinned" : ""}`}>
                          {group.pinned ? (
                            <Pin
                              className="wa-r9-history-day-pin"
                              size={11}
                              aria-hidden="true"
                            />
                          ) : null}
                          {group.day}
                        </h3>
                        {rows}
                      </div>
                    );
                  })}
                  {pagedConversations.length < visibleConversations.length ? (
                    <button
                      type="button"
                      className="wa-conversation-more"
                      onClick={() =>
                        setConversationListLimit((limit) =>
                          Math.min(limit + conversationListBatchSize, visibleConversations.length),
                        )
                      }
                    >
                      加载更多会话（剩余 {visibleConversations.length - pagedConversations.length}{" "}
                      条）
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>
          {!sidepanel ? (
            <>
              <div
                id="wa-clip-library-panel"
                role="tabpanel"
                aria-label="摘录"
                hidden={view !== "clips"}
              >
                <ClipLibrary
                  entries={clipEntries}
                  state={clipState}
                  onStateChange={setClipState}
                  onLocate={(entry) => {
                    onLocateClip?.(entry);
                    setOpen(false);
                  }}
                  onEditAnnotation={(entry) => onEditClipAnnotation?.(entry)}
                  onCycleAnnotationColor={(entry) => onCycleClipColor?.(entry)}
                  onOpenTranslation={(entry) => {
                    setOpen(false);
                    onOpenClipTranslation?.(entry);
                  }}
                  onRetranslate={(entry) => {
                    setOpen(false);
                    onRetranslateClip?.(entry);
                  }}
                  onOpenConversation={(entry) => {
                    onOpenClipConversation?.(entry);
                    setOpen(false);
                  }}
                  onDelete={(entry) => onDeleteClip?.(entry)}
                />
              </div>
              <div
                id="wa-task-library-panel"
                className="wa-task-pane"
                role="tabpanel"
                aria-label="任务"
                hidden={view !== "tasks"}
              >
                <div className="wa-task-list" aria-live="polite">
                  {taskConversations.length === 0 && visibleRuntimeTasks.length === 0 ? (
                    <p className="wa-task-empty">当前没有运行、排队或待恢复任务</p>
                  ) : (
                    <>
                      {taskConversations.map(
                        ({ conversation, activity, recoveryPending, taskError }) => (
                          <article
                            key={conversation.runId}
                            className={`wa-task-item${conversation.runId === activeRunId ? " is-current" : ""}${taskError ? " is-error" : ""}`}
                            aria-label={conversation.title}
                          >
                            <div className="wa-task-copy">
                              <strong>{conversation.title}</strong>
                              <span>
                                {recoveryPending
                                  ? "等待恢复"
                                  : taskError
                                    ? "运行失败"
                                    : activity
                                      ? conversationActivityLabels[activity.phase]
                                      : "等待运行"}
                              </span>
                              {recoveryPending ? (
                                <>
                                  <button
                                    type="button"
                                    className="wa-task-action"
                                    aria-label={`继续任务：${conversation.title}`}
                                    data-tip="继续任务"
                                    onClick={() =>
                                      onResolveRecovery?.(conversation.runId, "resume")
                                    }
                                  >
                                    <RotateCcw aria-hidden="true" size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    className="wa-task-action"
                                    aria-label={`放弃任务：${conversation.title}`}
                                    data-tip="放弃任务"
                                    onClick={() =>
                                      onResolveRecovery?.(conversation.runId, "discard")
                                    }
                                  >
                                    <Trash2 aria-hidden="true" size={13} />
                                  </button>
                                </>
                              ) : taskError ? (
                                <small>{taskError.message}</small>
                              ) : activity?.detail ? (
                                <small>{activity.detail}</small>
                              ) : null}
                            </div>
                            <div className="wa-task-actions">
                              <button
                                type="button"
                                className="wa-task-action"
                                aria-label={`打开会话：${conversation.title}`}
                                data-tip="打开会话"
                                onClick={() => {
                                  onSelect?.(conversation.runId);
                                  setOpen(false);
                                }}
                              >
                                <Eye aria-hidden="true" size={13} />
                              </button>
                              {taskError ? (
                                <>
                                  {taskError.retry.kind === "rerun" && onRetryTask ? (
                                    <button
                                      type="button"
                                      className="wa-task-action"
                                      aria-label={`重试任务：${conversation.title}`}
                                      data-tip="重试任务"
                                      onClick={() => {
                                        if (taskError.retry.kind !== "rerun") return;
                                        onRetryTask(conversation.runId, taskError.retry.messageId);
                                      }}
                                    >
                                      <RotateCcw aria-hidden="true" size={13} />
                                    </button>
                                  ) : taskError.retry.kind === "save" && onRetrySave ? (
                                    <button
                                      type="button"
                                      className="wa-task-action"
                                      aria-label={`重试保存：${conversation.title}`}
                                      data-tip="重试保存"
                                      onClick={() => onRetrySave(conversation.runId)}
                                    >
                                      <RotateCcw aria-hidden="true" size={13} />
                                    </button>
                                  ) : null}
                                  {onDismissTaskError ? (
                                    <button
                                      type="button"
                                      className="wa-task-action"
                                      aria-label={`清除错误：${conversation.title}`}
                                      data-tip="清除错误"
                                      onClick={() => onDismissTaskError(conversation.runId)}
                                    >
                                      <X aria-hidden="true" size={13} />
                                    </button>
                                  ) : null}
                                </>
                              ) : activeStatuses.includes(conversation.status) && onStop ? (
                                <button
                                  type="button"
                                  className="wa-task-action"
                                  aria-label={`停止任务：${conversation.title}`}
                                  data-tip="停止任务"
                                  onClick={() => onStop(conversation.runId)}
                                >
                                  <Square aria-hidden="true" size={12} fill="currentColor" />
                                </button>
                              ) : (conversation.queueCount ?? 0) > 0 && onRunQueued ? (
                                <button
                                  type="button"
                                  className="wa-task-action"
                                  aria-label={`运行队首消息：${conversation.title}`}
                                  data-tip="运行队首消息"
                                  onClick={() => onRunQueued(conversation.runId)}
                                >
                                  <Play aria-hidden="true" size={13} />
                                </button>
                              ) : null}
                            </div>
                          </article>
                        ),
                      )}
                      {visibleRuntimeTasks.map((task) => {
                        const title =
                          task.action.type === "agent"
                            ? task.action.instruction
                            : task.action.event;
                        return (
                          <article
                            key={`runtime:${task.id}`}
                            className="wa-task-item wa-task-runtime"
                            aria-label={title}
                          >
                            <div className="wa-task-copy">
                              <strong>{title}</strong>
                              <span>{runtimeTaskStatusLabel[task.lastStatus]}</span>
                              <small>
                                {task.nextRunAt === null
                                  ? "已结束"
                                  : `下次 ${new Date(task.nextRunAt).toLocaleString()}`}
                              </small>
                            </div>
                            <div className="wa-task-actions">
                              <button
                                type="button"
                                className="wa-task-action"
                                aria-label={`停用定时任务：${title}`}
                                data-tip="停用定时任务"
                                onClick={() => onDisableRuntimeTask?.(task.id)}
                              >
                                <X aria-hidden="true" size={13} />
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            </>
          ) : null}
          {!sidepanel ? (
            <div className="wa-conversation-footer">
              <button
                type="button"
                aria-busy={trajectoryBusy === "export"}
                disabled={
                  !selectedConversation || !onExportTrajectory || trajectoryBusy !== undefined
                }
                onClick={() => void exportSelectedTrajectory()}
              >
                <Download aria-hidden="true" size={16} />
                <span>{trajectoryBusy === "export" ? "正在导出" : "导出本会话轨迹"}</span>
              </button>
              <button
                type="button"
                disabled={!onManageTrajectory}
                onClick={() => {
                  if (!onManageTrajectory) return;
                  setOpen(false);
                  onManageTrajectory(selectedConversation?.conversationId);
                }}
              >
                <Activity aria-hidden="true" size={16} />
                <span>管理执行轨迹</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

/** A never-used 新对话 (no user message, nothing queued, not running) is noise in history. */
export function isEmptyDraftConversation(
  conversation: ConversationListItem,
  activeRunId?: string,
): boolean {
  if (conversation.runId === activeRunId) return false;
  if (activeStatuses.includes(conversation.status)) return false;
  if ((conversation.queueCount ?? 0) > 0 || (conversation.fileCount ?? 0) > 0) return false;
  if (conversation.messages !== undefined && conversation.messages.length > 0) {
    return !conversation.messages.some((message) => message.role === "user");
  }
  if (conversation.hasMessages !== undefined) return !conversation.hasMessages;
  if (conversation.messages === undefined) return false;
  return true;
}

export function formatConversationClock(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatWorkbenchDate(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** History headers always carry the calendar date; 今天/昨天 stay as a prefix for scanning. */
export function formatConversationDay(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  const day = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  if (date.toDateString() === new Date(now).toDateString()) return `今天 · ${day}`;
  if (date.toDateString() === new Date(now - 86_400_000).toDateString()) return `昨天 · ${day}`;
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  // This week still reads as a weekday, but the exact date stays visible next to it.
  if (date.getTime() >= weekStart.getTime()) return `${WEEKDAYS[date.getDay()] ?? ""} · ${day}`;
  return day;
}
