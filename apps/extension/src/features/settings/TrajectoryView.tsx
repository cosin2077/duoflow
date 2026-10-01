import type { AgentBehaviorSettings, SettingsSnapshot } from "@web-assist/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TrajectoryTraceRecord } from "../../platform/storage/database";
import { WebAssistDatabase } from "../../platform/storage/database";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { buildTrajectoryZip, trajectoryFilename } from "../trajectory/export";
import { TrajectoryRecorder } from "../trajectory/recorder";

export function TrajectoryView({
  settings,
  onAgentChange,
}: {
  settings: SettingsSnapshot;
  onAgentChange(next: AgentBehaviorSettings): void;
}) {
  // The recorder is mounted once; settings are refreshed through updateSettings below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve the recorder for this view lifetime.
  const storage = useMemo(() => {
    const database = new WebAssistDatabase();
    return { database, recorder: new TrajectoryRecorder(database, settings) };
  }, []);
  const [scope, setScope] = useState<"site" | "global">(settings.agent.trajectoryScope);
  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<TrajectoryTraceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string>();
  const [confirmId, setConfirmId] = useState<string>();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState("");
  const exportController = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    storage.recorder.updateSettings(settings);
  }, [settings, storage]);

  useEffect(
    () => () => {
      exportController.current?.abort();
      void storage.recorder.dispose().finally(() => storage.database.close());
    },
    [storage],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      setRecords(await storage.recorder.list(scope));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "执行轨迹读取失败");
    } finally {
      setLoading(false);
    }
  }, [scope, storage.recorder]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const visible = records.filter((record) =>
    [record.title, record.traceId, record.conversationId, record.storageOrigin].some((value) =>
      value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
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

  return (
    <section
      className="wa-settings-section wa-trajectory-settings"
      aria-labelledby="trajectory-title"
      data-settings-section="trajectory"
    >
      <header className="wa-section-heading">
        <WebAssistIcon name="activity" aria-hidden="true" />
        <h2 id="trajectory-title">执行轨迹</h2>
        <span
          className={
            settings.agent.trajectoryEnabled ? "wa-status-pill is-ready" : "wa-status-pill"
          }
        >
          {settings.agent.trajectoryEnabled ? "记录已启用" : "默认关闭"}
        </span>
      </header>
      <label className="wa-switch-line">
        <input
          type="checkbox"
          checked={settings.agent.trajectoryEnabled}
          onChange={(event) => updateAgent({ trajectoryEnabled: event.currentTarget.checked })}
        />
        <span>
          记录 Agent 执行轨迹
          <small>
            记录模型请求、工具调用和运行状态。内容保存在扩展 IndexedDB，与会话备份分离。
          </small>
        </span>
      </label>
      <div className="wa-trajectory-settings-grid">
        <label className="wa-field">
          <span className="wa-field-label">存储范围</span>
          <select
            value={settings.agent.trajectoryScope}
            onChange={(event) =>
              updateAgent({ trajectoryScope: event.currentTarget.value as "site" | "global" })
            }
          >
            <option value="site">按来源站点分区</option>
            <option value="global">全站集中管理</option>
          </select>
          <small>范围固定在新运行开始时；切换不会迁移已有轨迹。</small>
        </label>
        <label className="wa-field">
          <span className="wa-field-label">保留天数</span>
          <input
            type="number"
            min={1}
            max={365}
            step={1}
            value={settings.agent.trajectoryRetentionDays}
            onChange={(event) =>
              updateAgent({
                trajectoryRetentionDays: boundedInteger(event.currentTarget.value, 1, 365, 7),
              })
            }
          />
        </label>
        <label className="wa-field">
          <span className="wa-field-label">存储上限（MiB）</span>
          <input
            type="number"
            min={8}
            max={128}
            step={1}
            value={settings.agent.trajectoryMaxMiB}
            onChange={(event) =>
              updateAgent({
                trajectoryMaxMiB: boundedInteger(event.currentTarget.value, 8, 128, 128),
              })
            }
          />
        </label>
      </div>
      <div className="wa-trajectory-manager">
        <div className="wa-trajectory-manager-head">
          <div>
            <strong>轨迹记录</strong>
            <span>
              {formatBytes(totalBytes)} · {records.length} 条
            </span>
          </div>
          <button
            type="button"
            className="wa-button"
            onClick={() => void refresh()}
            disabled={loading}
          >
            <WebAssistIcon name="refresh" aria-hidden="true" />
            刷新
          </button>
        </div>
        <div className="wa-trajectory-manager-filters">
          <label className="wa-field">
            <span className="wa-sr-only">查看范围</span>
            <select
              value={scope}
              onChange={(event) => setScope(event.currentTarget.value as "site" | "global")}
            >
              <option value="site">按来源站点分区</option>
              <option value="global">全站集中管理</option>
            </select>
          </label>
          <label className="wa-field wa-trajectory-search">
            <span className="wa-sr-only">筛选执行轨迹</span>
            <input
              type="search"
              value={query}
              placeholder="筛选标题、来源或会话"
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
        </div>
        {loading ? <p role="status">正在读取执行轨迹</p> : null}
        {!loading && visible.length === 0 ? (
          <p className="wa-trajectory-empty">暂无执行轨迹</p>
        ) : null}
        {visible.length > 0 ? (
          <ul className="wa-trajectory-list">
            {visible.map((record) => {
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
                      {record.storageOrigin === "*" ? "全站范围" : record.storageOrigin} · 会话{" "}
                      {record.conversationId}
                    </span>
                  </div>
                  <div className="wa-trajectory-actions">
                    <button
                      type="button"
                      className="wa-button"
                      disabled={busyId !== undefined && busyId !== record.id}
                      onClick={() => void exportRecord(record)}
                    >
                      <WebAssistIcon name="download" aria-hidden="true" />
                      {busyId === record.id ? "取消导出" : "导出 ZIP"}
                    </button>
                    <button
                      type="button"
                      className="wa-button is-danger"
                      disabled={active || busyId !== undefined}
                      onClick={() => void deleteRecord(record)}
                    >
                      <WebAssistIcon name="trash" aria-hidden="true" />
                      {confirmId === record.id ? "再次确认删除" : "删除"}
                    </button>
                  </div>
                </li>
              );
            })}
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
