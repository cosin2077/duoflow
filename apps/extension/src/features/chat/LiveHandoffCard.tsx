import { CheckCircle2, Eye, LoaderCircle, Mic, Radio, ShieldCheck, XCircle } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { LiveHandoffProposalPayload } from "../vision-stream/live-handoff";

export type LiveHandoffCardStatus = "pending" | "starting" | "accepted" | "declined";

export interface LiveHandoffCardProps {
  proposal: LiveHandoffProposalPayload;
  status: LiveHandoffCardStatus;
  error?: string | undefined;
  disabled?: boolean | undefined;
  onAccept(proposal: LiveHandoffProposalPayload): void | Promise<void>;
  onDecline(proposal: LiveHandoffProposalPayload): void | Promise<void>;
}

function formatTargetLabel(title?: string, url?: string): string {
  if (title?.trim()) return title.trim();
  if (!url) return "";
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

export function LiveHandoffCard({
  proposal,
  status,
  error,
  disabled = false,
  onAccept,
  onDecline,
}: LiveHandoffCardProps) {
  const { t } = useI18n();
  const isDuplex = proposal.recommendedMode === "duplex";
  const pageLabel = formatTargetLabel(proposal.targetTitle, proposal.targetUrl);

  if (status === "declined") {
    return (
      <div
        className="wa-live-handoff-card is-collapsed is-declined"
        data-testid="live-handoff-card"
        data-handoff-status="declined"
        role="status"
      >
        <XCircle size={14} aria-hidden="true" />
        <span>{t("live.handoff.declinedCollapsed")}</span>
      </div>
    );
  }

  if (status === "accepted") {
    return (
      <div
        className="wa-live-handoff-card is-collapsed is-accepted"
        data-testid="live-handoff-card"
        data-handoff-status="accepted"
        role="status"
      >
        <CheckCircle2 size={14} aria-hidden="true" />
        <span>{t("live.handoff.acceptedCollapsed", { model: proposal.recommendedModel })}</span>
      </div>
    );
  }

  const starting = status === "starting";

  return (
    <section
      className="wa-live-handoff-card"
      data-testid="live-handoff-card"
      data-handoff-status={status}
      data-handoff-trigger={proposal.trigger}
      data-handoff-mode={proposal.recommendedMode}
      aria-label={t("live.handoff.cardAria")}
    >
      <div className="wa-live-handoff-head">
        <span className="wa-live-handoff-title">
          <Radio size={14} aria-hidden="true" />
          <span>{isDuplex ? t("live.handoff.titleDuplex") : t("live.handoff.titleLive")}</span>
        </span>
        <span className="wa-live-model-badge is-compact" title={proposal.recommendedModel}>
          {proposal.recommendedModel}
        </span>
      </div>

      <p className="wa-live-handoff-reason">{proposal.reason}</p>

      <div className="wa-live-handoff-meta">
        <span className="wa-live-handoff-meta-item" title={proposal.targetUrl || pageLabel}>
          <Eye size={12} aria-hidden="true" />
          <span>
            {pageLabel
              ? t("live.handoff.shareTabNamed", { page: pageLabel })
              : t("live.handoff.shareTabCurrent")}
          </span>
        </span>
        <span className="wa-live-handoff-meta-item">
          {isDuplex ? (
            <>
              <Mic size={12} aria-hidden="true" />
              <span>{t("live.handoff.duplexMicNotice")}</span>
            </>
          ) : (
            <>
              <ShieldCheck size={12} aria-hidden="true" />
              <span>{t("live.handoff.maskedPrivacyNotice")}</span>
            </>
          )}
        </span>
      </div>

      {proposal.initialGoal ? (
        <div className="wa-live-handoff-goal">
          <span className="wa-live-handoff-goal-label">{t("live.handoff.nextGoalLabel")}</span>
          <span className="wa-live-handoff-goal-text">{proposal.initialGoal}</span>
        </div>
      ) : null}

      {error ? (
        <p className="wa-live-handoff-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="wa-live-handoff-actions">
        <button
          type="button"
          className="wa-live-handoff-accept"
          data-testid="live-handoff-accept"
          disabled={disabled || starting}
          onClick={() => void onAccept(proposal)}
        >
          {starting ? (
            <LoaderCircle size={13} className="wa-spin" aria-hidden="true" />
          ) : (
            <Radio size={13} aria-hidden="true" />
          )}
          <span>{starting ? t("live.handoff.starting") : t("live.handoff.acceptButton")}</span>
        </button>
        <button
          type="button"
          className="wa-live-handoff-decline"
          data-testid="live-handoff-decline"
          disabled={starting}
          onClick={() => void onDecline(proposal)}
        >
          {t("live.handoff.declineButton")}
        </button>
      </div>
    </section>
  );
}
