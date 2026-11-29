import { Check, Pause, Play, X } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type {
  SkillRecordingFinishMode,
  SkillRecordingIntentRefinement,
  SkillRecordingSession,
} from "./types";
import "./skill-recording-ui.css";

export interface SkillRecordingPanelProps {
  session: SkillRecordingSession;
  busy?: boolean;
  onPause(): void;
  onResume(): void;
  onFinish(options?: {
    mode?: SkillRecordingFinishMode | undefined;
    refinement?: SkillRecordingIntentRefinement | undefined;
  }): void;
  onCancel(): void;
  /** Kept optional for backwards compatibility with callers; zero-friction strip no longer asks users to fill forms mid-recording. */
  onUpdateGoal?: ((goal: string) => void) | undefined;
  onUpdateStep?:
    | ((stepId: string, patch: { note?: string; isParameter?: boolean }) => void)
    | undefined;
  onDeleteStep?: ((stepId: string) => void) | undefined;
}

/**
 * Minimal, zero-friction recording status strip rendered above the Side Panel composer.
 * Users simply perform actions on the page and click Finish when done — no mid-recording forms.
 */
export function SkillRecordingPanel({
  session,
  busy = false,
  onPause,
  onResume,
  onFinish,
  onCancel,
}: SkillRecordingPanelProps) {
  const { t } = useI18n();
  const paused = session.status === "paused";
  const stepCount = session.steps.length;

  return (
    <section
      className="wa-teach-strip"
      data-status={session.status}
      aria-label={paused ? t("teach.panelPaused") : t("teach.panelTitle")}
    >
      <div className="wa-teach-title-row">
        <span className={`wa-teach-dot${paused ? " is-paused" : ""}`} aria-hidden="true" />
        <strong className="wa-teach-title">
          {paused ? t("teach.panelPaused") : t("teach.panelTitle")}
        </strong>
        <span className="wa-teach-count">{t("teach.stepCount", { count: stepCount })}</span>
      </div>
      <div className="wa-teach-header-actions">
        <button
          type="button"
          className="wa-teach-btn"
          disabled={busy}
          onClick={paused ? onResume : onPause}
        >
          {paused ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
          <span>{paused ? t("teach.resume") : t("teach.pause")}</span>
        </button>
        <button
          type="button"
          className="wa-teach-btn is-primary"
          disabled={busy || stepCount === 0}
          onClick={() => onFinish()}
        >
          <Check size={12} aria-hidden="true" />
          <span>{t("teach.finish")}</span>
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
    </section>
  );
}
