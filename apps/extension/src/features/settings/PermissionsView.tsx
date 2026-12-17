import type {
  AgentBehaviorSettings,
  CapabilitySettings,
  DuplexVideoStreamModelSettings,
  PermissionDomain,
  PermissionSettings,
  ProviderProfile,
  VisionStreamSettings,
} from "@duoflow/contracts";
import { CheckCircle2, ExternalLink, Puzzle, RefreshCw, Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";
import { validateDuoFlowDuplexVision } from "../vision-stream/adapters/opendive/duplex-config";
import {
  missingRecommendedPermissions,
  openExtensionDetailsPage,
  type PermissionAvailability,
  type PermissionName,
} from "./permission-state";
import { SettingsField, SettingsSection } from "./SettingsDesign";
import safetyStyles from "./settings-safety-reference.css?inline";

const DEFAULT_DUPLEX_MODEL: DuplexVideoStreamModelSettings = {
  source: "standalone",
  apiKey: "",
  baseUrl: "",
  model: "gemini-live-1",
};

function buildNextVisionStream(
  current: VisionStreamSettings | undefined,
  patch: Partial<VisionStreamSettings>,
): VisionStreamSettings {
  const next: VisionStreamSettings = {
    mode: patch.mode ?? current?.mode ?? "off",
    provider: patch.provider ?? current?.provider ?? "opendive",
    instantActionEnabled: patch.instantActionEnabled ?? current?.instantActionEnabled ?? false,
    jpegQuality: patch.jpegQuality ?? current?.jpegQuality ?? 65,
    maxFps: patch.maxFps ?? current?.maxFps ?? 5,
    ...("duplexModel" in patch
      ? patch.duplexModel
        ? { duplexModel: patch.duplexModel }
        : {}
      : current?.duplexModel
        ? { duplexModel: current.duplexModel }
        : {}),
  };
  return next;
}

function DuplexVideoStreamModelPanel({
  visionStream,
  providerProfiles,
  onChange,
}: {
  visionStream: VisionStreamSettings;
  providerProfiles: readonly ProviderProfile[];
  onChange(duplexModel: DuplexVideoStreamModelSettings): void;
}) {
  const { locale, t } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const duplex = visionStream.duplexModel ?? DEFAULT_DUPLEX_MODEL;
  const [apiKeyDraft, setApiKeyDraft] = useState(duplex.apiKey);
  const [baseUrlDraft, setBaseUrlDraft] = useState(duplex.baseUrl);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const duplexRef = useRef(duplex);
  duplexRef.current = duplex;

  useEffect(() => {
    setApiKeyDraft(duplex.apiKey);
    setBaseUrlDraft(duplex.baseUrl);
  }, [duplex.apiKey, duplex.baseUrl]);

  useEffect(
    () => () => {
      if (debounceTimerRef.current !== undefined) {
        clearTimeout(debounceTimerRef.current);
      }
    },
    [],
  );

  const geminiProfiles = providerProfiles.filter((profile) => profile.kind === "gemini");
  const commitDuplex = (patch: Partial<DuplexVideoStreamModelSettings>) => {
    if (debounceTimerRef.current !== undefined) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = undefined;
    }
    const merged: DuplexVideoStreamModelSettings = {
      ...duplexRef.current,
      ...patch,
    };
    if (merged.source !== "profile") {
      delete merged.profileId;
    }
    onChange(merged);
  };

  const scheduleTextCommit = (nextApiKey: string, nextBaseUrl: string) => {
    if (debounceTimerRef.current !== undefined) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = undefined;
      onChange({
        ...duplexRef.current,
        apiKey: nextApiKey,
        baseUrl: nextBaseUrl.trim(),
      });
    }, 350);
  };

  const previewConfig: VisionStreamSettings = {
    ...visionStream,
    duplexModel: {
      ...duplex,
      apiKey: apiKeyDraft,
      baseUrl: baseUrlDraft.trim(),
    },
  };
  const { validation } = validateDuoFlowDuplexVision(previewConfig, providerProfiles, {
    requiresTextQueries: true,
  });

  const modelOptions = [
    { value: "gemini-live-1", label: t("settings.permissions.duplexModelLive1") },
    { value: "gemini-live-duplex-1", label: t("settings.permissions.duplexModelDuplex1") },
    {
      value: "gemini-2.5-flash-native-audio-preview",
      label: t("settings.permissions.duplexModelLegacy"),
    },
    ...(duplex.model &&
    !["gemini-live-1", "gemini-live-duplex-1", "gemini-2.5-flash-native-audio-preview"].includes(
      duplex.model,
    )
      ? [{ value: duplex.model, label: duplex.model }]
      : []),
  ];

  const statusBadgeText = validation.valid
    ? t("settings.permissions.duplexModelReady")
    : validation.code === "missing_api_key"
      ? t("settings.permissions.duplexModelUnconfigured")
      : t("settings.permissions.duplexModelNeedsAttention");

  return (
    <div className="wa-duplex-vision-card" data-settings-level="advanced">
      <div className="wa-duplex-vision-head">
        <strong>{t("settings.permissions.duplexModelTitle")}</strong>
        <span
          className={`wa-status-pill${validation.valid ? " is-ready" : ""}`}
          data-duplex-status={validation.valid ? "ready" : (validation.code ?? "unconfigured")}
        >
          {statusBadgeText}
        </span>
      </div>
      <p className="wa-duplex-vision-notice">{t("settings.permissions.duplexModelNotice")}</p>
      <div className="wa-duplex-vision-grid">
        <div className="wa-duplex-vision-field">
          <label htmlFor="wa-duplex-model-source">
            {t("settings.permissions.duplexModelSource")}
          </label>
          <Select
            id="wa-duplex-model-source"
            aria-label={t("settings.permissions.duplexModelSource")}
            value={duplex.source}
            options={[
              {
                value: "standalone",
                label: t("settings.permissions.duplexModelSourceStandalone"),
              },
              {
                value: "profile",
                label: t("settings.permissions.duplexModelSourceProfile"),
              },
            ]}
            onChange={(value) => {
              const nextSource = value as DuplexVideoStreamModelSettings["source"];
              const defaultGeminiProfile =
                geminiProfiles.find((p) => Boolean(p.apiKey?.trim())) ?? geminiProfiles[0];
              commitDuplex({
                source: nextSource,
                ...(nextSource === "profile" && defaultGeminiProfile
                  ? { profileId: duplex.profileId ?? defaultGeminiProfile.id }
                  : {}),
              });
            }}
          />
        </div>
        <div className="wa-duplex-vision-field">
          <label htmlFor="wa-duplex-model-name">{t("settings.permissions.duplexModelName")}</label>
          <Select
            id="wa-duplex-model-name"
            aria-label={t("settings.permissions.duplexModelName")}
            value={duplex.model || "gemini-live-1"}
            options={modelOptions}
            onChange={(value) => commitDuplex({ model: value })}
          />
        </div>
        {duplex.source === "standalone" ? (
          <>
            <div className="wa-duplex-vision-field">
              <label htmlFor="wa-duplex-model-api-key">
                {t("settings.permissions.duplexModelApiKey")}
              </label>
              <input
                id="wa-duplex-model-api-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={t("settings.permissions.duplexModelApiKeyPlaceholder")}
                value={apiKeyDraft}
                onChange={(event) => {
                  const nextKey = event.currentTarget.value;
                  setApiKeyDraft(nextKey);
                  scheduleTextCommit(nextKey, baseUrlDraft);
                }}
                onBlur={() => commitDuplex({ apiKey: apiKeyDraft, baseUrl: baseUrlDraft.trim() })}
              />
            </div>
            <div className="wa-duplex-vision-field">
              <label htmlFor="wa-duplex-model-base-url">
                {t("settings.permissions.duplexModelBaseUrl")}
              </label>
              <input
                id="wa-duplex-model-base-url"
                type="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={t("settings.permissions.duplexModelBaseUrlPlaceholder")}
                value={baseUrlDraft}
                onChange={(event) => {
                  const nextUrl = event.currentTarget.value;
                  setBaseUrlDraft(nextUrl);
                  scheduleTextCommit(apiKeyDraft, nextUrl);
                }}
                onBlur={() => commitDuplex({ apiKey: apiKeyDraft, baseUrl: baseUrlDraft.trim() })}
              />
            </div>
          </>
        ) : geminiProfiles.length > 0 ? (
          <div className="wa-duplex-vision-field wa-duplex-vision-span-full">
            <label htmlFor="wa-duplex-model-profile">
              {t("settings.permissions.duplexModelProfile")}
            </label>
            <Select
              id="wa-duplex-model-profile"
              aria-label={t("settings.permissions.duplexModelProfile")}
              value={duplex.profileId ?? geminiProfiles[0]?.id ?? ""}
              options={geminiProfiles.map((profile) => ({
                value: profile.id,
                label: profile.apiKey?.trim()
                  ? `${profile.name} (${profile.model})`
                  : `${profile.name} (${t("settings.permissions.duplexModelUnconfigured")})`,
              }))}
              onChange={(value) => commitDuplex({ source: "profile", profileId: value })}
            />
          </div>
        ) : (
          <p className="wa-duplex-vision-empty wa-duplex-vision-span-full">
            {t("settings.permissions.duplexModelNoProfile")}
          </p>
        )}
      </div>
      <p
        className={`wa-duplex-vision-status${validation.valid ? " is-valid" : " is-warn"}`}
        role="status"
      >
        {isZh ? validation.messageZh : validation.messageEn}
      </p>
    </div>
  );
}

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
  providerProfiles = [],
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
  providerProfiles?: readonly ProviderProfile[];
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
                    visionStream: buildNextVisionStream(capabilities.visionStream, {
                      mode: value as NonNullable<CapabilitySettings["visionStream"]>["mode"],
                    }),
                  })
                }
              />
            </SettingsField>
            {(capabilities.visionStream?.mode ?? "off") !== "off" ? (
              <>
                <CapabilityRow
                  id="wa-vision-stream-instant"
                  label={t("settings.permissions.visionStreamInstant")}
                  description={t("settings.permissions.visionStreamInstantDesc")}
                  checked={capabilities.visionStream?.instantActionEnabled ?? false}
                  advanced
                  onChange={(instantActionEnabled) =>
                    onCapabilitiesChange({
                      ...capabilities,
                      visionStream: buildNextVisionStream(capabilities.visionStream, {
                        instantActionEnabled,
                      }),
                    })
                  }
                />
                <DuplexVideoStreamModelPanel
                  visionStream={buildNextVisionStream(capabilities.visionStream, {})}
                  providerProfiles={providerProfiles}
                  onChange={(duplexModel) =>
                    onCapabilitiesChange({
                      ...capabilities,
                      visionStream: buildNextVisionStream(capabilities.visionStream, {
                        duplexModel,
                      }),
                    })
                  }
                />
              </>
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
