import { X } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { presentError } from "./error-presentation";

/**
 * Run-level failure strip: one concise summary, an actionable hint, and the raw provider text
 * only behind "详情". Configuration failures also offer the settings shortcut so a wrong API
 * base does not leave the user guessing.
 */
export function RunErrorBar({
  error,
  onOpenSettings,
  onOpenLiveSettings,
  onRetry,
  onDismiss,
}: {
  error: string;
  onOpenSettings?: (() => void) | undefined;
  onOpenLiveSettings?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
  onDismiss: () => void;
}) {
  const { t, locale } = useI18n();
  const presented = presentError(error, locale);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showDetail =
    !presented.hideDetail && presented.detail.length > 0 && presented.detail !== presented.summary;
  const isLiveSettings = presented.settingsTarget === "live";
  const settingsHandler = isLiveSettings ? (onOpenLiveSettings ?? onOpenSettings) : onOpenSettings;
  const showSettings = settingsHandler !== undefined && presented.settingsRelated;
  const showRetry = onRetry !== undefined && !isLiveSettings;
  return (
    <div
      className={`wa-agent-error has-card${isLiveSettings ? " is-setup-guide" : ""}`}
      role="alert"
    >
      <div className="wa-error-card">
        <strong>{presented.summary}</strong>
        <button
          type="button"
          className="wa-error-dismiss"
          aria-label={t("chat.errorDismiss")}
          onClick={onDismiss}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {presented.hint ? <span className="wa-error-hint">{presented.hint}</span> : null}
        {showRetry || showSettings || showDetail ? (
          <div className="wa-error-actions">
            {showRetry ? (
              <button type="button" className="wa-error-action-primary" onClick={onRetry}>
                {t("common.retry")}
              </button>
            ) : null}
            {showSettings ? (
              <button
                type="button"
                className={isLiveSettings ? "wa-error-action-primary" : undefined}
                onClick={settingsHandler}
              >
                {isLiveSettings
                  ? t("chat.errorOpenLiveSettings")
                  : t("chat.errorOpenModelSettings")}
              </button>
            ) : null}
            {showDetail ? (
              <button
                type="button"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                {detailsOpen ? t("chat.errorHideDetail") : t("chat.errorShowDetail")}
              </button>
            ) : null}
          </div>
        ) : null}
        {detailsOpen ? <pre className="wa-error-detail">{presented.detail}</pre> : null}
      </div>
    </div>
  );
}
