import { AlertCircle, AlertTriangle, X } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { BadgeAttentionItem } from "./run-notifications";

export interface AttentionBannerProps {
  items: readonly BadgeAttentionItem[];
  onInspect: (item: BadgeAttentionItem) => void;
  onViewAll?: () => void;
  onDismiss: (item: BadgeAttentionItem) => void;
  onDismissAll?: () => void;
}

export function AttentionBanner({
  items,
  onInspect,
  onViewAll,
  onDismiss,
  onDismissAll,
}: AttentionBannerProps) {
  const { t } = useI18n();
  const lead = items[0];
  if (!lead) return null;
  const count = items.length;
  const isUncertain = lead.status === "uncertain";
  const heading =
    count > 1
      ? t("notifications.attentionMulti", { count })
      : isUncertain
        ? t("notifications.attentionUncertainSingle")
        : t("notifications.attentionFailedSingle");
  const detailText = [lead.summary, lead.targetLabel]
    .filter((part): part is string => Boolean(part && part !== heading))
    .join(" · ");

  return (
    <section
      className={`wa-attention-banner ${isUncertain ? "is-uncertain" : "is-failed"}`}
      aria-label={t("notifications.attentionRegion")}
      role="status"
    >
      <div className="wa-attention-banner-head">
        <span className="wa-attention-banner-icon" aria-hidden="true">
          {isUncertain ? <AlertTriangle size={14} /> : <AlertCircle size={14} />}
        </span>
        <strong className="wa-attention-banner-heading">{heading}</strong>
        <button
          type="button"
          className="wa-attention-banner-close"
          aria-label={t("notifications.attentionDismissAria")}
          onClick={() => onDismiss(lead)}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <div className="wa-attention-banner-body">
        <span className="wa-attention-banner-title" title={lead.title}>
          {lead.title}
        </span>
        {detailText ? (
          <span className="wa-attention-banner-detail" title={detailText}>
            {detailText}
          </span>
        ) : null}
      </div>
      <div className="wa-attention-banner-actions">
        <button
          type="button"
          className="wa-attention-banner-btn is-primary"
          onClick={() => onInspect(lead)}
        >
          {t("notifications.attentionView")}
        </button>
        {count > 1 && onViewAll ? (
          <button type="button" className="wa-attention-banner-btn" onClick={onViewAll}>
            {t("notifications.attentionViewAll", { count })}
          </button>
        ) : null}
        <button
          type="button"
          className="wa-attention-banner-btn is-ghost"
          onClick={() => (count > 1 && onDismissAll ? onDismissAll() : onDismiss(lead))}
        >
          {count > 1 && onDismissAll
            ? t("notifications.attentionDismissAll")
            : t("notifications.attentionDismiss")}
        </button>
      </div>
    </section>
  );
}
