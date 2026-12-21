import { PRODUCT_NAME } from "@duoflow/brand";
import {
  AgentBehaviorSettingsSchema,
  DEFAULT_STARTER_TEMPLATES,
  type PermissionSettings,
  type ProviderProfile,
} from "@duoflow/contracts";
import { Clock, Cpu, MessageSquare, Plug, Server, Settings2, Shield, Terminal } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { OptionsFocus } from "../../platform/messaging/background-handler";
import { useSettingsEscape } from "../../platform/ui/use-managed-dialog";
import type { GitHubSyncSource } from "../github-sync/source";
import {
  dismissToast,
  SettingsToastContext,
  SettingsToastDismissContext,
  type ToastInput,
  ToastViewport,
  upsertToast,
} from "../notifications/page-toasts";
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
import { GitHubSyncView } from "./GitHubSyncView";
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

function runtimeTaskSummaryLabel(
  summary: RuntimeTaskSummary,
  t: ReturnType<typeof useI18n>["t"],
  locale: string,
): string {
  if (summary.count === 0) return t("settings.tasks.emptySummary");
  if (summary.enabledCount === 0) return t("settings.tasks.allPaused", { count: summary.count });
  const isZh = locale.toLowerCase().startsWith("zh");
  return summary.nextRunAt === null
    ? t("settings.tasks.activeSummary", {
        active: summary.enabledCount,
        total: summary.count,
      })
    : isZh
      ? `${summary.count} 个 · 下次 ${new Date(summary.nextRunAt).toLocaleString()}`
      : `${summary.count} · next ${new Date(summary.nextRunAt).toLocaleString(locale)}`;
}

export function SettingsView({
  settingsSource = chromeSettingsSource,
  serverSource,
  githubSyncSource,
  runtimeTaskSource = chromeRuntimeTaskSource,
  surface = "options",
  initialCategory,
  initialSection,
  initialSiteContext,
  initialTrajectoryConversationId,
  initialTrajectoryManagerOpen = false,
  initialExtensionSection,
  initialElementId,
  initialShowAdvanced,
  onClose,
  onOpenFullSettings,
  onAskAgentConfig,
}: {
  settingsSource?: SettingsSource;
  serverSource?: ServerSource;
  githubSyncSource?: GitHubSyncSource;
  runtimeTaskSource?: RuntimeTaskSource;
  surface?: "options" | "sidepanel";
  initialCategory?: string;
  initialSection?: string;
  initialSiteContext?: SettingsContext;
  initialTrajectoryConversationId?: string;
  initialTrajectoryManagerOpen?: boolean;
  initialExtensionSection?: "tools";
  initialElementId?: string;
  initialShowAdvanced?: boolean;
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
    initialElementId,
    initialShowAdvanced,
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
    permissionAvailabilityLoaded,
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
    enableRecommendedPermissions,
    refreshPermissionAvailability,
    saveChatPreference,
    saveCapabilityFlag,
    updateAdvanced,
    commitProvider,
    saveProviderProfile,
    handleFocusCapture,
    handleBlurCapture,
  } = controller;

  const [companionOpen, setCompanionOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [driveOpen, setDriveOpen] = useState(false);
  const autoOpenedServerRef = useRef(false);
  const autoOpenedDriveRef = useRef(false);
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

  useEffect(() => {
    if (!settingsLoaded) return;
    if (!autoOpenedServerRef.current && settings.services.server.url.trim()) {
      autoOpenedServerRef.current = true;
      setServerOpen(true);
    }
    if (!autoOpenedDriveRef.current && settings.services.drive.clientId.trim()) {
      autoOpenedDriveRef.current = true;
      setDriveOpen(true);
    }
  }, [settingsLoaded, settings.services.server.url, settings.services.drive.clientId]);

  const optionsHydrated = settingsLoaded && permissionAvailabilityLoaded;

  // Synchronize section/unit visibility from the declarative `SETTINGS_SECTION_META` registry so
  // all 19 sections remain queryable/searchable in DOM order while non-active categories and
  // advanced units stay hidden from view and accessibility trees.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Loading and restoring settings remounts section nodes.
  useLayoutEffect(() => {
    if (surface === "sidepanel" || !optionsHydrated) return;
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
  }, [activeCategory, formResetRevision, optionsHydrated, showAdvanced, surface]);

  useEffect(() => {
    const flow = settingsFlow.current;
    if (
      !flow ||
      !optionsHydrated ||
      (!initialCategory && !initialSection && !initialExtensionSection && !initialElementId)
    ) {
      return;
    }
    const target = initialElementId
      ? flow.querySelector<HTMLElement>(`#${initialElementId}`)
      : initialExtensionSection
        ? flow.querySelector<HTMLElement>("#wa-extension-tools")
        : flow.querySelector<HTMLElement>(
            `[data-settings-section="${initialSection ?? initialCategory}"]`,
          );
    if (surface !== "sidepanel" && typeof target?.scrollIntoView === "function") {
      target.scrollIntoView({
        block: initialElementId ? "center" : "start",
        behavior: "instant",
      });
    }
  }, [
    initialCategory,
    initialElementId,
    initialExtensionSection,
    initialSection,
    optionsHydrated,
    surface,
  ]);

  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const [providerAutoSavePending, setProviderAutoSavePending] = useState(false);

  const openSidePanelAfterSetup = useCallback(() => {
    if (surface !== "options") {
      onClose?.();
      return;
    }
    void (async () => {
      try {
        if (typeof chrome !== "undefined" && chrome.tabs?.query) {
          const tabs = await chrome.tabs.query({ currentWindow: true });
          const webTab =
            tabs.find((tab) => typeof tab.url === "string" && /^https?:\/\//iu.test(tab.url)) ??
            tabs.find(
              (tab) => typeof tab.url === "string" && !tab.url.startsWith("chrome-extension://"),
            );
          if (webTab?.id !== undefined) {
            await chrome.tabs.update(webTab.id, { active: true });
            try {
              await chrome.sidePanel?.open?.({ tabId: webTab.id });
            } catch {
              /* Browser may require direct toolbar click if gesture context expires. */
            }
            return;
          }
        }
      } catch {
        /* Fall back cleanly to closing the options view if tab query is unavailable. */
      }
      onClose?.();
    })();
  }, [onClose, surface]);

  useEffect(() => {
    if (surface !== "options") return;
    if (!hasInvalidSettings && !providerAutoSavePending) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasInvalidSettings, providerAutoSavePending, surface]);

  const saveStatusFullText = hasInvalidSettings
    ? t("settings.save.invalid")
    : error || saveState === "error"
      ? t("settings.save.errorFull")
      : pendingSiteDrafts.provider || pendingSiteDrafts.systemPrompt
        ? t("settings.save.editing")
        : saveState === "saving" || pendingSaveCount > 0 || providerAutoSavePending
          ? t("settings.save.savingFull")
          : saveState === "saved"
            ? t("settings.save.savedFull")
            : t("settings.save.autoFull");
  const saveStatusShortText =
    hasInvalidSettings || error !== undefined || saveState === "error"
      ? t("settings.save.errorShort")
      : pendingSiteDrafts.provider || pendingSiteDrafts.systemPrompt
        ? t("settings.save.savingShort")
        : saveState === "saving" || pendingSaveCount > 0 || providerAutoSavePending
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
              : pendingSaveCount > 0 || providerAutoSavePending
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

  const highlightTargetElement = (target: HTMLElement | null | undefined) => {
    if (!target) return;
    let ancestor: HTMLElement | null = target;
    while (ancestor) {
      if (ancestor instanceof HTMLDetailsElement && !ancestor.open) {
        if (ancestor.dataset.serviceDisclosure === "server") setServerOpen(true);
        else if (ancestor.dataset.serviceDisclosure === "drive") setDriveOpen(true);
        ancestor.open = true;
      }
      ancestor = ancestor.parentElement;
    }
    target.scrollIntoView?.({ block: "center", behavior: "smooth" });
    target.classList.remove("is-search-highlighted");
    // Force reflow so repeated jumps replay the highlight pulse.
    void target.offsetWidth;
    target.classList.add("is-search-highlighted");
    window.setTimeout(() => {
      target.classList.remove("is-search-highlighted");
    }, 1800);
  };

  const jumpToSettingsSection = (
    category: SettingsCategoryId,
    sectionId: SettingsSectionId,
    focusSelector?: string,
  ) => {
    userNavigatedRef.current = true;
    setActiveCategory(resolveSettingsCategory(category, surface));
    const needsAdvanced = isAdvancedSettingsSection(sectionId) || Boolean(focusSelector);
    if (needsAdvanced && !showAdvanced) {
      showAdvancedDirty.current = true;
      setShowAdvanced(true);
    }
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const container = settingsFlow.current;
        const focusEl = focusSelector
          ? container?.querySelector<HTMLElement>(focusSelector)
          : undefined;
        const sectionEl = container?.querySelector<HTMLElement>(
          `[data-settings-section="${sectionId}"]`,
        );
        const target =
          focusEl?.closest<HTMLElement>(".wa-ref-output, .wa-field, .wa-set-row") ??
          focusEl ??
          sectionEl;
        highlightTargetElement(target);
        if (focusEl && typeof focusEl.focus === "function") {
          focusEl.focus({ preventScroll: true });
        }
      }, 120);
    });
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
      ? [
          "服务与外部集成",
          "按需开启跨端加密同步，或接入自部署服务与本机桌面助手；不需要的项目留空即可。",
        ]
      : [
          "Services & Integrations",
          "Enable encrypted cross-device sync, or connect optional cloud and desktop backends.",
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
          aria-label={t("settings.provider.heading")}
          data-settings-section="provider"
        >
          {settingsLoaded ? (
            <ProviderForm
              {...(profile === undefined ? {} : { profile })}
              agent={settings.agent}
              onTest={(nextProfile) => settingsSource.testProvider(nextProfile)}
              {...(settingsSource.listProviderModels
                ? {
                    onFetchModels: (nextProfile: ProviderProfile) =>
                      settingsSource.listProviderModels?.(nextProfile) ??
                      Promise.resolve({ models: [], source: "none" }),
                  }
                : {})}
              onStartUsing={openSidePanelAfterSetup}
              onPendingAutoSaveChange={setProviderAutoSavePending}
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
          providerProfiles={settings.providers.profiles}
          enhancedControlAvailability={permissionAvailability.enhancedControl}
          onCapabilitiesChange={(capabilities) =>
            save({ ...settings, capabilities }, settingsSource.saveCapabilities(capabilities))
          }
          onPermissionChange={savePermission}
          onEnableRecommendedPermissions={enableRecommendedPermissions}
          onRecheckPermissions={refreshPermissionAvailability}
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
              <span className="wa-status-pill">
                {runtimeTaskSummaryLabel(runtimeTaskSummary, t, locale)}
              </span>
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
            cognitiveMemoryEnabled={settings.agent.reasoningBankEnabled}
            onCognitiveMemoryChange={(reasoningBankEnabled) =>
              save(
                {
                  ...settingsRef.current,
                  agent: { ...settingsRef.current.agent, reasoningBankEnabled },
                },
                persistAgent({ ...settingsRef.current.agent, reasoningBankEnabled }),
              )
            }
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
          title={isZh ? "跨端同步与云端服务" : "Sync & Cloud Services"}
          groupedChildren
          heading={
            <>
              <header className="wa-section-heading">
                <Server size={16} strokeWidth={1.75} aria-hidden="true" />
                <h2 id="services-title">{isZh ? "跨端同步与云端服务" : "Sync & Cloud Services"}</h2>
              </header>
              <p className="wa-section-description">
                {isZh
                  ? "日常多设备同步推荐直接用 GitHub 加密同步；自部署服务与 Google Drive 按需展开配置。"
                  : "Use GitHub Encrypted Sync for zero-server sync across devices; expand self-hosted Server or Google Drive only when needed."}
              </p>
            </>
          }
        >
          <div className="wa-service-stack">
            <GitHubSyncView
              active={activeCategory === "integrations"}
              {...(githubSyncSource === undefined ? {} : { source: githubSyncSource })}
              onRestore={async () => {
                applyRestoredSettings(await settingsSource.load());
              }}
            />
            <details
              className="wa-service-block wa-service-disclosure"
              data-service-disclosure="server"
              open={serverOpen}
              onToggle={(event) => setServerOpen(event.currentTarget.open)}
            >
              <summary>
                <span>
                  <strong>
                    {isZh ? "DuoFlow Server（自部署云端服务）" : "DuoFlow Server (Self-hosted)"}
                  </strong>
                  <small>
                    {isZh
                      ? "可选：接入你自己的 HTTP/VPS 服务，解锁服务端抓页、远程控制、沙箱命令与云端归档。"
                      : "Optional: connect your own HTTP/VPS backend for server fetch, remote control, sandbox, and cloud archive."}
                  </small>
                </span>
                <span className="wa-status-pill">
                  {settings.services.server.url.trim()
                    ? isZh
                      ? "已配置"
                      : "Configured"
                    : isZh
                      ? "未配置"
                      : "Not configured"}
                </span>
              </summary>
              <div className="wa-service-body">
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
                  trajectoryServerUploadEnabled={settings.agent.trajectoryServerUploadEnabled}
                  onTrajectoryServerUploadChange={(trajectoryServerUploadEnabled) => {
                    const agent = {
                      ...settingsRef.current.agent,
                      trajectoryServerUploadEnabled,
                    };
                    save({ ...settingsRef.current, agent }, persistAgent(agent));
                  }}
                  onSave={(server) => saveServices({ server })}
                  onArchiveChange={(archive) => saveServices({ archive })}
                  onRestore={applyRestoredSettings}
                />
              </div>
            </details>
            <details
              className="wa-service-block wa-service-disclosure"
              data-service-disclosure="drive"
              open={driveOpen}
              onToggle={(event) => setDriveOpen(event.currentTarget.open)}
            >
              <summary>
                <span>
                  <strong>{isZh ? "Google Drive 网盘备份" : "Google Drive Backup"}</strong>
                  <small>
                    {isZh
                      ? "可选：将配置与完整会话加密备份到个人 Google Drive（需自备 Google OAuth Client ID）。"
                      : "Optional: back up settings and full conversations to Google Drive (requires your own OAuth Client ID)."}
                  </small>
                </span>
                <span className="wa-status-pill">
                  {settings.services.drive.clientId.trim()
                    ? isZh
                      ? "已配置"
                      : "Configured"
                    : isZh
                      ? "未配置"
                      : "Not configured"}
                </span>
              </summary>
              <div className="wa-service-body">
                <DriveView
                  variant="shared"
                  settings={settings.services.drive}
                  resetSignal={formResetRevision}
                  onSave={(drive) => saveServices({ drive })}
                  onRestore={async () => {
                    applyRestoredSettings(await settingsSource.load());
                  }}
                />
              </div>
            </details>
          </div>
        </SettingsSection>
        <SettingsSection
          title={isZh ? "本机桌面助手（Native Companion）" : "Native Companion"}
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
                <strong>
                  {isZh ? "本机桌面助手（Native Companion）" : "Desktop Helper (Native Companion)"}
                </strong>
                <small>
                  {isZh
                    ? "可选：连接本机宿主程序，用于访问授权本地目录、本机语音播报与离线加密备份。"
                    : t("settings.permissions.companionDesc")}
                </small>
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
          <h2>{isZh ? "配置备份与数据管理" : "Backup & Data"}</h2>
          <p>
            {isZh
              ? "使用本地加密文件导入导出配置与会话，或管理 Agent 跨会话共享资料库。"
              : "Import or export local encrypted backups and manage Agent Shared Store items."}
          </p>
          <details>
            <summary>
              {isZh ? "管理本地加密备份与诊断" : "Manage local backups & diagnostics"}
            </summary>
            <DataSettingsView />
          </details>
          <details>
            <summary>{isZh ? "管理共享资料库（Shared Store）" : "Manage Shared Store"}</summary>
            <SharedStoreManagerView />
          </details>
        </section>
        <AboutView version={extensionVersion()} />
      </div>
    ) : null;

  const pushSettingsToast = useCallback(
    (toast: ToastInput) => {
      setToasts((current) => upsertToast(current, toast));
    },
    [setToasts],
  );
  const dismissSettingsToast = useCallback(
    (idOrKey: string) => {
      setToasts((current) => dismissToast(current, idOrKey));
    },
    [setToasts],
  );

  return (
    <SettingsToastContext.Provider value={pushSettingsToast}>
      <SettingsToastDismissContext.Provider value={dismissSettingsToast}>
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
                hasUnsavedChanges={
                  hasInvalidSettings || error !== undefined || saveState === "error"
                }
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
                      save(
                        { ...settingsRef.current, providers },
                        settingsSource.saveProvider(item),
                      );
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
                        if (ancestor.dataset.serviceDisclosure === "server") setServerOpen(true);
                        else if (ancestor.dataset.serviceDisclosure === "drive") setDriveOpen(true);
                        ancestor.open = true;
                      }
                      ancestor = ancestor.parentElement;
                    }
                    window.requestAnimationFrame(() => {
                      window.setTimeout(() => {
                        highlightTargetElement(element);
                      }, 120);
                    });
                  }}
                  searchItems={buildOptionsSearchItems({
                    t,
                    isZh,
                    jumpToSection: jumpToSettingsSection,
                    openCompanion: () => setCompanionOpen(true),
                    openServer: () => setServerOpen(true),
                    openDrive: () => setDriveOpen(true),
                  })}
                  summary={
                    optionsHydrated
                      ? buildOptionsSummary({
                          settings,
                          profile,
                          t,
                          executionModeLabel,
                          navigateToCategory,
                          jumpToSection: jumpToSettingsSection,
                        })
                      : []
                  }
                >
                  {optionsHydrated ? optionsContent : null}
                </OptionsSettingsLayout>
              )}
              <ToastViewport
                toasts={toasts}
                onDismiss={dismissSettingsToast}
                onClear={() => setToasts([])}
                placement="settings"
              />
            </div>
          </main>
        </SettingsDesignContext>
      </SettingsToastDismissContext.Provider>
    </SettingsToastContext.Provider>
  );
}
