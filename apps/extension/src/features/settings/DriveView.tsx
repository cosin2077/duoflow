import type { ServiceSettings } from "@duoflow/contracts";
import { Cloud, CloudDownload, CloudUpload, Unplug } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";

import type { ArchiveSummary } from "../backup/archive";
import type { DriveConnectionStatus } from "../drive/contracts";
import { chromeDriveSource, type DriveSource } from "../drive/source";
import { SecretInput } from "./SecretInput";
import {
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
  useSettingsDesign,
} from "./SettingsDesign";
import { useDebouncedCommit } from "./use-debounced-commit";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusLabel(status: DriveConnectionStatus): string {
  if (status.state === "not-configured") return "未配置";
  if (status.state === "disconnected") return "未连接";
  return status.account ? `已连接 ${status.account}` : "已连接";
}

export function DriveView({
  settings,
  onSave,
  source = chromeDriveSource,
  onRestore,
  resetSignal,
  variant = "native",
}: {
  settings: ServiceSettings["drive"];
  onSave(settings: ServiceSettings["drive"]): void;
  source?: DriveSource;
  onRestore?(): Promise<void> | void;
  resetSignal?: number;
  variant?: "shared" | "native";
}) {
  const confirmDialog = useConfirmDialog();
  const sidepanel = useSettingsDesign();
  const fieldId = useId();
  const {
    draft: drive,
    setDraft,
    flush,
    commitNow,
  } = useDebouncedCommit({
    value: settings,
    onCommit: onSave,
    resetSignal,
  });
  const configured = Boolean(drive.clientId);
  const [open, setOpen] = useState(true);
  const [connection, setConnection] = useState<DriveConnectionStatus>(
    configured ? { state: "disconnected" } : { state: "not-configured" },
  );
  const [passphrase, setPassphrase] = useState("");
  const [authorizationCode, setAuthorizationCode] = useState("");
  const [busy, setBusy] = useState<string>();
  const [result, setResult] = useState<string>();
  const [error, setError] = useState<string>();
  const [archiveHistory, setArchiveHistory] = useState<ArchiveSummary[]>([]);
  const [selectedArchive, setSelectedArchive] = useState("");
  const connected = connection.state === "connected";
  const archiveSelectionKey = (archive: ArchiveSummary): string => archive.sourceId ?? archive.id;
  useEffect(() => {
    let active = true;
    void source
      .status()
      .then((status) => {
        if (active) setConnection(status);
      })
      .catch(() => {
        if (active)
          setConnection(configured ? { state: "disconnected" } : { state: "not-configured" });
      });
    return () => {
      active = false;
    };
  }, [configured, source]);
  const execute = (name: string, operation: () => Promise<void>) => {
    setBusy(name);
    setError(undefined);
    setResult(undefined);
    void operation()
      .catch(() => setError("Google Drive 操作失败，请检查授权和网络后重试"))
      .finally(() => setBusy(undefined));
  };
  const submitManualCode = () => {
    const code = authorizationCode.trim();
    if (!code || connected || busy !== undefined) return;
    execute("manualComplete", async () => {
      setConnection(await source.completeManual(code));
      setAuthorizationCode("");
      setResult("Google Drive 已连接");
    });
  };
  const disconnect = () => {
    void (async () => {
      if (!(await confirmDialog("断开 Google Drive 将清除本地授权和自动备份密码。确认继续？")))
        return;
      execute("disconnect", async () => {
        const result = await source.disconnect();
        setConnection(configured ? { state: "disconnected" } : { state: "not-configured" });
        setResult(
          result.remoteRevoked
            ? "已断开 Google Drive，并已在 Google 端撤销授权"
            : "已清除本地 Google Drive 授权；远端授权未撤销，可到 Google 账号页移除访问权限",
        );
      });
    })();
  };
  const restore = () => {
    void (async () => {
      if (
        !(await confirmDialog(
          "将用 Google Drive 备份覆盖扩展设置、会话与本地数据。当前 Drive 连接凭据会保留。确认继续？",
        ))
      ) {
        return;
      }
      execute("restore", async () => {
        await source.restore(passphrase);
        await onRestore?.();
        setResult("已从云端恢复");
      });
    })();
  };
  const archiveAvailable =
    source.archiveBackup !== undefined &&
    source.archiveList !== undefined &&
    source.archiveRestore !== undefined;
  const refreshArchiveHistory = () => {
    if (!source.archiveList) return;
    execute("archiveList", async () => {
      const rows = await source.archiveList?.();
      const parsed =
        rows?.flatMap((row) => {
          if (!row || typeof row !== "object" || Array.isArray(row)) return [];
          const value = row as Partial<ArchiveSummary>;
          return typeof value.id === "string" && value.counts && value.coverage
            ? [value as ArchiveSummary]
            : [];
        }) ?? [];
      setArchiveHistory(parsed);
      setSelectedArchive(parsed[0] ? archiveSelectionKey(parsed[0]) : "");
    });
  };
  if (sidepanel)
    return (
      <>
        <SettingsGroup title="Google Drive 备份" note="OAuth 授权后，可手动或自动备份配置与会话。">
          {variant === "native" ? (
            <SettingsField label="OAuth Client ID" id={`${fieldId}-client`}>
              <input
                id={`${fieldId}-client`}
                value={drive.clientId}
                placeholder="Google OAuth Client ID"
                onChange={(event) => setDraft({ ...drive, clientId: event.currentTarget.value })}
                onBlur={flush}
              />
            </SettingsField>
          ) : null}
          <SettingsRow title="连接状态" description={statusLabel(connection)}>
            <button
              className="wa-set-btn"
              type="button"
              disabled={(variant === "native" && !configured) || connected || busy !== undefined}
              onClick={() =>
                execute(variant === "shared" ? "manualStart" : "connect", async () => {
                  flush();
                  if (variant === "shared") {
                    await source.startManual(drive.clientId);
                    setResult("授权后请粘贴回调 URL 中的 code 参数");
                  } else setConnection(await source.connect(drive.clientId));
                })
              }
            >
              {busy === "manualStart" || busy === "connect" ? "连接中" : "连接"}
            </button>
          </SettingsRow>
          {variant === "shared" && !connected ? (
            <SettingsField
              label="Google Drive OAuth 授权码"
              id={`${fieldId}-code`}
              help="粘贴授权回调 URL 中 code= 的参数。"
            >
              <input
                id={`${fieldId}-code`}
                aria-label="Google Drive OAuth 授权码"
                value={authorizationCode}
                placeholder="OAuth 授权码"
                spellCheck={false}
                disabled={busy !== undefined}
                onChange={(event) => setAuthorizationCode(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) submitManualCode();
                }}
              />
            </SettingsField>
          ) : null}
          {variant === "shared" && !connected ? (
            <SettingsRow title="完成授权">
              <button
                className="wa-set-btn"
                type="button"
                disabled={busy !== undefined || !authorizationCode.trim()}
                onClick={submitManualCode}
              >
                {busy === "manualComplete" ? "提交中" : "提交"}
              </button>
            </SettingsRow>
          ) : null}
          <SettingsRow title="测试连接">
            <button
              className="wa-set-btn"
              type="button"
              disabled={!connected || busy !== undefined}
              onClick={() =>
                execute("test", async () => {
                  setConnection(await source.test());
                  setResult("连接正常");
                })
              }
            >
              {busy === "test" ? "测试中" : "测试"}
            </button>
          </SettingsRow>
          <SettingsRow title="断开连接">
            <button
              className="wa-set-btn"
              type="button"
              disabled={!connected || busy !== undefined}
              onClick={disconnect}
            >
              {busy === "disconnect" ? "断开中" : "断开"}
            </button>
          </SettingsRow>
          <SecretInput
            id={`${fieldId}-password`}
            label="Drive 备份密码"
            autoComplete="new-password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.currentTarget.value)}
          />
          {archiveAvailable ? (
            <>
              <SettingsRow title="Archive v5 归档">
                <button
                  className="wa-set-btn"
                  type="button"
                  disabled={!connected || busy !== undefined}
                  onClick={() =>
                    execute("archiveBackup", async () => {
                      const result = await source.archiveBackup?.();
                      setResult(
                        result
                          ? `已创建归档 ${result.sites} 个站点 · ${formatBytes(result.bytes)}`
                          : "已创建归档",
                      );
                    })
                  }
                >
                  {busy === "archiveBackup" ? "归档中" : "立即归档"}
                </button>
              </SettingsRow>
              <SettingsRow title="归档版本">
                <button
                  className="wa-set-btn"
                  type="button"
                  disabled={!connected || busy !== undefined}
                  onClick={refreshArchiveHistory}
                >
                  {busy === "archiveList" ? "读取中" : "归档历史"}
                </button>
              </SettingsRow>
            </>
          ) : null}
          <SettingsRow title="加密备份">
            <button
              className="wa-set-btn"
              type="button"
              disabled={!connected || passphrase.length < 8 || busy !== undefined}
              onClick={() =>
                execute("backup", async () => {
                  const result = await source.backup(passphrase);
                  setResult(`已备份 ${formatBytes(result.bytes)}`);
                })
              }
            >
              {busy === "backup" ? "备份中" : "立即备份"}
            </button>
          </SettingsRow>
          <SettingsRow title="恢复加密备份">
            <button
              className="wa-set-btn"
              type="button"
              disabled={!connected || passphrase.length < 8 || busy !== undefined}
              onClick={restore}
            >
              {busy === "restore" ? "恢复中" : "从云端恢复"}
            </button>
          </SettingsRow>
          <SettingsSwitchRow
            label="会话变更后自动备份到 Google Drive"
            checked={drive.autoBackup}
            onChange={(autoBackup) => commitNow({ ...drive, autoBackup })}
          />
          {result || error ? (
            <SettingsRow
              title="操作结果"
              description={
                <span role={error ? "alert" : "status"} title={error ?? result}>
                  {error ?? result}
                </span>
              }
            />
          ) : null}
        </SettingsGroup>
        {archiveAvailable && archiveHistory.length ? (
          <SettingsGroup title="归档历史">
            <SettingsRow title="选择归档版本">
              <Select
                className="wa-set-select"
                aria-label="选择归档版本"
                value={selectedArchive}
                onChange={setSelectedArchive}
              >
                {archiveHistory.map((archive) => (
                  <option key={archiveSelectionKey(archive)} value={archiveSelectionKey(archive)}>
                    {new Date(archive.createdAt).toLocaleString()} · {archive.sites} 个站点
                  </option>
                ))}
              </Select>
            </SettingsRow>
            {archiveHistory
              .filter((archive) => archiveSelectionKey(archive) === selectedArchive)
              .map((archive) => (
                <SettingsRow
                  key={archive.id}
                  title="归档预览"
                  description={`${archive.sites} 个站点 · ${archive.counts.conversations} 个会话`}
                >
                  <button
                    className="wa-set-btn"
                    type="button"
                    disabled={!connected || busy !== undefined}
                    onClick={() => {
                      void (async () => {
                        if (
                          !(await confirmDialog(
                            `将恢复 ${archive.sites} 个站点、${archive.counts.conversations} 个会话、${archive.counts.annotations} 个标注和 ${archive.counts.attachments} 个附件，并覆盖本地数据。归档中的生命周期 Hook 和自定义工具脚本不会导入。确认继续？`,
                          ))
                        )
                          return;
                        execute("archiveRestore", async () => {
                          const restored = await source.archiveRestore?.(
                            archive.id,
                            archive.sourceId,
                          );
                          await onRestore?.();
                          setResult(
                            restored?.skipped?.length
                              ? `已从归档恢复；已跳过：${restored.skipped.join("、")}`
                              : "已从归档恢复",
                          );
                        });
                      })();
                    }}
                  >
                    {busy === "archiveRestore" ? "恢复中" : "恢复选中归档"}
                  </button>
                </SettingsRow>
              ))}
          </SettingsGroup>
        ) : null}
      </>
    );
  if (variant === "shared") {
    return (
      <div className="wa-service-box">
        <div className="wa-service-head">
          <div>
            <div className="wa-service-title-row">
              <div className="wa-service-title">Google Drive 备份</div>
              <span
                className={
                  connected ? "wa-service-status-inline is-ready" : "wa-service-status-inline"
                }
                role="status"
                aria-label={statusLabel(connection)}
                title={statusLabel(connection)}
              >
                <span className="wa-service-status-dot" aria-hidden="true" />
                <span>{statusLabel(connection)}</span>
              </span>
            </div>
            <div className="wa-service-meta">OAuth 授权后可手动或自动备份配置与会话。</div>
          </div>
        </div>
        <SettingsField
          label="OAuth Client ID"
          id={`${fieldId}-client`}
          optionsTag="label"
          optionsClassName="wa-field"
        >
          <input
            id={`${fieldId}-client`}
            aria-label="Google Drive OAuth Client ID"
            value={drive.clientId}
            placeholder="Google OAuth Client ID"
            onChange={(event) => setDraft({ ...drive, clientId: event.currentTarget.value })}
            onBlur={flush}
          />
        </SettingsField>
        <SettingsField
          label="Drive 备份密码"
          id={`${fieldId}-backup-password`}
          optionsTag="label"
          optionsClassName="wa-field"
        >
          <SecretInput
            id={`${fieldId}-backup-password`}
            label="Drive 备份密码"
            autoComplete="new-password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.currentTarget.value)}
          />
        </SettingsField>
        {!connected ? (
          <div className="wa-drive-code-row">
            <input
              className="wa-input-f"
              aria-label="Google Drive OAuth 授权码"
              placeholder="授权后粘贴地址栏 URL 中 code= 的参数"
              spellCheck={false}
              value={authorizationCode}
              disabled={busy !== undefined}
              onChange={(event) => setAuthorizationCode(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) submitManualCode();
              }}
            />
            <button
              className="wa-settings-button wa-primary-command"
              type="button"
              disabled={busy !== undefined}
              onClick={submitManualCode}
            >
              {busy === "manualComplete" ? "提交中" : "提交"}
            </button>
          </div>
        ) : null}
        <div className="wa-drive-actions">
          <button
            className="wa-settings-button wa-primary-command"
            type="button"
            disabled={connected || busy !== undefined}
            onClick={() =>
              execute("manualStart", async () => {
                flush();
                await source.startManual(drive.clientId);
                setResult("已打开 Google 授权页，授权后请粘贴回调 URL 中的 code 参数");
              })
            }
          >
            {busy === "manualStart" ? "连接中" : "连接"}
          </button>
          <button
            className="wa-settings-button"
            type="button"
            disabled={!connected || busy !== undefined}
            onClick={() =>
              execute("test", async () => {
                setConnection(await source.test());
                setResult("连接正常");
              })
            }
          >
            {busy === "test" ? "测试中" : "测试"}
          </button>
          <button
            className="wa-settings-button wa-danger-command"
            type="button"
            disabled={!connected || busy !== undefined}
            onClick={disconnect}
          >
            {busy === "disconnect" ? "断开中" : "断开"}
          </button>
        </div>
        <div className="wa-drive-actions wa-drive-backup-actions">
          {archiveAvailable ? (
            <>
              <button
                className="wa-settings-button wa-primary-command"
                type="button"
                disabled={!connected || busy !== undefined}
                onClick={() =>
                  execute("archiveBackup", async () => {
                    const result = await source.archiveBackup?.();
                    setResult(
                      result
                        ? `已创建归档 ${result.sites} 个站点 · ${formatBytes(result.bytes)}`
                        : "已创建归档",
                    );
                  })
                }
              >
                {busy === "archiveBackup" ? "归档中" : "立即归档"}
              </button>
              <button
                className="wa-settings-button"
                type="button"
                disabled={!connected || busy !== undefined}
                onClick={refreshArchiveHistory}
              >
                {busy === "archiveList" ? "读取中" : "归档历史"}
              </button>
            </>
          ) : null}
          <button
            className="wa-settings-button wa-primary-command"
            type="button"
            disabled={!connected || passphrase.length < 8 || busy !== undefined}
            onClick={() =>
              execute("backup", async () => {
                const backedUp = await source.backup(passphrase);
                setResult(`已备份 ${formatBytes(backedUp.bytes)}`);
              })
            }
          >
            {busy === "backup" ? "备份中" : "立即备份"}
          </button>
          <button
            className="wa-settings-button"
            type="button"
            disabled={!connected || passphrase.length < 8 || busy !== undefined}
            onClick={restore}
          >
            {busy === "restore" ? "恢复中" : "从云端恢复"}
          </button>
        </div>
        {archiveAvailable && archiveHistory.length > 0 ? (
          <div className="wa-drive-archive-history">
            <Select
              className="wa-input-f"
              aria-label="选择归档版本"
              value={selectedArchive}
              onChange={(value) => setSelectedArchive(value)}
            >
              {archiveHistory.map((archive) => (
                <option key={archiveSelectionKey(archive)} value={archiveSelectionKey(archive)}>
                  {new Date(archive.createdAt).toLocaleString()} · {archive.sites} 个站点 ·{" "}
                  {archive.counts.conversations} 个会话
                </option>
              ))}
            </Select>
            {archiveHistory.find((archive) => archiveSelectionKey(archive) === selectedArchive) ? (
              <section className="wa-drive-archive-preview" aria-label="归档预览">
                {(() => {
                  const archive = archiveHistory.find(
                    (item) => archiveSelectionKey(item) === selectedArchive,
                  );
                  if (!archive) return null;
                  return (
                    <>
                      <span>版本 {archive.version}</span>
                      <span>{archive.sites} 个站点</span>
                      <span>{archive.counts.conversations} 个会话</span>
                      <span>{archive.counts.annotations} 个标注</span>
                      <span>{archive.counts.attachments} 个附件</span>
                      <span>{archive.counts.tasks} 个任务</span>
                      {archive.coverage.missingOrigins.length > 0 ? (
                        <span>待收集来源 {archive.coverage.missingOrigins.length}</span>
                      ) : null}
                    </>
                  );
                })()}
              </section>
            ) : null}
            <button
              className="wa-settings-button wa-danger-command"
              type="button"
              disabled={!connected || !selectedArchive || busy !== undefined}
              onClick={() => {
                const archive = archiveHistory.find(
                  (item) => archiveSelectionKey(item) === selectedArchive,
                );
                if (!archive) return;
                void (async () => {
                  if (
                    !(await confirmDialog(
                      `将恢复 ${archive.sites} 个站点、${archive.counts.conversations} 个会话、${archive.counts.annotations} 个标注和 ${archive.counts.attachments} 个附件，并覆盖本地数据。归档中的生命周期 Hook 和自定义工具脚本不会导入。确认继续？`,
                    ))
                  )
                    return;
                  execute("archiveRestore", async () => {
                    const restored = await source.archiveRestore?.(archive.id, archive.sourceId);
                    await onRestore?.();
                    setResult(
                      restored?.skipped?.length
                        ? `已从归档恢复；已跳过：${restored.skipped.join("、")}`
                        : "已从归档恢复",
                    );
                  });
                })();
              }}
            >
              {busy === "archiveRestore" ? "恢复中" : "恢复选中归档"}
            </button>
          </div>
        ) : null}
        <div className="wa-shortcut-check-row wa-drive-auto-row">
          <input
            id="wa-drive-auto"
            type="checkbox"
            checked={drive.autoBackup}
            onChange={(event) => commitNow({ ...drive, autoBackup: event.currentTarget.checked })}
          />
          <label htmlFor="wa-drive-auto">会话变更后自动备份到 Google Drive</label>
        </div>
        {result ? <p role="status">{result}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
    );
  }
  return (
    <details
      className="wa-service-block wa-service-disclosure"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span>
          <strong>Google Drive 备份</strong>
          <small>{statusLabel(connection)}</small>
        </span>
        <span className={connected ? "wa-dot is-ready" : "wa-dot"} />
      </summary>
      <div className="wa-service-body">
        <div className="wa-service-field-grid">
          <label className="wa-field">
            <span>OAuth Client ID</span>
            <input
              value={drive.clientId}
              placeholder="Google OAuth Client ID"
              onChange={(event) => setDraft({ ...drive, clientId: event.currentTarget.value })}
              onBlur={flush}
            />
          </label>
          <label className="wa-field" htmlFor="wa-drive-backup-password">
            <span>Drive 备份密码</span>
            <SecretInput
              id="wa-drive-backup-password"
              label="Drive 备份密码"
              autoComplete="new-password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.currentTarget.value)}
            />
          </label>
        </div>
        <div className="wa-service-actions">
          <button
            type="button"
            disabled={!configured || connected || busy !== undefined}
            onClick={() =>
              execute("connect", async () => {
                flush();
                setConnection(await source.connect(drive.clientId));
              })
            }
          >
            <Cloud aria-hidden="true" />
            {busy === "connect" ? "连接中" : "连接"}
          </button>
          <button
            type="button"
            disabled={!connected || busy !== undefined}
            onClick={() =>
              execute("test", async () => {
                setConnection(await source.test());
                setResult("连接正常");
              })
            }
          >
            {busy === "test" ? "测试中" : "测试"}
          </button>
          <button
            type="button"
            disabled={!connected || busy !== undefined}
            className="wa-danger-command"
            onClick={disconnect}
          >
            <Unplug aria-hidden="true" />
            {busy === "disconnect" ? "断开中" : "断开"}
          </button>
          <button
            type="button"
            disabled={!connected || passphrase.length < 8 || busy !== undefined}
            className="wa-primary-command"
            onClick={() =>
              execute("backup", async () => {
                const backedUp = await source.backup(passphrase);
                setResult(`已备份 ${formatBytes(backedUp.bytes)}`);
              })
            }
          >
            <CloudUpload aria-hidden="true" />
            {busy === "backup" ? "备份中" : "立即备份"}
          </button>
          <button
            type="button"
            disabled={!connected || passphrase.length < 8 || busy !== undefined}
            onClick={restore}
          >
            <CloudDownload aria-hidden="true" />
            {busy === "restore" ? "恢复中" : "从云端恢复"}
          </button>
        </div>
        <label className="wa-check-line wa-service-check">
          <input
            type="checkbox"
            disabled={!connected}
            checked={drive.autoBackup}
            onChange={(event) => commitNow({ ...drive, autoBackup: event.currentTarget.checked })}
          />
          配置变更后自动备份到 Google Drive
        </label>
        {result ? <p role="status">{result}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </details>
  );
}
