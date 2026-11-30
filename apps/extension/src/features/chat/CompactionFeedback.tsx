import type { CanonicalMessage } from "@duoflow/contracts";
import { Check, ChevronDown, CircleX, Layers, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { Toast } from "../notifications/page-toasts";
import { SafeMarkdown } from "./SafeMarkdown";

export interface CompactionFeedbackState {
  status: "pending" | "failed";
  count: number;
  mode: "normal" | "super";
  startedAt: number;
}

export function CompactionActivity({ startedAt }: { startedAt: number }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1_000));
  return (
    <div className="wa-compaction-activity" role="status" aria-label={t("activity.label")}>
      <LoaderCircle size={14} className="wa-compaction-spinner" aria-hidden="true" />
      <span>{t("compaction.activity")}</span>
      <time>
        {String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}
      </time>
    </div>
  );
}

export function useCompactionFeedback({
  conversationId,
  count,
  latestSummaryId,
  onCompact,
  onToast,
  onDismissToast,
  timeoutMs = 300_000,
}: {
  conversationId: string;
  count: number;
  latestSummaryId?: string | undefined;
  onCompact?: ((mode?: "normal" | "super") => Promise<void> | void) | undefined;
  onToast(toast: Omit<Toast, "id">): void;
  onDismissToast?(key: string): void;
  timeoutMs?: number;
}) {
  const { t } = useI18n();
  const [feedback, setFeedback] = useState<
    CompactionFeedbackState & { conversationId: string; baselineSummaryId?: string | undefined }
  >();
  const pending = useRef(false);
  const currentConversation = useRef(conversationId);
  currentConversation.current = conversationId;
  const latestSummaryIdRef = useRef(latestSummaryId);
  latestSummaryIdRef.current = latestSummaryId;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (
      feedback &&
      feedback.conversationId === conversationId &&
      latestSummaryId !== undefined &&
      latestSummaryId !== feedback.baselineSummaryId
    ) {
      onDismissToast?.("compaction");
      setFeedback(undefined);
    }
  }, [conversationId, feedback, latestSummaryId, onDismissToast]);
  const compact = useCallback(
    async (mode: "normal" | "super" = "normal") => {
      if (pending.current) return;
      if (count < 3) {
        onToast({ key: "compaction", kind: "warning", title: t("compaction.tooShort") });
        return;
      }
      if (!onCompact) {
        onToast({ key: "compaction", kind: "error", title: t("compaction.unavailable") });
        return;
      }
      onDismissToast?.("compaction");
      pending.current = true;
      const state = {
        conversationId,
        baselineSummaryId: latestSummaryIdRef.current,
        status: "pending" as const,
        count,
        mode,
        startedAt: Date.now(),
      };
      setFeedback(state);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const relevant = () => mounted.current && currentConversation.current === conversationId;
      try {
        await Promise.race([
          Promise.resolve().then(() => onCompact(mode)),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error(t("compaction.timeout"))), timeoutMs);
          }),
        ]);
        if (relevant()) {
          onDismissToast?.("compaction");
          setFeedback(undefined);
        }
      } catch (cause) {
        if (relevant()) {
          setFeedback({ ...state, status: "failed" });
          const reason = cause instanceof Error ? cause.message : t("compaction.failed");
          onToast({
            key: "compaction",
            kind: "error",
            title: /timeout|timed out/iu.test(reason) ? t("compaction.timeoutShort") : reason,
          });
        }
      } finally {
        clearTimeout(timeout);
        pending.current = false;
      }
    },
    [conversationId, count, onCompact, onToast, onDismissToast, t, timeoutMs],
  );
  return { feedback: feedback?.conversationId === conversationId ? feedback : undefined, compact };
}

export function CompactionFeedback({
  state,
  onRetry,
}: {
  state: CompactionFeedbackState;
  onRetry?: ((mode: "normal" | "super") => void) | undefined;
}) {
  const { t } = useI18n();
  return (
    <div className={`wa-sysline${state.status === "failed" ? " is-error" : ""}`} role="status">
      <span>
        {state.status === "pending" ? (
          <>
            <LoaderCircle size={14} className="wa-compaction-spinner" aria-hidden="true" />
            {t("compaction.pending", { count: state.count })}
          </>
        ) : (
          <>
            <CircleX size={14} aria-hidden="true" />
            {t("compaction.failedFallback")}
            <button type="button" onClick={() => onRetry?.(state.mode)}>
              {t("common.retry")}
            </button>
          </>
        )}
      </span>
    </div>
  );
}

function formatTokens(tokens: number): string {
  return `${(tokens / 1_000).toFixed(1)}k`;
}

function formatCompactionLabel(
  message: CanonicalMessage,
  t: ReturnType<typeof useI18n>["t"],
): string | null {
  const boundary = message.contextSummary;
  if (!boundary) return null;
  const hasTokens = boundary.sourceTokens !== undefined && boundary.summaryTokens !== undefined;
  const saved = hasTokens
    ? t("compaction.savedTokens", {
        tokens: formatTokens(
          Math.max(0, (boundary.sourceTokens ?? 0) - (boundary.summaryTokens ?? 0)),
        ),
      })
    : "";
  return boundary.mode === "super"
    ? t("compaction.doneSuper", { count: boundary.originalMessageCount, saved })
    : t("compaction.done", { count: boundary.originalMessageCount, saved });
}

export function CompactionBoundaryMarker({
  message,
  onJumpToSummary,
}: {
  message: CanonicalMessage;
  onJumpToSummary?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const label = formatCompactionLabel(message, t);
  if (!label) return null;
  return (
    <div className="wa-sysline is-success wa-compaction-marker" role="status">
      {onJumpToSummary ? (
        <button
          type="button"
          className="wa-compaction-pill is-interactive"
          aria-label={`${label}，${t("compaction.summaryTitle")}`}
          title={t("compaction.summaryTitle")}
          onClick={onJumpToSummary}
        >
          <Check size={12} strokeWidth={2.25} aria-hidden="true" />
          <span className="wa-compaction-pill-text">{label}</span>
        </button>
      ) : (
        <span className="wa-compaction-pill">
          <Check size={12} strokeWidth={2.25} aria-hidden="true" />
          <span className="wa-compaction-pill-text">{label}</span>
        </span>
      )}
    </div>
  );
}

export function ContextSummaryCard({ message }: { message: CanonicalMessage }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  // A 41-section summary is thousands of pixels tall inside a 360px side panel. Expanding it with
  // the native <details> toggle pushed its own header — the only control that collapses it again —
  // far out of view, so the card read as "expanded and stuck". The header is now a real button in
  // a fixed position above a height-capped, independently scrollable body, so collapsing is always
  // one click away no matter how long the summary is.
  const [all, setAll] = useState(false);
  const bodyId = useId();
  const boundary = message.contextSummary;
  if (!boundary) return null;
  const hasTokens = boundary.sourceTokens !== undefined && boundary.summaryTokens !== undefined;
  const points = message.content
    .split("\n")
    .filter((line) => line.trim() && !/^#{1,6}\s/u.test(line));
  const sections = message.content.match(/^#{1,6}\s/gmu)?.length ?? points.length;
  const doneLabel = formatCompactionLabel(message, t);
  return (
    <>
      <div
        className={`wa-context-summary-card${expanded ? " is-expanded" : ""}`}
        data-summary-id={message.id}
      >
        <button
          type="button"
          className="wa-summary-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={
            expanded ? t("compaction.summaryCollapseAria") : t("compaction.summaryExpandAria")
          }
          onClick={() => setExpanded((open) => !open)}
        >
          <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
          <strong>{t("compaction.summaryTitle")}</strong>
          <span className="wa-summary-meta">
            {t("compaction.summaryMessages", { count: boundary.originalMessageCount })}
            {hasTokens
              ? t("compaction.summaryTokens", {
                  tokens: formatTokens(boundary.summaryTokens ?? 0),
                })
              : ""}
          </span>
          <ChevronDown className="wa-summary-chevron" size={14} aria-hidden="true" />
        </button>
        {expanded ? (
          <div className="wa-summary-body" id={bodyId}>
            <SafeMarkdown>{all ? message.content : points.slice(0, 3).join("\n\n")}</SafeMarkdown>
            {points.length > 3 ? (
              <button type="button" aria-expanded={all} onClick={() => setAll((every) => !every)}>
                {all
                  ? t("compaction.summaryCollapse")
                  : t("compaction.summaryViewFull", { count: sections })}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {doneLabel ? (
        <div className="wa-sysline is-success" role="status">
          <span className="wa-compaction-pill">
            <Check size={12} strokeWidth={2.25} aria-hidden="true" />
            <span className="wa-compaction-pill-text">{doneLabel}</span>
          </span>
        </div>
      ) : null}
    </>
  );
}
