import type { AgentRun, RunStatus } from "@web-assist/contracts";
import { Check, MessagesSquare, Pencil, Trash2 } from "lucide-react";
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
}: ConversationMenuProps) {
  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string>();
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string>();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  return (
    <div className="wa-conversation-menu" ref={rootRef}>
      <button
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
        <div className="wa-conversation-popover" role="menu" aria-label="页面会话">
          <div className="wa-conversation-popover-title">页面会话</div>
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
