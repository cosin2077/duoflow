import type {
  CapabilitySettings,
  ProviderProfile,
  ProviderSiteOverride,
  SettingsSnapshot,
  VisionStreamSettings,
} from "@duoflow/contracts";
import { Check, Loader2, Sparkles, Zap } from "lucide-react";
import { useId, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { OptionsFocus } from "../../platform/messaging/background-handler";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";
import { type DreamRunSummary, formatDreamSummaryText } from "../research/memory-dream";
import { validateDuoFlowDuplexVision } from "../vision-stream/adapters/opendive/duplex-config";
import { HistoryDisplayField, RunningSendModeField } from "./ChatPreferenceFields";
import { GeneralPreferenceSwitches } from "./GeneralPreferencesSection";
import { SettingsField, SettingsGroup, SettingsRow, SettingsSwitchRow } from "./SettingsDesign";
import {
  formatProtocolLabel,
  type SettingsCategoryId,
  summarizeWebSearch,
} from "./settings-registry";

type QuickTestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; latencyMs: number }
  | { kind: "error"; message: string };

function formatCompactTokens(value: number): string {
  return value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`
    : `${Math.round(value / 1_000)}K`;
}

export function SidePanelQuickSettings({
  activeCategory,
  settings,
  settingsLoaded,
  profile,
  siteKey,
  siteOverride,
  onTestProvider,
  onSwitchProfile,
  onSaveChatPreference,
  onSaveCapabilityFlag,
  openSettingsAt,
}: {
  activeCategory: SettingsCategoryId;
  settings: SettingsSnapshot;
  settingsLoaded: boolean;
  profile: ProviderProfile | undefined;
  siteKey: string | undefined;
  siteOverride: ProviderSiteOverride | undefined;
  onTestProvider(profile: ProviderProfile): Promise<{ latencyMs: number }>;
  onSwitchProfile(profile: ProviderProfile): void;
  onSaveChatPreference(patch: Partial<SettingsSnapshot["agent"]>): void;
  onSaveCapabilityFlag(patch: Partial<SettingsSnapshot["capabilities"]>): void;
  openSettingsAt(focus: OptionsFocus): (() => void) | undefined;
}) {
  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const confirmDialog = useConfirmDialog();
  const quickExecutionModeId = useId();
  const [quickTestState, setQuickTestState] = useState<QuickTestState>({ kind: "idle" });
  const [dreamState, setDreamState] = useState<
    | { kind: "idle" }
    | { kind: "running" }
    | { kind: "done"; message: string }
    | { kind: "error"; message: string }
  >({ kind: "idle" });

  const handleQuickConsolidateMemory = () => {
    if (dreamState.kind === "running") return;
    setDreamState({ kind: "running" });
    void createChromeRpcClient()
      .call("settings.memory.dream.run", {})
      .then((result) => {
        const summary = (result as { summary?: DreamRunSummary })?.summary;
        const message = summary
          ? formatDreamSummaryText(summary, isZh)
          : isZh
            ? "已完成整理"
            : "Consolidation finished";
        setDreamState({ kind: "done", message });
      })
      .catch(() => {
        setDreamState({ kind: "error", message: t("settings.memory.consolidateFailed") });
      });
  };
  const visionStream = settings.capabilities.visionStream;
  const liveVideoEnabled = visionStream?.duplexModel?.enabled !== false;
  const normalizedVisionStream: VisionStreamSettings = {
    mode: "off",
    provider: visionStream?.provider ?? "opendive",
    instantActionEnabled: false,
    jpegQuality: visionStream?.jpegQuality ?? 65,
    maxFps: visionStream?.maxFps ?? 5,
    ...(visionStream?.duplexModel ? { duplexModel: visionStream.duplexModel } : {}),
  };
  const { resolved: duplexResolved, validation: duplexValidation } = validateDuoFlowDuplexVision(
    normalizedVisionStream,
    settings.providers.profiles,
    { requiresTextQueries: false },
  );
  const liveVideoEffective = duplexValidation.valid && liveVideoEnabled;
  const quickDuplexVisionDesc = !duplexValidation.valid
    ? t("settings.quick.liveUnconfigured")
    : !liveVideoEnabled
      ? t("settings.quick.liveDisabled")
      : t("settings.quick.liveReady", { model: duplexResolved.model });

  const toggleLiveVideoEnabled = (enabled: boolean) => {
    const currentDuplex = visionStream?.duplexModel ?? {
      source: "standalone" as const,
      apiKey: "",
      baseUrl: "",
      model: "gemini-live-1",
    };
    onSaveCapabilityFlag({
      visionStream: {
        ...normalizedVisionStream,
        mode: "off",
        instantActionEnabled: false,
        duplexModel: {
          ...currentDuplex,
          enabled,
        },
      },
    });
  };

  const providerProtocolLabel = profile
    ? formatProtocolLabel(profile.kind, t)
    : t("settings.protocol.unconfigured");

  const runQuickProviderTest = async () => {
    if (!profile || quickTestState.kind === "testing") return;
    setQuickTestState({ kind: "testing" });
    try {
      const result = await onTestProvider(profile);
      setQuickTestState({ kind: "ok", latencyMs: result.latencyMs });
    } catch (cause: unknown) {
      const reason =
        cause instanceof Error && cause.message.trim() ? cause.message.trim() : "请求失败";
      setQuickTestState({ kind: "error", message: reason });
    }
  };

  const quickSearchSummary = summarizeWebSearch(settings.services.search, t, {
    includeConfiguredSuffix: true,
  }).text;

  const quickAuxModelsSummary = (() => {
    const parts: string[] = [];
    if (profile?.visionModel.trim()) {
      parts.push(
        isZh ? `视觉：${profile.visionModel.trim()}` : `Vision: ${profile.visionModel.trim()}`,
      );
    }
    if (profile?.translationModel.trim()) {
      parts.push(
        isZh
          ? `翻译：${profile.translationModel.trim()}`
          : `Translation: ${profile.translationModel.trim()}`,
      );
    }
    return parts.length > 0 ? parts.join(" · ") : isZh ? "默认跟随主模型" : "Follows primary model";
  })();

  const quickPromptSummary = (() => {
    const hasGlobal = settings.extensions.systemPrompt.trim().length > 0;
    const siteCount = Object.entries(settings.extensions.sitePrompts).filter(
      ([, value]) => value.trim().length > 0,
    ).length;
    if (hasGlobal && siteCount > 0) return `已配置全局提示词 · ${siteCount} 个站点覆盖`;
    if (hasGlobal) return "已配置全局系统提示词";
    if (siteCount > 0) return `已配置 ${siteCount} 个站点系统提示词`;
    return "全局与按站点定制 Agent 角色与回复风格";
  })();

  const enabledPermissionsCount = [
    settings.permissions.enhancedControl.enabled,
    settings.permissions.pageSource.enabled,
    settings.permissions.companion.enabled,
    settings.permissions.remoteControl.enabled,
  ].filter(Boolean).length;

  if (activeCategory === "model") {
    return (
      <>
        <SettingsGroup title={t("settings.sidepanel.tabModel")} section="quick-model">
          <div className="wa-quick-model-card">
            <div className="wa-quick-model-head">
              <div className="wa-quick-model-title-row">
                <span className="wa-quick-model-name">
                  {profile?.model ??
                    (settingsLoaded ? t("chat.unconfigured") : t("welcome.step1Loading"))}
                </span>
                {profile ? (
                  <span className="wa-quick-model-proto">
                    {providerProtocolLabel}
                    {siteKey && siteOverride
                      ? t("settings.quick.siteSuffix", { site: siteKey })
                      : ""}
                  </span>
                ) : null}
              </div>
              {profile?.baseUrl ? (
                <span className="wa-quick-model-endpoint">{profile.baseUrl}</span>
              ) : (
                <span className="wa-quick-model-endpoint">{t("settings.quick.defaultModel")}</span>
              )}
            </div>
            <div className="wa-quick-model-actions">
              {profile ? (
                <button
                  type="button"
                  className="wa-quick-model-btn"
                  disabled={!settingsLoaded || quickTestState.kind === "testing"}
                  onClick={() => void runQuickProviderTest()}
                >
                  <Zap size={13} aria-hidden="true" />
                  <span>
                    {quickTestState.kind === "testing"
                      ? t("settings.quick.testingConnection")
                      : t("settings.quick.testConnection")}
                  </span>
                </button>
              ) : null}
              {openSettingsAt("model") ? (
                <button
                  type="button"
                  className="wa-quick-model-btn is-primary"
                  onClick={openSettingsAt("model")}
                >
                  <span>{t("settings.quick.configureModelBtn")}</span>
                </button>
              ) : null}
            </div>
            {quickTestState.kind === "ok" ? (
              <div className="wa-quick-model-test-status is-ok" role="status">
                ✓ {t("settings.quick.testSuccess", { ms: quickTestState.latencyMs })}
              </div>
            ) : quickTestState.kind === "error" ? (
              <div className="wa-quick-model-test-status is-error" role="alert">
                {t("settings.quick.testFailed", { reason: quickTestState.message })}
              </div>
            ) : null}
          </div>
        </SettingsGroup>
        {settings.providers.profiles.length > 1 ? (
          <SettingsGroup title={t("settings.quick.switchProfile")}>
            {settings.providers.profiles.map((item) => {
              const isActive = item.id === settings.providers.activeProfileId;
              return (
                <SettingsRow
                  key={item.id}
                  title={item.model || item.name}
                  description={formatProtocolLabel(item.kind, t)}
                  onClick={() => {
                    if (isActive || !settingsLoaded) return;
                    setQuickTestState({ kind: "idle" });
                    onSwitchProfile(item);
                  }}
                >
                  {isActive ? (
                    <span
                      className="wa-quick-profile-check"
                      role="img"
                      aria-label={t("composer.modelDefaultTag")}
                    >
                      <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                    </span>
                  ) : null}
                </SettingsRow>
              );
            })}
          </SettingsGroup>
        ) : null}
        <SettingsGroup title={t("settings.quick.extServicesTitle")}>
          <SettingsRow
            title={t("settings.quick.webSearch")}
            description={quickSearchSummary}
            onClick={openSettingsAt("model")}
          />
          <SettingsRow
            title={t("settings.quick.auxModels")}
            description={quickAuxModelsSummary}
            onClick={openSettingsAt("model")}
          />
          <SettingsSwitchRow
            id="wa-quick-live-video-enabled"
            label={t("settings.quick.duplexVision")}
            description={quickDuplexVisionDesc}
            checked={liveVideoEffective}
            disabled={!settingsLoaded || !duplexValidation.valid}
            onChange={toggleLiveVideoEnabled}
          />
          <SettingsRow
            title={isZh ? "配置 Live 视频流模型与密钥" : "Configure Live model & API key"}
            description={
              duplexValidation.valid
                ? `${duplexResolved.model} · ${isZh ? "已配置" : "Configured"}`
                : `${duplexResolved.model} · ${isZh ? "前往完整设置配置 Gemini 密钥" : "Set Gemini API key in full settings"}`
            }
            onClick={openSettingsAt("live")}
          />
          {profile ? (
            <SettingsRow
              title={t("settings.quick.contextAndOutput")}
              description={
                profile.maxOutputTokens !== undefined
                  ? t("settings.quick.contextOutputWithMax", {
                      context: formatCompactTokens(profile.contextWindow),
                      maxOutput: formatCompactTokens(profile.maxOutputTokens),
                    })
                  : t("settings.quick.contextOutputDefault", {
                      context: formatCompactTokens(profile.contextWindow),
                    })
              }
              onClick={openSettingsAt("model")}
            />
          ) : null}
        </SettingsGroup>
      </>
    );
  }

  if (activeCategory === "agent") {
    return (
      <>
        <SettingsGroup title={t("settings.sidepanel.tabAgent")} section="quick-agent">
          <SettingsField label={t("settings.quick.executionMode")} id={quickExecutionModeId}>
            <div className="wa-sidepanel-execution-mode">
              <fieldset id={quickExecutionModeId} className="wa-sidepanel-execution-segments">
                <legend className="wa-sr-only">{t("settings.quick.executionMode")}</legend>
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
                    aria-pressed={settings.agent.executionMode === value}
                    disabled={!settingsLoaded}
                    onClick={() => {
                      void (async () => {
                        if (
                          value === "autonomous" &&
                          settings.agent.executionMode !== "autonomous" &&
                          !(await confirmDialog(t("settings.quick.autonomousConfirm")))
                        ) {
                          return;
                        }
                        onSaveChatPreference({ executionMode: value });
                      })();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </fieldset>
              <p className="wa-sidepanel-execution-help">
                {settings.agent.executionMode === "read_only"
                  ? t("settings.quick.modeReadOnlyHelp")
                  : settings.agent.executionMode === "guarded"
                    ? t("settings.quick.modeGuardedHelp")
                    : t("settings.quick.modeAutonomousHelp")}
              </p>
            </div>
          </SettingsField>
          <SettingsSwitchRow
            label={t("settings.permissions.fullAccess")}
            description={t("settings.permissions.fullAccessSideNote")}
            checked={settings.agent.fullAccessEnabled}
            disabled={!settingsLoaded}
            onChange={(fullAccessEnabled) => {
              void (async () => {
                if (
                  fullAccessEnabled &&
                  !(await confirmDialog(t("settings.permissions.fullAccessConfirm")))
                ) {
                  return;
                }
                onSaveChatPreference({ fullAccessEnabled });
              })();
            }}
          />
        </SettingsGroup>
        <SettingsGroup title={t("settings.quick.capabilitiesGroup")}>
          <SettingsSwitchRow
            label={t("settings.permissions.operationPointer")}
            description={t("settings.permissions.operationPointerDesc")}
            checked={settings.capabilities.agentOperationPointerEnabled}
            disabled={!settingsLoaded}
            onChange={(agentOperationPointerEnabled) =>
              onSaveCapabilityFlag({ agentOperationPointerEnabled })
            }
          />
          <SettingsSwitchRow
            label={t("settings.permissions.crossTabAutoRun")}
            description={t("settings.permissions.crossTabAutoRunDesc")}
            checked={settings.agent.crossTabAutoRun}
            disabled={!settingsLoaded}
            onChange={(crossTabAutoRun) => onSaveChatPreference({ crossTabAutoRun })}
          />
          <SettingsSwitchRow
            label={t("settings.permissions.domTools")}
            description={t("settings.permissions.domToolsDesc")}
            checked={settings.capabilities.domToolsEnabled}
            disabled={!settingsLoaded}
            onChange={(domToolsEnabled) => onSaveCapabilityFlag({ domToolsEnabled })}
          />
          <SettingsRow
            title={t("settings.quick.highRiskOverview")}
            description={
              enabledPermissionsCount > 0
                ? t("settings.quick.highRiskEnabled", { count: enabledPermissionsCount })
                : t("settings.quick.highRiskAllOff")
            }
            onClick={openSettingsAt("agent")}
          />
        </SettingsGroup>
      </>
    );
  }

  if (activeCategory === "extensions") {
    return (
      <>
        <SettingsGroup title="个性与记忆">
          <SettingsRow
            title="自定义系统提示词"
            description={quickPromptSummary}
            onClick={openSettingsAt("commands")}
          />
          <SettingsSwitchRow
            label={t("settings.quick.reasoningBank")}
            description={t("settings.quick.reasoningBankDesc")}
            checked={settings.agent.reasoningBankEnabled}
            disabled={!settingsLoaded}
            onChange={(reasoningBankEnabled) => onSaveChatPreference({ reasoningBankEnabled })}
          />
          <SettingsRow
            title={t("settings.memory.consolidateNow")}
            description={
              dreamState.kind === "done" || dreamState.kind === "error"
                ? dreamState.message
                : isZh
                  ? "立即从近期对话中提炼事实、画像并合并操作经验"
                  : "Extract facts & profile updates from recent chats and consolidate procedures now"
            }
          >
            <button
              type="button"
              className="wa-settings-button wa-memory-consolidate-btn"
              disabled={!settingsLoaded || dreamState.kind === "running"}
              aria-busy={dreamState.kind === "running"}
              onClick={handleQuickConsolidateMemory}
            >
              {dreamState.kind === "running" ? (
                <Loader2 size={13} className="wa-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={13} aria-hidden="true" />
              )}
              <span>
                {dreamState.kind === "running"
                  ? t("settings.memory.consolidating")
                  : t("settings.memory.consolidateNow")}
              </span>
            </button>
          </SettingsRow>
        </SettingsGroup>
        <SettingsGroup title={t("settings.sidepanel.tabExtensions")} section="quick-commands">
          <SettingsRow
            title={t("settings.quick.slashCommands")}
            description={t("settings.quick.slashCommandsDesc")}
            onClick={openSettingsAt("commands")}
          />
          <SettingsRow
            title={t("settings.quick.starterTemplates")}
            description={t("settings.quick.starterTemplatesDesc", {
              count: settings.agent.starterTemplates.length,
            })}
            onClick={openSettingsAt("starter-templates")}
          />
          <SettingsRow
            title={t("settings.quick.customTools")}
            description={
              settings.extensions.globalToolsRaw.trim() ||
              Object.values(settings.extensions.siteToolsRaw).some((raw) => raw.trim().length > 0)
                ? t("settings.quick.customToolsConfigured")
                : t("settings.quick.customToolsEmpty")
            }
            onClick={openSettingsAt("custom-tools")}
          />
          <SettingsRow
            title={t("settings.quick.pageSourceControl")}
            description={
              settings.permissions.pageSource.enabled
                ? t("settings.quick.pageSourceOn")
                : t("settings.quick.pageSourceOff")
            }
            onClick={openSettingsAt("page-source")}
          />
        </SettingsGroup>
      </>
    );
  }

  return (
    <>
      <SettingsGroup title={t("settings.quick.displayGroup")}>
        <SettingsSwitchRow
          label={t("settings.quick.showUsage")}
          description={t("settings.quick.showUsageDesc")}
          checked={settings.capabilities.showUsageStats}
          disabled={!settingsLoaded}
          onChange={(showUsageStats) => onSaveCapabilityFlag({ showUsageStats })}
        />
        <SettingsSwitchRow
          id="wa-quick-operation-pointer"
          label={t("settings.permissions.operationPointer")}
          description={t("settings.permissions.operationPointerDesc")}
          checked={settings.capabilities.agentOperationPointerEnabled}
          disabled={!settingsLoaded}
          onChange={(agentOperationPointerEnabled) =>
            onSaveCapabilityFlag({ agentOperationPointerEnabled })
          }
        />
        <SettingsRow
          title={t("settings.permissions.pointerPace")}
          description={t("settings.permissions.pointerPaceHelp")}
        >
          <Select
            id="wa-quick-pointer-pace"
            aria-label={t("settings.permissions.pointerPace")}
            className="wa-set-select"
            value={settings.capabilities.agentOperationPointerPace}
            disabled={!settingsLoaded || !settings.capabilities.agentOperationPointerEnabled}
            onChange={(value) =>
              onSaveCapabilityFlag({
                agentOperationPointerPace: value as CapabilitySettings["agentOperationPointerPace"],
              })
            }
            options={[
              { value: "normal", label: t("settings.permissions.pointerPaceNormal") },
              { value: "demo", label: t("settings.permissions.pointerPaceDemo") },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("settings.quick.chatPrefsGroup")} section="quick-chat">
        {settingsLoaded ? (
          <>
            <RunningSendModeField
              value={settings.agent.runningSendMode}
              onChange={(runningSendMode) => onSaveChatPreference({ runningSendMode })}
            />
            <HistoryDisplayField
              value={settings.agent.historyDisplayMode}
              onChange={(historyDisplayMode) => onSaveChatPreference({ historyDisplayMode })}
            />
          </>
        ) : null}
      </SettingsGroup>
      <SettingsGroup title={t("settings.general.title")}>
        <GeneralPreferenceSwitches
          settings={settings}
          settingsLoaded={settingsLoaded}
          onSaveChatPreference={onSaveChatPreference}
        />
        <SettingsRow
          title={t("settings.quick.shortcutsAutomationBackup")}
          onClick={openSettingsAt("general")}
        />
      </SettingsGroup>
    </>
  );
}
