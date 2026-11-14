import { Database, Download, FileWarning, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { type BackupSource, createChromeBackupSource } from "../backup/source";
import { createChromeDiagnosticSource, type DiagnosticSource } from "../diagnostics/source";
import { SecretInput } from "./SecretInput";
import {
  SettingsButton,
  SettingsField,
  SettingsSection,
  useSettingsDesign,
} from "./SettingsDesign";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * `domainError()` builds a plain `{ code, message, retryable }` object, not an `Error`, so an
 * `instanceof Error` check dropped every actionable restore message ("备份密码错误" replaced by
 * "数据操作失败"). Accept both shapes and keep the generic fallback for anything else.
 */
export function dataOperationMessage(cause: unknown, fallback = "数据操作失败"): string {
  if (cause instanceof Error && cause.message) return cause.message;
  if (cause !== null && typeof cause === "object") {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

export function DataSettingsView({
  source,
  diagnosticsSource,
}: {
  source?: BackupSource;
  diagnosticsSource?: DiagnosticSource;
}) {
  const sidepanel = useSettingsDesign();
  const [passphrase, setPassphrase] = useState("");
  const [file, setFile] = useState<File>();
  const fileInput = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const run = (operation: () => Promise<string>) => {
    setError(undefined);
    setStatus(undefined);
    void operation()
      .then(setStatus)
      .catch((cause: unknown) => setError(dataOperationMessage(cause)));
  };
  const requirePassphrase = () => {
    if (passphrase.length < 8) throw new Error("备份密码至少需要 8 个字符");
    return passphrase;
  };
  const backupSource = () => source ?? createChromeBackupSource();
  const diagnosticSource = () => diagnosticsSource ?? createChromeDiagnosticSource();
  return (
    <SettingsSection
      className="wa-service-block wa-data-service"
      title="数据与备份"
      note={sidepanel ? "加密备份保存配置、会话与产物。" : undefined}
      heading={
        <header>
          <span>03</span>
          <div>
            <h2>数据与备份</h2>
            <p>IndexedDB 保存完整会话、运行审计、批注和产物。</p>
          </div>
        </header>
      }
    >
      <SettingsField
        label="备份密码"
        id="wa-local-backup-password"
        optionsTag="label"
        optionsClassName="wa-field"
      >
        <SecretInput
          bare
          id="wa-local-backup-password"
          label="备份密码"
          autoComplete="new-password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.currentTarget.value)}
        />
      </SettingsField>
      <SettingsField label="选择加密备份文件">
        <div className="wa-set-file-picker">
          <span title={file?.name}>{file?.name ?? "未选择文件"}</span>
          <SettingsButton type="button" onClick={() => fileInput.current?.click()}>
            选择文件
          </SettingsButton>
          <input
            ref={fileInput}
            className="wa-set-file-input"
            type="file"
            accept=".webassist,application/json"
            aria-label="选择加密备份文件"
            onChange={(event) => setFile(event.currentTarget.files?.[0])}
          />
        </div>
      </SettingsField>
      <div className="wa-data-actions">
        <button
          className={sidepanel ? "wa-set-btn" : undefined}
          type="button"
          onClick={() =>
            run(async () => {
              const result = await backupSource().exportBackup(requirePassphrase());
              return `已导出 ${formatBytes(result.bytes)} · ${result.fileName}`;
            })
          }
        >
          <Download aria-hidden="true" />
          导出加密备份
        </button>
        <button
          className={sidepanel ? "wa-set-btn" : undefined}
          type="button"
          onClick={() =>
            run(async () => {
              if (!file) throw new Error("请先选择备份文件");
              await backupSource().importBackup(file, requirePassphrase());
              return "备份已导入";
            })
          }
        >
          <Upload aria-hidden="true" />
          导入备份
        </button>
        <button
          className={sidepanel ? "wa-set-btn" : undefined}
          type="button"
          onClick={() =>
            run(async () => {
              const estimate = await backupSource().estimateStorage();
              return `${formatBytes(estimate.usage)} / ${formatBytes(estimate.quota)}`;
            })
          }
        >
          <Database aria-hidden="true" />
          查看存储占用
        </button>
        <button
          className={sidepanel ? "wa-set-btn" : undefined}
          type="button"
          {...(sidepanel ? {} : { "data-settings-level": "advanced" })}
          onClick={() =>
            run(async () => {
              const result = await diagnosticSource().exportDiagnostics();
              return `已导出诊断 ${formatBytes(result.bytes)} · ${result.fileName}`;
            })
          }
        >
          <FileWarning aria-hidden="true" />
          导出脱敏诊断
        </button>
      </div>
      {status ? <p role="status">{status}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </SettingsSection>
  );
}
