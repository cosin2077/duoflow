import type { ServiceSettings } from "@duoflow/contracts";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  History,
  Loader2,
  RefreshCw,
  Unplug,
  X,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { formatBytes } from "../../platform/format-bytes";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";

import type { ArchiveSummary } from "../backup/archive";
import type { DriveConnectionStatus } from "../drive/contracts";
import { chromeDriveSource, type DriveSource } from "../drive/source";
import { useSettingsToast } from "../notifications/page-toasts";
import { SecretInput } from "./SecretInput";
import { SettingsField } from "./SettingsDesign";
import { useDebouncedCommit } from "./use-debounced-commit";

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
  const { notify: pushToast, dismiss: dismissToast } = useSettingsToast();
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
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const connected = connection.state === "connected";
  const archiveSelectionKey = (archive: ArchiveSummary): string => archive.sourceId ?? archive.id;
  useEffect(() => {
    if (!archiveModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setArchiveModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [archiveModalOpen]);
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
  const showFeedback = (kind: "success" | "info" | "error", title: string) => {
    if (pushToast) {
      setResult(undefined);
      setError(undefined);
      pushToast({ key: "drive-sync-feedback", kind, title });
    } else if (kind === "error") {
      setResult(undefined);
      setError(title);
    } else {
      setError(undefined);
      setResult(title);
    }
  };
  const execute = (name: string, operation: () => Promise<void>) => {
    setBusy(name);
    setError(undefined);
    setResult(undefined);
    dismissToast?.("drive-sync-feedback");
    void operation()
      .catch(() => showFeedback("error", "Google Drive 操作失败，请检查授权和网络后重试"))
      .finally(() => setBusy(undefined));
  };
  const submitManualCode = () => {
    const code = authorizationCode.trim();
    if (!code || connected || busy !== undefined) return;
    execute("manualComplete", async () => {
      setConnection(await source.completeManual(code));
      setAuthorizationCode("");
      showFeedback("success", "Google Drive 已连接");
    });
  };
  const disconnect = () => {
    void (async () => {
      if (!(await confirmDialog("断开 Google Drive 将清除本地授权和自动备份密码。确认继续？")))
        return;
      execute("disconnect", async () => {
        const result = await source.disconnect();
        setConnection(configured ? { state: "disconnected" } : { state: "not-configured" });
        showFeedback(
          "success",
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
        showFeedback("success", "已从云端恢复");
      });
    })();
  };
  const archiveAvailable =
    source.archiveBackup !== undefined &&
    source.archiveList !== undefined &&
    source.archiveRestore !== undefined;
  const refreshArchiveHistory = () => {
    if (!source.archiveList) return;
    setArchiveModalOpen(true);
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
  if (variant === "shared") {
    return (
      <div className="wa-service-box wa-sync-service-box wa-drive-sync-box">
        <div className="wa-service-head wa-github-sync-head">
          <div className="wa-github-sync-head-main">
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
            <div className="wa-service-meta">
              需填写自建 Google OAuth Client ID，授权后可将配置与完整会话加密备份到个人网盘。
            </div>
          </div>
          <div className="wa-github-header-actions">
            <button
              className="wa-github-ghost-btn"
              type="button"
              aria-busy={busy === "test"}
              disabled={!connected || busy !== undefined}
              onClick={() =>
                execute("test", async () => {
                  setConnection(await source.test());
                  showFeedback("success", "Google Drive 连接正常");
                })
              }
            >
              <RefreshCw
                size={13}
                className={busy === "test" ? "wa-spin" : undefined}
                aria-hidden="true"
              />
              <span>{busy === "test" ? "测试中" : "测试"}</span>
            </button>
            <button
              className="wa-github-ghost-btn is-danger"
              type="button"
              aria-busy={busy === "disconnect"}
              disabled={!connected || busy !== undefined}
              onClick={disconnect}
            >
              {busy === "disconnect" ? (
                <Loader2 size={13} className="wa-spin" aria-hidden="true" />
              ) : (
                <Unplug size={13} aria-hidden="true" />
              )}
              <span>{busy === "disconnect" ? "断开中" : "断开"}</span>
            </button>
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
              className="wa-settings-button is-primary"
              type="button"
              aria-busy={busy === "manualComplete"}
              disabled={busy !== undefined}
              onClick={submitManualCode}
            >
              {busy === "manualComplete" ? (
                <Loader2 size={14} className="wa-spin" aria-hidden="true" />
              ) : null}
              <span>{busy === "manualComplete" ? "提交中" : "提交"}</span>
            </button>
          </div>
        ) : null}
        <div className="wa-github-actions-bar wa-sync-actions-bar">
          <div className="wa-github-actions-primary">
            {!connected ? (
              <button
                className="wa-settings-button is-primary"
                type="button"
                aria-busy={busy === "manualStart"}
                disabled={busy !== undefined}
                onClick={() =>
                  execute("manualStart", async () => {
                    flush();
                    await source.startManual(drive.clientId);
                    showFeedback(
                      "info",
                      "已打开 Google 授权页，授权后请粘贴回调 URL 中的 code 参数",
                    );
                  })
                }
              >
                {busy === "manualStart" ? (
                  <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                ) : (
                  <Cloud size={14} aria-hidden="true" />
                )}
                <span>{busy === "manualStart" ? "连接中" : "连接"}</span>
              </button>
            ) : null}
            <button
              className={connected ? "wa-settings-button is-primary" : "wa-settings-button"}
              type="button"
              aria-busy={busy === "backup"}
              disabled={!connected || passphrase.length < 8 || busy !== undefined}
              onClick={() =>
                execute("backup", async () => {
                  const backedUp = await source.backup(passphrase);
                  showFeedback("success", `已备份 ${formatBytes(backedUp.bytes)}`);
                })
              }
            >
              {busy === "backup" ? (
                <Loader2 size={14} className="wa-spin" aria-hidden="true" />
              ) : (
                <CloudUpload size={14} aria-hidden="true" />
              )}
              <span>{busy === "backup" ? "备份中" : "立即备份"}</span>
            </button>
            <button
              className="wa-settings-button"
              type="button"
              aria-busy={busy === "restore"}
              disabled={!connected || passphrase.length < 8 || busy !== undefined}
              onClick={restore}
            >
              {busy === "restore" ? (
                <Loader2 size={14} className="wa-spin" aria-hidden="true" />
              ) : (
                <CloudDownload size={14} aria-hidden="true" />
              )}
              <span>{busy === "restore" ? "恢复中" : "从云端恢复"}</span>
            </button>
            {archiveAvailable ? (
              <button
                className="wa-settings-button"
                type="button"
                aria-busy={busy === "archiveBackup"}
                disabled={!connected || busy !== undefined}
                onClick={() =>
                  execute("archiveBackup", async () => {
                    const result = await source.archiveBackup?.();
                    showFeedback(
                      "success",
                      result
                        ? `已创建归档 ${result.sites} 个站点 · ${formatBytes(result.bytes)}`
                        : "已创建归档",
                    );
                  })
                }
              >
                {busy === "archiveBackup" ? (
                  <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                ) : (
                  <Archive size={14} aria-hidden="true" />
                )}
                <span>{busy === "archiveBackup" ? "归档中" : "立即归档"}</span>
              </button>
            ) : null}
          </div>
          {archiveAvailable ? (
            <button
              className={archiveModalOpen ? "wa-settings-button is-active" : "wa-settings-button"}
              type="button"
              aria-busy={busy === "archiveList"}
              disabled={!connected || busy !== undefined}
              onClick={refreshArchiveHistory}
            >
              {busy === "archiveList" ? (
                <Loader2 size={14} className="wa-spin" aria-hidden="true" />
              ) : (
                <History size={14} aria-hidden="true" />
              )}
              <span>{busy === "archiveList" ? "读取中" : "归档历史"}</span>
            </button>
          ) : null}
        </div>
        {archiveAvailable && archiveModalOpen ? (
          <div className="wa-cloud-sync-modal-backdrop">
            <button
              type="button"
              className="wa-cloud-sync-modal-scrim"
              aria-label="关闭归档历史"
              tabIndex={-1}
              onClick={() => setArchiveModalOpen(false)}
            />
            <div
              className="wa-cloud-sync-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Google Drive 归档历史"
            >
              <div className="wa-cloud-sync-modal-header">
                <h3 className="wa-cloud-sync-modal-title">Google Drive 归档历史</h3>
                <div className="wa-cloud-sync-modal-header-actions">
                  <button
                    type="button"
                    className="wa-cloud-sync-ghost-btn"
                    aria-label="刷新归档历史"
                    disabled={!connected || busy !== undefined}
                    onClick={refreshArchiveHistory}
                  >
                    <RefreshCw
                      size={13}
                      className={busy === "archiveList" ? "wa-spin" : undefined}
                      aria-hidden="true"
                    />
                    <span>{busy === "archiveList" ? "刷新中..." : "刷新"}</span>
                  </button>
                  <button
                    type="button"
                    className="wa-cloud-sync-ghost-icon"
                    aria-label="关闭归档历史"
                    onClick={() => setArchiveModalOpen(false)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {archiveHistory.length === 0 ? (
                <div className="wa-cloud-sync-modal-empty" role="status">
                  {busy === "archiveList" ? "正在读取云端归档历史…" : "云端暂无归档记录"}
                </div>
              ) : (
                <div className="wa-drive-archive-history wa-cloud-sync-modal-body">
                  <Select
                    className="wa-input-f"
                    aria-label="选择归档版本"
                    value={selectedArchive}
                    onChange={(value) => setSelectedArchive(value)}
                  >
                    {archiveHistory.map((archive) => (
                      <option
                        key={archiveSelectionKey(archive)}
                        value={archiveSelectionKey(archive)}
                      >
                        {new Date(archive.createdAt).toLocaleString()} · {archive.sites} 个站点 ·{" "}
                        {archive.counts.conversations} 个会话
                      </option>
                    ))}
                  </Select>
                  {archiveHistory.find(
                    (archive) => archiveSelectionKey(archive) === selectedArchive,
                  ) ? (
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
                    aria-busy={busy === "archiveRestore"}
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
                        setArchiveModalOpen(false);
                        execute("archiveRestore", async () => {
                          const restored = await source.archiveRestore?.(
                            archive.id,
                            archive.sourceId,
                          );
                          await onRestore?.();
                          showFeedback(
                            "success",
                            restored?.skipped?.length
                              ? `已从归档恢复；已跳过：${restored.skipped.join("、")}`
                              : "已从归档恢复",
                          );
                        });
                      })();
                    }}
                  >
                    {busy === "archiveRestore" ? (
                      <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                    ) : (
                      <CloudDownload size={14} aria-hidden="true" />
                    )}
                    <span>{busy === "archiveRestore" ? "恢复中" : "恢复选中归档"}</span>
                  </button>
                </div>
              )}
            </div>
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
        {!pushToast && result ? (
          <p className="wa-sync-feedback wa-github-feedback" role="status">
            <CheckCircle2 size={14} aria-hidden="true" />
            {result}
          </p>
        ) : null}
        {!pushToast && error ? (
          <p className="wa-sync-error wa-agent-error" role="alert">
            <AlertCircle size={14} aria-hidden="true" />
            {error}
          </p>
        ) : null}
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
                showFeedback("success", "连接正常");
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
                showFeedback("success", `已备份 ${formatBytes(backedUp.bytes)}`);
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
        {!pushToast && result ? <p role="status">{result}</p> : null}
        {!pushToast && error ? <p role="alert">{error}</p> : null}
      </div>
    </details>
  );
}
