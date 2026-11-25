import {
  Check,
  FastForward,
  MessageSquarePlus,
  Pause,
  Play,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { compactRecordingEpisode } from "./compactor";
import type {
  SkillRecordingFinishMode,
  SkillRecordingIntentRefinement,
  SkillRecordingSession,
  SkillRecordingStep,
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
  onUpdateGoal(goal: string): void;
  onUpdateStep(stepId: string, patch: { note?: string; isParameter?: boolean }): void;
  onDeleteStep(stepId: string): void;
}

function StepRow({
  step,
  index,
  onUpdate,
  onDelete,
}: {
  step: SkillRecordingStep;
  index: number;
  onUpdate(patch: { note?: string; isParameter?: boolean }): void;
  onDelete(): void;
}) {
  const { t } = useI18n();
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(step.note ?? "");
  const noteInputRef = useRef<HTMLInputElement>(null);
  const canToggleParam = (step.action === "input" || step.action === "select") && !step.sensitive;

  useEffect(() => {
    if (editingNote) {
      noteInputRef.current?.focus();
    }
  }, [editingNote]);

  const commitNote = () => {
    setEditingNote(false);
    if (noteDraft.trim() !== (step.note ?? "").trim()) {
      onUpdate({ note: noteDraft.trim() });
    }
  };

  return (
    <li className="wa-teach-step" data-action={step.action}>
      <span className="wa-teach-step-index">{index + 1}</span>
      <div className="wa-teach-step-body">
        <div className="wa-teach-step-main">
          <span className="wa-teach-step-text">{step.instruction}</span>
          {step.sensitive ? (
            <span className="wa-teach-badge is-sensitive">{t("teach.sensitive")}</span>
          ) : step.sampleValue ? (
            <span className="wa-teach-badge is-sample" title={step.sampleValue}>
              {step.sampleValue}
            </span>
          ) : null}
          {step.target?.region ? (
            <span className="wa-teach-badge is-region">{step.target.region}</span>
          ) : null}
          {step.keyframeId ? (
            <span className="wa-teach-badge is-region">帧</span>
          ) : null}
        </div>
        {step.effect ? (
          <span className="wa-teach-step-effect" title={step.effect}>
            → {step.effect}
          </span>
        ) : null}
        {step.note && !editingNote ? (
          <button type="button" className="wa-teach-step-note" onClick={() => setEditingNote(true)}>
            {step.note}
          </button>
        ) : null}
        {editingNote ? (
          <div className="wa-teach-note-editor">
            <input
              ref={noteInputRef}
              type="text"
              className="wa-teach-note-input"
              value={noteDraft}
              placeholder={t("teach.notePlaceholder")}
              onChange={(event) => setNoteDraft(event.currentTarget.value)}
              onBlur={commitNote}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitNote();
                } else if (event.key === "Escape") {
                  setNoteDraft(step.note ?? "");
                  setEditingNote(false);
                }
              }}
            />
            <button
              type="button"
              className="wa-teach-mini-btn"
              aria-label={t("common.confirm")}
              onClick={commitNote}
            >
              <Check size={12} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>
      <div className="wa-teach-step-actions">
        {canToggleParam ? (
          <button
            type="button"
            className={`wa-teach-param-toggle${step.isParameter ? " is-param" : ""}`}
            onClick={() => onUpdate({ isParameter: !step.isParameter })}
          >
            {step.isParameter ? t("teach.param") : t("teach.fixed")}
          </button>
        ) : null}
        <button
          type="button"
          className="wa-teach-mini-btn"
          title={t("teach.addNote")}
          aria-label={t("teach.addNote")}
          onClick={() => {
            setNoteDraft(step.note ?? "");
            setEditingNote((open) => !open);
          }}
        >
          <MessageSquarePlus size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-teach-mini-btn is-danger"
          title={t("teach.deleteStepAria")}
          aria-label={t("teach.deleteStepAria")}
          onClick={onDelete}
        >
          <Trash2 size={12} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

export function SkillRecordingPanel({
  session,
  busy = false,
  onPause,
  onResume,
  onFinish,
  onCancel,
  onUpdateGoal,
  onUpdateStep,
  onDeleteStep,
}: SkillRecordingPanelProps) {
  const { t } = useI18n();
  const [goalDraft, setGoalDraft] = useState(session.goal);
  const [alignOpen, setAlignOpen] = useState(false);
  const [criteriaDraft, setCriteriaDraft] = useState("");
  const [loopLimitDraft, setLoopLimitDraft] = useState("5");
  const stepsListRef = useRef<HTMLOListElement>(null);
  const prevStepCountRef = useRef(session.steps.length);
  const paused = session.status === "paused";

  const episode = useMemo(() => compactRecordingEpisode(session), [session]);

  useEffect(() => {
    setGoalDraft(session.goal);
  }, [session.goal]);

  useEffect(() => {
    if (session.steps.length > prevStepCountRef.current && stepsListRef.current) {
      stepsListRef.current.scrollTop = stepsListRef.current.scrollHeight;
    }
    prevStepCountRef.current = session.steps.length;
  }, [session.steps.length]);

  const buildRefinement = (): SkillRecordingIntentRefinement | undefined => {
    const goal = goalDraft.trim();
    const criteria = criteriaDraft.trim();
    const parsedLimit = Number.parseInt(loopLimitDraft, 10);
    const hasLoopLimit =
      (episode.detectedLoops.length > 0 || alignOpen) &&
      Number.isFinite(parsedLimit) &&
      parsedLimit >= 1 &&
      parsedLimit <= 200;
    if (!goal && !criteria && !hasLoopLimit) return undefined;
    return {
      ...(goal ? { goal } : {}),
      ...(criteria ? { criteria } : {}),
      ...(hasLoopLimit ? { loopLimit: parsedLimit } : {}),
    };
  };

  const dispatchFinish = (mode: SkillRecordingFinishMode) => {
    const refinement = buildRefinement();
    if (mode === "skill" && !refinement) {
      onFinish();
      return;
    }
    onFinish({ mode, ...(refinement ? { refinement } : {}) });
  };

  const hasInsights =
    episode.detectedLoops.length > 0 ||
    episode.candidateContrasts.length > 0 ||
    episode.keyframes.length > 0;

  return (
    <section
      className="wa-teach-panel"
      data-status={session.status}
      aria-label={paused ? t("teach.panelPaused") : t("teach.panelTitle")}
    >
      <header className="wa-teach-header">
        <div className="wa-teach-title-row">
          <span className={`wa-teach-dot${paused ? " is-paused" : ""}`} aria-hidden="true" />
          <strong className="wa-teach-title">
            {paused ? t("teach.panelPaused") : t("teach.panelTitle")}
          </strong>
          <span className="wa-teach-count">
            {t("teach.stepCount", { count: session.steps.length })}
          </span>
        </div>
        <div className="wa-teach-header-actions">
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
            className="wa-teach-btn is-primary"
            disabled={busy || session.steps.length === 0}
            onClick={() => dispatchFinish("skill")}
          >
            <Sparkles size={12} aria-hidden="true" />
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
      </header>

      <input
        type="text"
        className="wa-teach-goal-input"
        value={goalDraft}
        placeholder={t("teach.goalPlaceholder")}
        onChange={(event) => setGoalDraft(event.currentTarget.value)}
        onBlur={() => {
          if (goalDraft.trim() !== session.goal.trim()) onUpdateGoal(goalDraft.trim());
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (goalDraft.trim() !== session.goal.trim()) onUpdateGoal(goalDraft.trim());
            event.currentTarget.blur();
          }
        }}
      />

      <p className="wa-teach-tip">{t("teach.tip")}</p>

      {hasInsights ? (
        <div className="wa-teach-insights" aria-live="polite">
          {episode.detectedLoops.length > 0 ? (
            <span className="wa-teach-insight-chip is-loop">
              {t("teach.detectedLoops", { count: episode.detectedLoops.length })}
            </span>
          ) : null}
          {episode.candidateContrasts.length > 0 ? (
            <span className="wa-teach-insight-chip">
              {t("teach.detectedContrasts", { count: episode.candidateContrasts.length })}
            </span>
          ) : null}
          {episode.keyframes.length > 0 ? (
            <span className="wa-teach-insight-chip">
              {t("teach.detectedKeyframes", { count: episode.keyframes.length })}
            </span>
          ) : null}
        </div>
      ) : null}

      {session.steps.length === 0 ? (
        <div className="wa-teach-empty">{t("teach.emptySteps")}</div>
      ) : (
        <ol ref={stepsListRef} className="wa-teach-steps">
          {session.steps.map((step, index) => (
            <StepRow
              key={step.id}
              step={step}
              index={index}
              onUpdate={(patch) => onUpdateStep(step.id, patch)}
              onDelete={() => onDeleteStep(step.id)}
            />
          ))}
        </ol>
      )}

      {session.steps.length > 0 ? (
        <div className="wa-teach-footer">
          {alignOpen ? (
            <div className="wa-teach-align-card">
              {episode.detectedLoops.length > 0 ? (
                <p className="wa-teach-align-summary">{episode.detectedLoops[0]?.summary}</p>
              ) : null}
              <input
                type="text"
                className="wa-teach-goal-input"
                value={criteriaDraft}
                placeholder={t("teach.criteriaPlaceholder")}
                onChange={(event) => setCriteriaDraft(event.currentTarget.value)}
              />
              <label className="wa-teach-limit-row">
                <span>{t("teach.loopLimitLabel")}</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  className="wa-teach-limit-input"
                  value={loopLimitDraft}
                  onChange={(event) => setLoopLimitDraft(event.currentTarget.value)}
                />
              </label>
            </div>
          ) : null}
          <div className="wa-teach-footer-actions">
            <button
              type="button"
              className="wa-teach-btn"
              disabled={busy}
              onClick={() => setAlignOpen((open) => !open)}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              <span>{alignOpen ? t("teach.alignCollapse") : t("teach.alignIntent")}</span>
            </button>
            <button
              type="button"
              className="wa-teach-btn is-continue"
              disabled={busy || session.steps.length === 0}
              onClick={() => dispatchFinish("continue")}
            >
              <FastForward size={12} aria-hidden="true" />
              <span>{t("teach.continueNow")}</span>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
