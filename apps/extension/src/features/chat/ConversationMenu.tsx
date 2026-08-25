import type { AgentRun, RunStatus } from "@web-assist/contracts";
import { Check, Highlighter, MessagesSquare, Pencil, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface ConversationListItem {
  runId: AgentRun["id"];
  title: string;
  status: RunStatus;
  updatedAt: number;
}

export interface ConversationMenuProps {
  conversations: ConversationListItem[];
  activeRunId?: string | undefined;
  onSelect?: ((runId: AgentRun["id"]) => void) | undefined;
  onRename?: ((runId: AgentRun["id"], title: string) => void) | undefined;
  onDelete?: ((runId: AgentRun["id"]) => void) | undefined;
  annotationCount?: number;
  onOpenAnnotations?: (() => void) | undefined;
}

const activeStatuses: RunStatus[] = [
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
];

export function ConversationMenu({
  conversations,
  activeRunId,
  onSelect,
  onRename,
  onDelete,
  annotationCount = 0,
  onOpenAnnotations,
}: ConversationMenuProps) {
  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string>();
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string>();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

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
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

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
        aria-haspopup="menu"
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
          role="menu"
          aria-label="页面会话"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeAndRestoreFocus();
              return;
            }
            if (event.key === "Tab") {
              setOpen(false);
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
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
          <div className="wa-conversation-popover-title">页面会话</div>
          <button
            type="button"
            role="menuitem"
            className="wa-conversation-secondary"
            aria-label={`管理页面批注${annotationCount ? `（${annotationCount}）` : ""}`}
            onClick={() => {
              onOpenAnnotations?.();
              setOpen(false);
            }}
          >
            <Highlighter aria-hidden="true" size={15} />
            <span>页面批注</span>
            {annotationCount ? <small>{annotationCount}</small> : null}
          </button>
          {conversations.length === 0 ? (
            <p className="wa-conversation-empty">还没有会话</p>
          ) : (
            conversations.map((conversation) => (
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
      ) : null}
    </div>
  );
}
