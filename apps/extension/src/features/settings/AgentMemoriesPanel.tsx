import { type MemoryEntry, MemoryEntrySchema } from "@duoflow/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { useConfirmDialog } from "../../platform/ui/Dialog";

const MemoryListSchema = z.array(MemoryEntrySchema);

function memoryTitle(entry: MemoryEntry): string {
  if (entry.title?.trim()) {
    const cleaned = entry.title.replace(/^#+\s*/u, "").trim();
    if (cleaned) return cleaned;
  }
  const firstLine = entry.content
    .split("\n")
    .map((line) => line.replace(/^#+\s*/u, "").trim())
    .find(Boolean);
  return firstLine ? firstLine.slice(0, 80) : "未命名记忆";
}

function formatDate(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function AgentMemoriesPanel({
  siteKey,
  onSitesDiscovered,
}: {
  siteKey?: string | undefined;
  onSitesDiscovered?: ((sites: string[]) => void) | undefined;
}) {
  const rpc = useMemo(() => createChromeRpcClient(), []);
  const confirmDialog = useConfirmDialog();
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expandedId, setExpandedId] = useState<string | undefined>();
  const [editingId, setEditingId] = useState<string | undefined>();
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [busyId, setBusyId] = useState<string | undefined>();

  const load = useCallback(async () => {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const list = MemoryListSchema.parse(await rpc.call("settings.memories.list", {}));
      setMemories(list);
      const sites = [
        ...new Set(
          list
            .filter((item) => item.scope === "site" && item.site)
            .map((item) => item.site as string),
        ),
      ].sort((a, b) => a.localeCompare(b));
      onSitesDiscovered?.(sites);
    } catch {
      setError("无法读取对话中保存的记忆");
    } finally {
      setLoading(false);
    }
  }, [onSitesDiscovered, rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    if (!siteKey) return memories;
    return memories.filter((item) => item.scope === "global" || item.site === siteKey);
  }, [memories, siteKey]);

  const beginEdit = (entry: MemoryEntry) => {
    setEditingId(entry.id);
    setExpandedId(entry.id);
    setEditTitle(entry.title ?? "");
    setEditContent(entry.content);
    setError("");
  };

  const saveEdit = async (entry: MemoryEntry) => {
    const trimmed = editContent.trim();
    if (!trimmed) {
      setError("记忆内容不能为空");
      return;
    }
    setBusyId(entry.id);
    setError("");
    try {
      const updated = MemoryEntrySchema.parse(
        await rpc.call("settings.memories.update", {
          id: entry.id,
          title: editTitle.trim(),
          content: trimmed,
        }),
      );
      setMemories((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setEditingId(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存记忆失败");
    } finally {
      setBusyId(undefined);
    }
  };

  const toggleActive = async (entry: MemoryEntry) => {
    setBusyId(entry.id);
    setError("");
    try {
      const updated = MemoryEntrySchema.parse(
        await rpc.call("settings.memories.update", {
          id: entry.id,
          active: entry.active === false,
        }),
      );
      setMemories((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新记忆状态失败");
    } finally {
      setBusyId(undefined);
    }
  };

  const removeEntry = async (entry: MemoryEntry) => {
    if (!(await confirmDialog(`删除记忆「${memoryTitle(entry)}」？此操作不可撤销。`))) return;
    setBusyId(entry.id);
    setError("");
    try {
      await rpc.call("settings.memories.delete", { id: entry.id });
      setMemories((current) => current.filter((item) => item.id !== entry.id));
      if (editingId === entry.id) setEditingId(undefined);
      if (expandedId === entry.id) setExpandedId(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除记忆失败");
    } finally {
      setBusyId(undefined);
    }
  };

  if (loading && memories.length === 0) {
    return null;
  }

  return (
    <section className="wa-memory-records" aria-label="对话生成的长期记忆">
      <div className="wa-extension-block-title">
        <strong>对话中保存的记忆</strong>
        <span className="wa-extension-count">{visible.length} 条</span>
      </div>
      {error ? (
        <p className="wa-extension-site-error" role="alert">
          {error}
        </p>
      ) : null}
      {visible.length === 0 ? (
        <p className="wa-extension-site-hint">
          暂无 Agent 在对话中保存的记忆。你可以在聊天中让
          Agent「记住」偏好或经验，它会出现在这里便于查看与管理。
        </p>
      ) : (
        <ul className="wa-memory-card-list">
          {visible.map((entry) => {
            const expanded = expandedId === entry.id;
            const editing = editingId === entry.id;
            const active = entry.active !== false;
            const busy = busyId === entry.id;
            return (
              <li key={entry.id} className={`wa-memory-card${active ? "" : " is-inactive"}`}>
                <div className="wa-memory-card-head">
                  <div className="wa-memory-card-title-row">
                    <strong>{memoryTitle(entry)}</strong>
                    <span className="wa-extension-count">
                      {entry.scope === "global" ? "全局" : (entry.site ?? "站点")}
                    </span>
                    {!active ? <span className="wa-extension-count">已停用</span> : null}
                  </div>
                  <div className="wa-memory-card-actions">
                    <span className="wa-memory-card-time">{formatDate(entry.updatedAt)}</span>
                    <button
                      type="button"
                      className="wa-memory-action-btn"
                      disabled={busy}
                      onClick={() => setExpandedId(expanded ? undefined : entry.id)}
                    >
                      {expanded ? "收起" : "查看"}
                    </button>
                    <button
                      type="button"
                      className="wa-memory-action-btn"
                      disabled={busy}
                      onClick={() => void toggleActive(entry)}
                    >
                      {active ? "停用" : "启用"}
                    </button>
                    <button
                      type="button"
                      className="wa-memory-action-btn"
                      disabled={busy}
                      onClick={() => (editing ? setEditingId(undefined) : beginEdit(entry))}
                    >
                      {editing ? "取消" : "编辑"}
                    </button>
                    <button
                      type="button"
                      className="wa-memory-action-btn is-danger"
                      disabled={busy}
                      onClick={() => void removeEntry(entry)}
                    >
                      删除
                    </button>
                  </div>
                </div>
                {editing ? (
                  <div className="wa-memory-edit-form">
                    <input
                      type="text"
                      className="wa-input-f"
                      aria-label="记忆标题"
                      placeholder="标题（可选）"
                      value={editTitle}
                      onChange={(event) => setEditTitle(event.currentTarget.value)}
                    />
                    <textarea
                      className="wa-input-f wa-textarea wa-memory-textarea"
                      aria-label="记忆正文"
                      value={editContent}
                      onChange={(event) => setEditContent(event.currentTarget.value)}
                    />
                    <div className="wa-memory-edit-actions">
                      <button
                        type="button"
                        className="wa-settings-button"
                        disabled={busy}
                        onClick={() => setEditingId(undefined)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="wa-settings-button wa-primary-command"
                        disabled={busy}
                        onClick={() => void saveEdit(entry)}
                      >
                        保存修改
                      </button>
                    </div>
                  </div>
                ) : expanded ? (
                  <div className="wa-memory-card-body">
                    <pre>{entry.content}</pre>
                    {entry.provenance ? (
                      <small className="wa-memory-card-provenance">来源：{entry.provenance}</small>
                    ) : null}
                  </div>
                ) : (
                  <p className="wa-memory-card-preview">
                    {entry.content.replace(/\s+/gu, " ").trim().slice(0, 140)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
