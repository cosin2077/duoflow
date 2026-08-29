import type { ServiceSettings } from "@web-assist/contracts";
import { Cloud, CloudDownload, CloudUpload, Unplug } from "lucide-react";
import { useEffect, useState } from "react";

import type { DriveConnectionStatus } from "../drive/contracts";
import { chromeDriveSource, type DriveSource } from "../drive/source";
import { SecretInput } from "./SecretInput";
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
  resetSignal,
}: {
  settings: ServiceSettings["drive"];
  onSave(settings: ServiceSettings["drive"]): void;
  source?: DriveSource;
  resetSignal?: number;
}) {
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
  const [busy, setBusy] = useState<string>();
  const [result, setResult] = useState<string>();
  const [error, setError] = useState<string>();
  const connected = connection.state === "connected";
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
            onClick={() =>
              execute("disconnect", async () => {
                await source.disconnect();
                setConnection(configured ? { state: "disconnected" } : { state: "not-configured" });
                setResult("已断开 Google Drive");
              })
            }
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
            onClick={() =>
              execute("restore", async () => {
                await source.restore(passphrase);
                setResult("已从云端恢复");
              })
            }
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
