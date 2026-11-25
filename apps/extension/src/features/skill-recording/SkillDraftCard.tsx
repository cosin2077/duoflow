import { CheckCircle2, Play, Sparkles, Wrench } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import "./skill-recording-ui.css";

export interface SkillDraftCardData {
  name: string;
  description: string;
  scope: "global" | "site";
  site?: string;
  status: "draft" | "published";
  stepCount: number;
  parameters: string[];
}

export interface SkillDraftCardProps {
  skill: SkillDraftCardData;
  onTestRun(skill: SkillDraftCardData): void;
  onPublish(skill: SkillDraftCardData): Promise<boolean>;
  onRepair?: ((skill: SkillDraftCardData) => void) | undefined;
}

/**
 * Extract a created/updated skill draft from a `manage_skills` tool result JSON envelope.
 */
export function extractSkillDraftFromToolResult(
  raw: string | undefined,
  callArgs?: Record<string, unknown>,
): SkillDraftCardData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.ok === false || parsed.error) return null;
    const candidate =
      parsed.skill && typeof parsed.skill === "object"
        ? (parsed.skill as Record<string, unknown>)
        : parsed.guide && typeof parsed.guide === "object"
          ? (parsed.guide as Record<string, unknown>)
          : parsed.preview && typeof parsed.preview === "object"
            ? (parsed.preview as Record<string, unknown>)
            : parsed;
    const name =
      typeof candidate.name === "string" && candidate.name.trim()
        ? candidate.name.trim()
        : typeof callArgs?.name === "string" && callArgs.name.trim()
          ? callArgs.name.trim()
          : "";
    if (!name) return null;
    const status: "draft" | "published" | null =
      candidate.status === "published"
        ? "published"
        : candidate.status === "draft" || parsed.need_confirmation === true
          ? "draft"
          : null;
    if (!status) return null;
    const scope = candidate.scope === "global" || callArgs?.scope === "global" ? "global" : "site";
    const site =
      typeof candidate.site === "string"
        ? candidate.site
        : typeof callArgs?.site === "string"
          ? callArgs.site
          : undefined;
    const callSkill =
      callArgs?.skill && typeof callArgs.skill === "object" && !Array.isArray(callArgs.skill)
        ? (callArgs.skill as Record<string, unknown>)
        : undefined;
    const description =
      typeof candidate.description === "string"
        ? candidate.description
        : typeof callSkill?.description === "string"
          ? callSkill.description
          : typeof callArgs?.newDescription === "string"
            ? callArgs.newDescription
            : typeof callArgs?.description === "string"
              ? callArgs.description
              : "";
    const steps = Array.isArray(candidate.steps)
      ? candidate.steps
      : Array.isArray(callSkill?.steps)
        ? callSkill.steps
        : Array.isArray(callArgs?.newSteps)
          ? callArgs.newSteps
          : Array.isArray(callArgs?.steps)
            ? callArgs.steps
            : [];
    const stepCount =
      typeof candidate.stepCount === "number" && Number.isFinite(candidate.stepCount)
        ? candidate.stepCount
        : steps.length;
    const paramsCandidate =
      candidate.parameters ??
      callSkill?.parameters ??
      callArgs?.newParameters ??
      callArgs?.parameters;
    const paramsObj =
      paramsCandidate && typeof paramsCandidate === "object" && !Array.isArray(paramsCandidate)
        ? (paramsCandidate as { properties?: unknown }).properties &&
          typeof (paramsCandidate as { properties?: unknown }).properties === "object" &&
          !Array.isArray((paramsCandidate as { properties?: unknown }).properties)
          ? (paramsCandidate as { properties: Record<string, unknown> }).properties
          : (paramsCandidate as Record<string, unknown>)
        : {};
    return {
      name,
      description,
      scope,
      ...(site ? { site } : {}),
      status,
      stepCount,
      parameters: Object.keys(paramsObj),
    };
  } catch {
    return null;
  }
}

export function SkillDraftCard({ skill, onTestRun, onPublish, onRepair }: SkillDraftCardProps) {
  const { t } = useI18n();
  const [status, setStatus] = useState<"draft" | "published">(skill.status);
  const [publishing, setPublishing] = useState(false);

  const handlePublish = async () => {
    if (publishing || status === "published") return;
    setPublishing(true);
    try {
      const ok = await onPublish(skill);
      if (ok) setStatus("published");
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="wa-skill-draft-card" data-status={status}>
      <div className="wa-skill-draft-header">
        <div className="wa-skill-draft-title">
          <Sparkles size={14} className="wa-skill-draft-icon" aria-hidden="true" />
          <strong>{skill.name}</strong>
          <span className={`wa-skill-draft-status${status === "published" ? " is-published" : ""}`}>
            {status === "published" ? t("teach.publishedBadge") : t("teach.draftBadge")}
          </span>
        </div>
        <span className="wa-skill-draft-meta">
          {skill.site ? skill.site : skill.scope} ·{" "}
          {t("teach.stepSummary", { count: skill.stepCount })}
        </span>
      </div>
      {skill.description ? <p className="wa-skill-draft-desc">{skill.description}</p> : null}
      {skill.parameters.length > 0 ? (
        <div className="wa-skill-draft-params">
          <span className="wa-skill-draft-params-label">{t("teach.paramsLabel")}:</span>
          {skill.parameters.map((param) => (
            <code key={param} className="wa-skill-draft-param-chip">
              {param}
            </code>
          ))}
        </div>
      ) : null}
      <div className="wa-skill-draft-actions">
        <button type="button" className="wa-teach-btn" onClick={() => onTestRun(skill)}>
          <Play size={12} aria-hidden="true" />
          <span>{t("teach.testRun")}</span>
        </button>
        {onRepair ? (
          <button type="button" className="wa-teach-btn" onClick={() => onRepair(skill)}>
            <Wrench size={12} aria-hidden="true" />
            <span>{t("teach.repairSkill")}</span>
          </button>
        ) : null}
        {status === "published" ? (
          <span className="wa-skill-draft-done">
            <CheckCircle2 size={13} aria-hidden="true" />
            {t("teach.publishedBadge")}
          </span>
        ) : (
          <button
            type="button"
            className="wa-teach-btn is-primary"
            disabled={publishing}
            onClick={() => void handlePublish()}
          >
            <span>{publishing ? t("teach.publishing") : t("teach.publish")}</span>
          </button>
        )}
      </div>
    </div>
  );
}
