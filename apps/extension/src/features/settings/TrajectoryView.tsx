import type { AgentBehaviorSettings, SettingsSnapshot } from "@duoflow/contracts";
import { Activity, Download, RefreshCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TrajectoryTraceRecord } from "../../platform/storage/database";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { Select } from "../../platform/ui/Select";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { buildTrajectoryZip, trajectoryFilename } from "../trajectory/export";
import { TrajectoryRecorder } from "../trajectory/recorder";
import {
  SettingsField,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
  useSettingsDesign,
} from "./SettingsDesign";
import { SettingsHelp } from "./SettingsHelp";

export function TrajectoryView({
  settings,
  initialConversationId,
  initialManagerOpen = false,
  onAgentChange,
}: {
  settings: SettingsSnapshot;
  initialConversationId?: string;
  initialManagerOpen?: boolean;
  onAgentChange(next: AgentBehaviorSettings): void;
}) {
  const sidepanel = useSettingsDesign();
  // The recorder is mounted once; settings are refreshed through updateSettings below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve the recorder for this view lifetime.
  const storage = useMemo(() => {
    const database = new DuoFlowDatabase();
    return { database, recorder: new TrajectoryRecorder(database, settings) };
  }, []);
  const [scope, setScope] = useState<"site" | "global">(settings.agent.trajectoryScope);
  const [query, setQuery] = useState(initialConversationId ?? "");
  const [managerOpen, setManagerOpen] = useState(initialManagerOpen);
  const [records, setRecords] = useState<TrajectoryTraceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string>();
  const [confirmId, setConfirmId] = useState<string>();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState("");
  const exportController = useRef<AbortController | undefined>(undefined);
  const listRequest = useRef(0);
  const disposeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    try {
      storage.recorder.updateSettings(settings);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "执行记录设置无效");
    }
  }, [settings, storage]);

  useEffect(() => {
    if (disposeTimer.current !== undefined) {
      clearTimeout(disposeTimer.current);
      disposeTimer.current = undefined;
    }
    return () => {
      exportController.current?.abort();
      // StrictMode replays effects immediately after cleanup in development. Defer final
      // disposal one task so the replayed setup can reclaim this still-mounted recorder.
      disposeTimer.current = setTimeout(() => {
        disposeTimer.current = undefined;
        void storage.recorder.dispose().finally(() => storage.database.close());
      }, 0);
    };
  }, [storage]);

  const refresh = useCallback(async () => {
    const request = ++listRequest.current;
    setLoading(true);
    setError(undefined);
    try {
      const next = await storage.recorder.list(scope);
      if (request === listRequest.current) setRecords(next);
    } catch (cause) {
      if (request === listRequest.current) {
        setError(cause instanceof Error ? cause.message : "执行轨迹读取失败");
      }
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [scope, storage.recorder]);

  useEffect(() => {
    void refresh();
    return () => {
      listRequest.current += 1;
    };
  }, [refresh]);

  const visible = records.filter((record) =>
    [record.title, record.traceId, record.conversationId, record.storageOrigin, record.status].some(
      (value) => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    ),
  );
  const totalBytes = records.reduce((sum, record) => sum + record.bytes, 0);

  const updateAgent = (patch: Partial<AgentBehaviorSettings>) =>
    onAgentChange({ ...settings.agent, ...patch });

  const exportRecord = async (record: TrajectoryTraceRecord) => {
    if (exportController.current) {
      exportController.current.abort();
      return;
    }
    const controller = new AbortController();
    exportController.current = controller;
    setBusyId(record.id);
    setError(undefined);
    setStatus("");
    try {
      const snapshot = await storage.recorder.snapshot(record.id);
      const blob = await buildTrajectoryZip(snapshot, { signal: controller.signal });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = trajectoryFilename(record.title);
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus(`已导出 ${record.title || record.traceId}`);
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") setStatus("导出已取消");
      else setError(cause instanceof Error ? cause.message : "执行轨迹导出失败");
    } finally {
      if (exportController.current === controller) exportController.current = undefined;
      setBusyId(undefined);
    }
  };

  const deleteRecord = async (record: TrajectoryTraceRecord) => {
    if (confirmId !== record.id) {
      setConfirmId(record.id);
      return;
    }
    setBusyId(record.id);
    setError(undefined);
    try {
      if (!(await storage.recorder.remove(record.id))) throw new Error("运行中的轨迹不能删除");
      setRecords((current) => current.filter((item) => item.id !== record.id));
      setConfirmId(undefined);
      setStatus("轨迹已删除");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "执行轨迹删除失败");
    } finally {
      setBusyId(undefined);
    }
  };

  const closeManager = () => {
    exportController.current?.abort();
    setConfirmId(undefined);
    setManagerOpen(false);
  };

  return (
    <SettingsSection
      className="wa-settings-section wa-trajectory-settings"
      aria-labelledby="trajectory-title"
      data-settings-section="trajectory"
      title="会话执行记录"
      note={
        sidepanel ? "轨迹仅保存在本机，不随 Google Drive 备份；切换范围只影响新运行。" : undefined
      }
      heading={
        <header className="wa-section-heading">
          <Activity size={16} strokeWidth={1.75} aria-hidden="true" />
          <h2 id="trajectory-title">会话执行记录</h2>
          <span
            className={
              settings.agent.trajectoryEnabled ? "wa-status-pill is-ready" : "wa-status-pill"
            }
          >
            {settings.agent.trajectoryEnabled ? "记录已启用" : "默认关闭"}
          </span>
        </header>
      }
    >
      {sidepanel ? (
        <>
          <SettingsSwitchRow
            id="wa-trajectory-enabled"
            label="记录执行过程"
            description="保存 Agent 的执行过程，便于复盘与排查。"
            checked={settings.agent.trajectoryEnabled}
            onChange={(trajectoryEnabled) => updateAgent({ trajectoryEnabled })}
          />
          <SettingsSwitchRow
            id="wa-llm-request-recording"
            label="记录每次 LLM 请求 messages"
            description="在本机保存脱敏请求，沿用保留期和容量限制。"
            checked={settings.agent.llmRequestRecordingEnabled}
            onChange={(llmRequestRecordingEnabled) => updateAgent({ llmRequestRecordingEnabled })}
          />
          <SettingsRow title="存储范围" description="切换范围仅影响新运行。">
            <Select
              id="wa-trajectory-scope"
              className="wa-set-select"
              aria-label="存储范围"
              value={settings.agent.trajectoryScope}
              onChange={(value) => updateAgent({ trajectoryScope: value as "site" | "global" })}
            >
              <option value="site">按站点保存</option>
              <option value="global">全站集中保存</option>
            </Select>
          </SettingsRow>
          <SettingsField label="保留时间" id="wa-trajectory-retention" help="天，范围 1–365。">
            <input
              id="wa-trajectory-retention"
              type="number"
              min={1}
              max={365}
              step={1}
              aria-label="保留时间"
              value={settings.agent.trajectoryRetentionDays}
              onChange={(event) =>
                updateAgent({
                  trajectoryRetentionDays: boundedInteger(event.currentTarget.value, 1, 365, 7),
                })
              }
            />
          </SettingsField>
          <SettingsField label="存储上限" id="wa-trajectory-capacity" help="MiB，范围 8–128。">
            <input
              id="wa-trajectory-capacity"
              type="number"
              min={8}
              max={128}
              step={1}
              aria-label="存储上限"
              value={settings.agent.trajectoryMaxMiB}
              onChange={(event) =>
                updateAgent({
                  trajectoryMaxMiB: boundedInteger(event.currentTarget.value, 8, 128, 128),
                })
              }
            />
          </SettingsField>
          <SettingsRow
            title="当前占用"
            description={
              <span role="status" aria-live="polite" data-trajectory-usage>
                {formatBytes(totalBytes)} · {records.length} 条记录
              </span>
            }
          >
            <button
              type="button"
              className="wa-set-btn"
              aria-label="刷新执行记录"
              onClick={() => void refresh()}
              disabled={loading}
            >
              <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
              刷新
            </button>
          </SettingsRow>
          <SettingsRow title="执行记录">
            <button type="button" className="wa-set-btn" onClick={() => setManagerOpen(true)}>
              管理记录
            </button>
          </SettingsRow>
        </>
      ) : (
        <>
          {" "}
          <div className="wa-capability-row wa-trajectory-toggle">
            <label className="wa-capability-copy" htmlFor="wa-trajectory-enabled">
              <strong id="wa-trajectory-enabled-label" className="wa-capability-title">
                记录执行过程
              </strong>
              <span id="wa-trajectory-enabled-description" className="wa-capability-description">
                保存 Agent 的执行过程，便于复盘与排查。
              </span>
            </label>
            <label className="wa-switch" htmlFor="wa-trajectory-enabled">
              <input
                id="wa-trajectory-enabled"
                type="checkbox"
                aria-labelledby="wa-trajectory-enabled-label"
                aria-describedby="wa-trajectory-enabled-description"
                checked={settings.agent.trajectoryEnabled}
                onChange={(event) =>
                  updateAgent({ trajectoryEnabled: event.currentTarget.checked })
                }
              />
              <span className="wa-switch-track" aria-hidden="true" />
            </label>
          </div>
          <div className="wa-capability-row wa-trajectory-toggle">
            <label className="wa-capability-copy" htmlFor="wa-llm-request-recording">
              <strong id="wa-llm-request-recording-label" className="wa-capability-title">
                记录每次 LLM 请求 messages
              </strong>
              <span id="wa-llm-request-recording-description" className="wa-capability-description">
                开启后在本机保存实际提交的完整请求（含提示与对话），凭据脱敏，沿用保留期和容量限制。
              </span>
            </label>
            <label className="wa-switch" htmlFor="wa-llm-request-recording">
              <input
                id="wa-llm-request-recording"
                type="checkbox"
                aria-labelledby="wa-llm-request-recording-label"
                aria-describedby="wa-llm-request-recording-description"
                checked={settings.agent.llmRequestRecordingEnabled}
                onChange={(event) =>
                  updateAgent({ llmRequestRecordingEnabled: event.currentTarget.checked })
                }
              />
              <span className="wa-switch-track" aria-hidden="true" />
            </label>
          </div>
          <div className="wa-field wa-trajectory-scope">
            <label className="wa-field-label" htmlFor="wa-trajectory-scope">
              存储范围
            </label>
            <div className="wa-field-control">
              <Select
                id="wa-trajectory-scope"
                value={settings.agent.trajectoryScope}
                onChange={(value) => updateAgent({ trajectoryScope: value as "site" | "global" })}
              >
                <option value="site">按站点保存</option>
                <option value="global">全站集中保存</option>
              </Select>
              <small>切换范围仅影响新运行。</small>
            </div>
          </div>
          <div className="wa-trajectory-settings-grid wa-trajectory-limits">
            <label className="wa-field">
              <span className="wa-field-label">保留时间</span>
              <span className="wa-trajectory-input">
                <input
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  aria-label="保留时间"
                  aria-describedby="wa-trajectory-retention-unit"
                  value={settings.agent.trajectoryRetentionDays}
                  onChange={(event) =>
                    updateAgent({
                      trajectoryRetentionDays: boundedInteger(event.currentTarget.value, 1, 365, 7),
                    })
                  }
                />
                <span id="wa-trajectory-retention-unit" className="wa-trajectory-unit">
                  天
                </span>
              </span>
            </label>
            <label className="wa-field">
              <span className="wa-field-label">存储上限</span>
              <span className="wa-trajectory-input">
                <input
                  type="number"
                  min={8}
                  max={128}
                  step={1}
                  aria-label="存储上限"
                  aria-describedby="wa-trajectory-capacity-unit"
                  value={settings.agent.trajectoryMaxMiB}
                  onChange={(event) =>
                    updateAgent({
                      trajectoryMaxMiB: boundedInteger(event.currentTarget.value, 8, 128, 128),
                    })
                  }
                />
                <span id="wa-trajectory-capacity-unit" className="wa-trajectory-unit">
                  MiB
                </span>
              </span>
            </label>
          </div>
          <div className="wa-form-row wa-trajectory-footer">
            <span className="wa-field-label wa-trajectory-storage-label">
              当前占用
              <SettingsHelp label="存储与备份说明">
                <p>
                  按站点保存时，各网站的记录彼此独立，跨站任务的详细轨迹留在目标网站。全站集中保存便于统一查看，实际容量受浏览器配额限制。
                </p>
                <p>
                  保留时间和存储上限用于当前范围。执行轨迹单独保存，不包含在 Google Drive 备份中。
                </p>
              </SettingsHelp>
            </span>
            <div className="wa-field-control wa-trajectory-storage">
              <span role="status" aria-live="polite">
                {formatBytes(totalBytes)} · {records.length} 条记录
              </span>
              <button
                type="button"
                className="wa-button"
                onClick={() => void refresh()}
                disabled={loading}
              >
                <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
                刷新
              </button>
              <button
                type="button"
                className="wa-button wa-trajectory-manage-button"
                onClick={() => setManagerOpen(true)}
              >
                管理记录
                <span aria-hidden="true">→</span>
              </button>
            </div>
          </div>
        </>
      )}
      {managerOpen ? (
        <TrajectoryManagerDialog
          scope={scope}
          onScopeChange={setScope}
          query={query}
          onQueryChange={setQuery}
          records={visible}
          recordCount={records.length}
          totalBytes={totalBytes}
          loading={loading}
          busyId={busyId}
          confirmId={confirmId}
          error={error}
          status={status}
          onRefresh={() => void refresh()}
          onExport={exportRecord}
          onDelete={deleteRecord}
          onClose={closeManager}
        />
      ) : null}
    </SettingsSection>
  );
}

function TrajectoryManagerDialog({
  scope,
  onScopeChange,
  query,
  onQueryChange,
  records,
  recordCount,
  totalBytes,
  loading,
  busyId,
  confirmId,
  error,
  status,
  onRefresh,
  onExport,
  onDelete,
  onClose,
}: {
  scope: "site" | "global";
  onScopeChange(scope: "site" | "global"): void;
  query: string;
  onQueryChange(query: string): void;
  records: TrajectoryTraceRecord[];
  recordCount: number;
  totalBytes: number;
  loading: boolean;
  busyId?: string | undefined;
  confirmId?: string | undefined;
  error?: string | undefined;
  status: string;
  onRefresh(): void;
  onExport(record: TrajectoryTraceRecord): Promise<void>;
  onDelete(record: TrajectoryTraceRecord): Promise<void>;
  onClose(): void;
}) {
  const sidepanel = useSettingsDesign();
  const dialogRef = useManagedDialog<HTMLElement>(onClose, 'input[type="search"]');
  const groups = [
    ...records
      .reduce((map, record) => {
        const key = `${record.storageOrigin}:${record.conversationId}`;
        const current = map.get(key) ?? {
          title: record.title,
          conversationId: record.conversationId,
          records: [] as TrajectoryTraceRecord[],
          bytes: 0,
        };
        current.records.push(record);
        current.bytes += record.bytes;
        map.set(key, current);
        return map;
      }, new Map<
        string,
        { title: string; conversationId: string; records: TrajectoryTraceRecord[]; bytes: number }
      >())
      .values(),
  ];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop closes on pointer input; Escape is handled by the managed dialog.
    <div
      className="wa-trajectory-manager-overlay"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="wa-trajectory-manager-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="执行轨迹管理"
      >
        <header className="wa-trajectory-manager-dialog-head">
          <div>
            <strong>执行轨迹管理</strong>
            <span>
              {records.length}/{recordCount} 条 · {formatBytes(totalBytes)}
            </span>
          </div>
          <div className="wa-trajectory-dialog-actions">
            <button
              type="button"
              className={sidepanel ? "wa-set-btn" : "wa-button"}
              onClick={onRefresh}
              disabled={loading}
            >
              <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
              刷新
            </button>
            <button
              type="button"
              className={
                sidepanel
                  ? "wa-set-btn wa-trajectory-dialog-close"
                  : "wa-button wa-trajectory-dialog-close"
              }
              aria-label="关闭执行轨迹管理"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className="wa-trajectory-manager">
          <div className="wa-trajectory-manager-filters">
            <label className="wa-field" htmlFor="wa-trajectory-manager-scope">
              <span className="wa-sr-only">查看范围</span>
              <Select
                id="wa-trajectory-manager-scope"
                aria-label="查看范围"
                value={scope}
                onChange={(value) => onScopeChange(value as "site" | "global")}
              >
                <option value="site">按站点保存</option>
                <option value="global">全站集中保存</option>
              </Select>
            </label>
            <label className="wa-field wa-trajectory-search">
              <span className="wa-sr-only">筛选执行轨迹</span>
              <input
                type="search"
                value={query}
                placeholder="筛选标题、来源、会话或状态"
                onChange={(event) => onQueryChange(event.currentTarget.value)}
              />
            </label>
          </div>
          {loading ? <p role="status">正在读取执行轨迹</p> : null}
          {!loading && records.length === 0 ? (
            <p className="wa-trajectory-empty">暂无执行轨迹</p>
          ) : null}
          {records.length > 0 ? (
            <ul className="wa-trajectory-list">
              {groups.map((group) => (
                <li className="wa-trajectory-conversation" key={group.records[0]?.id}>
                  <header>
                    <strong>{group.title || "未命名会话"}</strong>
                    <span>
                      {group.records.length} 条记录 · {formatBytes(group.bytes)}
                    </span>
                    <small>{group.conversationId}</small>
                  </header>
                  <ul>
                    {group.records.map((record) => {
                      const active = record.activeRuns.some((run) => run.leaseUntil > Date.now());
                      return (
                        <li key={record.id} className="wa-trajectory-row">
                          <div className="wa-trajectory-record">
                            <strong>{record.title || "未命名任务"}</strong>
                            <span>
                              {new Date(record.startedAt).toLocaleString()} ·{" "}
                              {record.status === "running"
                                ? "记录中"
                                : record.complete
                                  ? "已结束"
                                  : "记录不完整"}{" "}
                              · {record.runCount} 次运行 · {formatBytes(record.bytes)}
                            </span>
                            <span>
                              {record.storageOrigin === "*" ? "全站范围" : record.storageOrigin} ·
                              会话 {record.conversationId}
                            </span>
                          </div>
                          <div className="wa-trajectory-actions">
                            <button
                              type="button"
                              className={sidepanel ? "wa-set-btn" : "wa-button"}
                              disabled={busyId !== undefined && busyId !== record.id}
                              onClick={() => void onExport(record)}
                            >
                              <Download size={14} strokeWidth={1.75} aria-hidden="true" />
                              {busyId === record.id ? "取消导出" : "导出 ZIP"}
                            </button>
                            <button
                              type="button"
                              className={sidepanel ? "wa-set-btn is-danger" : "wa-button is-danger"}
                              disabled={active || busyId !== undefined}
                              onClick={() => void onDelete(record)}
                            >
                              <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                              {confirmId === record.id ? "再次确认删除" : "删除"}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          ) : null}
          {error ? (
            <p role="alert" className="wa-trajectory-error">
              {error}
            </p>
          ) : null}
          {status ? (
            <p role="status" className="wa-trajectory-status">
              {status}
            </p>
          ) : null}
          <p className="wa-trajectory-privacy">
            轨迹可能包含用户输入、网页内容和工具数据。常见凭据会在落盘前脱敏，但导出前仍应审阅；完整记录不代表任务成功。
          </p>
        </div>
      </section>
    </div>
  );
}

function boundedInteger(value: string, minimum: number, maximum: number, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(minimum, Math.min(maximum, Math.floor(parsed)))
    : fallback;
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}
