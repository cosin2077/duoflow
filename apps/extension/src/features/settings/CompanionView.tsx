import type { CompanionHealth } from "@web-assist/contracts";
import { Laptop, RefreshCw, RotateCcw, Save } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { formatCompanionCapabilities } from "../companion/capabilities";
import { type CompanionSource, chromeCompanionSource } from "../companion/source";
import { SecretInput } from "./SecretInput";

export function CompanionView({
  source = chromeCompanionSource,
  hostName,
}: {
  source?: CompanionSource;
  hostName?: string;
}) {
  const { t } = useI18n();
  const [health, setHealth] = useState<CompanionHealth>();
  const [error, setError] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [backupAction, setBackupAction] = useState<"backup" | "restore">();
  const [result, setResult] = useState<string>();
  const connect = () => {
    setConnecting(true);
    setError(undefined);
    void source
      .connect(hostName)
      .then(setHealth)
      .catch(() => {
        setHealth(undefined);
        setError(t("settings.companion.connectError"));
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
            {health
              ? t("settings.companion.connected", { version: health.hostVersion })
              : t("settings.companion.disconnected")}
          </strong>
          <span>
            {health ? formatCompanionCapabilities(health) : t("settings.companion.standaloneHint")}
          </span>
        </div>
        <button
          type="button"
          aria-label={
            health ? t("settings.companion.recheckAria") : t("settings.companion.connectAria")
          }
          disabled={connecting}
          onClick={connect}
        >
          <RefreshCw aria-hidden="true" size={16} />
          {connecting
            ? t("settings.companion.connecting")
            : health
              ? t("settings.companion.recheck")
              : t("settings.companion.connect")}
        </button>
      </div>
      {health?.capabilities.backup === 1 ? (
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
      {error ? (
        <p className="wa-agent-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
