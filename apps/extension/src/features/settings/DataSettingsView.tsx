import { Database, Download, FileWarning, Upload } from "lucide-react";
import { useState } from "react";

import { type BackupSource, createChromeBackupSource } from "../backup/source";
import { createChromeDiagnosticSource, type DiagnosticSource } from "../diagnostics/source";
import { SecretInput } from "./SecretInput";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DataSettingsView({
  source,
  diagnosticsSource,
}: {
  source?: BackupSource;
  diagnosticsSource?: DiagnosticSource;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [file, setFile] = useState<File>();
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const run = (operation: () => Promise<string>) => {
    setError(undefined);
    setStatus(undefined);
    void operation()
      .then(setStatus)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "数据操作失败"));
  };
  const requirePassphrase = () => {
    if (passphrase.length < 8) throw new Error("备份密码至少需要 8 个字符");
    return passphrase;
  };
  const backupSource = () => source ?? createChromeBackupSource();
  const diagnosticSource = () => diagnosticsSource ?? createChromeDiagnosticSource();
  return (
    <div className="wa-service-block wa-data-service">
      <header>
        <span>03</span>
        <div>
          <h2>数据与备份</h2>
          <p>IndexedDB 保存完整会话、运行审计、批注和产物。</p>
        </div>
      </header>
      <label className="wa-field" htmlFor="wa-local-backup-password">
        <span>备份密码</span>
        <SecretInput
          id="wa-local-backup-password"
          label="备份密码"
          autoComplete="new-password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.currentTarget.value)}
        />
      </label>
      <label className="wa-field">
        <span>选择加密备份文件</span>
        <input
          type="file"
          accept=".webassist,application/json"
          onChange={(event) => setFile(event.currentTarget.files?.[0])}
        />
      </label>
      <div className="wa-data-actions">
        <button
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
          type="button"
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
    </div>
  );
}
