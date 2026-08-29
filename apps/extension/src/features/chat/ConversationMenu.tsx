import type { AgentRun, RunStatus } from "@web-assist/contracts";
import { Check, MessagesSquare, Pencil, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ClipLibrary } from "../research/ClipLibrary";
import type { ClipEntry, ClipFilterState } from "../research/clips";

export interface ConversationListItem {
  runId: AgentRun["id"];
  title: string;
  status: RunStatus;
  updatedAt: number;
}

export interface ConversationMenuProps {
  closeRequest?: number;
  conversations: ConversationListItem[];
  activeRunId?: string | undefined;
  onSelect?: ((runId: AgentRun["id"]) => void) | undefined;
  onRename?: ((runId: AgentRun["id"], title: string) => void) | undefined;
  onDelete?: ((runId: AgentRun["id"]) => void) | undefined;
  clipEntries?: readonly ClipEntry[];
  onLocateClip?: ((entry: ClipEntry) => void) | undefined;
  onEditClipAnnotation?: ((entry: ClipEntry) => void) | undefined;
  onCycleClipColor?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipTranslation?: ((entry: ClipEntry) => void) | undefined;
  onRetranslateClip?: ((entry: ClipEntry) => void) | undefined;
  onOpenClipConversation?: ((entry: ClipEntry) => void) | undefined;
  onDeleteClip?: ((entry: ClipEntry) => void) | undefined;
}

const activeStatuses: RunStatus[] = [
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
];

export function ConversationMenu({
  closeRequest = 0,
  conversations,
  activeRunId,
  onSelect,
  onRename,
  onDelete,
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
  const [view, setView] = useState<"conversations" | "clips">("conversations");
  const [conversationQuery, setConversationQuery] = useState("");
  const [clipState, setClipState] = useState<ClipFilterState>({
    scope: "page",
    kind: "all",
    query: "",
  });
  const [renamingId, setRenamingId] = useState<string>();
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string>();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (closeRequest > 0) setOpen(false);
  }, [closeRequest]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      if (!event.composedPath().includes(root)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const target =
      view === "clips"
        ? (menu?.querySelector<HTMLElement>(".wa-clip-search") ??
          menu?.querySelector<HTMLElement>(".wa-clip-action"))
        : menu?.querySelector<HTMLElement>(".wa-conversation-search");
    (target ?? menu?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
  }, [open, view]);

  const normalizedConversationQuery = conversationQuery.trim().toLocaleLowerCase();
  const visibleConversations = normalizedConversationQuery
    ? conversations.filter(({ title }) =>
        title.toLocaleLowerCase().includes(normalizedConversationQuery),
      )
    : conversations;

  const closeAndRestoreFocus = () => {
    setOpen(false);
    queueMicrotask(() => triggerRef.current?.focus());
  };

  return (
    <div className="wa-conversation-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="wa-header-button"
        aria-label="会话列表"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="会话列表"
        onClick={() => setOpen((current) => !current)}
      >
        <MessagesSquare aria-hidden="true" size={17} />
      </button>
      {open ? (
        <div
          ref={menuRef}
          className="wa-conversation-popover"
          role="dialog"
          aria-label="资料"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeAndRestoreFocus();
              return;
            }
            if (event.target instanceof HTMLInputElement) return;
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                '[role="menuitem"]:not([hidden]), [role="tab"], .wa-clip-segment, .wa-clip-action',
              ),
            ];
            if (items.length === 0) return;
            event.preventDefault();
            const currentIndex = Math.max(0, items.indexOf(document.activeElement as HTMLElement));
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
            <h2>资料</h2>
            <button type="button" aria-label="关闭资料" title="关闭" onClick={closeAndRestoreFocus}>
              <X aria-hidden="true" size={15} />
            </button>
          </div>
          <div
            className="wa-library-tabs"
            role="tablist"
            aria-label="资料视图"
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
              const tab = tabs[next];
              if (!tab) return;
              setView(next === 0 ? "conversations" : "clips");
              queueMicrotask(() => tab.focus());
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
          </div>
          <div
            id="wa-conversation-library-panel"
            className="wa-conversation-pane"
            role="tabpanel"
            aria-label="会话"
            hidden={view !== "conversations"}
          >
            <input
              type="search"
              className="wa-conversation-search"
              aria-label="搜索会话"
              placeholder="搜索会话"
              value={conversationQuery}
              onChange={(event) => setConversationQuery(event.target.value)}
            />
            <div className="wa-conversation-list">
              {visibleConversations.length === 0 ? (
                <p className="wa-conversation-empty">
                  {normalizedConversationQuery ? "没有匹配的会话" : "暂无会话"}
                </p>
              ) : (
                visibleConversations.map((conversation) => (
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
                        <button type="submit" aria-label="保存会话名称" title="保存会话名称">
                          <Check aria-hidden="true" size={14} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="wa-conversation-item"
                          aria-label={`切换到 ${conversation.title}`}
                          onClick={() => {
                            onSelect?.(conversation.runId);
                            setOpen(false);
                          }}
                        >
                          <span className="wa-conversation-item-copy">
                            <strong>{conversation.title}</strong>
                            <small>
                              {activeStatuses.includes(conversation.status) ? "运行中" : "已保存"}
                            </small>
                          </span>
                          {conversation.runId === activeRunId ? (
                            <Check aria-hidden="true" size={15} />
                          ) : null}
                        </button>
                        <button
                          type="button"
                          className="wa-conversation-action"
                          aria-label={`重命名 ${conversation.title}`}
                          title="重命名"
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
                          aria-label={`删除 ${conversation.title}`}
                          title="删除会话"
                          onClick={() => {
                            setRenamingId(undefined);
                            setDeletingId(conversation.runId);
                          }}
                        >
                          <Trash2 aria-hidden="true" size={13} />
                        </button>
                      </>
                    )}
                    {deletingId === conversation.runId ? (
                      <div className="wa-conversation-confirm" role="alert">
                        <span>删除后无法恢复</span>
                        <button type="button" onClick={() => setDeletingId(undefined)}>
                          取消
                        </button>
                        <button
                          type="button"
                          aria-label={`确认删除 ${conversation.title}`}
                          onClick={() => {
                            onDelete?.(conversation.runId);
                            setDeletingId(undefined);
                          }}
                        >
                          删除
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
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
        </div>
      ) : null}
    </div>
  );
}
