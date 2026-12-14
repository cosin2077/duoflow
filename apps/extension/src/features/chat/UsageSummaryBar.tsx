import { useI18n } from "../../platform/i18n/I18nContext";
import type { ChatShellProps } from "./ChatShell";

function formatUsageTokens(value: number): string {
  const tokens = Math.max(0, value || 0);
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

function formatUsageLatency(milliseconds: number): string {
  return milliseconds >= 1_000
    ? `${(milliseconds / 1_000).toFixed(1)}s`
    : `${Math.round(milliseconds)}ms`;
}

export function UsageSummaryBar({
  usage,
  usageLimits,
}: {
  usage: NonNullable<ChatShellProps["usage"]>;
  usageLimits: NonNullable<ChatShellProps["usageLimits"]>;
}) {
  const { t } = useI18n();
  return (
    <div className="wa-usage-summary" role="status" aria-label={t("chat.usageLabel")}>
      <span title={t("chat.usageTurnsTitle")}>
        {t("chat.usageTurns")}{" "}
        {usage.taskUsage
          ? `${usage.taskUsage.turnsComplete ? "" : "≥"}${usage.taskUsage.turns}`
          : usage.hasTask
            ? "—"
            : "0"}
      </span>
      <span title={t("chat.usageContextTitle")}>
        {t("chat.usageContext")}{" "}
        {usage.context?.tokens == null
          ? "—"
          : `${usage.context.estimated ? "~" : ""}${formatUsageTokens(usage.context.tokens)}`}
        /{formatUsageTokens(usage.context?.contextWindow ?? usageLimits.contextWindow)}
      </span>
      <span title={t("chat.usageTokensTitle")}>
        {t("chat.usageTokens")}{" "}
        {usage.taskUsage
          ? usage.taskUsage.hasUsage || (usage.taskUsage.tokensComplete && !usage.taskUsage.pending)
            ? `${usage.taskUsage.tokensComplete && !usage.taskUsage.pending ? "" : "≥"}${formatUsageTokens(usage.taskUsage.totalTokens)} tok`
            : "—"
          : usage.hasTask
            ? "—"
            : "0 tok"}
      </span>
      {usage.taskUsage?.lastLatencyMs == null ? null : (
        <span>
          {t("chat.usageLastLatency", {
            latency: formatUsageLatency(usage.taskUsage.lastLatencyMs),
          })}
        </span>
      )}
      <details className="wa-stats-details">
        <summary>{t("chat.usageDetails")}</summary>
        <div>
          {t("chat.usageCumulative", {
            turns: usage.turns,
            tokens: formatUsageTokens(usage.totalTokens),
          })}
        </div>
        <div>{t("chat.usageFootnote")}</div>
        {usage.hasTask && !usage.taskUsage?.turnsComplete ? (
          <div>{t("chat.usageLegacyNotice")}</div>
        ) : null}
      </details>
    </div>
  );
}
