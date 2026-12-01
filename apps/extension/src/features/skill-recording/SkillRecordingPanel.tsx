import { Check, FastForward, Film, Layers, Loader2, Pause, Play, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type {
  RecordingAnalysisState,
  SkillRecordingFinishMode,
  SkillRecordingIntentRefinement,
  SkillRecordingSession,
} from "./types";
import "./skill-recording-ui.css";

export interface SkillRecordingPanelProps {
  session: SkillRecordingSession | null;
  analysis?: RecordingAnalysisState | null;
  busy?: boolean;
  onPause(): void;
  onResume(): void;
  onFinish(options?: {
    mode?: SkillRecordingFinishMode | undefined;
    refinement?: SkillRecordingIntentRefinement | undefined;
  }): void;
  onCancel(): void;
  onCancelAnalysis?: (() => void) | undefined;
  onUpdateGoal?: ((goal: string) => void) | undefined;
  onUpdateStep?:
    | ((stepId: string, patch: { note?: string; isParameter?: boolean }) => void)
    | undefined;
  onDeleteStep?: ((stepId: string) => void) | undefined;
}

function formatElapsed(startedAt: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

/**
 * Dual-Track Teach Agent panel rendered above the Side Panel composer:
 * 1. Recording state: shows live HD Video+DOM capture status, timer, telemetry counters,
 *    optional one-line goal input, and two finish modes (Create Skill / Finish Remaining).
 * 2. Analyzing state: shows the isolated Visual Sub-Agent's live progress (SoM keyframe rendering,
 *    visual intent analysis, on-demand 100ms zoom-in rounds) without polluting main chat context.
 */
export function SkillRecordingPanel({
  session,
  analysis = null,
  busy = false,
  onPause,
  onResume,
  onFinish,
  onCancel,
  onCancelAnalysis,
  onUpdateGoal,
}: SkillRecordingPanelProps) {
  const { t } = useI18n();
  const [goalDraft, setGoalDraft] = useState(session?.goal ?? "");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setGoalDraft(session?.goal ?? "");
  }, [session?.goal]);

  const activeTimerOrigin =
    session?.status === "recording"
      ? session.startedAt
      : analysis && analysis.phase !== "completed" && analysis.phase !== "failed"
        ? analysis.startedAt
        : null;

  useEffect(() => {
    if (activeTimerOrigin === null) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeTimerOrigin]);

  if (!session && analysis) {
    return (
      <section
        className="wa-teach-panel wa-teach-analyzing"
        data-phase={analysis.phase}
        aria-label={t("teach.analyzingTitle")}
      >
        <div className="wa-teach-header">
          <div className="wa-teach-title-row">
            <Loader2 size={14} className="wa-teach-spin" aria-hidden="true" />
            <strong className="wa-teach-title">{t("teach.analyzingTitle")}</strong>
            <span className="wa-teach-timer">{formatElapsed(analysis.startedAt, nowMs)}</span>
          </div>
          {onCancelAnalysis ? (
            <button
              type="button"
              className="wa-teach-mini-btn"
              disabled={busy}
              title={t("teach.cancelAnalysis")}
              aria-label={t("teach.cancelAnalysis")}
              onClick={onCancelAnalysis}
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <p className="wa-teach-analysis-detail">{analysis.detail}</p>
        <div className="wa-teach-insights">
          <span className="wa-teach-insight-chip is-isolated">
            <Sparkles size={11} aria-hidden="true" />
            <span>{t("teach.analyzingIsolatedBadge")}</span>
          </span>
          {analysis.frameCount > 0 ? (
            <span className="wa-teach-insight-chip">
              <Film size={11} aria-hidden="true" />
              <span>{t("teach.analyzingFramesBadge", { count: analysis.frameCount })}</span>
            </span>
          ) : null}
          {analysis.zoomRounds > 0 ? (
            <span className="wa-teach-insight-chip is-loop">
              <span>{t("teach.analyzingZoomBadge", { count: analysis.zoomRounds })}</span>
            </span>
          ) : null}
        </div>
      </section>
    );
  }

  if (!session) return null;

  const paused = session.status === "paused";
  const stepCount = session.steps.length;
  const pointerCount = session.telemetryStats?.pointerEvents ?? 0;
  const domCount = session.telemetryStats?.domSnapshots ?? 0;
  const canFinish =
    stepCount > 0 ||
    pointerCount > 0 ||
    session.videoActive === true ||
    session.videoMode === "tab_capture";

  const captureBadgeLabel =
    session.videoMode === "tab_capture"
      ? t("teach.videoBadge")
      : session.videoMode === "fallback_frames"
        ? t("teach.fallbackFramesBadge")
        : t("teach.domOnlyBadge");

  const commitGoal = () => {
    const trimmed = goalDraft.trim();
    if (trimmed !== session.goal) {
      onUpdateGoal?.(trimmed);
    }
  };

  return (
    <section
      className="wa-teach-panel"
      data-status={session.status}
      aria-label={paused ? t("teach.panelPaused") : t("teach.panelTitle")}
    >
      <div className="wa-teach-header">
        <div className="wa-teach-title-row">
          <span className={`wa-teach-dot${paused ? " is-paused" : ""}`} aria-hidden="true" />
          <strong className="wa-teach-title">
            {paused ? t("teach.panelPaused") : t("teach.panelTitle")}
          </strong>
          <span className="wa-teach-timer">
            {formatElapsed(session.startedAt, paused ? session.updatedAt : nowMs)}
          </span>
          <span
            className={`wa-teach-mode-badge${session.videoMode === "tab_capture" ? " is-video" : ""}`}
          >
            {session.videoMode === "tab_capture" ? (
              <Film size={10} aria-hidden="true" />
            ) : (
              <Layers size={10} aria-hidden="true" />
            )}
            <span>{captureBadgeLabel}</span>
          </span>
        </div>
        <div className="wa-teach-header-actions">
          <span className="wa-teach-count">{t("teach.stepCount", { count: stepCount })}</span>
          <button
            type="button"
            className="wa-teach-btn"
            disabled={busy}
            onClick={paused ? onResume : onPause}
          >
            {paused ? (
              <Play size={12} aria-hidden="true" />
            ) : (
              <Pause size={12} aria-hidden="true" />
            )}
            <span>{paused ? t("teach.resume") : t("teach.pause")}</span>
          </button>
          <button
            type="button"
            className="wa-teach-mini-btn"
            disabled={busy}
            title={t("teach.cancel")}
            aria-label={t("teach.cancel")}
            onClick={onCancel}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {onUpdateGoal ? (
        <input
          type="text"
          className="wa-teach-goal-input"
          value={goalDraft}
          placeholder={t("teach.goalPlaceholder")}
          onChange={(event) => setGoalDraft(event.target.value)}
          onBlur={commitGoal}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
        />
      ) : null}

      <div className="wa-teach-footer-actions">
        <span className="wa-teach-telemetry-meta">
          {pointerCount > 0 || domCount > 0
            ? t("teach.telemetryCount", { events: pointerCount, doms: domCount })
            : t("teach.tip")}
        </span>
        <div className="wa-teach-finish-group">
          <button
            type="button"
            className="wa-teach-btn is-continue"
            disabled={busy || !canFinish}
            onClick={() => {
              commitGoal();
              onFinish({ mode: "continue" });
            }}
          >
            <FastForward size={12} aria-hidden="true" />
            <span>{t("teach.continueNow")}</span>
          </button>
          <button
            type="button"
            className="wa-teach-btn is-primary"
            disabled={busy || !canFinish}
            onClick={() => {
              commitGoal();
              onFinish({ mode: "skill" });
            }}
          >
            <Check size={12} aria-hidden="true" />
            <span>{t("teach.finish")}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
