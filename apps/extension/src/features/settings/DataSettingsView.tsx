import { Database, Download, FileJson, FileWarning, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { formatBytes } from "../../platform/format-bytes";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { ConfigImportMode } from "../backup/config-portable";
import { type BackupSource, createChromeBackupSource } from "../backup/source";
import { createChromeDiagnosticSource, type DiagnosticSource } from "../diagnostics/source";
import { useSettingsToast } from "../notifications/page-toasts";
import { SecretInput } from "./SecretInput";
import { SettingsButton, SettingsField, SettingsSection } from "./SettingsDesign";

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
  const { t } = useI18n();
  const { notify: pushToast, dismiss: dismissToast } = useSettingsToast();
  const [passphrase, setPassphrase] = useState("");
  const [file, setFile] = useState<File>();
  const [configFile, setConfigFile] = useState<File>();
  const [configMode, setConfigMode] = useState<ConfigImportMode>("merge");
  const fileInput = useRef<HTMLInputElement>(null);
  const configFileInput = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const run = (operation: () => Promise<string>, kind: "success" | "info" = "success") => {
    setError(undefined);
    setStatus(undefined);
    dismissToast?.("data-settings-feedback");
    void operation()
      .then((message) => {
        if (pushToast) {
          pushToast({ key: "data-settings-feedback", kind, title: message });
        } else {
          setStatus(message);
        }
      })
      .catch((cause: unknown) => {
        const message = dataOperationMessage(cause, t("settings.data.opFailed"));
        if (pushToast) {
          pushToast({ key: "data-settings-feedback", kind: "error", title: message });
        } else {
          setError(message);
        }
      });
  };
  const requirePassphrase = () => {
    if (passphrase.length < 8) throw new Error(t("settings.data.passphraseMin"));
    return passphrase;
  };
  const backupSource = () => source ?? createChromeBackupSource();
  const diagnosticSource = () => diagnosticsSource ?? createChromeDiagnosticSource();
  const modeLabel =
    configMode === "merge" ? t("settings.data.modeMerge") : t("settings.data.modeReplace");
  return (
    <SettingsSection
      className="wa-service-block wa-data-service"
      title={t("settings.data.title")}
      heading={
        <header>
          <span>03</span>
          <div>
            <h2>{t("settings.data.title")}</h2>
            <p>{t("settings.data.subtitle")}</p>
          </div>
        </header>
      }
    >
      <div className="wa-data-subsection">
        <SettingsField label={t("settings.data.configTransferLabel")}>
          <div className="wa-set-file-picker">
            <span title={configFile?.name}>
              {configFile?.name ?? t("settings.data.noConfigFile")}
            </span>
            <SettingsButton type="button" onClick={() => configFileInput.current?.click()}>
              {t("settings.data.chooseConfig")}
            </SettingsButton>
            <input
              ref={configFileInput}
              className="wa-set-file-input"
              type="file"
              accept=".json,application/json"
              aria-label={t("settings.data.chooseConfigAria")}
              onChange={(event) => setConfigFile(event.currentTarget.files?.[0])}
            />
          </div>
        </SettingsField>
        <div className="wa-data-actions">
          <button
            type="button"
            onClick={() =>
              run(async () => {
                const exporter = backupSource().exportConfig;
                if (!exporter) throw new Error(t("settings.data.exportConfigUnsupported"));
                const result = await exporter();
                return t("settings.data.exportConfigDone", {
                  size: formatBytes(result.bytes),
                  fileName: result.fileName,
                });
              })
            }
          >
            <FileJson aria-hidden="true" />
            {t("settings.data.exportConfigBtn")}
          </button>
          <fieldset className="wa-set-seg" aria-label={t("settings.data.configTransferLabel")}>
            <button
              type="button"
              aria-pressed={configMode === "merge"}
              onClick={() => setConfigMode("merge")}
            >
              {t("settings.data.modeMerge")}
            </button>
            <button
              type="button"
              aria-pressed={configMode === "replace"}
              onClick={() => setConfigMode("replace")}
            >
              {t("settings.data.modeReplace")}
            </button>
          </fieldset>
          <button
            type="button"
            disabled={!configFile}
            onClick={() =>
              run(async () => {
                const importer = backupSource().importConfig;
                if (!importer) throw new Error(t("settings.data.importConfigUnsupported"));
                if (!configFile) throw new Error(t("settings.data.selectConfigFirst"));
                const summary = await importer(configFile, configMode);
                return t("settings.data.importConfigDone", {
                  mode:
                    summary.mode === "replace"
                      ? t("settings.data.modeReplace")
                      : t("settings.data.modeMerge"),
                  profiles: summary.profiles,
                  memories: summary.memories,
                  skills: summary.skills,
                });
              })
            }
          >
            <Upload aria-hidden="true" />
            {t("settings.data.importConfigBtn", { mode: modeLabel })}
          </button>
        </div>
      </div>
      <hr className="wa-data-divider" />
      <div className="wa-data-subsection">
        <SettingsField
          label={t("settings.data.backupPasswordLabel")}
          id="wa-local-backup-password"
          optionsTag="label"
          optionsClassName="wa-field"
        >
          <SecretInput
            bare
            id="wa-local-backup-password"
            label={t("settings.data.backupPasswordShort")}
            autoComplete="new-password"
            placeholder={t("settings.data.backupPasswordPlaceholder")}
            value={passphrase}
            onChange={(event) => setPassphrase(event.currentTarget.value)}
          />
        </SettingsField>
        <SettingsField label={t("settings.data.chooseBackupLabel")}>
          <div className="wa-set-file-picker">
            <span title={file?.name}>{file?.name ?? t("settings.data.noFileSelected")}</span>
            <SettingsButton type="button" onClick={() => fileInput.current?.click()}>
              {t("settings.data.chooseFile")}
            </SettingsButton>
            <input
              ref={fileInput}
              className="wa-set-file-input"
              type="file"
              accept=".duoflow,application/json"
              aria-label={t("settings.data.chooseBackupLabel")}
              onChange={(event) => setFile(event.currentTarget.files?.[0])}
            />
          </div>
        </SettingsField>
        <div className="wa-data-actions">
          <button
            type="button"
            onClick={() =>
              run(async () => {
                const result = await backupSource().exportBackup(requirePassphrase());
                return t("settings.data.exportBackupDone", {
                  size: formatBytes(result.bytes),
                  fileName: result.fileName,
                });
              })
            }
          >
            <Download aria-hidden="true" />
            {t("settings.data.exportBackupBtn")}
          </button>
          <button
            type="button"
            disabled={!file}
            onClick={() =>
              run(async () => {
                if (!file) throw new Error(t("settings.data.selectBackupFirst"));
                await backupSource().importBackup(file, requirePassphrase());
                return t("settings.data.importBackupDone");
              })
            }
          >
            <Upload aria-hidden="true" />
            {t("settings.data.importBackupBtn")}
          </button>
          <button
            type="button"
            onClick={() =>
              run(async () => {
                const estimate = await backupSource().estimateStorage();
                return `${formatBytes(estimate.usage)} / ${formatBytes(estimate.quota)}`;
              }, "info")
            }
          >
            <Database aria-hidden="true" />
            {t("settings.data.checkStorageBtn")}
          </button>
          <button
            type="button"
            data-settings-level="advanced"
            onClick={() =>
              run(async () => {
                const result = await diagnosticSource().exportDiagnostics();
                return t("settings.data.exportDiagDone", {
                  size: formatBytes(result.bytes),
                  fileName: result.fileName,
                });
              })
            }
          >
            <FileWarning aria-hidden="true" />
            {t("settings.data.exportDiagBtn")}
          </button>
        </div>
      </div>
      {!pushToast && status ? <p role="status">{status}</p> : null}
      {!pushToast && error ? <p role="alert">{error}</p> : null}
    </SettingsSection>
  );
}
