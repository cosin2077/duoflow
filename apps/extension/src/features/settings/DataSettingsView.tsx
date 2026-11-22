import { Database, Download, FileJson, FileWarning, Upload } from "lucide-react";
import { useRef, useState } from "react";
import type { ConfigImportMode } from "../backup/config-portable";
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
  const [configFile, setConfigFile] = useState<File>();
  const [configMode, setConfigMode] = useState<ConfigImportMode>("merge");
  const fileInput = useRef<HTMLInputElement>(null);
  const configFileInput = useRef<HTMLInputElement>(null);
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
      <SettingsField label="轻量配置迁移（脱敏 JSON，不含密钥与会话）">
        <div className="wa-set-file-picker">
          <span title={configFile?.name}>{configFile?.name ?? "未选择配置文件"}</span>
          <SettingsButton type="button" onClick={() => configFileInput.current?.click()}>
            选择配置
          </SettingsButton>
          <input
            ref={configFileInput}
            className="wa-set-file-input"
            type="file"
            accept=".json,application/json"
            aria-label="选择脱敏配置文件"
            onChange={(event) => setConfigFile(event.currentTarget.files?.[0])}
          />
        </div>
      </SettingsField>
      <div className="wa-data-actions">
        <button
          className={sidepanel ? "wa-set-btn" : undefined}
          type="button"
          onClick={() =>
            run(async () => {
              const exporter = backupSource().exportConfig;
              if (!exporter) throw new Error("当前环境不支持配置导出");
              const result = await exporter();
              return `已导出脱敏配置 ${formatBytes(result.bytes)} · ${result.fileName}`;
            })
          }
        >
          <FileJson aria-hidden="true" />
          导出配置 JSON
        </button>
        <button
          className={sidepanel ? "wa-set-btn" : undefined}
          type="button"
          onClick={() =>
            run(async () => {
              const importer = backupSource().importConfig;
              if (!importer) throw new Error("当前环境不支持配置导入");
              if (!configFile) throw new Error("请先选择脱敏配置文件");
              const summary = await importer(configFile, configMode);
              return `已${summary.mode === "replace" ? "覆盖" : "合并"}导入配置（${summary.profiles} 个模型、${summary.memories} 条记忆、${summary.skills} 项技能），会话未受影响`;
            })
          }
        >
          <Upload aria-hidden="true" />
          导入配置（{configMode === "merge" ? "合并" : "覆盖"}）
        </button>
        <button
          className={sidepanel ? "wa-set-btn" : undefined}
          type="button"
          onClick={() => setConfigMode((current) => (current === "merge" ? "replace" : "merge"))}
        >
          切换为{configMode === "merge" ? "覆盖" : "合并"}模式
        </button>
      </div>
      <SettingsField
        label="完整加密备份密码（含会话与产物）"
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
