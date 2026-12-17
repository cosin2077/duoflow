import type {
  AgentBehaviorSettings,
  CapabilitySettings,
  PermissionDomain,
  PermissionSettings,
} from "@duoflow/contracts";
import { CheckCircle2, ExternalLink, Puzzle, RefreshCw, Sparkles } from "lucide-react";
import { useId, useRef } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";
import {
  missingRecommendedPermissions,
  openExtensionDetailsPage,
  type PermissionAvailability,
  type PermissionName,
} from "./permission-state";
import { SettingsField, SettingsSection } from "./SettingsDesign";
import safetyStyles from "./settings-safety-reference.css?inline";

/** 矩阵卡内的次级小节标题（纯视觉分组，无 ARIA 语义负担）。 */
function SafetySubgroupTitle({ children }: { children: string }) {
  return (
    <p className="wa-safety-subgroup-title" aria-hidden="true">
      {children}
    </p>
  );
}

export function PermissionSwitch({
  label,
  description,
  permission,
  availability,
  showLabel = true,
  onChange,
}: {
  label: string;
  description: string;
  permission: PermissionDomain;
  availability: PermissionAvailability[PermissionName];
  showLabel?: boolean;
  onChange(enabled: boolean): void;
}) {
  const { locale, t } = useI18n();
  return (
    <label className="wa-switch-line is-risk">
      <span>
        <strong className={showLabel ? undefined : "wa-sr-only"}>{label}</strong>
        <small>{description}</small>
        {!availability.available && availability.reason ? (
          <small>{availability.reason}</small>
        ) : null}
        {permission.acknowledgedAt !== undefined ? (
          <small>
            {t("settings.permissions.acknowledgedAt", {
              time: new Date(permission.acknowledgedAt).toLocaleString(locale),
            })}
          </small>
        ) : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-checked={permission.enabled}
        checked={permission.enabled}
        disabled={!availability.available && !permission.enabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </label>
  );
}

function CapabilityRow({
  id,
  label,
  description,
  riskNote,
  riskTip,
  checked,
  risk,
  riskLite,
  code,
  advanced,
  disabled = false,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  riskNote?: string;
  riskTip?: string;
  checked: boolean;
  risk?: boolean;
  riskLite?: boolean;
  code?: string;
  advanced?: boolean;
  disabled?: boolean;
  onChange(value: boolean): void;
}) {
  const { locale, t } = useI18n();
  const codeSeparator = locale.toLowerCase().startsWith("zh") ? "：" : ": ";
  const resolvedRiskTip = riskLite
    ? (riskTip ?? t("settings.permissions.riskLiteDefaultTip"))
    : undefined;
  return (
    <div
      className={`wa-capability-row${risk ? " wa-risk" : ""}${riskLite ? " wa-risk-lite" : ""}`}
      data-settings-level={advanced ? "advanced" : undefined}
    >
      <label className="wa-capability-copy" htmlFor={id}>
        <strong>
          {label}
          {resolvedRiskTip ? (
            <button
              type="button"
              className="wa-risk-lite-badge"
              data-tip={resolvedRiskTip}
              data-tip-placement="top"
              aria-label={resolvedRiskTip}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              !
            </button>
          ) : null}
        </strong>
        <span>
          {description}
          {code ? (
            <>
              {codeSeparator}
              <code>{code}</code>
            </>
          ) : null}
        </span>
        {riskNote ? <span className="wa-capability-risk-note">{riskNote}</span> : null}
      </label>
      <label className="wa-switch" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-checked={checked}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span className="wa-switch-track" aria-hidden="true" />
      </label>
    </div>
  );
}

export function PermissionsView({
  capabilities,
  permissions,
  agent,
  enhancedControlAvailability = { available: true },
  onCapabilitiesChange,
  onPermissionChange,
  onEnableRecommendedPermissions,
  onRecheckPermissions,
  onAgentChange,
}: {
  capabilities: CapabilitySettings;
  permissions: PermissionSettings;
  agent: AgentBehaviorSettings;
  enhancedControlAvailability?: PermissionAvailability["enhancedControl"];
  onCapabilitiesChange(settings: CapabilitySettings): void;
  onPermissionChange(name: PermissionName, enabled: boolean): void;
  onEnableRecommendedPermissions?: () => void;
  onRecheckPermissions?: () => void;
  onAgentChange(settings: AgentBehaviorSettings): void;
}) {
  const { t } = useI18n();
  const confirmDialog = useConfirmDialog();
  const modeDescriptionId = useId();
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const userScriptsAvailable = enhancedControlAvailability.available;
  const missingRecommended = missingRecommendedPermissions(permissions, userScriptsAvailable);
  const allRecommendedReady = userScriptsAvailable && missingRecommended.length === 0;
  const changeExecutionMode = (executionMode: AgentBehaviorSettings["executionMode"]) => {
    void (async () => {
      if (
        executionMode === "autonomous" &&
        !(await confirmDialog(t("settings.permissions.autonomousConfirm")))
      ) {
        return;
      }
      onAgentChange({ ...agentRef.current, executionMode });
    })();
  };
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="capabilities-title"
      data-settings-section="capabilities"
      title={t("settings.permissions.title")}
      heading={
        <header className="wa-section-heading wa-sr-only">
          <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" />
          <h2 id="capabilities-title">{t("settings.permissions.title")}</h2>
        </header>
      }
    >
      <div className="wa-capability-list wa-safety-stack">
        <section
          className={`wa-readiness-banner${allRecommendedReady ? " is-ready" : !userScriptsAvailable ? " is-warning" : ""}`}
          aria-label={t("settings.permissions.readinessTitle")}
        >
          <div className="wa-readiness-copy">
            <div className="wa-readiness-head">
              {allRecommendedReady ? (
                <CheckCircle2 size={15} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Sparkles size={15} strokeWidth={2} aria-hidden="true" />
              )}
              <strong>{t("settings.permissions.readinessTitle")}</strong>
            </div>
            {allRecommendedReady ? (
              <p>{t("settings.permissions.readinessAllReady")}</p>
            ) : (
              <>
                {!userScriptsAvailable ? (
                  <p>{t("settings.permissions.readinessUserScriptsMissing")}</p>
                ) : null}
                {missingRecommended.length > 0 ? (
                  <p>
                    {t("settings.permissions.readinessPermsMissing", {
                      count: missingRecommended.length,
                    })}
                  </p>
                ) : null}
                <p className="wa-readiness-hint">
                  {t("settings.permissions.readinessFileUrlsHint")}
                </p>
              </>
            )}
          </div>
          {!allRecommendedReady ? (
            <div className="wa-readiness-actions">
              {!userScriptsAvailable ? (
                <>
                  <button
                    type="button"
                    className="wa-readiness-btn is-primary"
                    onClick={() => void openExtensionDetailsPage()}
                  >
                    <ExternalLink size={13} strokeWidth={2} aria-hidden="true" />
                    <span>{t("settings.permissions.readinessOpenDetails")}</span>
                  </button>
                  {onRecheckPermissions ? (
                    <button
                      type="button"
                      className="wa-readiness-btn"
                      onClick={onRecheckPermissions}
                    >
                      <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />
                      <span>{t("settings.permissions.readinessRecheck")}</span>
                    </button>
                  ) : null}
                </>
              ) : null}
              {missingRecommended.length > 0 && onEnableRecommendedPermissions ? (
                <button
                  type="button"
                  className={`wa-readiness-btn${userScriptsAvailable ? " is-primary" : ""}`}
                  onClick={onEnableRecommendedPermissions}
                >
                  <span>{t("settings.permissions.readinessEnableRecommended")}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
        <section
          className="wa-capability-subgroup"
          aria-label={t("settings.permissions.execAndPerms")}
        >
          <div className="wa-capability-group-title wa-safety-card-head">
            <span>{t("settings.permissions.execAndPerms")}</span>
          </div>
          <div className="wa-capability-subgroup-card wa-set-group-box">
            <fieldset
              className="wa-execution-presets"
              aria-label={t("settings.permissions.execMode")}
            >
              <legend>{t("settings.permissions.globalExecMode")}</legend>
              <div className="wa-execution-preset-grid">
                {(
                  [
                    ["read_only", t("permission.readOnly"), t("settings.permissions.readOnlyDesc")],
                    ["guarded", t("permission.guarded"), t("settings.permissions.guardedDesc")],
                    [
                      "autonomous",
                      t("permission.autonomous"),
                      t("settings.permissions.autonomousDesc"),
                    ],
                  ] as const
                ).map(([value, title, description]) => (
                  <button
                    key={value}
                    type="button"
                    aria-label={title}
                    aria-describedby={`${modeDescriptionId}-${value}`}
                    aria-pressed={agent.executionMode === value}
                    onClick={() => changeExecutionMode(value)}
                  >
                    <strong>{title}</strong>
                    {value === "guarded" ? (
                      <small>{t("settings.permissions.recommended")}</small>
                    ) : null}
                    <span id={`${modeDescriptionId}-${value}`}>{description}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            <CapabilityRow
              id="wa-full-access"
              label={t("settings.permissions.fullAccess")}
              description={t("settings.permissions.fullAccessDesc")}
              riskNote={t("settings.permissions.fullAccessRisk")}
              checked={agent.fullAccessEnabled}
              risk
              onChange={(fullAccessEnabled) => {
                void (async () => {
                  if (
                    fullAccessEnabled &&
                    !(await confirmDialog(t("settings.permissions.fullAccessConfirm")))
                  ) {
                    return;
                  }
                  onAgentChange({ ...agentRef.current, fullAccessEnabled });
                })();
              }}
            />
            <SettingsField
              label={t("settings.permissions.transport")}
              id="wa-permissionsview-2"
              optionsTag="div"
              optionsClassName="wa-field wa-capability-mode wa-capability-transport"
              advanced
              help={t("settings.permissions.transportHelp")}
            >
              <div className="wa-capability-transport-control">
                <output id="wa-permissionsview-2" className="wa-status-pill is-ready">
                  {t("settings.permissions.transportValue")}
                </output>
              </div>
            </SettingsField>
          </div>
        </section>
        <section
          className="wa-capability-subgroup"
          aria-label={t("settings.permissions.matrixTitle")}
        >
          <div className="wa-capability-group-title wa-safety-card-head">
            <span>{t("settings.permissions.matrixTitle")}</span>
          </div>
          <div className="wa-capability-subgroup-card wa-set-group-box">
            <CapabilityRow
              id="wa-dom-tools"
              label={t("settings.permissions.domTools")}
              code="add_element / remove_element / set_style / inject_css"
              description={t("settings.permissions.domToolsDesc")}
              checked={capabilities.domToolsEnabled}
              advanced
              onChange={(domToolsEnabled) =>
                onCapabilitiesChange({ ...capabilities, domToolsEnabled })
              }
            />
            <CapabilityRow
              id="wa-run-js"
              label={t("settings.permissions.runJs")}
              description={
                !enhancedControlAvailability.available
                  ? t("settings.permissions.runJsUnavailable", {
                      reason:
                        enhancedControlAvailability.reason ||
                        t("settings.permissions.runJsDefaultReason"),
                    })
                  : t("settings.permissions.runJsDesc")
              }
              checked={permissions.enhancedControl.enabled}
              disabled={
                !enhancedControlAvailability.available && !permissions.enhancedControl.enabled
              }
              riskLite
              riskTip={t("settings.permissions.runJsRiskTip")}
              onChange={(enabled) => onPermissionChange("enhancedControl", enabled)}
            />
            <SafetySubgroupTitle>{t("settings.permissions.groupAutoRun")}</SafetySubgroupTitle>
            <CapabilityRow
              id="wa-resume-pending"
              label={t("settings.permissions.resumeInterrupted")}
              description={t("settings.permissions.resumeInterruptedDesc")}
              checked={agent.resumeInterruptedRuns}
              onChange={(resumeInterruptedRuns) =>
                onAgentChange({ ...agent, resumeInterruptedRuns })
              }
            />
            <CapabilityRow
              id="wa-cross-tab-auto-run"
              label={t("settings.permissions.crossTabAutoRun")}
              description={t("settings.permissions.crossTabAutoRunDesc")}
              checked={agent.crossTabAutoRun}
              riskLite
              riskTip={t("settings.permissions.crossTabAutoRunRiskTip")}
              advanced
              onChange={(crossTabAutoRun) => onAgentChange({ ...agent, crossTabAutoRun })}
            />
            <CapabilityRow
              id="wa-auto-steer"
              label={t("settings.permissions.autoSteer")}
              description={t("settings.permissions.autoSteerDesc")}
              checked={agent.autoSteering}
              riskLite
              riskTip={t("settings.permissions.autoSteerRiskTip")}
              onChange={(autoSteering) => onAgentChange({ ...agent, autoSteering })}
            />
            <CapabilityRow
              id="wa-auto-steer-complete"
              label={t("settings.permissions.autoSteerComplete")}
              description={t("settings.permissions.autoSteerCompleteDesc")}
              checked={agent.autoSteerOnComplete}
              advanced
              onChange={(autoSteerOnComplete) => onAgentChange({ ...agent, autoSteerOnComplete })}
            />
            <CapabilityRow
              id="wa-reasoning-bank"
              label={t("settings.permissions.reasoningBank")}
              description={t("settings.permissions.reasoningBankDesc")}
              checked={agent.reasoningBankEnabled}
              riskLite
              riskTip={t("settings.permissions.reasoningBankRiskTip")}
              advanced
              onChange={(reasoningBankEnabled) => onAgentChange({ ...agent, reasoningBankEnabled })}
            />
            <SafetySubgroupTitle>{t("settings.permissions.groupDisplay")}</SafetySubgroupTitle>
            <CapabilityRow
              id="wa-usage-stats"
              label={t("settings.quick.showUsage")}
              description={t("settings.permissions.usageStatsDesc")}
              checked={capabilities.showUsageStats}
              onChange={(showUsageStats) =>
                onCapabilitiesChange({ ...capabilities, showUsageStats })
              }
            />
            <CapabilityRow
              id="wa-agent-operation-pointer"
              label={t("settings.permissions.operationPointer")}
              description={t("settings.permissions.operationPointerDesc")}
              checked={capabilities.agentOperationPointerEnabled}
              onChange={(agentOperationPointerEnabled) =>
                onCapabilitiesChange({ ...capabilities, agentOperationPointerEnabled })
              }
            />
            <SettingsField
              label={t("settings.permissions.pointerPace")}
              id="wa-permissionsview-3"
              optionsTag="div"
              optionsClassName="wa-field wa-capability-mode wa-capability-pointer-pace"
              help={t("settings.permissions.pointerPaceHelp")}
            >
              <Select
                id="wa-permissionsview-3"
                aria-label={t("settings.permissions.pointerPace")}
                value={capabilities.agentOperationPointerPace}
                options={[
                  { value: "normal", label: t("settings.permissions.pointerPaceNormal") },
                  { value: "demo", label: t("settings.permissions.pointerPaceDemo") },
                ]}
                onChange={(value) =>
                  onCapabilitiesChange({
                    ...capabilities,
                    agentOperationPointerPace:
                      value as CapabilitySettings["agentOperationPointerPace"],
                  })
                }
              />
            </SettingsField>
            <SettingsField
              label={t("settings.permissions.visionStreamMode")}
              id="wa-permissionsview-vision-stream"
              optionsTag="div"
              optionsClassName="wa-field wa-capability-mode"
              advanced
              help={t("settings.permissions.visionStreamModeHelp")}
            >
              <Select
                id="wa-permissionsview-vision-stream"
                aria-label={t("settings.permissions.visionStreamMode")}
                value={capabilities.visionStream?.mode ?? "off"}
                options={[
                  { value: "off", label: t("settings.permissions.visionStreamOff") },
                  { value: "hybrid", label: t("settings.permissions.visionStreamHybrid") },
                  { value: "live", label: t("settings.permissions.visionStreamLive") },
                ]}
                onChange={(value) =>
                  onCapabilitiesChange({
                    ...capabilities,
                    visionStream: {
                      provider: capabilities.visionStream?.provider ?? "opendive",
                      instantActionEnabled:
                        capabilities.visionStream?.instantActionEnabled ?? false,
                      jpegQuality: capabilities.visionStream?.jpegQuality ?? 65,
                      maxFps: capabilities.visionStream?.maxFps ?? 5,
                      mode: value as NonNullable<CapabilitySettings["visionStream"]>["mode"],
                    },
                  })
                }
              />
            </SettingsField>
            {(capabilities.visionStream?.mode ?? "off") !== "off" ? (
              <CapabilityRow
                id="wa-vision-stream-instant"
                label={t("settings.permissions.visionStreamInstant")}
                description={t("settings.permissions.visionStreamInstantDesc")}
                checked={capabilities.visionStream?.instantActionEnabled ?? false}
                advanced
                onChange={(instantActionEnabled) =>
                  onCapabilitiesChange({
                    ...capabilities,
                    visionStream: {
                      mode: capabilities.visionStream?.mode ?? "hybrid",
                      provider: capabilities.visionStream?.provider ?? "opendive",
                      jpegQuality: capabilities.visionStream?.jpegQuality ?? 65,
                      maxFps: capabilities.visionStream?.maxFps ?? 5,
                      instantActionEnabled,
                    },
                  })
                }
              />
            ) : null}
          </div>
        </section>
        <section
          className="wa-capability-subgroup"
          aria-label={t("settings.permissions.scopeTitle")}
        >
          <div className="wa-capability-group-title wa-safety-card-head">
            <span>{t("settings.permissions.scopeTitle")}</span>
          </div>
          <div className="wa-capability-subgroup-card wa-set-group-box">
            <ul className="wa-safety-scope-list">
              <li>
                <strong>{t("settings.permissions.scopePages")}</strong>
                <span>{t("settings.permissions.scopePagesDesc")}</span>
              </li>
              <li>
                <strong>{t("settings.permissions.scopeConfirm")}</strong>
                <span>{t("settings.permissions.scopeConfirmDesc")}</span>
              </li>
              <li>
                <strong>{t("settings.permissions.scopeBypass")}</strong>
                <span>{t("settings.permissions.scopeBypassDesc")}</span>
              </li>
            </ul>
            <p className="wa-safety-scope-note">{t("settings.permissions.scopeNote")}</p>
          </div>
        </section>
      </div>
      <style>{safetyStyles}</style>
    </SettingsSection>
  );
}
