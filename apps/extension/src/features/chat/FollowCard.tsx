import { Link2, LoaderCircle, PenLine } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";

/**
 * Replaces the composer on the surface that does not own the draft. It is deliberately
 * not dismissible — it is the only way back — and it carries no stop button, since stopping
 * lives once in the progress row / composer.
 */
export function FollowCard({
  variant,
  busy,
  notice,
  connectionLost,
  continueLabel,
  onContinue,
  onRetry,
  onReconnect,
}: {
  variant: "page" | "sidepanel";
  busy: boolean;
  notice?: string | undefined;
  connectionLost: boolean;
  continueLabel?: string | undefined;
  onContinue?: (() => void) | undefined;
  onRetry?: (() => void | Promise<void>) | undefined;
  onReconnect?: (() => void | Promise<void>) | undefined;
}) {
  const { t } = useI18n();
  const otherSurface = variant === "page" ? t("chat.surfaceSidebar") : t("chat.surfacePagePanel");
  const lost = connectionLost;
  const title = lost
    ? t("chat.followDisconnected", { surface: otherSurface })
    : busy
      ? (notice ?? t("chat.followTakingOver"))
      : t("chat.followTypingIn", { surface: otherSurface });
  const description = lost
    ? t("chat.followLostDesc")
    : busy && notice
      ? t("chat.followLoadingHistory")
      : (notice ?? (busy ? t("chat.followWaitingSync") : t("chat.followLiveSync")));
  const actionLabel = lost ? t("chat.followReconnect") : continueLabel;
  const action = lost ? onReconnect : onContinue;
  return (
    <section
      className={`wa-handoff-card${lost ? " is-lost" : ""}`}
      role="status"
      aria-live="polite"
      aria-label={title}
      data-busy={busy || undefined}
    >
      <span className="wa-handoff-icon" aria-hidden="true">
        {lost ? (
          <Link2 size={16} />
        ) : busy ? (
          <LoaderCircle size={16} className="wa-handoff-spinner" />
        ) : (
          <PenLine size={16} />
        )}
      </span>
      <div className="wa-handoff-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <div className="wa-handoff-actions">
        {onRetry ? (
          <button type="button" className="is-secondary" onClick={() => void onRetry()}>
            {t("chat.followRetryConfirm")}
          </button>
        ) : null}
        {action && actionLabel ? (
          <button
            type="button"
            className={lost ? "is-secondary" : "is-primary"}
            disabled={busy && !lost}
            onClick={() => void action()}
          >
            {lost ? null : <PenLine size={12} aria-hidden="true" />}
            {actionLabel}
          </button>
        ) : null}
      </div>
    </section>
  );
}
