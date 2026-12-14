import { PRODUCT_NAME } from "@duoflow/brand";
import {
  AgentBehaviorSettingsSchema,
  DEFAULT_STARTER_TEMPLATES,
  type PermissionSettings,
} from "@duoflow/contracts";
import { Clock, Cpu, MessageSquare, Plug, Server, Settings2, Shield, Terminal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { OptionsFocus } from "../../platform/messaging/background-handler";
import { useSettingsEscape } from "../../platform/ui/use-managed-dialog";
import { dismissToast, ToastViewport, upsertToast } from "../notifications/page-toasts";
import {
  type RuntimeTaskSource,
  type RuntimeTaskSummary,
  RuntimeTasksView,
} from "../runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../runtime/source";
import type { ServerSource } from "../server/source";
import { AboutView } from "./AboutView";
import { BrowserControlView } from "./BrowserControlView";
import { CompanionHostField } from "./CompanionHostField";
import { CompanionView } from "./CompanionView";
import { ConfigurationStatus } from "./ConfigurationStatus";
import { ConversationExportView } from "./ConversationExportView";
import type { SettingsContext } from "./contracts";
import { DataSettingsView } from "./DataSettingsView";
import { DriveView } from "./DriveView";
import { ExtensionsView } from "./ExtensionsView";
import {
  GeneralPreferenceSwitches,
  PageContextAndExclusionSettings,
} from "./GeneralPreferencesSection";
import { extensionVersion } from "./model";
import { OptionsSettingsLayout } from "./OptionsSettingsLayout";
import { PageExtensionsView } from "./PageExtensionsView";
import { PageSourceControlView } from "./PageSourceControlView";
import { PermissionSwitch, PermissionsView } from "./PermissionsView";
import { ProviderForm } from "./ProviderForm";
import { ReferenceCommandsView } from "./ReferenceCommandsView";
import { ReflectionSettings } from "./ReflectionSettings";
import { ServerView } from "./ServerView";
import { SettingsCloseConfirmation } from "./SettingsCloseConfirmation";
import {
  SettingsDesignContext,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from "./SettingsDesign";
import { SettingsHeader } from "./SettingsHeader";
import { SharedStoreManagerView } from "./SharedStoreManagerView";
import { ShortcutsView } from "./ShortcutsView";
import { SidePanelQuickSettings } from "./SidePanelQuickSettings";
import { SidePanelSettingsLayout } from "./SidePanelSettingsLayout";
import { StarterTemplatesSettings } from "./StarterTemplatesSettings";
import referenceContentStyles from "./settings-reference-content.css?inline";
import {
  buildOptionsSearchItems,
  buildOptionsSummary,
  countStaticAdvancedSections,
  getSettingsSectionCategory,
  isAdvancedSettingsSection,
  resolveSettingsCategory,
  type SettingsCategoryId,
  type SettingsSectionId,
} from "./settings-registry";
import { chromeSettingsSource, type SettingsSource } from "./source";
import { TrajectoryView } from "./TrajectoryView";
import { useSettingsController } from "./use-settings-controller";

function runtimeTaskSummaryLabel(summary: RuntimeTaskSummary): string {
  if (summary.count === 0) return "暂无定时任务";
  if (summary.enabledCount === 0) return `${summary.count} 个 · 均停用`;
  return summary.nextRunAt === null
    ? `${summary.count} 个 · ${summary.enabledCount} 个启用`
    : `${summary.count} 个 · 下次 ${new Date(summary.nextRunAt).toLocaleString()}`;
}

export function SettingsView({
  settingsSource = chromeSettingsSource,
  serverSource,
  runtimeTaskSource = chromeRuntimeTaskSource,
  surface = "options",
  initialCategory,
  initialSection,
  initialSiteContext,
  initialTrajectoryConversationId,
  initialTrajectoryManagerOpen = false,
  initialExtensionSection,
  onClose,
  onOpenFullSettings,
  onAskAgentConfig,
}: {
  settingsSource?: SettingsSource;
  serverSource?: ServerSource;
  runtimeTaskSource?: RuntimeTaskSource;
  surface?: "options" | "sidepanel";
  initialCategory?: string;
  initialSection?: string;
  initialSiteContext?: SettingsContext;
  initialTrajectoryConversationId?: string;
  initialTrajectoryManagerOpen?: boolean;
  initialExtensionSection?: "tools";
  onClose?: () => void;
  onOpenFullSettings?: (focus: OptionsFocus) => void | Promise<void>;
  onAskAgentConfig?: (prompt: string) => void;
}) {
  const settingsFlow = useRef<HTMLDivElement>(null);
  const controller = useSettingsController({
    settingsSource,
    surface,
    initialCategory,
    initialSection,
    initialSiteContext,
    initialTrajectoryManagerOpen,
    initialExtensionSection,
    onClose,
    settingsFlow,
  });
  const {
    settings,
    settingsRef,
    settingsLoaded,
    siteKey,
    siteOrigin,
    inlineSiteKey,
    profile,
    siteOverride,
    activeCategory,
    setActiveCategory,
    showAdvanced,
    setShowAdvanced,
    showAdvancedDirty,
    userNavigatedRef,
    hasInvalidSettings,
    saveState,
    pendingSaveCount,
    pendingSiteDrafts,
    setPendingSiteDrafts,
    formResetRevision,
    error,
    toasts,
    setToasts,
    permissionAvailability,
    closeConfirmation,
    setCloseConfirmation,
    closePreferenceError,
    closeAfterSave,
    pendingSaves,
    closeRetryAvailable,
    onCloseRef,
    persistAgent,
    save,
    applyRestoredSettings,
    requestClose,
    rememberClosePreference,
    saveServices,
    savePermission,
    saveChatPreference,
    saveCapabilityFlag,
    updateAdvanced,
    commitProvider,
    saveProviderProfile,
    handleFocusCapture,
    handleBlurCapture,
  } = controller;

  const [companionOpen, setCompanionOpen] = useState(false);
  const [activeAdvancedCount, setActiveAdvancedCount] = useState(() =>
    countStaticAdvancedSections(activeCategory),
  );
  const [runtimeTaskSummary, setRuntimeTaskSummary] = useState<RuntimeTaskSummary>({
    count: 0,
    enabledCount: 0,
    nextRunAt: null,
  });

  const closeDialogRef = useSettingsEscape((event) => {
    if (
      closeDialogRef.current?.querySelector(
        '[role="dialog"]:not([hidden]):not([aria-hidden="true"]),[role="alertdialog"]:not([hidden]):not([aria-hidden="true"])',
      )
    ) {
      return;
    }
    const editor = event
      .composedPath()
      .find(
        (node): node is HTMLElement =>
          node instanceof HTMLElement &&
          node.matches("input,textarea,select,[role='combobox'],[contenteditable='true']") &&
          node.closest(".wa-settings-view") !== null,
      );
    if (editor) {
      editor.blur();
      return;
    }
    requestClose();
  });

  useEffect(() => {
    if (settings.permissions.companion.enabled) setCompanionOpen(true);
  }, [settings.permissions.companion.enabled]);

  // Synchronize section/unit visibility from the declarative `SETTINGS_SECTION_META` registry so
  // all 19 sections remain queryable/searchable in DOM order while non-active categories and
  // advanced units stay hidden from view and accessibility trees.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Loading and restoring settings remounts section nodes.
  useLayoutEffect(() => {
    if (surface === "sidepanel") return;
    const flow = settingsFlow.current;
    if (!flow) return;
    let categoryAdvancedCount = 0;
    for (const section of flow.querySelectorAll<HTMLElement>("[data-settings-section]")) {
      const sectionKey = section.dataset.settingsSection ?? "";
      const category = getSettingsSectionCategory(sectionKey);
      section.dataset.settingsCategory = category;
      const advancedSection =
        section.dataset.settingsLevel === "advanced" || isAdvancedSettingsSection(sectionKey);
      if (category !== activeCategory) {
        section.hidden = true;
        continue;
      }
      if (advancedSection) {
        categoryAdvancedCount += 1;
        section.hidden = !showAdvanced;
        continue;
      }
      const units = [
        ...section.querySelectorAll<HTMLElement>(
          '[data-settings-level="advanced"],.wa-set-field,.wa-field,.wa-switch-line,.wa-toggle-row,.wa-runtime-task-list > li,.wa-service-block',
        ),
      ].filter(
        (unit) =>
          !unit.parentElement?.closest(".wa-set-field,.wa-field,.wa-switch-line,.wa-toggle-row"),
      );
      for (const unit of units) {
        if (unit.dataset.settingsLevel === "advanced") {
          categoryAdvancedCount += 1;
          unit.hidden = !showAdvanced;
        } else {
          unit.hidden = false;
        }
      }
      const allUnitsHidden = units.length > 0 && units.every((unit) => unit.hidden);
      section.hidden = sectionKey === "conversation-export" && allUnitsHidden;
    }
    setActiveAdvancedCount((prev) =>
      prev === categoryAdvancedCount ? prev : categoryAdvancedCount,
    );
  }, [activeCategory, formResetRevision, settingsLoaded, showAdvanced, surface]);

  useEffect(() => {
    const flow = settingsFlow.current;
    if (
      !flow ||
      !settingsLoaded ||
      (!initialCategory && !initialSection && !initialExtensionSection)
    ) {
      return;
    }
    const target = initialExtensionSection
      ? flow.querySelector<HTMLElement>("#wa-extension-tools")
      : flow.querySelector<HTMLElement>(
          `[data-settings-section="${initialSection ?? initialCategory}"]`,
        );
    if (surface !== "sidepanel" && typeof target?.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [initialCategory, initialExtensionSection, initialSection, settingsLoaded, surface]);

  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");

  const saveStatusFullText = hasInvalidSettings
    ? t("settings.save.invalid")
    : error || saveState === "error"
      ? t("settings.save.errorFull")
      : pendingSiteDrafts.provider || pendingSiteDrafts.systemPrompt
        ? t("settings.save.editing")
        : saveState === "saving" || pendingSaveCount > 0
          ? t("settings.save.savingFull")
          : saveState === "saved"
            ? t("settings.save.savedFull")
            : t("settings.save.autoFull");
  const saveStatusShortText =
    hasInvalidSettings || error !== undefined || saveState === "error"
      ? t("settings.save.errorShort")
      : pendingSiteDrafts.provider || pendingSiteDrafts.systemPrompt
        ? t("settings.save.savingShort")
        : saveState === "saving" || pendingSaveCount > 0
          ? t("settings.save.savingShort")
          : saveState === "saved"
            ? t("settings.save.savedShort")
            : t("settings.save.autoShort");

  const saveStatus = (
    <div
      className={`wa-save-footer is-${
        hasInvalidSettings
          ? "invalid"
          : error !== undefined || saveState === "error"
            ? "error"
            : pendingSiteDrafts.provider || pendingSiteDrafts.systemPrompt
              ? "pending"
              : pendingSaveCount > 0
                ? "saving"
                : saveState
      }`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <span className="wa-save-dot" aria-hidden="true" />
      <span className="wa-save-copy">
        {surface === "sidepanel" ? (
          saveStatusShortText
        ) : (
          <>
            <span className="wa-save-copy-full">{saveStatusFullText}</span>
            <span className="wa-save-copy-short" aria-hidden="true" title={saveStatusFullText}>
              {saveStatusShortText}
            </span>
          </>
        )}
      </span>
    </div>
  );

  const saveErrorDetail = error ? (
    <div className="wa-save-error-detail" role="alert">
      {error}
    </div>
  ) : null;

  const navigateToCategory = (category: string) => {
    userNavigatedRef.current = true;
    setActiveCategory(resolveSettingsCategory(category, surface));
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  const jumpToSettingsSection = (category: SettingsCategoryId, sectionId: SettingsSectionId) => {
    userNavigatedRef.current = true;
    setActiveCategory(resolveSettingsCategory(category, surface));
    if (isAdvancedSettingsSection(sectionId) && !showAdvanced) {
      showAdvancedDirty.current = true;
      setShowAdvanced(true);
    }
    window.setTimeout(() => {
      const target = settingsFlow.current?.querySelector<HTMLElement>(
        `[data-settings-section="${sectionId}"]`,
      );
      target?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    }, 40);
  };

  const localizedCategories = [
    { key: "agent", label: t("settings.cat.agent"), icon: <Shield size={16} /> },
    { key: "model", label: t("settings.cat.model"), icon: <Cpu size={16} /> },
    { key: "extensions", label: t("settings.cat.extensions"), icon: <Terminal size={16} /> },
    { key: "services", label: t("settings.cat.services"), icon: <Settings2 size={16} /> },
    {
      key: "integrations",
      label: isZh ? "服务与集成" : "Integrations",
      icon: <Plug size={16} />,
    },
  ];
  const localizedHeadings: Record<SettingsCategoryId, readonly [string, string]> = {
    agent: [t("settings.head.agentTitle"), t("settings.head.agentDesc")],
    model: [t("settings.head.modelTitle"), t("settings.head.modelDesc")],
    extensions: [t("settings.head.extensionsTitle"), t("settings.head.extensionsDesc")],
    services: [t("settings.head.servicesTitle"), t("settings.head.servicesDesc")],
    integrations: isZh
      ? ["服务与外部集成", "连接本地服务、Google Drive 云备份、共享资料与 Native Companion。"]
      : [
          "Services & Integrations",
          "Connect local server, Google Drive backup, shared store, and Native Companion.",
        ],
  };
  const [referenceTitle, referenceDescription] = localizedHeadings[activeCategory];

  const executionModeLabel =
    settings.agent.executionMode === "read_only"
      ? t("permission.readOnly")
      : settings.agent.executionMode === "autonomous"
        ? t("permission.autonomous")
        : t("permission.guarded");

  const fullSettingsFocus: OptionsFocus =
    activeCategory === "model" || activeCategory === "agent"
      ? activeCategory
      : activeCategory === "extensions"
        ? initialSection === "page-source-control"
          ? "page-source"
          : "commands"
        : "general";

  const reportOpenSettingsError = (message: string) =>
    setToasts((current) =>
      upsertToast(current, { id: "settings-open-error", title: message, kind: "error" }),
    );
  const openSettingsAt = (focus: OptionsFocus) =>
    onOpenFullSettings
      ? () => {
          void Promise.resolve()
            .then(() => onOpenFullSettings(focus))
            .catch(() => reportOpenSettingsError("无法打开完整设置，请重试"));
        }
      : undefined;

  const optionsContent =
    surface === "options" ? (
      <div className="wa-settings-flow" ref={settingsFlow}>
        <ConfigurationStatus
          settings={settings}
          loaded={settingsLoaded}
          onNavigate={navigateToCategory}
        />
        <section
          className="wa-settings-section"
          aria-label="推理服务商"
          data-settings-section="provider"
        >
          {settingsLoaded ? (
            <ProviderForm
              {...(profile === undefined ? {} : { profile })}
              agent={settings.agent}
              onTest={(nextProfile) => settingsSource.testProvider(nextProfile)}
              search={settings.services.search}
              onSearchSave={(search) => saveServices({ search })}
              onConversationCount={() => settingsSource.countConversations()}
              resetSignal={formResetRevision}
              {...(inlineSiteKey === undefined ? {} : { siteKey: inlineSiteKey })}
              {...(siteOverride === undefined ? {} : { siteOverride })}
              onSiteOverrideChange={(nextOverride, effectiveProfile) =>
                commitProvider(effectiveProfile, nextOverride)
              }
              onPendingSiteDraftChange={(pending) =>
                setPendingSiteDrafts((current) => ({ ...current, provider: pending }))
              }
              onAgentChange={(agent) => save({ ...settings, agent }, persistAgent(agent))}
              onSave={(nextProfile, options) => saveProviderProfile(nextProfile, options)}
            />
          ) : (
            <p className="wa-settings-loading">正在读取模型配置…</p>
          )}
        </section>
        <ReferenceCommandsView />
        <StarterTemplatesSettings
          key={`${settingsLoaded}-${formResetRevision}`}
          templates={settings.agent.starterTemplates ?? DEFAULT_STARTER_TEMPLATES}
          onSave={(templates) => {
            const agent = AgentBehaviorSettingsSchema.parse({
              ...settingsRef.current.agent,
              starterTemplates: templates,
            });
            const operation = persistAgent(agent);
            save({ ...settingsRef.current, agent }, operation);
            return operation.then(() => undefined);
          }}
        />
        <PermissionsView
          capabilities={settings.capabilities}
          permissions={settings.permissions}
          agent={settings.agent}
          enhancedControlAvailability={permissionAvailability.enhancedControl}
          onCapabilitiesChange={(capabilities) =>
            save({ ...settings, capabilities }, settingsSource.saveCapabilities(capabilities))
          }
          onPermissionChange={savePermission}
          onAgentChange={(agent) => save({ ...settings, agent }, persistAgent(agent))}
        />
        <section data-settings-section="extension-state" className="wa-ref-general">
          <SettingsGroup title={t("settings.general.title")}>
            <GeneralPreferenceSwitches
              settings={settings}
              settingsLoaded={settingsLoaded}
              onSaveChatPreference={saveChatPreference}
            />
            <PageContextAndExclusionSettings
              settings={settings}
              settingsLoaded={settingsLoaded}
              isZh={isZh}
              onSaveChatPreference={saveChatPreference}
            />
            <SettingsRow
              title={t("settings.general.panelShortcut")}
              description={t("settings.general.panelShortcutDesc", { product: PRODUCT_NAME })}
            >
              <kbd>
                {settings.shortcuts.panel
                  ? (settings.shortcuts.panel.includes("+")
                      ? settings.shortcuts.panel.split("+")
                      : ["Alt", settings.shortcuts.panel]
                    )
                      .map((part) => (part.toLowerCase() === "alt" ? "Alt" : part.toUpperCase()))
                      .join(" + ")
                  : "—"}
              </kbd>
            </SettingsRow>
            <details className="wa-ref-general-shortcuts">
              <summary>{t("settings.general.editShortcuts")}</summary>
              <ShortcutsView
                settings={settings.shortcuts}
                agent={settings.agent}
                resetSignal={formResetRevision}
                onSave={(shortcuts) =>
                  save({ ...settings, shortcuts }, settingsSource.saveShortcuts(shortcuts))
                }
                onAgentChange={(agent) => save({ ...settings, agent }, persistAgent(agent))}
              />
            </details>
          </SettingsGroup>
        </section>
        <ConversationExportView
          agent={settings.agent}
          onAgentChange={(agent) => save({ ...settingsRef.current, agent }, persistAgent(agent))}
        />
        <ReflectionSettings />
        <SettingsSection
          className="wa-settings-section"
          aria-labelledby="runtime-title"
          data-settings-section="runtime"
          title={isZh ? "定时任务" : "Scheduled tasks"}
          heading={
            <header className="wa-section-heading">
              <Clock size={16} strokeWidth={1.75} aria-hidden="true" />
              <h2 id="runtime-title">{isZh ? "定时任务" : "Scheduled tasks"}</h2>
              <span className="wa-status-pill">{runtimeTaskSummaryLabel(runtimeTaskSummary)}</span>
            </header>
          }
        >
          <RuntimeTasksView source={runtimeTaskSource} onSummaryChange={setRuntimeTaskSummary} />
          <div className="wa-info-band wa-runtime-help">
            <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {isZh
                ? "任务由 Runtime 插件或页面 API 创建；浏览器关闭且没有匹配页面时不会后台执行，重新打开后按任务策略补偿。"
                : "Tasks are created by runtime plugins or page APIs; they do not run in the background when the browser is closed with no matching page, and catch up per policy when reopened."}
            </span>
          </div>
        </SettingsSection>
        <BrowserControlView
          permission={settings.permissions.browserControl}
          availability={permissionAvailability.browserControl}
          onChange={(enabled) => savePermission("browserControl", enabled)}
        />
        <PageSourceControlView
          permission={settings.permissions.pageSource}
          availability={permissionAvailability.pageSource}
          onChange={(enabled) => savePermission("pageSource", enabled)}
        />
        <PageExtensionsView
          permission={settings.permissions.pageExtensions}
          availability={permissionAvailability.pageExtensions}
          onChange={(enabled) => savePermission("pageExtensions", enabled)}
        />
        <TrajectoryView
          settings={settings}
          {...(initialTrajectoryConversationId === undefined
            ? {}
            : { initialConversationId: initialTrajectoryConversationId })}
          initialManagerOpen={initialTrajectoryManagerOpen}
          onAgentChange={(agent) => save({ ...settingsRef.current, agent }, persistAgent(agent))}
        />
        {settingsLoaded ? (
          <ExtensionsView
            settings={settings.extensions}
            {...(siteOrigin === undefined ? {} : { siteOrigin })}
            {...(initialExtensionSection === undefined
              ? {}
              : { initialSection: initialExtensionSection })}
            resetSignal={formResetRevision}
            {...(siteKey === undefined ? {} : { siteKey })}
            onSave={(extensions) =>
              save(
                { ...settings, extensions },
                settingsSource.saveExtensions(extensions, settings.extensions),
              )
            }
          />
        ) : null}
        <SettingsSection
          className="wa-settings-section"
          aria-labelledby="services-title"
          data-settings-section="services"
          title={isZh ? "服务与备份" : "Services & Backup"}
          groupedChildren
          heading={
            <>
              <header className="wa-section-heading">
                <Server size={16} strokeWidth={1.75} aria-hidden="true" />
                <h2 id="services-title">{isZh ? "服务与备份" : "Services & Backup"}</h2>
              </header>
              <p className="wa-section-description">
                {isZh
                  ? "管理本地服务与 Google Drive 云端同步。"
                  : "Manage DuoFlow Server and Google Drive sync."}
              </p>
            </>
          }
        >
          <div className="wa-service-stack">
            <ServerView
              settings={settings.services.server}
              archive={settings.services.archive}
              resetSignal={formResetRevision}
              {...(serverSource === undefined ? {} : { source: serverSource })}
              remoteControlEnabled={settings.permissions.remoteControl.enabled}
              remoteClientName={settings.permissions.remoteControl.clientName}
              onRemoteControlChange={(enabled) => savePermission("remoteControl", enabled)}
              onRemoteClientNameChange={(clientName) => {
                const permissions: PermissionSettings = {
                  ...settings.permissions,
                  remoteControl: { ...settings.permissions.remoteControl, clientName },
                };
                save({ ...settings, permissions }, settingsSource.savePermissions(permissions));
              }}
              onSave={(server) => saveServices({ server })}
              onArchiveChange={(archive) => saveServices({ archive })}
              onRestore={applyRestoredSettings}
            />
            <DriveView
              variant="shared"
              settings={settings.services.drive}
              resetSignal={formResetRevision}
              onSave={(drive) => saveServices({ drive })}
              onRestore={async () => {
                applyRestoredSettings(await settingsSource.load());
              }}
            />
            <SharedStoreManagerView />
          </div>
        </SettingsSection>
        <SettingsSection
          title="Native Companion"
          groupedChildren
          heading={null}
          className="wa-settings-section"
          aria-label="Native Companion"
          data-settings-section="native-services"
        >
          <details
            className="wa-service-block wa-service-disclosure"
            open={companionOpen}
            onToggle={(event) => setCompanionOpen(event.currentTarget.open)}
          >
            <summary>
              <span>
                <strong>Native Companion</strong>
                <small>{t("settings.permissions.companionDesc")}</small>
              </span>
              <span className="wa-status-pill">
                {settings.permissions.companion.enabled
                  ? isZh
                    ? "已授权"
                    : "Authorized"
                  : isZh
                    ? "未授权"
                    : "Not authorized"}
              </span>
            </summary>
            <div className="wa-service-body">
              <PermissionSwitch
                label={t("settings.companion.enableLabel")}
                description={t("settings.companion.enableDesc")}
                permission={settings.permissions.companion}
                availability={permissionAvailability.companion}
                onChange={(enabled) => savePermission("companion", enabled)}
              />
              <div className="wa-service-companion-grid">
                <CompanionHostField
                  settings={settings.services.companion}
                  resetSignal={formResetRevision}
                  onSave={(companion) => saveServices({ companion })}
                />
                <CompanionView
                  hostName={settings.services.companion.hostName}
                  enabled={settings.permissions.companion.enabled}
                />
              </div>
            </div>
          </details>
        </SettingsSection>
        <section className="wa-ref-backup" data-settings-section="local-backup">
          <h2>{isZh ? "配置备份与恢复" : "Backup & Restore"}</h2>
          <p>
            {isZh
              ? "使用加密备份导入或导出本机配置与会话。"
              : "Import or export local settings and conversations with encrypted backups."}
          </p>
          <details>
            <summary>{isZh ? "管理备份与诊断" : "Manage backups & diagnostics"}</summary>
            <DataSettingsView />
          </details>
        </section>
        <AboutView version={extensionVersion()} />
      </div>
    ) : null;

  return (
    <SettingsDesignContext value={surface === "sidepanel"}>
      <main
        ref={closeDialogRef}
        className={`wa-surface wa-settings-view wa-settings-${surface}`}
        data-settings-density="medium"
        data-settings-reference=""
        onFocusCapture={handleFocusCapture}
        onBlurCapture={handleBlurCapture}
      >
        {closeConfirmation ? (
          <SettingsCloseConfirmation
            onCancel={() => {
              closeAfterSave.current = false;
              setCloseConfirmation(false);
            }}
            onConfirm={() => {
              if (pendingSaves.current.size === 0) onCloseRef.current?.();
            }}
            onDontRemind={rememberClosePreference}
            onRetry={rememberClosePreference}
            saving={pendingSaveCount > 0}
            closeWhenSaved={closeAfterSave.current}
            hasUnsavedChanges={hasInvalidSettings || error !== undefined || saveState === "error"}
            error={closePreferenceError}
            retryAvailable={closeRetryAvailable}
            canRemember={!hasInvalidSettings && error === undefined && saveState !== "error"}
          />
        ) : null}
        <style>{referenceContentStyles}</style>
        <div className="wa-settings-card">
          <SettingsHeader
            theme={settingsLoaded ? settings.agent.uiTheme : undefined}
            onThemeChange={(uiTheme) => saveChatPreference({ uiTheme })}
            version={extensionVersion()}
            surface={surface}
            {...(surface === "options"
              ? { onClose: requestClose, saveStatus }
              : onClose === undefined
                ? {}
                : { onClose })}
          />
          <ToastViewport
            toasts={toasts}
            onDismiss={(id) => setToasts((current) => dismissToast(current, id))}
            onClear={() => setToasts([])}
            placement="settings"
          />
          {saveErrorDetail}
          {surface === "sidepanel" ? (
            <SidePanelSettingsLayout
              saveStatus={saveStatus}
              flow={settingsFlow}
              category={activeCategory}
              onCategory={(category) =>
                setActiveCategory(resolveSettingsCategory(category, surface))
              }
              version={extensionVersion()}
              onAskAgentConfig={onAskAgentConfig}
              onOpenFullSettings={
                onOpenFullSettings ? () => onOpenFullSettings(fullSettingsFocus) : undefined
              }
              onBackToWorkbench={requestClose}
              onError={reportOpenSettingsError}
            >
              <SidePanelQuickSettings
                activeCategory={activeCategory}
                settings={settings}
                settingsLoaded={settingsLoaded}
                profile={profile}
                siteKey={siteKey}
                siteOverride={siteOverride}
                onTestProvider={(candidate) => settingsSource.testProvider(candidate)}
                onSwitchProfile={(item) => {
                  const providers = {
                    ...settingsRef.current.providers,
                    activeProfileId: item.id,
                  };
                  save({ ...settingsRef.current, providers }, settingsSource.saveProvider(item));
                }}
                onSaveChatPreference={saveChatPreference}
                onSaveCapabilityFlag={saveCapabilityFlag}
                openSettingsAt={openSettingsAt}
              />
            </SidePanelSettingsLayout>
          ) : (
            <OptionsSettingsLayout
              categories={localizedCategories}
              category={activeCategory}
              onCategory={navigateToCategory}
              title={referenceTitle}
              description={referenceDescription}
              showAdvancedControl={activeAdvancedCount > 0}
              showAdvanced={showAdvanced}
              advancedCount={activeAdvancedCount}
              onAdvanced={updateAdvanced}
              resolveSectionCategoryLabel={(sectionId) => {
                const categoryKey = getSettingsSectionCategory(sectionId);
                return (
                  localizedCategories.find((cat) => cat.key === categoryKey)?.label ??
                  t("settings.cat.services")
                );
              }}
              onSelectSearchElement={(sectionId, element) => {
                const categoryKey = getSettingsSectionCategory(sectionId);
                if (sectionId === "native-services") setCompanionOpen(true);
                userNavigatedRef.current = true;
                setActiveCategory(resolveSettingsCategory(categoryKey, surface));
                const needsAdvanced =
                  isAdvancedSettingsSection(sectionId) ||
                  element.closest('[data-settings-level="advanced"]') !== null;
                if (needsAdvanced && !showAdvanced) {
                  showAdvancedDirty.current = true;
                  setShowAdvanced(true);
                }
                let ancestor: HTMLElement | null = element;
                while (ancestor) {
                  if (ancestor instanceof HTMLDetailsElement && !ancestor.open) {
                    ancestor.open = true;
                  }
                  ancestor = ancestor.parentElement;
                }
                window.setTimeout(() => {
                  element.scrollIntoView?.({ block: "center", behavior: "smooth" });
                }, 60);
              }}
              searchItems={buildOptionsSearchItems({
                t,
                isZh,
                jumpToSection: jumpToSettingsSection,
                openCompanion: () => setCompanionOpen(true),
              })}
              summary={buildOptionsSummary({
                settings,
                profile,
                t,
                executionModeLabel,
                navigateToCategory,
                jumpToSection: jumpToSettingsSection,
              })}
            >
              {optionsContent}
            </OptionsSettingsLayout>
          )}
        </div>
      </main>
    </SettingsDesignContext>
  );
}
