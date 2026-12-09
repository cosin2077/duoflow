import type { CanonicalMessage, ToolCall } from "@duoflow/contracts";
import type { Translator } from "@duoflow/i18n";
import { Check, RotateCcw, Shield, Sparkles, X } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { chromeArtifactSource } from "../artifacts/source";
import { type ApprovalScope, isConversationManager } from "../tools/approval-scope";
import {
  type ApprovalAttachmentMetadata,
  conversationAttachmentIds,
  conversationAttachmentMetadata,
  toolApprovalAttachmentReferences,
  toolApprovalDetails,
  toolDisplayName,
} from "./tool-presentation";

function approvalTitle(call: ToolCall, t: Translator): string {
  if (call.approvalContext?.kind === "callable_script" || call.name === "call_script")
    return t("approval.scriptTitle");
  if (call.name === "run_js") return t("approval.pageScriptTitle");
  const label = toolDisplayName(call.name);
  return label === call.name ? t("approval.runToolTitle", { name: call.name }) : label;
}

function siteHost(formAction: string | undefined): string | undefined {
  if (!formAction) return undefined;
  try {
    return new URL(formAction).host || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Root-path destinations already read as the site itself ("提交查询到 127.0.0.1:4173"), so
 * appending "站点 127.0.0.1:4173" repeated the host with no separating space. A deeper path
 * ("提交表单到 httpbin.org/post") still leaves the site worth naming on its own.
 */
function siteNamedInAction(action: string, formAction: string | undefined): boolean {
  const host = siteHost(formAction);
  return host !== undefined && action.trim().endsWith(host);
}

function preventAccidentalApprovalKey(event: ReactKeyboardEvent<HTMLButtonElement>): void {
  const native = event.nativeEvent;
  if (
    (event.key === "Enter" || event.key === " ") &&
    (native.repeat || native.isComposing || native.keyCode === 229)
  ) {
    // Prevent the browser's native button activation as well as React handlers.
    event.preventDefault();
  }
}

interface PendingSkillProposal {
  action: "create" | "update";
  name: string;
  scope: "global" | "site";
  site?: string;
  description: string;
  steps: string[];
  parameters: string[];
}

function extractPendingSkillProposal(call: ToolCall): PendingSkillProposal | null {
  if (call.name !== "manage_skills") return null;
  const action = call.arguments.action;
  if (action !== "create" && action !== "update") return null;
  const skillObj =
    call.arguments.skill &&
    typeof call.arguments.skill === "object" &&
    !Array.isArray(call.arguments.skill)
      ? (call.arguments.skill as Record<string, unknown>)
      : undefined;
  const changesObj =
    call.arguments.changes &&
    typeof call.arguments.changes === "object" &&
    !Array.isArray(call.arguments.changes)
      ? (call.arguments.changes as Record<string, unknown>)
      : undefined;
  const source = action === "create" ? skillObj : changesObj;
  const rawName = source?.name ?? call.arguments.name;
  const name = typeof rawName === "string" && rawName.trim() ? rawName.trim() : "";
  const scope = call.arguments.scope === "global" ? "global" : "site";
  const site =
    typeof call.arguments.site === "string" && call.arguments.site.trim()
      ? call.arguments.site.trim()
      : undefined;
  const description = typeof source?.description === "string" ? source.description.trim() : "";
  const rawSteps = Array.isArray(source?.steps) ? source.steps : [];
  const steps = rawSteps
    .map((item) => {
      if (typeof item === "string") return item.trim();
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const record = item as Record<string, unknown>;
        const text = record.instruction ?? record.description ?? record.text ?? record.action;
        return typeof text === "string" ? text.trim() : "";
      }
      return "";
    })
    .filter(Boolean);
  const rawParams = source?.parameters;
  const paramsObj =
    rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
      ? (rawParams as { properties?: unknown }).properties &&
        typeof (rawParams as { properties?: unknown }).properties === "object" &&
        !Array.isArray((rawParams as { properties?: unknown }).properties)
        ? (rawParams as { properties: Record<string, unknown> }).properties
        : (rawParams as Record<string, unknown>)
      : {};
  return {
    action,
    name,
    scope,
    ...(site ? { site } : {}),
    description,
    steps,
    parameters: Object.keys(paramsObj),
  };
}

export function ApprovalPrompt({
  call,
  messages = [],
  error,
  allowConversation = false,
  onResolve,
  compact = false,
}: {
  call: ToolCall;
  messages?: readonly CanonicalMessage[] | undefined;
  error?: string | undefined;
  allowConversation?: boolean | undefined;
  onResolve(decision: "approve" | "reject", scope?: ApprovalScope, feedback?: string): void;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const [feedbackDraft, setFeedbackDraft] = useState<{ callId: string; text: string }>({
    callId: call.id,
    text: "",
  });
  const skillFeedback = feedbackDraft.callId === call.id ? feedbackDraft.text : "";
  const setSkillFeedback = (text: string) => setFeedbackDraft({ callId: call.id, text });
  const [attachmentMetadata, setAttachmentMetadata] = useState<
    ReadonlyMap<string, ApprovalAttachmentMetadata>
  >(() => new Map());
  const requestedIdsKey = JSON.stringify(toolApprovalAttachmentReferences(call));
  const conversationIdsKey = JSON.stringify(conversationAttachmentIds(messages));

  useEffect(() => {
    const requestedIds = JSON.parse(requestedIdsKey) as string[];
    const conversationIds = JSON.parse(conversationIdsKey) as string[];
    const permittedIds = new Set(requestedIds.filter((id) => conversationIds.includes(id)));
    if (call.name !== "upload_files" || permittedIds.size === 0 || typeof chrome === "undefined") {
      setAttachmentMetadata(new Map());
      return;
    }

    let active = true;
    void chromeArtifactSource
      .list()
      .then((artifacts) => {
        if (!active) return;
        setAttachmentMetadata(
          conversationAttachmentMetadata(conversationIds, artifacts, [...permittedIds]),
        );
      })
      .catch(() => {
        if (active) setAttachmentMetadata(new Map());
      });
    return () => {
      active = false;
    };
  }, [call.name, conversationIdsKey, requestedIdsKey]);

  const commitContext =
    call.approvalContext?.kind === "page_commit" ? call.approvalContext : undefined;
  const commitHost = siteHost(commitContext?.formAction);
  // Only name the site separately when the action sentence has not already named it.
  const commitSite =
    commitContext &&
    commitHost &&
    !siteNamedInAction(commitContext.action, commitContext.formAction)
      ? commitHost
      : undefined;

  const skillProposal = extractPendingSkillProposal(call);
  if (skillProposal) {
    const trimmedFeedback = skillFeedback.trim();
    return (
      <section
        className="wa-skill-draft-card wa-skill-approval-card"
        data-status="draft"
        data-testid="skill-approval-card"
        aria-labelledby={`approval-title-${call.id}`}
      >
        <div className="wa-skill-draft-header">
          <div className="wa-skill-draft-title">
            <Sparkles size={14} className="wa-skill-draft-icon" aria-hidden="true" />
            <strong id={`approval-title-${call.id}`}>
              {skillProposal.name || t("teach.unnamedSkill")}
            </strong>
            <span className="wa-skill-draft-status">{t("teach.draftBadge")}</span>
          </div>
          <span className="wa-skill-draft-meta">
            {skillProposal.site ?? skillProposal.scope}
            {skillProposal.steps.length > 0
              ? ` · ${t("teach.stepSummary", { count: skillProposal.steps.length })}`
              : ""}
          </span>
        </div>
        {skillProposal.description ? (
          <p className="wa-skill-draft-desc">{skillProposal.description}</p>
        ) : null}
        {skillProposal.parameters.length > 0 ? (
          <div className="wa-skill-draft-params">
            <span className="wa-skill-draft-params-label">{t("teach.paramsLabel")}:</span>
            {skillProposal.parameters.map((param) => (
              <code key={param} className="wa-skill-draft-param-chip">
                {param}
              </code>
            ))}
          </div>
        ) : null}
        {skillProposal.steps.length > 0 ? (
          <details className="wa-skill-approval-steps">
            <summary>{t("teach.viewSteps", { count: skillProposal.steps.length })}</summary>
            <ol className="wa-skill-approval-step-list">
              {(() => {
                const seen = new Map<string, number>();
                return skillProposal.steps.map((step) => {
                  const count = (seen.get(step) ?? 0) + 1;
                  seen.set(step, count);
                  return <li key={`${step}#${count}`}>{step}</li>;
                });
              })()}
            </ol>
          </details>
        ) : null}
        <div className="wa-skill-approval-feedback">
          <input
            type="text"
            className="wa-skill-approval-input"
            aria-label={t("teach.feedbackLabel")}
            placeholder={t("teach.feedbackPlaceholder")}
            value={skillFeedback}
            onChange={(event) => setSkillFeedback(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && trimmedFeedback) {
                event.preventDefault();
                onResolve("reject", undefined, trimmedFeedback);
              }
            }}
          />
        </div>
        {error ? (
          <p className="wa-inline-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="wa-skill-draft-actions">
          <button
            type="button"
            className="wa-teach-btn is-primary"
            onKeyDown={preventAccidentalApprovalKey}
            onClick={() => onResolve("approve")}
          >
            <Check size={12} aria-hidden="true" />
            <span>{t("teach.publish")}</span>
          </button>
          <button
            type="button"
            className="wa-teach-btn"
            disabled={!trimmedFeedback}
            onKeyDown={preventAccidentalApprovalKey}
            onClick={() => {
              if (trimmedFeedback) onResolve("reject", undefined, trimmedFeedback);
            }}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{t("teach.regenerateWithFeedback")}</span>
          </button>
          <button
            type="button"
            className="wa-teach-btn"
            onKeyDown={preventAccidentalApprovalKey}
            onClick={() => onResolve("reject")}
          >
            <X size={12} aria-hidden="true" />
            <span>{t("teach.cancelSave")}</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`wa-approval-prompt${compact ? " is-compact" : ""}${allowConversation && isConversationManager(call.name) ? " wa-approval-conversation" : ""}`}
      aria-labelledby={`approval-title-${call.id}`}
    >
      <Shield aria-hidden="true" />
      <div className="wa-approval-content">
        <h3
          id={`approval-title-${call.id}`}
          className={compact ? "wa-approval-title" : undefined}
          aria-label={t("approval.title")}
        >
          {compact ? (
            <>
              <Shield aria-hidden="true" size={16} strokeWidth={1.6} />
              <span>
                {call.approvalContext?.kind === "page_commit"
                  ? t("approval.commitConfirm", { action: call.approvalContext.action })
                  : t("approval.title")}
              </span>
              <span className="wa-approval-badge" aria-hidden="true">
                {t("approval.pending")}
              </span>
            </>
          ) : (
            <>
              {t("approval.title")}
              <span className="wa-approval-badge">{t("approval.pending")}</span>
            </>
          )}
        </h3>
        {call.approvalContext?.kind === "page_commit" ? (
          <>
            {!compact ? (
              <strong className="wa-approval-action">{t("approval.commitWillSubmit")}</strong>
            ) : null}
            {!compact ? (
              <p className="wa-approval-target">
                <code>{call.approvalContext.action}</code>
                {commitSite ? (
                  <span className="wa-approval-site">
                    {t("approval.commitSite", { site: commitSite })}
                  </span>
                ) : null}
              </p>
            ) : null}
            <details className="wa-approval-technical">
              <summary
                aria-label={compact ? t("approval.technicalInfo") : undefined}
                className={compact ? "wa-approval-target" : undefined}
              >
                {compact ? (
                  <>
                    <code>{call.approvalContext.target}</code>
                    {siteHost(call.approvalContext.formAction) ? (
                      <span>· {siteHost(call.approvalContext.formAction)}</span>
                    ) : null}
                  </>
                ) : (
                  t("approval.technicalInfo")
                )}
              </summary>
              <p>{t("approval.commitRisk", { name: call.name })}</p>
              <dl className="wa-approval-fields">
                <div>
                  <dt>{t("approval.commitTarget")}</dt>
                  <dd>{call.approvalContext.target}</dd>
                </div>
                {call.approvalContext.formAction ? (
                  <div>
                    <dt>{t("approval.commitDestination")}</dt>
                    <dd>
                      {call.approvalContext.method ?? "GET"} {call.approvalContext.formAction}
                    </dd>
                  </div>
                ) : null}
                {call.approvalContext.fields.map((field) => (
                  <div key={field.name}>
                    <dt>{field.name}</dt>
                    <dd>{field.value || t("approval.commitEmptyValue")}</dd>
                  </div>
                ))}
              </dl>
            </details>
            {!compact ? <p>{t("approval.commitRejectNote")}</p> : null}
          </>
        ) : (
          <>
            <strong className="wa-approval-action">{approvalTitle(call, t)}</strong>
            <p className="wa-approval-scope">
              {t(`approval.scope.${(call.effectiveCapability ?? call.capability).scope}`)} ·{" "}
              {t(`approval.risk.${(call.effectiveCapability ?? call.capability).risk}`)}
            </p>
            <p>
              {t(
                (call.effectiveCapability ?? call.capability).effect === "read"
                  ? "approval.effect.read"
                  : (call.effectiveCapability ?? call.capability).effect === "reversible-write"
                    ? "approval.effect.reversibleWrite"
                    : "approval.effect.externalWrite",
              )}
            </p>
            {call.approvalContext?.kind === "callable_script" ? (
              <p>
                {t("approval.scriptSummary", {
                  scriptId: call.approvalContext.scriptId,
                  revision: call.approvalContext.revision,
                })}
              </p>
            ) : null}
            {call.name === "manage_agent_config" &&
            call.arguments.action === "set" &&
            call.arguments.changes &&
            typeof call.arguments.changes === "object" &&
            !Array.isArray(call.arguments.changes) ? (
              <dl className="wa-approval-fields">
                {Object.entries(call.arguments.changes as Record<string, unknown>)
                  .slice(0, 5)
                  .map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>→ {JSON.stringify(value)}</dd>
                    </div>
                  ))}
              </dl>
            ) : null}
            <details className="wa-approval-technical">
              <summary>{t("approval.technicalInfo")}</summary>
              <p>
                {t("approval.technicalSummary", {
                  name: call.name,
                  risk: call.capability.risk,
                  effect: call.capability.effect,
                })}
              </p>
              {call.approvalContext?.kind === "callable_script" ? (
                <dl className="wa-approval-fields">
                  <div>
                    <dt>{t("approval.scriptIdLabel")}</dt>
                    <dd>{call.approvalContext.scriptId}</dd>
                  </div>
                  <div>
                    <dt>{t("approval.scriptRevisionLabel")}</dt>
                    <dd>{call.approvalContext.revision}</dd>
                  </div>
                  <div>
                    <dt>{t("approval.scriptSourceHashLabel")}</dt>
                    <dd>{call.approvalContext.sourceHash}</dd>
                  </div>
                  <div>
                    <dt>{t("approval.scriptDocumentLabel")}</dt>
                    <dd>{call.approvalContext.documentId}</dd>
                  </div>
                  <div>
                    <dt>{t("approval.scriptPageLabel")}</dt>
                    <dd>{call.approvalContext.url}</dd>
                  </div>
                </dl>
              ) : null}
              <pre>{toolApprovalDetails(call, attachmentMetadata)}</pre>
            </details>
          </>
        )}
        {allowConversation && isConversationManager(call.name) ? (
          <p>{t("approval.conversationAllowDesc")}</p>
        ) : null}
        {error ? (
          <p className="wa-approval-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="wa-approval-actions">
          <button type="button" onClick={() => onResolve("reject")}>
            {t("approval.reject")}
          </button>
          <button
            type="button"
            aria-label={t("approval.approveAndContinue")}
            onKeyDown={preventAccidentalApprovalKey}
            onClick={(event) => {
              if (event.isTrusted) onResolve("approve", "once");
            }}
          >
            {compact ? t("approval.approve") : t("approval.approveAndContinue")}
          </button>
          {allowConversation && isConversationManager(call.name) ? (
            <button
              type="button"
              onKeyDown={preventAccidentalApprovalKey}
              onClick={(event) => {
                if (event.isTrusted) onResolve("approve", "conversation");
              }}
            >
              {t("approval.conversationAllow")}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
