import type { CompanionHealth } from "@duoflow/contracts";
import { Laptop, RefreshCw, RotateCcw, Save } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { formatCompanionCapabilities } from "../companion/capabilities";
import { type CompanionSource, chromeCompanionSource } from "../companion/source";
import { SecretInput } from "./SecretInput";

export function CompanionView({
  source = chromeCompanionSource,
  hostName,
  enabled = true,
}: {
  source?: CompanionSource;
  hostName?: string;
  enabled?: boolean;
}) {
  const { t } = useI18n();
  const [health, setHealth] = useState<CompanionHealth>();
  const [error, setError] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [backupAction, setBackupAction] = useState<"backup" | "restore">();
  const [result, setResult] = useState<string>();
  const effectiveHost = hostName?.trim() || "com.duoflow.companion";
  const connect = () => {
    if (!enabled) {
      setHealth(undefined);
      setError(t("settings.companion.authRequiredHint"));
      return;
    }
    setConnecting(true);
    setError(undefined);
    void source
      .connect(hostName)
      .then(setHealth)
      .catch((cause: unknown) => {
        setHealth(undefined);
        const detail = cause instanceof Error ? cause.message : String(cause ?? "");
        const lower = detail.toLowerCase();
        if (
          lower.includes("permission") ||
          (lower.includes("native messaging") && !lower.includes("not found"))
        ) {
          setError(t("settings.companion.permissionDeniedError"));
        } else if (
          lower.includes("not found") ||
          lower.includes("enoent") ||
          lower.includes("specified native messaging host")
        ) {
          setError(t("settings.companion.hostNotFoundError", { host: effectiveHost }));
        } else {
          setError(t("settings.companion.connectError"));
        }
      })
      .finally(() => setConnecting(false));
  };
  const runBackup = (action: "backup" | "restore") => {
    if (passphrase.length < 8) {
      setError(t("settings.data.passphraseMin"));
      return;
    }
    setError(undefined);
    setResult(undefined);
    setBackupAction(action);
    void source[action](passphrase)
      .then((value) =>
        setResult(
          action === "backup"
            ? t("settings.companion.backupDone", { bytes: "bytes" in value ? value.bytes : 0 })
            : t("settings.companion.restoreDone"),
        ),
      )
      .catch(() =>
        setError(
          action === "backup"
            ? t("settings.companion.backupFailed")
            : t("settings.companion.restoreFailed"),
        ),
      )
      .finally(() => setBackupAction(undefined));
  };
  return (
    <div className="wa-companion-connect">
      <div className="wa-companion-state">
        <Laptop aria-hidden="true" size={21} />
        <div>
          <strong>
            {enabled && health
              ? t("settings.companion.connected", { version: health.hostVersion })
              : t("settings.companion.disconnected")}
          </strong>
          <span>
            {!enabled
              ? t("settings.companion.authRequiredHint")
              : health
                ? formatCompanionCapabilities(health)
                : t("settings.companion.standaloneHint")}
          </span>
        </div>
        <button
          type="button"
          aria-label={
            enabled && health
              ? t("settings.companion.recheckAria")
              : t("settings.companion.connectAria")
          }
          disabled={connecting || !enabled}
          onClick={connect}
        >
          <RefreshCw aria-hidden="true" size={16} />
          {connecting
            ? t("settings.companion.connecting")
            : enabled && health
              ? t("settings.companion.recheck")
              : t("settings.companion.connect")}
        </button>
      </div>
      {enabled && health?.capabilities.backup === 1 ? (
        <div className="wa-companion-backup">
          <label htmlFor="wa-companion-backup-password">
            <span>{t("settings.companion.passwordLabel")}</span>
            <SecretInput
              id="wa-companion-backup-password"
              label={t("settings.companion.passwordLabel")}
              autoComplete="new-password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.currentTarget.value)}
            />
          </label>
          <div className="wa-inline-actions">
            <button
              type="button"
              disabled={backupAction !== undefined}
              onClick={() => runBackup("backup")}
            >
              <Save aria-hidden="true" size={16} />
              {backupAction === "backup"
                ? t("settings.companion.backingUp")
                : t("settings.companion.backupBtn")}
            </button>
            <button
              type="button"
              disabled={backupAction !== undefined}
              onClick={() => runBackup("restore")}
            >
              <RotateCcw aria-hidden="true" size={16} />
              {backupAction === "restore"
                ? t("settings.companion.restoring")
                : t("settings.companion.restoreBtn")}
            </button>
          </div>
          {result ? <p role="status">{result}</p> : null}
        </div>
      ) : null}
      {error && enabled ? (
        <p className="wa-agent-error" role="alert">
          {error}
        </p>
      ) : null}
      {!(enabled && health) ? (
        <p className="wa-companion-setup-hint">
          {t("settings.companion.setupHint", { host: effectiveHost })}
        </p>
      ) : null}
    </div>
  );
}
