import type { CompanionHealth } from "@duoflow/contracts";
import { Laptop, RefreshCw, RotateCcw, Save } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { formatCompanionCapabilities } from "../companion/capabilities";
import { type CompanionSource, chromeCompanionSource } from "../companion/source";
import { useSettingsToast } from "../notifications/page-toasts";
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
  const { notify: pushToast, dismiss: dismissToast } = useSettingsToast();
  const [health, setHealth] = useState<CompanionHealth>();
  const [error, setError] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [backupAction, setBackupAction] = useState<"backup" | "restore">();
  const [result, setResult] = useState<string>();
  const effectiveHost = hostName?.trim() || "com.duoflow.companion";
  const showFeedback = (kind: "success" | "error", title: string) => {
    if (pushToast) {
      setResult(undefined);
      setError(undefined);
      pushToast({ key: "companion-feedback", kind, title });
    } else if (kind === "error") {
      setResult(undefined);
      setError(title);
    } else {
      setError(undefined);
      setResult(title);
    }
  };
  const connect = () => {
    if (!enabled) {
      setHealth(undefined);
      showFeedback("error", t("settings.companion.authRequiredHint"));
      return;
    }
    setConnecting(true);
    setError(undefined);
    dismissToast?.("companion-feedback");
    void source
      .connect(hostName)
      .then((nextHealth) => {
        setHealth(nextHealth);
        if (pushToast) {
          pushToast({
            key: "companion-feedback",
            kind: "success",
            title: t("settings.companion.connected", { version: nextHealth.hostVersion }),
          });
        }
      })
      .catch((cause: unknown) => {
        setHealth(undefined);
        const detail = cause instanceof Error ? cause.message : String(cause ?? "");
        const lower = detail.toLowerCase();
        if (
          lower.includes("permission") ||
          (lower.includes("native messaging") && !lower.includes("not found"))
        ) {
          showFeedback("error", t("settings.companion.permissionDeniedError"));
        } else if (
          lower.includes("not found") ||
          lower.includes("enoent") ||
          lower.includes("specified native messaging host")
        ) {
          showFeedback("error", t("settings.companion.hostNotFoundError", { host: effectiveHost }));
        } else {
          showFeedback("error", t("settings.companion.connectError"));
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
    dismissToast?.("companion-feedback");
    setBackupAction(action);
    void source[action](passphrase)
      .then((value) =>
        showFeedback(
          "success",
          action === "backup"
            ? t("settings.companion.backupDone", { bytes: "bytes" in value ? value.bytes : 0 })
            : t("settings.companion.restoreDone"),
        ),
      )
      .catch(() =>
        showFeedback(
          "error",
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
          {!pushToast && result ? <p role="status">{result}</p> : null}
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
