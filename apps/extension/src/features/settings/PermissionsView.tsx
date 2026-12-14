import type {
  AgentBehaviorSettings,
  CapabilitySettings,
  PermissionDomain,
  PermissionSettings,
} from "@duoflow/contracts";
import { Puzzle } from "lucide-react";
import { useId, useRef } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";
import type { PermissionAvailability, PermissionName } from "./permission-state";
import {
  SettingsField,
  SettingsGroup,
  SettingsSection,
  SettingsSwitchRow,
  useSettingsDesign,
} from "./SettingsDesign";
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
  const sidepanel = useSettingsDesign();
  if (sidepanel)
    return (
      <SettingsSwitchRow
        label={label}
        description={
          !availability.available && availability.reason ? availability.reason : description
        }
        checked={permission.enabled}
        disabled={!availability.available && !permission.enabled}
        onChange={onChange}
      />
    );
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
  const sidepanel = useSettingsDesign();
  if (sidepanel)
    return (
      <SettingsSwitchRow
        id={id}
        label={label}
        description={description}
        checked={checked}
        disabled={disabled}
        advanced={advanced}
        onChange={onChange}
      />
    );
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
  onAgentChange,
}: {
  capabilities: CapabilitySettings;
  permissions: PermissionSettings;
  agent: AgentBehaviorSettings;
  enhancedControlAvailability?: PermissionAvailability["enhancedControl"];
  onCapabilitiesChange(settings: CapabilitySettings): void;
  onPermissionChange(name: PermissionName, enabled: boolean): void;
  onAgentChange(settings: AgentBehaviorSettings): void;
}) {
  const { t } = useI18n();
  const confirmDialog = useConfirmDialog();
  const sidepanel = useSettingsDesign();
  const modeDescriptionId = useId();
  const agentRef = useRef(agent);
  agentRef.current = agent;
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
      groupedChildren={sidepanel}
      heading={
        <header className={`wa-section-heading${sidepanel ? "" : " wa-sr-only"}`}>
          <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" />
          <h2 id="capabilities-title">{t("settings.permissions.title")}</h2>
        </header>
      }
    >
      <div className="wa-capability-list wa-safety-stack">
        <section
          className="wa-capability-subgroup"
          aria-label={t("settings.permissions.execAndPerms")}
        >
          <div className="wa-capability-group-title wa-safety-card-head">
            <span>{t("settings.permissions.execAndPerms")}</span>
          </div>
          <div className="wa-capability-subgroup-card wa-set-group-box">
            {sidepanel ? (
              <SettingsField
                label={t("settings.permissions.execMode")}
                id="wa-permissionsview-1"
                help={t("settings.permissions.execModeHelp")}
              >
                <div className="wa-sidepanel-execution-mode">
                  <fieldset id="wa-permissionsview-1" className="wa-sidepanel-execution-segments">
                    <legend className="wa-sr-only">{t("settings.permissions.execMode")}</legend>
                    {(
                      [
                        ["read_only", t("permission.readOnly")],
                        ["guarded", t("permission.guarded")],
                        ["autonomous", t("permission.autonomous")],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={agent.executionMode === value}
                        onClick={() => changeExecutionMode(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </fieldset>
                  <p className="wa-sidepanel-execution-help">
                    {agent.executionMode === "read_only" ? (
                      t("settings.permissions.readOnlyDesc")
                    ) : agent.executionMode === "guarded" ? (
                      <>
                        <span className="wa-sidepanel-execution-recommendation">
                          {t("settings.permissions.recommended")}
                        </span>
                        {t("settings.permissions.guardedDesc")}
                      </>
                    ) : (
                      t("settings.permissions.autonomousDesc")
                    )}
                  </p>
                </div>
              </SettingsField>
            ) : (
              <fieldset
                className="wa-execution-presets"
                aria-label={t("settings.permissions.execMode")}
              >
                <legend>{t("settings.permissions.globalExecMode")}</legend>
                <div className="wa-execution-preset-grid">
                  {(
                    [
                      [
                        "read_only",
                        t("permission.readOnly"),
                        t("settings.permissions.readOnlyDesc"),
                      ],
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
            )}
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
            {sidepanel ? <small>{t("settings.permissions.fullAccessSideNote")}</small> : null}
            <SettingsField
              label={
                sidepanel
                  ? t("settings.permissions.transportShort")
                  : t("settings.permissions.transport")
              }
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
              advanced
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

interface NativePermissionsViewProps {
  permissions: PermissionSettings;
  permissionAvailability: PermissionAvailability;
  agent: AgentBehaviorSettings;
  onPermissionChange(name: PermissionName, enabled: boolean): void;
  onAgentChange(settings: AgentBehaviorSettings): void;
}

export function NativePermissionsView({
  permissions,
  permissionAvailability,
  onPermissionChange,
}: NativePermissionsViewProps) {
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
  if (sidepanel)
    return (
      <SettingsGroup title={t("settings.permissions.nativeTitle")} section="native-permissions">
        <PermissionSwitch
          label="Native Companion"
          description={t("settings.permissions.companionDescShort")}
          permission={permissions.companion}
          availability={permissionAvailability.companion}
          onChange={(enabled) => onPermissionChange("companion", enabled)}
        />
      </SettingsGroup>
    );
  return (
    <section className="wa-settings-section" data-settings-section="native-permissions">
      <details className="wa-capability-advanced">
        <summary>{t("settings.permissions.nativeTitle")}</summary>
        <PermissionSwitch
          label="Native Companion"
          description={t("settings.permissions.companionDesc")}
          permission={permissions.companion}
          availability={permissionAvailability.companion}
          onChange={(enabled) => onPermissionChange("companion", enabled)}
        />
      </details>
    </section>
  );
}
