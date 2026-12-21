import { type MemoryEntry, MemoryEntrySchema } from "@duoflow/contracts";
import { Loader2, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import {
  type DreamRunSummary,
  formatDreamSummaryText,
  type MemoryDreamStatus,
} from "../research/memory-dream";

const MemoryListSchema = z.array(MemoryEntrySchema);

type MemoryFilterTab = "all" | "semantic" | "episodic" | "procedural" | "card" | "historical";

function isHistoricalEntry(entry: MemoryEntry): boolean {
  return (
    entry.active === false ||
    entry.validUntil !== undefined ||
    entry.procedureStatus === "retired" ||
    entry.procedureStatus === "superseded"
  );
}

function memoryKindLabel(entry: MemoryEntry, isZh: boolean): string {
  if (entry.kind === "card") return isZh ? "画像卡" : "Card";
  if (entry.kind === "episodic") return isZh ? "情景" : "Episode";
  if (entry.kind === "procedural") {
    if (entry.evidencePolarity === "success") return isZh ? "成功经验" : "Success rule";
    if (entry.evidencePolarity === "both") return isZh ? "双极经验" : "Verified rule";
    return isZh ? "避坑经验" : "Avoidance rule";
  }
  return isZh ? "语义事实" : "Fact";
}

function memoryTitle(entry: MemoryEntry, isZh: boolean): string {
  if (entry.title?.trim()) {
    const cleaned = entry.title.replace(/^#+\s*/u, "").trim();
    if (cleaned) return cleaned;
  }
  const firstLine = entry.content
    .split("\n")
    .map((line) => line.replace(/^#+\s*/u, "").trim())
    .find(Boolean);
  return firstLine ? firstLine.slice(0, 80) : isZh ? "未命名记忆" : "Untitled memory";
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
  cognitiveMemoryEnabled,
  onCognitiveMemoryChange,
}: {
  siteKey?: string | undefined;
  onSitesDiscovered?: ((sites: string[]) => void) | undefined;
  cognitiveMemoryEnabled?: boolean | undefined;
  onCognitiveMemoryChange?: ((enabled: boolean) => void) | undefined;
}) {
  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const rpc = useMemo(() => createChromeRpcClient(), []);
  const confirmDialog = useConfirmDialog();
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [dreamStatus, setDreamStatus] = useState<MemoryDreamStatus>();
  const [dreamRunning, setDreamRunning] = useState(false);
  const [dreamFeedback, setDreamFeedback] = useState<string>();
  const [filterTab, setFilterTab] = useState<MemoryFilterTab>("all");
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
      const [rawList, status] = await Promise.all([
        rpc.call("settings.memories.list", {}),
        rpc.call("settings.memory.dream.status", {}).catch(() => undefined),
      ]);
      const list = MemoryListSchema.parse(rawList);
      setMemories(list);
      if (status && typeof status === "object") {
        setDreamStatus(status as MemoryDreamStatus);
      }
      const sites = [
        ...new Set(
          list
            .filter((item) => item.scope === "site" && item.site)
            .map((item) => item.site as string),
        ),
      ].sort((a, b) => a.localeCompare(b));
      onSitesDiscovered?.(sites);
    } catch {
      setError(isZh ? "无法读取对话中保存的记忆" : "Failed to load saved memories");
    } finally {
      setLoading(false);
    }
  }, [isZh, onSitesDiscovered, rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const scopedMemories = useMemo(() => {
    if (!siteKey) return memories;
    return memories.filter((item) => item.scope === "global" || item.site === siteKey);
  }, [memories, siteKey]);

  const tabCounts = useMemo(() => {
    const counts = {
      all: 0,
      semantic: 0,
      episodic: 0,
      procedural: 0,
      card: 0,
      historical: 0,
    };
    for (const item of scopedMemories) {
      if (isHistoricalEntry(item)) {
        counts.historical += 1;
        continue;
      }
      counts.all += 1;
      const kind = item.kind ?? "semantic";
      counts[kind] += 1;
    }
    return counts;
  }, [scopedMemories]);

  const visible = useMemo(() => {
    if (filterTab === "historical") return scopedMemories.filter(isHistoricalEntry);
    const activeOnly = scopedMemories.filter((item) => !isHistoricalEntry(item));
    if (filterTab === "all") return activeOnly;
    return activeOnly.filter((item) => (item.kind ?? "semantic") === filterTab);
  }, [filterTab, scopedMemories]);

  const handleRunDream = async () => {
    if (dreamRunning) return;
    setDreamRunning(true);
    setError("");
    setDreamFeedback(undefined);
    try {
      const result = (await rpc.call("settings.memory.dream.run", {})) as {
        summary?: DreamRunSummary;
        status?: MemoryDreamStatus;
      };
      if (result.status) setDreamStatus(result.status);
      if (result.summary) {
        setDreamFeedback(formatDreamSummaryText(result.summary, isZh));
      }
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.memory.consolidateFailed"));
    } finally {
      setDreamRunning(false);
    }
  };

  const handleFeedback = async (
    entry: MemoryEntry,
    action: "upvote" | "downvote" | "retire" | "restore",
  ) => {
    setBusyId(entry.id);
    setError("");
    try {
      const updated = MemoryEntrySchema.parse(
        await rpc.call("settings.memory.feedback", { id: entry.id, action }),
      );
      setMemories((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : isZh ? "更新反馈失败" : "Feedback failed");
    } finally {
      setBusyId(undefined);
    }
  };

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
      setError(isZh ? "记忆内容不能为空" : "Memory content cannot be empty");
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
      setError(cause instanceof Error ? cause.message : isZh ? "保存记忆失败" : "Save failed");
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
      setError(
        cause instanceof Error ? cause.message : isZh ? "更新记忆状态失败" : "Update failed",
      );
    } finally {
      setBusyId(undefined);
    }
  };

  const removeEntry = async (entry: MemoryEntry) => {
    const label = memoryTitle(entry, isZh);
    if (
      !(await confirmDialog(
        isZh
          ? `删除记忆「${label}」？此操作不可撤销。`
          : `Delete memory “${label}”? This cannot be undone.`,
      ))
    )
      return;
    setBusyId(entry.id);
    setError("");
    try {
      await rpc.call("settings.memories.delete", { id: entry.id });
      setMemories((current) => current.filter((item) => item.id !== entry.id));
      if (editingId === entry.id) setEditingId(undefined);
      if (expandedId === entry.id) setExpandedId(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : isZh ? "删除记忆失败" : "Delete failed");
    } finally {
      setBusyId(undefined);
    }
  };

  const showControlBar =
    cognitiveMemoryEnabled !== undefined || onCognitiveMemoryChange !== undefined;

  if (loading && memories.length === 0 && !showControlBar) {
    return null;
  }

  const filterTabs: Array<{ id: MemoryFilterTab; label: string; count: number }> = [
    { id: "all", label: isZh ? "生效中" : "Active", count: tabCounts.all },
    { id: "semantic", label: isZh ? "语义事实" : "Facts", count: tabCounts.semantic },
    { id: "procedural", label: isZh ? "过程经验" : "Lessons", count: tabCounts.procedural },
    { id: "episodic", label: isZh ? "情景" : "Episodes", count: tabCounts.episodic },
    { id: "card", label: isZh ? "画像卡" : "Cards", count: tabCounts.card },
    ...(tabCounts.historical > 0
      ? [
          {
            id: "historical" as const,
            label: isZh ? "历史/已覆写" : "History",
            count: tabCounts.historical,
          },
        ]
      : []),
  ];

  return (
    <section
      className="wa-memory-records"
      aria-label={isZh ? "认知记忆与自动整理" : "Cognitive memory"}
    >
      {showControlBar ? (
        <div className="wa-memory-control-card" data-memory-control-bar>
          <div className="wa-memory-control-main">
            <div className="wa-memory-control-copy">
              <label className="wa-memory-control-title" htmlFor="wa-cognitive-memory-toggle">
                {t("settings.quick.reasoningBank")}
              </label>
              <p className="wa-memory-control-desc">{t("settings.quick.reasoningBankDesc")}</p>
            </div>
            <div className="wa-memory-control-actions">
              {onCognitiveMemoryChange ? (
                <label className="wa-set-switch" htmlFor="wa-cognitive-memory-toggle">
                  <input
                    id="wa-cognitive-memory-toggle"
                    type="checkbox"
                    role="switch"
                    aria-checked={cognitiveMemoryEnabled !== false}
                    aria-label={t("settings.quick.reasoningBank")}
                    checked={cognitiveMemoryEnabled !== false}
                    onChange={(event) => onCognitiveMemoryChange(event.currentTarget.checked)}
                  />
                  <span aria-hidden="true" />
                </label>
              ) : null}
              <button
                type="button"
                className="wa-settings-button wa-memory-consolidate-btn"
                disabled={dreamRunning}
                aria-busy={dreamRunning}
                onClick={() => void handleRunDream()}
              >
                {dreamRunning ? (
                  <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                ) : (
                  <Sparkles size={14} aria-hidden="true" />
                )}
                <span>
                  {dreamRunning
                    ? t("settings.memory.consolidating")
                    : t("settings.memory.consolidateNow")}
                </span>
              </button>
            </div>
          </div>
          {dreamFeedback || dreamStatus?.lastDreamAt || (dreamStatus?.pendingMessages ?? 0) > 0 ? (
            <div className="wa-memory-control-meta" role="status" aria-live="polite">
              {dreamFeedback ? <span>{dreamFeedback}</span> : null}
              {!dreamFeedback && dreamStatus?.lastDreamAt ? (
                <span>
                  {isZh
                    ? `上次整理：${formatDate(dreamStatus.lastDreamAt)}`
                    : `Last consolidated: ${formatDate(dreamStatus.lastDreamAt)}`}
                </span>
              ) : null}
              {(dreamStatus?.pendingMessages ?? 0) > 0 ? (
                <span>
                  {isZh
                    ? `待整理消息 ${dreamStatus?.pendingMessages} 条`
                    : `${dreamStatus?.pendingMessages} message(s) pending`}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="wa-extension-block-title">
        <strong>{isZh ? "对话中沉淀的认知记忆" : "Cognitive memories"}</strong>
        <span className="wa-extension-count">
          {isZh ? `${visible.length} 条` : `${visible.length}`}
        </span>
      </div>

      {scopedMemories.length > 0 ? (
        <div
          className="wa-memory-filter-bar"
          role="tablist"
          aria-label={isZh ? "记忆分层筛选" : "Memory layer filter"}
        >
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filterTab === tab.id}
              className={`wa-memory-filter-chip${filterTab === tab.id ? " is-active" : ""}`}
              onClick={() => setFilterTab(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="wa-memory-filter-count">{tab.count}</span>
            </button>
          ))}
        </div>
      ) : null}

      {error ? (
        <p className="wa-extension-site-error" role="alert">
          {error}
        </p>
      ) : null}
      {visible.length === 0 ? (
        <p className="wa-extension-site-hint">
          {isZh
            ? "当前分类暂无记忆。对话过程中系统会自动召回原文并定期整理事实、画像与操作经验，也可以点击上方「立即整理记忆」。"
            : "No memories in this view yet. Conversations are automatically consolidated into facts, profiles, and lessons, or click Consolidate now above."}
        </p>
      ) : (
        <ul className="wa-memory-card-list">
          {visible.map((entry) => {
            const expanded = expandedId === entry.id;
            const editing = editingId === entry.id;
            const active = entry.active !== false && entry.validUntil === undefined;
            const busy = busyId === entry.id;
            const isProcedural = entry.kind === "procedural";
            return (
              <li key={entry.id} className={`wa-memory-card${active ? "" : " is-inactive"}`}>
                <div className="wa-memory-card-head">
                  <div className="wa-memory-card-title-row">
                    <strong>{memoryTitle(entry, isZh)}</strong>
                    <span className={`wa-memory-kind-badge is-${entry.kind ?? "semantic"}`}>
                      {memoryKindLabel(entry, isZh)}
                    </span>
                    {isProcedural && (entry.supportCount ?? 1) > 1 ? (
                      <span
                        className="wa-extension-count"
                        title={isZh ? "验证支持次数" : "Support count"}
                      >
                        ×{entry.supportCount}
                      </span>
                    ) : null}
                    <span className="wa-extension-count">
                      {entry.scope === "global"
                        ? isZh
                          ? "全局"
                          : "Global"
                        : (entry.site ?? (isZh ? "站点" : "Site"))}
                    </span>
                    {entry.supersededBy ? (
                      <span className="wa-extension-count">{isZh ? "已覆写" : "Superseded"}</span>
                    ) : entry.procedureStatus === "retired" ? (
                      <span className="wa-extension-count">{isZh ? "已退役" : "Retired"}</span>
                    ) : !active ? (
                      <span className="wa-extension-count">{isZh ? "已停用" : "Inactive"}</span>
                    ) : null}
                  </div>
                  <div className="wa-memory-card-actions">
                    <span className="wa-memory-card-time">{formatDate(entry.updatedAt)}</span>
                    {isProcedural && active ? (
                      <>
                        <button
                          type="button"
                          className="wa-memory-action-btn wa-memory-icon-btn"
                          title={isZh ? "认可这条经验（提升权重）" : "Upvote lesson"}
                          aria-label={isZh ? "认可经验" : "Upvote lesson"}
                          disabled={busy}
                          onClick={() => void handleFeedback(entry, "upvote")}
                        >
                          <ThumbsUp size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="wa-memory-action-btn wa-memory-icon-btn"
                          title={isZh ? "踩这条经验（多次将自动退役）" : "Downvote lesson"}
                          aria-label={isZh ? "踩这条经验" : "Downvote lesson"}
                          disabled={busy}
                          onClick={() => void handleFeedback(entry, "downvote")}
                        >
                          <ThumbsDown size={12} aria-hidden="true" />
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="wa-memory-action-btn"
                      disabled={busy}
                      onClick={() => setExpandedId(expanded ? undefined : entry.id)}
                    >
                      {expanded ? (isZh ? "收起" : "Hide") : isZh ? "查看" : "View"}
                    </button>
                    <button
                      type="button"
                      className="wa-memory-action-btn"
                      disabled={busy}
                      onClick={() =>
                        void (isProcedural && !active
                          ? handleFeedback(entry, "restore")
                          : toggleActive(entry))
                      }
                    >
                      {active ? (isZh ? "停用" : "Disable") : isZh ? "启用" : "Enable"}
                    </button>
                    <button
                      type="button"
                      className="wa-memory-action-btn"
                      disabled={busy}
                      onClick={() => (editing ? setEditingId(undefined) : beginEdit(entry))}
                    >
                      {editing ? (isZh ? "取消" : "Cancel") : isZh ? "编辑" : "Edit"}
                    </button>
                    <button
                      type="button"
                      className="wa-memory-action-btn is-danger"
                      disabled={busy}
                      onClick={() => void removeEntry(entry)}
                    >
                      {isZh ? "删除" : "Delete"}
                    </button>
                  </div>
                </div>
                {editing ? (
                  <div className="wa-memory-edit-form">
                    <input
                      type="text"
                      className="wa-input-f"
                      aria-label={isZh ? "记忆标题" : "Memory title"}
                      placeholder={isZh ? "标题（可选）" : "Title (optional)"}
                      value={editTitle}
                      onChange={(event) => setEditTitle(event.currentTarget.value)}
                    />
                    <textarea
                      className="wa-input-f wa-textarea wa-memory-textarea"
                      aria-label={isZh ? "记忆正文" : "Memory content"}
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
                        {isZh ? "取消" : "Cancel"}
                      </button>
                      <button
                        type="button"
                        className="wa-settings-button wa-primary-command"
                        disabled={busy}
                        onClick={() => void saveEdit(entry)}
                      >
                        {isZh ? "保存修改" : "Save"}
                      </button>
                    </div>
                  </div>
                ) : expanded ? (
                  <div className="wa-memory-card-body">
                    <pre>{entry.content}</pre>
                    <small className="wa-memory-card-provenance">
                      {isZh ? `来源：${entry.provenance}` : `Source: ${entry.provenance}`}
                      {entry.entityId ? ` · #${entry.entityId}` : ""}
                      {entry.confidence !== undefined
                        ? ` · ${Math.round(entry.confidence * 100)}%`
                        : ""}
                    </small>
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
