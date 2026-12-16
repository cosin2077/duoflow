import { RefreshCw, Trash2, X } from "lucide-react";
import { useEffect } from "react";
import { formatBytes } from "../../platform/format-bytes";
import type { ConfigSyncPullMode, ConfigSyncSummary } from "../server/config-sync";

export interface CloudSnapshotRow {
  key: string;
  version?: string | undefined;
  shortHash?: string | undefined;
  updatedAt: number;
  sizeBytes: number;
  summary: ConfigSyncSummary;
  isLatest: boolean;
  canDelete?: boolean | undefined;
}

function formatSnapshotTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatSnapshotSummary(summary: ConfigSyncSummary, isZh: boolean): string {
  if (!isZh) {
    const parts = [`${summary.providerCount} model(s)`];
    if (summary.memoryCount > 0) parts.push(`${summary.memoryCount} memories`);
    if (summary.skillGuideCount > 0) parts.push(`${summary.skillGuideCount} skills`);
    const rules = summary.hookCount + summary.automationCount;
    if (rules > 0) parts.push(`${rules} rules`);
    return parts.join(" · ");
  }
  const parts = [`${summary.providerCount} 个模型`];
  if (summary.memoryCount > 0) parts.push(`${summary.memoryCount} 条记忆`);
  if (summary.skillGuideCount > 0) parts.push(`${summary.skillGuideCount} 个技能`);
  const rules = summary.hookCount + summary.automationCount;
  if (rules > 0) parts.push(`${rules} 条规则`);
  return parts.join(" · ");
}

export function CloudSnapshotsModal({
  open,
  title,
  isZh = true,
  snapshots,
  refreshing,
  disabled = false,
  error,
  showMerge = true,
  canPruneOld = false,
  pruning = false,
  footerNote,
  onRefresh,
  onPruneOld,
  onDeleteAll,
  onPull,
  onDelete,
  onClose,
}: {
  open: boolean;
  title: string;
  isZh?: boolean;
  snapshots: readonly CloudSnapshotRow[];
  refreshing: boolean;
  disabled?: boolean;
  error?: string | undefined;
  showMerge?: boolean;
  canPruneOld?: boolean;
  pruning?: boolean;
  footerNote?: string | undefined;
  onRefresh?: (() => void) | undefined;
  onPruneOld?: (() => void) | undefined;
  onDeleteAll?: (() => void) | undefined;
  onPull(mode: ConfigSyncPullMode, version: string | undefined): void;
  onDelete?: ((version: string | undefined, isLatest: boolean) => void) | undefined;
  onClose(): void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, open]);

  if (!open) return null;

  const totalBytes = snapshots.reduce((sum, item) => sum + item.sizeBytes, 0);
  const actionsDisabled = disabled || refreshing;

  return (
    <div className="wa-cloud-sync-modal-backdrop">
      <button
        type="button"
        className="wa-cloud-sync-modal-scrim"
        aria-label={isZh ? "关闭云端备份管理" : "Close cloud backup manager"}
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        className="wa-cloud-sync-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isZh ? "管理云端备份" : "Manage cloud backups"}
        data-cloud-sync-snapshots
      >
        <div className="wa-cloud-sync-modal-header">
          <h3 className="wa-cloud-sync-modal-title">{title}</h3>
          <div className="wa-cloud-sync-modal-header-actions">
            {onRefresh ? (
              <button
                type="button"
                className="wa-cloud-sync-ghost-btn"
                aria-label={isZh ? "刷新云端备份列表" : "Refresh cloud backups"}
                disabled={actionsDisabled}
                onClick={onRefresh}
              >
                <RefreshCw
                  size={13}
                  aria-hidden="true"
                  className={refreshing ? "wa-spin" : undefined}
                />
                <span>
                  {refreshing ? (isZh ? "刷新中..." : "Refreshing...") : isZh ? "刷新" : "Refresh"}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              className="wa-cloud-sync-ghost-icon"
              aria-label={isZh ? "关闭云端备份管理" : "Close cloud backup manager"}
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="wa-cloud-sync-modal-toolbar">
          <span>
            {refreshing && snapshots.length === 0
              ? isZh
                ? "正在从云端同步最新备份列表…"
                : "Fetching latest cloud snapshots…"
              : isZh
                ? `共 ${snapshots.length} 份备份 · 总计 ${formatBytes(totalBytes)}`
                : `${snapshots.length} backup(s) · ${formatBytes(totalBytes)} total`}
          </span>
          <div className="wa-cloud-sync-modal-toolbar-actions">
            {canPruneOld && onPruneOld ? (
              <button
                type="button"
                className="wa-cloud-sync-ghost-btn is-danger"
                disabled={actionsDisabled}
                onClick={onPruneOld}
              >
                <span>
                  {pruning
                    ? isZh
                      ? "清理中..."
                      : "Pruning..."
                    : isZh
                      ? "清理旧备份"
                      : "Prune older"}
                </span>
              </button>
            ) : null}
            {onDeleteAll && snapshots.length > 0 ? (
              <button
                type="button"
                className="wa-cloud-sync-ghost-btn is-danger"
                disabled={actionsDisabled}
                onClick={onDeleteAll}
              >
                <span>{isZh ? "删除全部" : "Delete all"}</span>
              </button>
            ) : null}
          </div>
        </div>
        {error ? (
          <div className="wa-cloud-sync-modal-empty is-error" role="alert">
            {error}
          </div>
        ) : snapshots.length === 0 ? (
          <div className="wa-cloud-sync-modal-empty" role="status">
            {refreshing
              ? isZh
                ? "正在获取云端最新备份…"
                : "Loading cloud backups…"
              : isZh
                ? "云端暂无配置备份"
                : "No cloud config backups yet"}
          </div>
        ) : (
          <ul className="wa-cloud-sync-snapshot-list">
            {snapshots.map((item) => (
              <li key={item.key} className="wa-cloud-sync-snapshot-item">
                <div className="wa-cloud-sync-snapshot-info">
                  <div className="wa-cloud-sync-snapshot-head">
                    <span className="wa-cloud-sync-snapshot-time">
                      {formatSnapshotTime(item.updatedAt)}
                    </span>
                    {item.shortHash ? (
                      <code className="wa-cloud-sync-snapshot-hash">#{item.shortHash}</code>
                    ) : null}
                    {item.isLatest ? (
                      <span className="wa-cloud-sync-snapshot-badge">
                        {isZh ? "最新" : "Latest"}
                      </span>
                    ) : null}
                    <span className="wa-cloud-sync-snapshot-size">
                      {formatBytes(item.sizeBytes)}
                    </span>
                  </div>
                  <div className="wa-cloud-sync-snapshot-meta">
                    {formatSnapshotSummary(item.summary, isZh)}
                    {item.summary.deviceName ? ` · ${item.summary.deviceName}` : ""}
                  </div>
                </div>
                <div className="wa-cloud-sync-snapshot-actions">
                  <button
                    type="button"
                    className="wa-cloud-sync-ghost-btn"
                    disabled={actionsDisabled}
                    onClick={() => {
                      onClose();
                      onPull("replace", item.version);
                    }}
                  >
                    {isZh ? "还原" : "Restore"}
                  </button>
                  {showMerge ? (
                    <button
                      type="button"
                      className="wa-cloud-sync-ghost-btn"
                      disabled={actionsDisabled}
                      onClick={() => {
                        onClose();
                        onPull("merge", item.version);
                      }}
                    >
                      {isZh ? "合并" : "Merge"}
                    </button>
                  ) : null}
                  {onDelete && item.canDelete !== false ? (
                    <button
                      type="button"
                      className="wa-cloud-sync-ghost-icon is-danger"
                      aria-label={isZh ? "删除此备份" : "Delete snapshot"}
                      title={isZh ? "删除此备份" : "Delete snapshot"}
                      disabled={actionsDisabled}
                      onClick={() => onDelete(item.version, item.isLatest)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {footerNote ? <div className="wa-cloud-sync-modal-footer">{footerNote}</div> : null}
      </div>
    </div>
  );
}
