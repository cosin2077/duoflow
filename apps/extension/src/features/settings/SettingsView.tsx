import { PRODUCT_NAME } from "@duoflow/brand";
import {
  AgentBehaviorSettingsSchema,
  DEFAULT_EXCLUDED_SITE_PATTERNS,
  DEFAULT_STARTER_TEMPLATES,
  type NotificationSoundMode,
  normalizeExcludedSitePattern,
  type PermissionSettings,
  type ProviderProfile,
  type ProviderSiteOverride,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type UiLocalePreference,
} from "@duoflow/contracts";
import { LOCALE_METADATA, SUPPORTED_LOCALES } from "@duoflow/i18n";
import { Check, Cpu, Plug, Settings2, Shield, Terminal, Zap } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { OptionsFocus } from "../../platform/messaging/background-handler";
import { RpcClientError } from "../../platform/messaging/client";
import { deepActiveElement } from "../../platform/ui/ui-root";
import { useSettingsEscape } from "../../platform/ui/use-managed-dialog";
import { DuoFlowIcon } from "../chat/DuoFlowIcon";
import { COMPOSER_SLASH_COMMANDS } from "../chat/slash-commands";
import { playNotificationChime } from "../notifications/notification-sound";
import {
  dismissToast,
  type PageToast,
  ToastViewport,
  upsertToast,
} from "../notifications/page-toasts";
import {
  type RuntimeTaskSource,
  type RuntimeTaskSummary,
  RuntimeTasksView,
} from "../runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../runtime/source";
import { parseAnySearchKeys } from "../search/anysearch";
import type { ServerSource } from "../server/source";
import { AboutView } from "./AboutView";
import { BrowserControlView } from "./BrowserControlView";
import { HistoryDisplayField, RunningSendModeField } from "./ChatPreferenceFields";
import { CompanionHostField } from "./CompanionHostField";
import { CompanionView } from "./CompanionView";
import { ConfigurationStatus } from "./ConfigurationStatus";
import { ConversationExportView } from "./ConversationExportView";
import { requestBrowserOptionalPermissions } from "./chrome-permissions";
import type { SettingsContext } from "./contracts";
import { DataSettingsView } from "./DataSettingsView";
import { DriveView } from "./DriveView";
import { ExtensionsView } from "./ExtensionsView";
import {
  extensionVersion,
  findActiveProvider,
  findProviderForSite,
  splitProviderForSite,
} from "./model";
import { OptionsSettingsLayout } from "./OptionsSettingsLayout";
import { PageExtensionsView } from "./PageExtensionsView";
import { PageSourceControlView } from "./PageSourceControlView";
import { PermissionSwitch, PermissionsView } from "./PermissionsView";
import { ProviderForm } from "./ProviderForm";
import {
  availablePermissions,
  type PermissionAvailability,
  type PermissionName,
  permissionUpdate,
} from "./permission-state";
import { ReferenceCommandsView } from "./ReferenceCommandsView";
import { ReflectionSettings } from "./ReflectionSettings";
import { ServerView } from "./ServerView";
import { SettingsCloseConfirmation } from "./SettingsCloseConfirmation";
import {
  SettingsDesignContext,
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "./SettingsDesign";
import { SettingsHeader } from "./SettingsHeader";
import { SettingsSelect } from "./SettingsSelect";
import { SharedStoreManagerView } from "./SharedStoreManagerView";
import { ShortcutsView } from "./ShortcutsView";
import { SidePanelSettingsLayout } from "./SidePanelSettingsLayout";
import { StarterTemplatesSettings } from "./StarterTemplatesSettings";
import referenceContentStyles from "./settings-reference-content.css?inline";
import { chromeSettingsSource, type SettingsSource } from "./source";
import { TrajectoryView } from "./TrajectoryView";

const emptySettings = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
});

const settingsCategories = [
  ["overview", "概览"],
  ["model", "模型"],
  ["agent", "Agent 与安全"],
  ["interaction", "交互"],
  ["extensions", "自定义扩展"],
  ["tasks", "任务"],
  ["services", "服务与备份"],
] as const;

const optionsCategoryDescriptions: Record<string, string> = {
  overview: "查看运行状态与关键配置，快速找到下一步。",
  model: "连接模型服务，管理搜索来源与默认能力。",
  agent: "控制页面访问、执行权限与安全边界。",
  interaction: "调整对话界面、快捷键与交互习惯。",
  extensions: "管理脚本、工具与页面扩展能力。",
  tasks: "查看任务设置与运行安排。",
  services: "连接本地服务，管理数据与备份。",
};

const categoryBySection: Record<string, (typeof settingsCategories)[number][0]> = {
  status: "overview",
  about: "overview",
  provider: "model",
  "starter-templates": "model",
  "native-provider": "model",
  capabilities: "agent",
  "native-permissions": "agent",
  "browser-control": "agent",
  appearance: "interaction",
  shortcuts: "interaction",
  "conversation-export": "interaction",
  trajectory: "interaction",
  reflections: "interaction",
  extensions: "extensions",
  "page-extensions": "extensions",
  "page-source-control": "extensions",
  runtime: "tasks",
  services: "services",
  "native-services": "services",
};

const referenceOptionsHeadings: Record<string, readonly [string, string]> = {
  agent: ["Agent 安全护栏与权限边界", "管理 Agent 的执行权限、工具能力和操作确认方式。"],
  model: ["模型与 API 推理引擎", "配置默认模型、API 密钥、自定义端点和推理参数。"],
  extensions: ["斜杠快捷指令与技能库", "查看输入 / 时可以使用的指令，管理首屏提示词模板。"],
  services: [
    "通用偏好与数据备份",
    "管理面板、快捷键和加密备份。打开高级选项可管理定时任务、轨迹与服务。",
  ],
};

const referenceCategoryBySection: Record<string, string> = {
  ...categoryBySection,
  status: "services",
  about: "services",
  "starter-templates": "extensions",
  "slash-commands": "extensions",
  "local-backup": "services",
  "extension-state": "services",
  appearance: "services",
  shortcuts: "services",
  "conversation-export": "services",
  trajectory: "services",
  reflections: "services",
  runtime: "services",
  services: "integrations",
  "native-services": "integrations",
};

const referenceAdvancedSections = new Set([
  "status",
  "about",
  "native-provider",
  "native-permissions",
  "browser-control",
  "extensions",
  "page-extensions",
  "page-source-control",
  "conversation-export",
  "trajectory",
  "reflections",
  "runtime",
]);

function referenceCategory(category: string | undefined, surface: "sidepanel" | "options") {
  if (
    category === "model" ||
    category === "agent" ||
    category === "extensions" ||
    category === "integrations"
  )
    return category;
  if (category !== undefined) return "services";
  return surface === "sidepanel" ? "model" : "agent";
}

function runtimeTaskSummaryLabel(summary: RuntimeTaskSummary): string {
  if (summary.count === 0) return "暂无定时任务";
  if (summary.enabledCount === 0) return `${summary.count} 个 · 均停用`;
  return summary.nextRunAt === null
    ? `${summary.count} 个 · ${summary.enabledCount} 个启用`
    : `${summary.count} 个 · 下次 ${new Date(summary.nextRunAt).toLocaleString()}`;
}

type SaveState = "idle" | "saving" | "saved" | "error";
type SettingsSaveScope = "全局" | "本站" | "全局与本站";

function settingsSaveScope(previous: SettingsSnapshot, next: SettingsSnapshot): SettingsSaveScope {
  const globalProjection = (settings: SettingsSnapshot) => {
    const { siteOverrides: _providerSites, ...providers } = settings.providers;
    const {
      systemPromptOverrides: _promptOverrides,
      sitePrompts: _sitePrompts,
      siteToolsRaw: _siteTools,
      siteMemory: _siteMemory,
      ...extensions
    } = settings.extensions;
    const { hostSelectionBySite: _hostSelection, ...shortcuts } = settings.shortcuts;
    return { ...settings, providers, extensions, shortcuts };
  };
  const siteProjection = (settings: SettingsSnapshot) => ({
    providerOverrides: settings.providers.siteOverrides,
    promptOverrides: settings.extensions.systemPromptOverrides,
    prompts: settings.extensions.sitePrompts,
    tools: settings.extensions.siteToolsRaw,
    memory: settings.extensions.siteMemory,
    hostSelection: settings.shortcuts.hostSelectionBySite,
  });
  const globalChanged =
    JSON.stringify(globalProjection(previous)) !== JSON.stringify(globalProjection(next));
  const siteChanged =
    JSON.stringify(siteProjection(previous)) !== JSON.stringify(siteProjection(next));
  if (globalChanged && siteChanged) return "全局与本站";
  return siteChanged ? "本站" : "全局";
}

function isSettingsEditor(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    target.matches('input,textarea,select,[role="combobox"],[contenteditable="true"]')
  );
}

export function SettingsView({
  settingsSource = chromeSettingsSource,
  serverSource,
  runtimeTaskSource = chromeRuntimeTaskSource,
  surface = "options",
  desktopOptionsLayout = false,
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
  desktopOptionsLayout?: boolean;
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
  const [settings, setSettings] = useState<SettingsSnapshot>(emptySettings);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [quickTestState, setQuickTestState] = useState<
    { kind: "idle" } | { kind: "testing" } | { kind: "ok"; latencyMs: number } | { kind: "error"; message: string }
  >({ kind: "idle" });
  const [closeConfirmation, setCloseConfirmation] = useState(false);
  const [closePreferenceError, setClosePreferenceError] = useState<string>();
  const closeAfterSave = useRef(false);
  const pendingSaves = useRef(new Set<Promise<SettingsSnapshot>>());
  const closePreferenceOperation = useRef<Promise<SettingsSnapshot> | undefined>(undefined);
  const [closeRetryAvailable, setCloseRetryAvailable] = useState(true);
  const savingClosePreference = useRef(false);
  const effectiveClose = onClose ?? (() => window.close());
  const onCloseRef = useRef(effectiveClose);
  onCloseRef.current = effectiveClose;
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [pendingSaveCount, setPendingSaveCount] = useState(0);
  const [pendingSiteDrafts, setPendingSiteDrafts] = useState({
    provider: false,
    systemPrompt: false,
  });
  const [formResetRevision, setFormResetRevision] = useState(0);
  const [error, setError] = useState<string>();
  const [toasts, setToasts] = useState<PageToast[]>([]);
  const [excludedSiteInput, setExcludedSiteInput] = useState("");
  const [loadedSiteContext, setLoadedSiteContext] = useState<SettingsContext>();
  const { siteKey, siteOrigin } = initialSiteContext ?? loadedSiteContext ?? {};
  const [companionOpen, setCompanionOpen] = useState(false);
  const referenceLayout = surface === "sidepanel" || desktopOptionsLayout;
  const openAdvancedOnEntry =
    Boolean(initialTrajectoryManagerOpen) ||
    Boolean(initialExtensionSection) ||
    (initialSection !== undefined && referenceAdvancedSections.has(initialSection));
  const [showAdvanced, setShowAdvanced] = useState(openAdvancedOnEntry);
  const [hasInvalidSettings, setHasInvalidSettings] = useState(false);
  const [activeCategory, setActiveCategory] = useState(
    referenceLayout ? referenceCategory(initialCategory, surface) : (initialCategory ?? "overview"),
  );
  const [runtimeTaskSummary, setRuntimeTaskSummary] = useState<RuntimeTaskSummary>({
    count: 0,
    enabledCount: 0,
    nextRunAt: null,
  });
  const [permissionAvailability, setPermissionAvailability] = useState<PermissionAvailability>(
    settingsSource.loadPermissionAvailability
      ? {
          ...availablePermissions,
          enhancedControl: { available: false, reason: "正在检查 Chrome 用户脚本授权…" },
          pageExtensions: { available: false, reason: "正在检查 Chrome 用户脚本授权…" },
        }
      : availablePermissions,
  );
  const saveSequence = useRef(0);
  const saveFailureEpoch = useRef(0);
  const latestSuccessFailureEpoch = useRef(0);
  const saving = useRef(false);
  const editing = useRef(false);
  const showAdvancedDirty = useRef(false);
  const userNavigatedRef = useRef(false);
  const queuedExternalSettings = useRef<SettingsSnapshot | undefined>(undefined);
  const blurTimer = useRef<number | undefined>(undefined);
  const settingsFlow = useRef<HTMLDivElement>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const settingsLoadedRef = useRef(settingsLoaded);
  settingsLoadedRef.current = settingsLoaded;
  const persistAgent = (next: SettingsSnapshot["agent"], previous = settingsRef.current.agent) =>
    settingsSource.saveAgentChanges?.(previous, next) ?? settingsSource.saveAgent(next);
  const requestClose = () => {
    if (
      settingsLoadedRef.current &&
      settingsRef.current.agent.skipSettingsCloseConfirmation &&
      pendingSaves.current.size === 0 &&
      !closePreferenceError &&
      !error &&
      !hasInvalidSettings &&
      !editing.current &&
      !pendingSiteDrafts.provider &&
      !pendingSiteDrafts.systemPrompt
    )
      onCloseRef.current?.();
    else setCloseConfirmation(true);
  };
  const closeDialogRef = useSettingsEscape((event) => {
    if (
      closeDialogRef.current?.querySelector(
        '[role="dialog"]:not([hidden]):not([aria-hidden="true"])',
      )
    )
      return;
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
    let active = true;
    void settingsSource
      .load()
      .then((loaded) => {
        if (active) {
          setSettings(loaded);
          setSettingsLoaded(true);
          if (!showAdvancedDirty.current && !openAdvancedOnEntry)
            setShowAdvanced(loaded.agent.showAdvancedSettings);
          if (
            desktopOptionsLayout &&
            initialCategory === undefined &&
            initialSection === undefined &&
            !userNavigatedRef.current &&
            !findActiveProvider(loaded)
          ) {
            setActiveCategory("model");
          }
        }
      })
      .catch(() => {
        if (active) setError("无法读取设置，请重新加载扩展");
      });
    if (initialSiteContext === undefined) {
      void settingsSource
        .loadContext()
        .then((context) => {
          if (active) setLoadedSiteContext(context);
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [
    settingsSource,
    initialSiteContext,
    desktopOptionsLayout,
    initialCategory,
    initialSection,
    openAdvancedOnEntry,
  ]);
  useEffect(() => {
    if (settingsSource.subscribe === undefined) return;
    return settingsSource.subscribe((next) => {
      if (editing.current || saving.current) {
        queuedExternalSettings.current = next;
        return;
      }
      settingsRef.current = next;
      setSettings(next);
      if (!showAdvancedDirty.current && !openAdvancedOnEntry)
        setShowAdvanced(next.agent.showAdvancedSettings);
      setFormResetRevision((revision) => revision + 1);
    });
  }, [settingsSource, openAdvancedOnEntry]);
  useEffect(
    () => () => {
      if (blurTimer.current !== undefined) window.clearTimeout(blurTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (surface === "sidepanel" || settingsSource.loadPermissionAvailability === undefined) return;
    let active = true;
    let revision = 0;
    const loadAvailability = () => {
      const current = ++revision;
      void settingsSource
        .loadPermissionAvailability?.()
        .then((availability) => {
          if (active && current === revision) setPermissionAvailability(availability);
        })
        .catch(() => undefined);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") loadAvailability();
    };
    loadAvailability();
    window.addEventListener("focus", loadAvailability);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.removeEventListener("focus", loadAvailability);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [settingsSource, surface]);
  useEffect(() => {
    if (settings.permissions.companion.enabled) setCompanionOpen(true);
  }, [settings.permissions.companion.enabled]);
  useEffect(() => {
    const flow = settingsFlow.current;
    if (!flow) return;
    const check = () => setHasInvalidSettings(Boolean(flow.querySelector('[aria-invalid="true"]')));
    const observer = new MutationObserver(check);
    observer.observe(flow, { subtree: true, attributes: true, attributeFilter: ["aria-invalid"] });
    check();
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Loading and restoring settings remounts section nodes.
  useLayoutEffect(() => {
    const flow = settingsFlow.current;
    if (!flow) return;
    for (const section of flow.querySelectorAll<HTMLElement>("[data-settings-section]")) {
      const sectionKey = section.dataset.settingsSection ?? "";
      const category = referenceLayout
        ? (referenceCategoryBySection[sectionKey] ?? "services")
        : (categoryBySection[sectionKey] ?? "services");
      section.dataset.settingsCategory = category;
      const advancedSection =
        section.dataset.settingsLevel === "advanced" ||
        (referenceLayout && referenceAdvancedSections.has(sectionKey));
      const units = [
        ...section.querySelectorAll<HTMLElement>(
          '[data-settings-level="advanced"],.wa-set-field,.wa-field,.wa-switch-line,.wa-toggle-row,.wa-runtime-task-list > li,.wa-service-block',
        ),
      ].filter(
        (unit) =>
          !unit.parentElement?.closest(".wa-set-field,.wa-field,.wa-switch-line,.wa-toggle-row"),
      );
      for (const unit of units) {
        unit.hidden = unit.dataset.settingsLevel === "advanced" && !showAdvanced;
      }
      // Full page only, conversation-export only: every one of its fields is advanced, so
      // with advanced options off it would render as a header-only empty card. Hide the
      // whole section instead. The unit selector is a heuristic; other sections contain
      // content it does not count, so a generic "all units hidden" rule would hide
      // sections that still have visible content (e.g. shortcuts).
      const allUnitsHidden = units.length > 0 && units.every((unit) => unit.hidden);
      section.hidden =
        (referenceLayout && (category !== activeCategory || (advancedSection && !showAdvanced))) ||
        (surface !== "sidepanel" && sectionKey === "conversation-export" && allUnitsHidden);
    }
    // Category navigation owns the options hierarchy; legacy group labels would duplicate it.
    for (const group of flow.querySelectorAll<HTMLElement>("[data-settings-group]")) {
      group.hidden = referenceLayout;
    }
  }, [activeCategory, formResetRevision, referenceLayout, settingsLoaded, showAdvanced, surface]);
  useEffect(() => {
    const flow = settingsFlow.current;
    if (
      !flow ||
      !settingsLoaded ||
      (!initialCategory && !initialSection && !initialExtensionSection)
    )
      return;
    const target = initialExtensionSection
      ? flow.querySelector<HTMLElement>("#wa-extension-tools")
      : flow.querySelector<HTMLElement>(
          `[data-settings-section="${initialSection ?? initialCategory}"]`,
        );
    if (surface !== "sidepanel" && typeof target?.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [initialCategory, initialExtensionSection, initialSection, settingsLoaded, surface]);

  const save = (
    optimistic: SettingsSnapshot,
    operation: Promise<SettingsSnapshot>,
    syncAdvanced = false,
    retryOperation?: () => Promise<SettingsSnapshot>,
  ) => {
    const parsed = SettingsSnapshotSchema.safeParse(optimistic);
    if (!parsed.success) {
      // Keep temporary form drafts local. Passing an invalid optimistic snapshot
      // into consumers such as the trajectory recorder would throw during render
      // and blank the entire side-panel surface.
      setSaveState("error");
      setError("设置值无效，请修正标红项后重试");
      void operation.catch(() => undefined);
      return;
    }
    const previous = settingsRef.current;
    const scope = settingsSaveScope(previous, optimistic);
    const sequence = ++saveSequence.current;
    const failureEpochAtStart = saveFailureEpoch.current;
    settingsRef.current = optimistic;
    setSettings(optimistic);
    saving.current = true;
    pendingSaves.current.add(operation);
    setPendingSaveCount(pendingSaves.current.size);
    setSaveState("saving");
    setError(undefined);
    setClosePreferenceError(undefined);
    setToasts((current) => dismissToast(current, "settings-save"));
    void operation
      .then((saved) => {
        pendingSaves.current.delete(operation);
        setPendingSaveCount(pendingSaves.current.size);
        saving.current = pendingSaves.current.size > 0;
        if (closeAfterSave.current && pendingSaves.current.size === 0) {
          closeAfterSave.current = false;
          onCloseRef.current();
        }
        if (sequence === saveSequence.current) {
          showAdvancedDirty.current = false;
          queuedExternalSettings.current = undefined;
          settingsRef.current = saved;
          setSettings(saved);
          if (syncAdvanced) setShowAdvanced(optimistic.agent.showAdvancedSettings);
          latestSuccessFailureEpoch.current = failureEpochAtStart;
          savingClosePreference.current = false;
        }
        if (pendingSaves.current.size > 0) setSaveState("saving");
        else if (latestSuccessFailureEpoch.current === saveFailureEpoch.current)
          setSaveState("saved");
        else setSaveState("error");
      })
      .catch(async (cause: unknown) => {
        pendingSaves.current.delete(operation);
        setPendingSaveCount(pendingSaves.current.size);
        saving.current = pendingSaves.current.size > 0;
        saveFailureEpoch.current += 1;
        setSaveState("error");
        const failureMessage = cause instanceof Error ? cause.message : "设置保存失败";
        setError(failureMessage);
        if (cause instanceof RpcClientError && cause.details?.settingsPersisted === true) {
          const persisted = await settingsSource
            .load()
            .catch(() => queuedExternalSettings.current ?? optimistic);
          if (sequence !== saveSequence.current) return;
          showAdvancedDirty.current = false;
          savingClosePreference.current = false;
          queuedExternalSettings.current = undefined;
          settingsRef.current = persisted;
          setSettings(persisted);
          if (syncAdvanced) setShowAdvanced(persisted.agent.showAdvancedSettings);
          setSaveState("error");
          setError(cause.message);
          setToasts((current) =>
            upsertToast(current, {
              id: `settings:${sequence}:cleanup`,
              key: "settings-save",
              kind: "warning",
              title: cause.message,
            }),
          );
          if (closeAfterSave.current && pendingSaves.current.size === 0) {
            closeAfterSave.current = false;
            onCloseRef.current();
          }
          return;
        }
        if (closeAfterSave.current || operation === closePreferenceOperation.current) {
          setCloseConfirmation(true);
          setClosePreferenceError(
            operation === closePreferenceOperation.current
              ? "关闭提醒偏好保存失败，请重试"
              : "部分配置未保存，请返回设置核对后重试",
          );
          setCloseRetryAvailable(operation === closePreferenceOperation.current);
          closeAfterSave.current = false;
        }
        if (sequence !== saveSequence.current) return;
        if (savingClosePreference.current && operation === closePreferenceOperation.current)
          setClosePreferenceError("关闭提醒偏好保存失败，请重试");
        closeAfterSave.current = false;
        savingClosePreference.current = false;
        showAdvancedDirty.current = false;
        const restored = queuedExternalSettings.current ?? previous;
        queuedExternalSettings.current = undefined;
        settingsRef.current = restored;
        setSettings(restored);
        if (syncAdvanced) setShowAdvanced(restored.agent.showAdvancedSettings);
        setFormResetRevision((revision) => revision + 1);
        setSaveState("error");
        setError(failureMessage);
        const retrySave = () => {
          if (retryOperation) return retryOperation();
          if (JSON.stringify(previous.providers) !== JSON.stringify(optimistic.providers)) {
            const changedProfile = optimistic.providers.profiles.find((candidate) => {
              const prior = previous.providers.profiles.find((item) => item.id === candidate.id);
              return JSON.stringify(prior) !== JSON.stringify(candidate);
            });
            const activeProfile = optimistic.providers.profiles.find(
              (candidate) => candidate.id === optimistic.providers.activeProfileId,
            );
            const changedSiteKey = Array.from(
              new Set([
                ...Object.keys(previous.providers.siteOverrides),
                ...Object.keys(optimistic.providers.siteOverrides),
              ]),
            ).find(
              (key) =>
                JSON.stringify(previous.providers.siteOverrides[key]) !==
                JSON.stringify(optimistic.providers.siteOverrides[key]),
            );
            const selectedProfile = changedProfile ?? activeProfile;
            if (selectedProfile) {
              const override = changedSiteKey
                ? optimistic.providers.siteOverrides[changedSiteKey]
                : undefined;
              return settingsSource.saveProvider(
                selectedProfile,
                changedSiteKey === undefined
                  ? undefined
                  : { siteKey: changedSiteKey, ...(override === undefined ? {} : { override }) },
              );
            }
          }
          if (JSON.stringify(previous.agent) !== JSON.stringify(optimistic.agent))
            return persistAgent(optimistic.agent, previous.agent);
          if (JSON.stringify(previous.capabilities) !== JSON.stringify(optimistic.capabilities))
            return settingsSource.saveCapabilities(optimistic.capabilities);
          if (JSON.stringify(previous.shortcuts) !== JSON.stringify(optimistic.shortcuts))
            return settingsSource.saveShortcuts(optimistic.shortcuts);
          if (JSON.stringify(previous.permissions) !== JSON.stringify(optimistic.permissions))
            return settingsSource.savePermissions(optimistic.permissions);
          if (JSON.stringify(previous.extensions) !== JSON.stringify(optimistic.extensions))
            return settingsSource.saveExtensions(optimistic.extensions, previous.extensions);
          if (JSON.stringify(previous.services) !== JSON.stringify(optimistic.services))
            return settingsSource.saveServices(optimistic.services);
          return settingsSource.load();
        };
        setToasts((current) =>
          upsertToast(current, {
            id: `settings:${sequence}:error`,
            key: "settings-save",
            kind: "error",
            title:
              cause instanceof RpcClientError && cause.code === "INVALID_CONFIGURATION"
                ? cause.message
                : `${scope}配置保存失败，请重试`,
            action: {
              label: "重试",
              onClick: async () => {
                const retryFailureEpoch = saveFailureEpoch.current;
                const retryOperation = retrySave();
                pendingSaves.current.add(retryOperation);
                setPendingSaveCount(pendingSaves.current.size);
                saving.current = true;
                setSaveState("saving");
                setError(undefined);
                try {
                  const saved = await retryOperation;
                  pendingSaves.current.delete(retryOperation);
                  setPendingSaveCount(pendingSaves.current.size);
                  saving.current = pendingSaves.current.size > 0;
                  settingsRef.current = saved;
                  setSettings(saved);
                  if (syncAdvanced) setShowAdvanced(saved.agent.showAdvancedSettings);
                  latestSuccessFailureEpoch.current = retryFailureEpoch;
                  if (pendingSaves.current.size > 0) setSaveState("saving");
                  else if (saveFailureEpoch.current === retryFailureEpoch) setSaveState("saved");
                  else setSaveState("error");
                } catch (retryCause) {
                  pendingSaves.current.delete(retryOperation);
                  setPendingSaveCount(pendingSaves.current.size);
                  saving.current = pendingSaves.current.size > 0;
                  saveFailureEpoch.current += 1;
                  setSaveState("error");
                  setError(retryCause instanceof Error ? retryCause.message : "设置保存失败");
                }
              },
            },
          }),
        );
      });
  };

  const rememberClosePreference = () => {
    const current = settingsRef.current;
    const agent = AgentBehaviorSettingsSchema.parse({
      ...current.agent,
      skipSettingsCloseConfirmation: true,
    });
    setClosePreferenceError(undefined);
    closeAfterSave.current = true;
    savingClosePreference.current = true;
    const operation = persistAgent(agent);
    closePreferenceOperation.current = operation;
    setCloseRetryAvailable(true);
    save({ ...current, agent }, operation);
  };

  const saveServices = (patch: Partial<SettingsSnapshot["services"]>) => {
    const current = settingsRef.current;
    const services = { ...current.services, ...patch };
    const operation = settingsSource.saveServices(services);
    save({ ...current, services }, operation);
    return operation;
  };

  const savePermission = (name: PermissionName, enabled: boolean) => {
    if (name === "browserControl" && enabled) {
      void requestBrowserOptionalPermissions();
    }
    const permissions: PermissionSettings = {
      ...settings.permissions,
      [name]:
        name === "remoteControl"
          ? {
              ...permissionUpdate(enabled, settings.permissions.remoteControl),
              clientName: settings.permissions.remoteControl.clientName,
            }
          : permissionUpdate(enabled, settings.permissions[name]),
    };
    save({ ...settings, permissions }, settingsSource.savePermissions(permissions));
  };

  const inlineSiteKey = surface === "sidepanel" ? siteKey : undefined;
  const globalProfile = findActiveProvider(settings);
  const siteOverride =
    inlineSiteKey === undefined ? undefined : settings.providers.siteOverrides[inlineSiteKey];
  const profile =
    globalProfile === undefined || inlineSiteKey === undefined
      ? globalProfile
      : findProviderForSite(settings, `https://${inlineSiteKey}/`);
  const commitProvider = (
    nextEffectiveProfile: ProviderProfile,
    nextSiteOverride: ProviderSiteOverride | undefined,
    options?: { clearApiKey?: boolean },
  ) => {
    const current = settingsRef.current;
    const activeSiteKey = inlineSiteKey;
    const currentGlobalProfile = findActiveProvider(current);
    const configuration =
      currentGlobalProfile === undefined
        ? { profile: nextEffectiveProfile }
        : splitProviderForSite(currentGlobalProfile, nextEffectiveProfile, nextSiteOverride);
    const profiles = current.providers.profiles.filter(
      (item) => item.id !== configuration.profile.id,
    );
    const siteOverrides = { ...current.providers.siteOverrides };
    const siteConfiguration =
      activeSiteKey === undefined || currentGlobalProfile === undefined
        ? undefined
        : {
            siteKey: activeSiteKey,
            ...(configuration.override === undefined ? {} : { override: configuration.override }),
          };
    if (activeSiteKey !== undefined && siteConfiguration !== undefined) {
      if (configuration.override === undefined) delete siteOverrides[activeSiteKey];
      else siteOverrides[activeSiteKey] = configuration.override;
    }
    const clearGlobalApiKey =
      options?.clearApiKey && !Object.hasOwn(configuration.override ?? {}, "apiKey");
    const persistProvider = () =>
      clearGlobalApiKey
        ? settingsSource.saveProvider(configuration.profile, siteConfiguration, {
            clearApiKey: true,
          })
        : settingsSource.saveProvider(configuration.profile, siteConfiguration);
    const operation = persistProvider();
    save(
      {
        ...current,
        providers: {
          profiles: [...profiles, configuration.profile],
          activeProfileId: configuration.profile.id,
          siteOverrides,
        },
      },
      operation,
      false,
      persistProvider,
    );
    return operation;
  };
  const saveProviderProfile = (nextProfile: ProviderProfile, options?: { clearApiKey?: boolean }) =>
    commitProvider(nextProfile, siteOverride, options);
  const { t, locale } = useI18n();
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
    setActiveCategory(referenceLayout ? referenceCategory(category, surface) : category);
    if (referenceLayout) {
      window.scrollTo({ top: 0, behavior: "instant" });
    } else {
      const section = settingsFlow.current?.querySelector<HTMLElement>(
        `[data-settings-category="${category}"]`,
      );
      section?.scrollIntoView?.({ block: "start", behavior: "instant" });
    }
  };
  const jumpToSettingsSection = (category: string, sectionId: string) => {
    userNavigatedRef.current = true;
    setActiveCategory(referenceLayout ? referenceCategory(category, surface) : category);
    if (referenceLayout && referenceAdvancedSections.has(sectionId) && !showAdvanced) {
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
  const updateAdvanced = (showAdvancedSettings: boolean) => {
    showAdvancedDirty.current = true;
    setShowAdvanced(showAdvancedSettings);
    const agent = AgentBehaviorSettingsSchema.parse({
      ...settingsRef.current.agent,
      showAdvancedSettings,
    });
    save({ ...settingsRef.current, agent }, persistAgent(agent), true);
  };
  const isZh = locale.toLowerCase().startsWith("zh");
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
  const localizedHeadings: Record<string, readonly [string, string]> = {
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
  const [referenceTitle, referenceDescription] = localizedHeadings[activeCategory] ??
    referenceOptionsHeadings[activeCategory] ?? [
      t("common.settings"),
      `管理 ${PRODUCT_NAME} 的配置。`,
    ];
  const executionModeLabel =
    settings.agent.executionMode === "read_only"
      ? t("permission.readOnly")
      : settings.agent.executionMode === "autonomous"
        ? t("permission.autonomous")
        : t("permission.guarded");
  const shortcutsContent = (
    <ShortcutsView
      settings={settings.shortcuts}
      agent={settings.agent}
      resetSignal={formResetRevision}
      {...(inlineSiteKey === undefined ? {} : { siteKey: inlineSiteKey })}
      onSave={(shortcuts) =>
        save({ ...settings, shortcuts }, settingsSource.saveShortcuts(shortcuts))
      }
      onAgentChange={(agent) => {
        const next = agent;
        save({ ...settings, agent: next }, persistAgent(next));
      }}
    />
  );
  const saveChatPreference = (patch: Partial<SettingsSnapshot["agent"]>) => {
    const current = settingsRef.current;
    const agent = { ...current.agent, ...patch };
    save({ ...current, agent }, persistAgent(agent));
  };
  const generalPreferenceSwitches = (
    <>
      <SettingsRow
        title={t("settings.language.label")}
        description={t("settings.language.description")}
      >
        <SettingsSelect
          id="wa-ui-locale"
          ariaLabel={t("settings.language.label")}
          triggerClassName="wa-set-select"
          value={settings.agent.uiLocale}
          disabled={!settingsLoaded}
          onChange={(value) => saveChatPreference({ uiLocale: value as UiLocalePreference })}
          options={[
            { value: "system", label: t("settings.language.system") },
            ...SUPPORTED_LOCALES.map((code) => ({
              value: code,
              label: LOCALE_METADATA[code].nativeLabel,
            })),
          ]}
        />
      </SettingsRow>
      <SettingsSwitchRow
        id="wa-desktop-notifications"
        label={t("settings.general.desktopNotifications")}
        description={t("settings.general.desktopNotificationsDesc")}
        checked={settings.agent.desktopNotifications}
        disabled={!settingsLoaded}
        onChange={(desktopNotifications) => saveChatPreference({ desktopNotifications })}
      />
      <SettingsRow
        title={t("settings.general.notificationSound")}
        description={t("settings.general.notificationSoundDesc")}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <SettingsSelect
            id="wa-notification-sound"
            ariaLabel={t("settings.general.notificationSound")}
            value={settings.agent.notificationSound}
            disabled={!settingsLoaded}
            onChange={(value) =>
              saveChatPreference({ notificationSound: value as NotificationSoundMode })
            }
            options={[
              { value: "off", label: t("settings.general.notificationSoundOff") },
              {
                value: "background_only",
                label: t("settings.general.notificationSoundBackground"),
              },
              { value: "always", label: t("settings.general.notificationSoundAlways") },
            ]}
          />
          <button
            type="button"
            className="wa-btn wa-btn-secondary wa-btn-sm"
            style={{ whiteSpace: "nowrap", flexShrink: 0 }}
            disabled={!settingsLoaded || settings.agent.notificationSound === "off"}
            onClick={() => void playNotificationChime("completed")}
          >
            {t("settings.general.notificationSoundTest")}
          </button>
        </div>
      </SettingsRow>
      <SettingsSwitchRow
        id="wa-auto-tab-group"
        label={t("settings.general.autoTabGroup")}
        description={t("settings.general.autoTabGroupDesc", { product: PRODUCT_NAME })}
        checked={settings.agent.autoTabGroup}
        disabled={!settingsLoaded}
        onChange={(autoTabGroup) => saveChatPreference({ autoTabGroup })}
      />
      <SettingsSwitchRow
        id="wa-extension-enabled"
        label={t("settings.general.enableProduct", { product: PRODUCT_NAME })}
        description={
          settings.agent.extensionEnabled
            ? t("settings.general.enableProductOn")
            : t("settings.general.enableProductOff")
        }
        checked={settings.agent.extensionEnabled}
        disabled={!settingsLoaded}
        onChange={(extensionEnabled) => saveChatPreference({ extensionEnabled })}
      />
      <SettingsSwitchRow
        label={t("settings.general.fab")}
        description={
          settings.agent.extensionEnabled
            ? t("settings.general.fabDesc")
            : t("settings.general.fabDescPaused", { product: PRODUCT_NAME })
        }
        checked={settings.agent.extensionEnabled && settings.agent.fabEnabled}
        disabled={!settingsLoaded || !settings.agent.extensionEnabled}
        onChange={(fabEnabled) => saveChatPreference({ fabEnabled })}
      />
    </>
  );
  const pageContextAndExclusionSettings = (
    <>
      <SettingsSwitchRow
        label={t("settings.general.attachPage")}
        description={t("settings.general.attachPageDesc")}
        checked={settings.agent.attachActivePageByDefault}
        disabled={!settingsLoaded}
        onChange={(attachActivePageByDefault) => saveChatPreference({ attachActivePageByDefault })}
      />
      <SettingsSwitchRow
        label={
          isZh
            ? "捕获页面接口正文（Hook fetch / XHR）"
            : "Capture page fetch / XHR bodies (MAIN-world hook)"
        }
        description={
          isZh
            ? "默认开启（已自动跳过下方排除名单），供 network_log 读取接口请求与响应正文。关闭后浏览网页时不劫持原生 fetch/XHR（后台仍零痕迹记录 URL 与状态码），刷新页面后生效。"
            : "On by default (excluded sites are skipped automatically) so network_log can read request/response bodies. Turn off to keep host-page fetch/XHR untouched (background webRequest still observes HTTP metadata invisibly; reload page to apply)."
        }
        checked={settings.agent.pageNetworkHookEnabled}
        disabled={!settingsLoaded}
        onChange={(pageNetworkHookEnabled) => saveChatPreference({ pageNetworkHookEnabled })}
      />
      <SettingsField
        id="wa-excluded-site-input"
        label={
          isZh
            ? "敏感网站排除名单（不注入页面脚本）"
            : "Excluded sites (no page script injection)"
        }
        help={
          isZh
            ? "命中名单的域名不会注入悬浮球、内容脚本或网络/控制台钩子。支持精确域名（example.com）或通配子域（*.example.com）。"
            : "Matching domains receive no FAB, content scripts, or MAIN-world hooks. Supports exact hosts (example.com) or wildcard subdomains (*.example.com)."
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", width: "100%" }}>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <input
              id="wa-excluded-site-input"
              type="text"
              className="wa-input"
              style={{ flex: "1 1 180px", minWidth: "160px" }}
              value={excludedSiteInput}
              disabled={!settingsLoaded}
              placeholder={isZh ? "如 *.bank.com 或 exam.example.com" : "e.g. *.bank.com"}
              onChange={(event) => setExcludedSiteInput(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                const normalized = normalizeExcludedSitePattern(excludedSiteInput);
                if (!normalized) return;
                if (!settings.agent.excludedSitePatterns.includes(normalized)) {
                  saveChatPreference({
                    excludedSitePatterns: [...settings.agent.excludedSitePatterns, normalized],
                  });
                }
                setExcludedSiteInput("");
              }}
            />
            <button
              type="button"
              className="wa-btn wa-btn-secondary"
              disabled={!settingsLoaded || !normalizeExcludedSitePattern(excludedSiteInput)}
              onClick={() => {
                const normalized = normalizeExcludedSitePattern(excludedSiteInput);
                if (!normalized) return;
                if (!settings.agent.excludedSitePatterns.includes(normalized)) {
                  saveChatPreference({
                    excludedSitePatterns: [...settings.agent.excludedSitePatterns, normalized],
                  });
                }
                setExcludedSiteInput("");
              }}
            >
              {isZh ? "添加" : "Add"}
            </button>
            <button
              type="button"
              className="wa-btn wa-btn-ghost"
              disabled={!settingsLoaded}
              onClick={() =>
                saveChatPreference({
                  excludedSitePatterns: [...DEFAULT_EXCLUDED_SITE_PATTERNS],
                })
              }
            >
              {isZh ? "恢复默认" : "Reset defaults"}
            </button>
          </div>
          {settings.agent.excludedSitePatterns.length > 0 ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {settings.agent.excludedSitePatterns.map((pattern) => (
                <span
                  key={pattern}
                  className="wa-status-pill"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    fontFamily: "var(--wa-font-mono)",
                  }}
                >
                  <span>{pattern}</span>
                  <button
                    type="button"
                    aria-label={isZh ? `移除 ${pattern}` : `Remove ${pattern}`}
                    disabled={!settingsLoaded}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "inherit",
                      cursor: "pointer",
                      padding: "0 2px",
                      lineHeight: 1,
                    }}
                    onClick={() =>
                      saveChatPreference({
                        excludedSitePatterns: settings.agent.excludedSitePatterns.filter(
                          (item) => item !== pattern,
                        ),
                      })
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <span style={{ fontSize: "12px", color: "var(--wa-ink-soft)" }}>
              {isZh ? "当前未配置排除站点。" : "No excluded sites configured."}
            </span>
          )}
        </div>
      </SettingsField>
    </>
  );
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
  const quickExecutionModeId = useId();
  const providerProtocolLabel =
    profile?.kind === "anthropic"
      ? "Anthropic"
      : profile?.kind === "gemini"
        ? "Gemini"
        : profile?.kind === "openai-responses"
          ? t("settings.protocol.openaiResponses")
          : profile
            ? t("settings.protocol.openaiCompatible")
            : t("settings.protocol.unconfigured");
  const formatProtocolLabel = (kind: ProviderProfile["kind"]) =>
    kind === "anthropic"
      ? "Anthropic"
      : kind === "gemini"
        ? "Gemini"
        : kind === "openai-responses"
          ? t("settings.protocol.openaiResponses")
          : t("settings.protocol.openaiCompatible");
  const saveCapabilityFlag = (patch: Partial<SettingsSnapshot["capabilities"]>) => {
    const capabilities = { ...settingsRef.current.capabilities, ...patch };
    save({ ...settingsRef.current, capabilities }, settingsSource.saveCapabilities(capabilities));
  };
  const runQuickProviderTest = async () => {
    if (!profile || quickTestState.kind === "testing") return;
    setQuickTestState({ kind: "testing" });
    try {
      const result = await settingsSource.testProvider(profile);
      setQuickTestState({ kind: "ok", latencyMs: result.latencyMs });
    } catch (cause: unknown) {
      const reason = cause instanceof Error && cause.message.trim() ? cause.message.trim() : "请求失败";
      setQuickTestState({ kind: "error", message: reason });
    }
  };
  const formatCompactTokens = (value: number) =>
    value >= 1_000_000
      ? `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`
      : `${Math.round(value / 1_000)}K`;
  const quickSearchSummary = (() => {
    const search = settings.services.search;
    if (search.provider === "anysearch") {
      const count = parseAnySearchKeys(search.apiKey).keys.length;
      return count > 0 ? `AnySearch · ${count} Key` : t("settings.summaryUnconfigured");
    }
    if (search.provider === "searxng") {
      return search.endpoint.trim() ? "SearXNG · 已配置" : t("settings.summaryUnconfigured");
    }
    if (search.apiKey.trim()) {
      return `${search.provider === "tavily" ? "Tavily" : "Brave"} · 已配置`;
    }
    return t("settings.summaryUnconfigured");
  })();
  const quickAuxModelsSummary = (() => {
    const parts: string[] = [];
    if (profile?.visionModel.trim()) parts.push(`视觉：${profile.visionModel.trim()}`);
    if (profile?.translationModel.trim()) parts.push(`翻译：${profile.translationModel.trim()}`);
    return parts.length > 0 ? parts.join(" · ") : "默认跟随主模型";
  })();
  const quickPromptSummary = (() => {
    const hasGlobal = settings.extensions.systemPrompt.trim().length > 0;
    const siteCount = new Set([
      ...Object.entries(settings.extensions.systemPromptOverrides)
        .filter(([, value]) => value.trim().length > 0)
        .map(([key]) => key),
      ...Object.entries(settings.extensions.sitePrompts)
        .filter(([, value]) => value.trim().length > 0)
        .map(([key]) => key),
    ]).size;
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
  const quickSettingsContent = {
    model: (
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
                  <span>{t("settings.quick.configureModel")}</span>
                  <span aria-hidden="true">›</span>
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
                  description={formatProtocolLabel(item.kind)}
                  onClick={() => {
                    if (isActive || !settingsLoaded) return;
                    setQuickTestState({ kind: "idle" });
                    const providers = { ...settingsRef.current.providers, activeProfileId: item.id };
                    save(
                      { ...settingsRef.current, providers },
                      settingsSource.saveProvider(item),
                    );
                  }}
                >
                  {isActive ? (
                    <span className="wa-quick-profile-check" aria-label={t("composer.modelDefaultTag")}>
                      <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                    </span>
                  ) : null}
                </SettingsRow>
              );
            })}
          </SettingsGroup>
        ) : null}
        <SettingsGroup title="扩展服务与参数">
          <SettingsRow
            title="联网搜索"
            description={quickSearchSummary}
            onClick={openSettingsAt("model")}
          />
          <SettingsRow
            title="视觉与翻译模型"
            description={quickAuxModelsSummary}
            onClick={openSettingsAt("model")}
          />
          {profile ? (
            <SettingsRow
              title="上下文与输出上限"
              description={
                profile.maxOutputTokens !== undefined
                  ? `${formatCompactTokens(profile.contextWindow)} 上下文 · ${formatCompactTokens(profile.maxOutputTokens)} 最大输出`
                  : `${formatCompactTokens(profile.contextWindow)} 上下文 · 默认最大输出`
              }
              onClick={openSettingsAt("model")}
            />
          ) : null}
        </SettingsGroup>
      </>
    ),
    agent: (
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
                      if (
                        value === "autonomous" &&
                        settingsRef.current.agent.executionMode !== "autonomous" &&
                        !window.confirm(t("settings.quick.autonomousConfirm"))
                      ) {
                        return;
                      }
                      saveChatPreference({ executionMode: value });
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
              if (
                fullAccessEnabled &&
                !window.confirm(t("settings.permissions.fullAccessConfirm"))
              ) {
                return;
              }
              saveChatPreference({ fullAccessEnabled });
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
              saveCapabilityFlag({ agentOperationPointerEnabled })
            }
          />
          <SettingsSwitchRow
            label={t("settings.permissions.crossTabAutoRun")}
            description={t("settings.permissions.crossTabAutoRunDesc")}
            checked={settings.agent.crossTabAutoRun}
            disabled={!settingsLoaded}
            onChange={(crossTabAutoRun) => saveChatPreference({ crossTabAutoRun })}
          />
          <SettingsSwitchRow
            label={t("settings.permissions.domTools")}
            description={t("settings.permissions.domToolsDesc")}
            checked={settings.capabilities.domToolsEnabled}
            disabled={!settingsLoaded}
            onChange={(domToolsEnabled) => saveCapabilityFlag({ domToolsEnabled })}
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
    ),
    extensions: (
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
            onChange={(reasoningBankEnabled) => saveChatPreference({ reasoningBankEnabled })}
          />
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
    ),
    services: (
      <>
        <SettingsGroup title={t("settings.quick.displayGroup")}>
          <SettingsSwitchRow
            label={t("settings.quick.showUsage")}
            description={t("settings.quick.showUsageDesc")}
            checked={settings.capabilities.showUsageStats}
            disabled={!settingsLoaded}
            onChange={(showUsageStats) => saveCapabilityFlag({ showUsageStats })}
          />
        </SettingsGroup>
        <SettingsGroup title={t("settings.quick.chatPrefsGroup")} section="quick-chat">
          {settingsLoaded ? (
            <>
              <RunningSendModeField
                value={settings.agent.runningSendMode}
                onChange={(runningSendMode) => saveChatPreference({ runningSendMode })}
              />
              <HistoryDisplayField
                value={settings.agent.historyDisplayMode}
                onChange={(historyDisplayMode) => saveChatPreference({ historyDisplayMode })}
              />
            </>
          ) : null}
        </SettingsGroup>
        <SettingsGroup title={t("settings.general.title")}>
          {generalPreferenceSwitches}
          <SettingsRow
            title={t("settings.quick.shortcutsAutomationBackup")}
            onClick={openSettingsAt("general")}
          />
        </SettingsGroup>
      </>
    ),
  }[activeCategory];
  const settingsContent = (
    <div className="wa-settings-flow" ref={settingsFlow}>
      <header className="wa-settings-group" data-settings-group="basic">
        <h2>基础</h2>
        <small>先把模型配好、选好外观，就可以开始使用。</small>
      </header>
      {surface !== "sidepanel" ? (
        <ConfigurationStatus
          settings={settings}
          loaded={settingsLoaded}
          onNavigate={navigateToCategory}
        />
      ) : null}
      <section
        className="wa-settings-section"
        aria-labelledby={referenceLayout ? undefined : "provider-title"}
        aria-label={referenceLayout ? "推理服务商" : undefined}
        data-settings-section="provider"
      >
        {!referenceLayout && (
          <header className="wa-section-heading">
            <DuoFlowIcon name="cube" aria-hidden="true" />
            <h2 id="provider-title">模型与 API</h2>
            <span className={profile ? "wa-status-pill is-ready" : "wa-status-pill"}>
              {profile ? "已配置" : "未配置"}
            </span>
          </header>
        )}
        {settingsLoaded ? (
          <ProviderForm
            referenceLayout={referenceLayout}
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
            onAgentChange={(agent) => {
              const next = agent;
              save({ ...settings, agent: next }, persistAgent(next));
            }}
            onSave={(nextProfile, options) => {
              return saveProviderProfile(nextProfile, options);
            }}
          />
        ) : (
          <p className="wa-settings-loading">正在读取模型配置…</p>
        )}
      </section>
      {referenceLayout && <ReferenceCommandsView />}
      {referenceLayout ? (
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
      ) : null}
      <header className="wa-settings-group" data-settings-group="behavior">
        <h2>行为</h2>
        <small>权限、快捷键与任务执行方式。</small>
      </header>
      <PermissionsView
        capabilities={settings.capabilities}
        permissions={settings.permissions}
        agent={settings.agent}
        enhancedControlAvailability={permissionAvailability.enhancedControl}
        onCapabilitiesChange={(capabilities) =>
          save({ ...settings, capabilities }, settingsSource.saveCapabilities(capabilities))
        }
        onPermissionChange={savePermission}
        onAgentChange={(agent) => {
          const next = agent;
          save({ ...settings, agent: next }, persistAgent(next));
        }}
      />
      {referenceLayout ? (
        <section data-settings-section="extension-state" className="wa-ref-general">
          <SettingsGroup title={t("settings.general.title")}>
            {generalPreferenceSwitches}
            {pageContextAndExclusionSettings}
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
              {shortcutsContent}
            </details>
          </SettingsGroup>
        </section>
      ) : (
        <div className="wa-general-preferences" data-settings-category="interaction">
          <SettingsGroup title={t("settings.general.title")}>
            <SettingsRow
              title={t("settings.language.label")}
              description={t("settings.language.description")}
            >
              <SettingsSelect
                id="wa-ui-locale-compact"
                ariaLabel={t("settings.language.label")}
                triggerClassName="wa-set-select"
                value={settings.agent.uiLocale}
                disabled={!settingsLoaded}
                onChange={(value) => saveChatPreference({ uiLocale: value as UiLocalePreference })}
                options={[
                  { value: "system", label: t("settings.language.system") },
                  ...SUPPORTED_LOCALES.map((code) => ({
                    value: code,
                    label: LOCALE_METADATA[code].nativeLabel,
                  })),
                ]}
              />
            </SettingsRow>
            <SettingsSwitchRow
              id="wa-desktop-notifications"
              label={t("settings.general.desktopNotifications")}
              description={t("settings.general.desktopNotificationsDesc")}
              checked={settings.agent.desktopNotifications}
              disabled={!settingsLoaded}
              onChange={(desktopNotifications) => saveChatPreference({ desktopNotifications })}
            />
            <SettingsRow
              title={t("settings.general.notificationSound")}
              description={t("settings.general.notificationSoundDesc")}
            >
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <SettingsSelect
                  id="wa-notification-sound-full"
                  ariaLabel={t("settings.general.notificationSound")}
                  value={settings.agent.notificationSound}
                  disabled={!settingsLoaded}
                  onChange={(value) =>
                    saveChatPreference({ notificationSound: value as NotificationSoundMode })
                  }
                  options={[
                    { value: "off", label: t("settings.general.notificationSoundOff") },
                    {
                      value: "background_only",
                      label: t("settings.general.notificationSoundBackground"),
                    },
                    { value: "always", label: t("settings.general.notificationSoundAlways") },
                  ]}
                />
                <button
                  type="button"
                  className="wa-btn wa-btn-secondary wa-btn-sm"
                  style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                  disabled={!settingsLoaded || settings.agent.notificationSound === "off"}
                  onClick={() => void playNotificationChime("completed")}
                >
                  {t("settings.general.notificationSoundTest")}
                </button>
              </div>
            </SettingsRow>
            <SettingsSwitchRow
              id="wa-auto-tab-group-full"
              label={t("settings.general.autoTabGroup")}
              description={t("settings.general.autoTabGroupDesc", { product: PRODUCT_NAME })}
              checked={settings.agent.autoTabGroup}
              disabled={!settingsLoaded}
              onChange={(autoTabGroup) => saveChatPreference({ autoTabGroup })}
            />
            <SettingsSwitchRow
              label={t("settings.general.fab")}
              description={
                settings.agent.extensionEnabled
                  ? t("settings.general.fabDesc")
                  : t("settings.general.fabDescPaused", { product: PRODUCT_NAME })
              }
              checked={settings.agent.extensionEnabled && settings.agent.fabEnabled}
              disabled={!settingsLoaded || !settings.agent.extensionEnabled}
              onChange={(fabEnabled) => saveChatPreference({ fabEnabled })}
            />
            {pageContextAndExclusionSettings}
          </SettingsGroup>
        </div>
      )}
      {!referenceLayout && shortcutsContent}
      <ConversationExportView
        agent={settings.agent}
        onAgentChange={(agent) => {
          const next = agent;
          save({ ...settingsRef.current, agent: next }, persistAgent(next));
        }}
      />
      <ReflectionSettings />
      <SettingsSection
        className="wa-settings-section"
        aria-labelledby="runtime-title"
        data-settings-section="runtime"
        title={isZh ? "定时任务" : "Scheduled tasks"}
        heading={
          <header className="wa-section-heading">
            <DuoFlowIcon name="clock" aria-hidden="true" />
            <h2 id="runtime-title">{isZh ? "定时任务" : "Scheduled tasks"}</h2>
            <span className="wa-status-pill">{runtimeTaskSummaryLabel(runtimeTaskSummary)}</span>
          </header>
        }
      >
        {surface === "sidepanel" && runtimeTaskSummary.count === 0 ? (
          <p className="wa-set-empty-row">{isZh ? "暂无定时任务" : "No scheduled tasks"}</p>
        ) : null}
        <RuntimeTasksView source={runtimeTaskSource} onSummaryChange={setRuntimeTaskSummary} />
        <div className="wa-info-band wa-runtime-help">
          <DuoFlowIcon name="messageSquare" aria-hidden="true" />
          <span>
            {surface === "sidepanel" ? (
              isZh ? (
                "任务随网页运行，浏览器重开后按策略补偿。"
              ) : (
                "Tasks run with matching pages and catch up per policy after browser restart."
              )
            ) : isZh ? (
              <>
                任务由 Runtime 插件或页面 API
                创建；浏览器关闭且没有匹配页面时不会后台执行，重新打开后按任务策略补偿。
              </>
            ) : (
              <>
                Tasks are created by runtime plugins or page APIs; they do not run in the background
                when the browser is closed with no matching page, and catch up per policy when
                reopened.
              </>
            )}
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
      <header className="wa-settings-group" data-settings-group="advanced">
        <h2>{isZh ? "高级" : "Advanced"}</h2>
        <small>
          {isZh
            ? "自定义扩展、服务与诊断选项；默认设置已经够用。"
            : "Custom extensions, services, and diagnostics; defaults work for most users."}
        </small>
      </header>
      <TrajectoryView
        settings={settings}
        {...(initialTrajectoryConversationId === undefined
          ? {}
          : { initialConversationId: initialTrajectoryConversationId })}
        initialManagerOpen={initialTrajectoryManagerOpen}
        onAgentChange={(agent) => {
          const next = agent;
          save({ ...settingsRef.current, agent: next }, persistAgent(next));
        }}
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
              <DuoFlowIcon name="server" aria-hidden="true" />
              <h2 id="services-title">{isZh ? "服务与备份" : "Services & Backup"}</h2>
            </header>
            {desktopOptionsLayout ? (
              <p className="wa-section-description">
                {isZh
                  ? "管理 Server、Drive 与本地备份。"
                  : "Manage Server, Google Drive, and local backups."}
              </p>
            ) : null}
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
            onRestore={(restored) => {
              saveSequence.current += 1;
              latestSuccessFailureEpoch.current = saveFailureEpoch.current;
              showAdvancedDirty.current = false;
              settingsRef.current = restored;
              setSettings(restored);
              setShowAdvanced(restored.agent.showAdvancedSettings);
              setFormResetRevision((revision) => revision + 1);
              setSaveState(pendingSaves.current.size > 0 ? "saving" : "saved");
              setError(undefined);
            }}
          />
          <DriveView
            variant="shared"
            settings={settings.services.drive}
            resetSignal={formResetRevision}
            onSave={(drive) => saveServices({ drive })}
            onRestore={async () => {
              const restored = await settingsSource.load();
              saveSequence.current += 1;
              latestSuccessFailureEpoch.current = saveFailureEpoch.current;
              showAdvancedDirty.current = false;
              settingsRef.current = restored;
              setSettings(restored);
              setShowAdvanced(restored.agent.showAdvancedSettings);
              setFormResetRevision((revision) => revision + 1);
              setSaveState(pendingSaves.current.size > 0 ? "saving" : "saved");
              setError(undefined);
            }}
          />
          <SharedStoreManagerView />
          {surface === "sidepanel" ? <AboutView version={extensionVersion()} /> : null}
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
        {surface === "sidepanel" ? (
          <>
            <SettingsGroup title="Native Companion">
              <PermissionSwitch
                label="Native Companion"
                description={t("settings.permissions.companionDescShort")}
                permission={settings.permissions.companion}
                availability={permissionAvailability.companion}
                onChange={(enabled) => savePermission("companion", enabled)}
              />
              <CompanionHostField
                settings={settings.services.companion}
                resetSignal={formResetRevision}
                onSave={(companion) => saveServices({ companion })}
              />
              <CompanionView
                hostName={settings.services.companion.hostName}
                enabled={settings.permissions.companion.enabled}
              />
            </SettingsGroup>
            <DriveView
              settings={settings.services.drive}
              resetSignal={formResetRevision}
              onSave={(drive) => saveServices({ drive })}
            />
            {!referenceLayout && <DataSettingsView />}
          </>
        ) : (
          <>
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
            {!referenceLayout && <DataSettingsView />}
          </>
        )}
      </SettingsSection>
      {referenceLayout && (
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
      )}
      {surface !== "sidepanel" ? <AboutView version={extensionVersion()} /> : null}
    </div>
  );
  return (
    <SettingsDesignContext value={surface === "sidepanel"}>
      <main
        ref={closeDialogRef}
        className={`wa-surface wa-settings-view wa-settings-${surface === "options" && !desktopOptionsLayout ? "full" : surface}${desktopOptionsLayout ? " wa-settings-options" : ""}`}
        data-settings-density="medium"
        data-settings-reference={referenceLayout ? "" : undefined}
        onFocusCapture={(event) => {
          if (isSettingsEditor(event.target)) editing.current = true;
        }}
        onBlurCapture={(event) => {
          if (blurTimer.current !== undefined) window.clearTimeout(blurTimer.current);
          const blurredTarget = event.target;
          blurTimer.current = window.setTimeout(() => {
            blurTimer.current = undefined;
            // `document.activeElement` is the ShadowRoot host when settings are
            // mounted inside the extension's open Shadow DOM. Walk through the
            // open roots so an editor that is still focused is not overwritten
            // by a cross-tab settings update.
            const activeElement = deepActiveElement(document);
            if (
              isSettingsEditor(activeElement) &&
              settingsFlow.current?.contains(activeElement) &&
              activeElement !== blurredTarget
            ) {
              return;
            }
            editing.current = false;
            const queued = queuedExternalSettings.current;
            if (queued === undefined || saving.current) return;
            queuedExternalSettings.current = undefined;
            settingsRef.current = queued;
            setSettings(queued);
            setFormResetRevision((revision) => revision + 1);
          }, 0);
        }}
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
        {referenceLayout && <style>{referenceContentStyles}</style>}
        <div className="wa-settings-card">
          <SettingsHeader
            reference={desktopOptionsLayout}
            theme={settingsLoaded ? settings.agent.uiTheme : undefined}
            onThemeChange={(uiTheme) => saveChatPreference({ uiTheme })}
            version={extensionVersion()}
            surface={surface}
            {...(desktopOptionsLayout
              ? { onClose: requestClose }
              : onClose === undefined
                ? {}
                : { onClose })}
            {...(surface === "options" ? { saveStatus } : {})}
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
              onCategory={setActiveCategory}
              version={extensionVersion()}
              onAskAgentConfig={onAskAgentConfig}
              onOpenFullSettings={
                onOpenFullSettings ? () => onOpenFullSettings(fullSettingsFocus) : undefined
              }
              onBackToWorkbench={requestClose}
              onError={reportOpenSettingsError}
            >
              {quickSettingsContent}
            </SidePanelSettingsLayout>
          ) : desktopOptionsLayout ? (
            <OptionsSettingsLayout
              categories={localizedCategories}
              category={activeCategory}
              onCategory={navigateToCategory}
              title={referenceTitle}
              description={referenceDescription}
              showAdvancedControl
              showAdvanced={showAdvanced}
              advancedCount={
                [...referenceAdvancedSections].filter(
                  (section) =>
                    (referenceCategoryBySection[section] ?? "services") === activeCategory,
                ).length
              }
              onAdvanced={updateAdvanced}
              resolveSectionCategoryLabel={(sectionId) => {
                const categoryKey = referenceCategoryBySection[sectionId] ?? "services";
                return (
                  localizedCategories.find((cat) => cat.key === categoryKey)?.label ??
                  t("settings.cat.services")
                );
              }}
              onSelectSearchElement={(sectionId, element) => {
                const categoryKey = referenceCategoryBySection[sectionId] ?? "services";
                if (sectionId === "native-services") setCompanionOpen(true);
                userNavigatedRef.current = true;
                setActiveCategory(
                  referenceLayout ? referenceCategory(categoryKey, surface) : categoryKey,
                );
                const needsAdvanced =
                  referenceAdvancedSections.has(sectionId) ||
                  element.closest('[data-settings-level="advanced"]') !== null;
                if (referenceLayout && needsAdvanced && !showAdvanced) {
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
              searchItems={[
                {
                  id: "model",
                  label: t("settings.cat.model"),
                  categoryLabel: t("settings.cat.model"),
                  keywords: [
                    "model",
                    "api",
                    "key",
                    "provider",
                    "openai",
                    "anthropic",
                    "claude",
                    "gemini",
                    "deepseek",
                    "openrouter",
                    "ollama",
                    "baseurl",
                    "endpoint",
                    "preset",
                    "protocol",
                    "模型",
                    "密钥",
                    "预设",
                    "端点",
                    "接口",
                    "协议",
                  ],
                  onSelect: () => jumpToSettingsSection("model", "provider"),
                },
                {
                  id: "web-search",
                  label: isZh ? "联网搜索源" : "Web search provider",
                  categoryLabel: t("settings.cat.model"),
                  keywords: [
                    "search",
                    "web search",
                    "tavily",
                    "brave",
                    "serper",
                    "anysearch",
                    "搜索",
                    "联网",
                    "搜索引擎",
                    "搜索源",
                    "搜索密钥",
                  ],
                  onSelect: () => jumpToSettingsSection("model", "provider"),
                },
                {
                  id: "starter-templates",
                  label: isZh ? "快速开始模板" : "Quick start templates",
                  categoryLabel: t("settings.cat.extensions"),
                  keywords: ["starter", "template", "quick start", "快速开始", "模板", "开场白"],
                  onSelect: () => jumpToSettingsSection("extensions", "starter-templates"),
                },
                {
                  id: "safety",
                  label: isZh ? "执行模式与完全权限" : "Execution mode & full access",
                  categoryLabel: t("settings.cat.agent"),
                  keywords: [
                    "execution",
                    "mode",
                    "permission",
                    "safety",
                    "approval",
                    "guarded",
                    "autonomous",
                    "read only",
                    "full access",
                    "权限",
                    "安全",
                    "确认",
                    "按需确认",
                    "只读",
                    "自动执行",
                    "完全权限",
                  ],
                  onSelect: () => jumpToSettingsSection("agent", "capabilities"),
                },
                {
                  id: "capabilities-matrix",
                  label: isZh
                    ? "工具权限矩阵（DOM / run_js / 自动续跑 / 操作指针）"
                    : "Tool matrix (DOM / run_js / Auto Steering / Pointer)",
                  categoryLabel: t("settings.cat.agent"),
                  keywords: [
                    "dom",
                    "run_js",
                    "userscript",
                    "auto steering",
                    "resume",
                    "cross tab",
                    "pointer",
                    "cursor",
                    "pace",
                    "usage",
                    "token",
                    "lesson",
                    "自动续跑",
                    "操作指针",
                    "演示速度",
                    "用量",
                    "跨标签",
                    "修改页面",
                    "失败总结",
                  ],
                  onSelect: () => jumpToSettingsSection("agent", "capabilities"),
                },
                {
                  id: "browser-control",
                  label: isZh
                    ? "浏览器控制（标签页与调试器）"
                    : "Browser control (tabs & debugger)",
                  categoryLabel: t("settings.cat.agent"),
                  keywords: [
                    "browser",
                    "debugger",
                    "tab",
                    "window",
                    "浏览器控制",
                    "调试器",
                    "标签页管理",
                  ],
                  onSelect: () => jumpToSettingsSection("agent", "native-permissions"),
                },
                {
                  id: "page-source",
                  label: isZh ? "页面源码与 CSS 覆盖" : "Page source & CSS overlay",
                  categoryLabel: t("settings.cat.extensions"),
                  keywords: [
                    "page source",
                    "source",
                    "html",
                    "css",
                    "overlay",
                    "页面源码",
                    "源码",
                    "样式覆盖",
                  ],
                  onSelect: () => jumpToSettingsSection("extensions", "page-source"),
                },
                {
                  id: "page-extensions",
                  label: isZh ? "页面扩展与用户脚本" : "Page extensions & user scripts",
                  categoryLabel: t("settings.cat.extensions"),
                  keywords: [
                    "page extension",
                    "userscript",
                    "chrome",
                    "native",
                    "页面扩展",
                    "用户脚本",
                    "原生授权",
                  ],
                  onSelect: () => jumpToSettingsSection("extensions", "page-extensions"),
                },
                {
                  id: "slash-commands",
                  label: isZh ? "内置 Slash 斜杠指令" : "Built-in Slash commands",
                  categoryLabel: t("settings.cat.extensions"),
                  keywords: ["slash", "command", "research", "斜杠", "指令", "命令"],
                  onSelect: () => jumpToSettingsSection("extensions", "slash-commands"),
                },
                {
                  id: "custom-extensions",
                  label: isZh
                    ? "自定义工具、技能、提示词与记忆"
                    : "Custom tools, skills, prompts & memory",
                  categoryLabel: t("settings.cat.extensions"),
                  keywords: [
                    "tool",
                    "custom tool",
                    "skill",
                    "prompt",
                    "system prompt",
                    "memory",
                    "script",
                    "hook",
                    "lifecycle",
                    "automation",
                    "工具",
                    "自定义工具",
                    "技能",
                    "提示词",
                    "系统提示词",
                    "记忆",
                    "脚本",
                    "钩子",
                    "生命周期",
                    "自动化",
                  ],
                  onSelect: () => jumpToSettingsSection("extensions", "extensions"),
                },
                {
                  id: "language-theme",
                  label: isZh ? "界面语言与外观主题" : "Interface language & theme",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "language",
                    "locale",
                    "i18n",
                    "english",
                    "theme",
                    "dark",
                    "light",
                    "appearance",
                    "中文",
                    "英文",
                    "语言",
                    "主题",
                    "深色",
                    "暗色",
                    "浅色",
                    "外观",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "extension-state"),
                },
                {
                  id: "notifications",
                  label: isZh ? "桌面通知与提示音" : "Desktop notifications & sound",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "notification",
                    "desktop",
                    "alert",
                    "sound",
                    "audio",
                    "chime",
                    "test",
                    "通知",
                    "提醒",
                    "桌面通知",
                    "提示音",
                    "声音",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "extension-state"),
                },
                {
                  id: "auto-tab-group",
                  label: t("settings.general.autoTabGroup"),
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "tab group",
                    "auto tab group",
                    "group",
                    "tab",
                    "标签页",
                    "标签页组",
                    "自动分组",
                    "紫色分组",
                    "分组",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "extension-state"),
                },
                {
                  id: "fab-and-enable",
                  label: isZh
                    ? "扩展开关、悬浮按钮与默认附带当前页"
                    : "Extension toggle, page button & attach page",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "enable",
                    "pause",
                    "fab",
                    "floating",
                    "status button",
                    "attach page",
                    "启用",
                    "暂停",
                    "悬浮按钮",
                    "状态按钮",
                    "附带当前页",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "extension-state"),
                },
                {
                  id: "page-network-hook",
                  label: isZh
                    ? "捕获页面接口正文（Hook fetch / XHR）"
                    : "Capture page fetch / XHR bodies",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "fetch",
                    "xhr",
                    "hook",
                    "network",
                    "network_log",
                    "body",
                    "main world",
                    "捕获",
                    "接口正文",
                    "网络钩子",
                    "劫持",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "extension-state"),
                },
                {
                  id: "excluded-sites",
                  label: isZh
                    ? "敏感网站排除名单（不注入页面脚本）"
                    : "Excluded sites (no page script injection)",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "excluded",
                    "exclude",
                    "excluded sites",
                    "site",
                    "domain",
                    "blocklist",
                    "blacklist",
                    "whitelist",
                    "sensitive",
                    "injection",
                    "排除站点",
                    "排除名单",
                    "敏感网站",
                    "排除域名",
                    "黑名单",
                    "白名单",
                    "不注入",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "extension-state"),
                },
                {
                  id: "shortcuts",
                  label: t("settings.general.editShortcuts"),
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "shortcut",
                    "hotkey",
                    "keyboard",
                    "highlight",
                    "annotation",
                    "capture",
                    "快捷键",
                    "标注",
                    "高亮",
                    "截图",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "extension-state"),
                },
                {
                  id: "chat-export",
                  label: isZh ? "对话发送模式与导出格式" : "Chat send mode & export format",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "queue",
                    "steer",
                    "send",
                    "export",
                    "markdown",
                    "json",
                    "trace",
                    "attachment",
                    "发送",
                    "排队",
                    "插话",
                    "导出",
                    "会话导出",
                    "附件",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "conversation-export"),
                },
                {
                  id: "reflection",
                  label: isZh ? "反思记录" : "Reflection logs",
                  categoryLabel: t("settings.cat.services"),
                  keywords: ["reflection", "lesson", "log", "反思", "反思记录", "经验"],
                  onSelect: () => jumpToSettingsSection("services", "reflection"),
                },
                {
                  id: "runtime",
                  label: isZh ? "定时任务" : "Scheduled tasks",
                  categoryLabel: t("settings.cat.services"),
                  keywords: ["schedule", "cron", "task", "runtime", "定时", "定时任务", "任务"],
                  onSelect: () => jumpToSettingsSection("services", "runtime"),
                },
                {
                  id: "trajectory",
                  label: isZh ? "会话执行记录（执行轨迹）" : "Execution trajectory logs",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "trajectory",
                    "trace",
                    "record",
                    "history",
                    "retention",
                    "storage",
                    "执行轨迹",
                    "执行记录",
                    "会话执行记录",
                    "轨迹",
                    "日志",
                    "保留时间",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "trajectory"),
                },
                {
                  id: "backup",
                  label: isZh ? "本地配置备份与恢复" : "Local backup & restore",
                  categoryLabel: t("settings.cat.services"),
                  keywords: [
                    "backup",
                    "local backup",
                    "export",
                    "import",
                    "restore",
                    "merge",
                    "replace",
                    "diagnostic",
                    "passphrase",
                    "data",
                    "备份",
                    "本地备份",
                    "配置迁移",
                    "导出",
                    "导入",
                    "恢复",
                    "合并",
                    "覆盖",
                    "诊断",
                  ],
                  onSelect: () => jumpToSettingsSection("services", "local-backup"),
                },
                {
                  id: "about",
                  label: isZh ? "关于与版本信息" : "About & version",
                  categoryLabel: t("settings.cat.services"),
                  keywords: ["about", "version", "build", "commit", "关于", "版本", "版本号"],
                  onSelect: () => jumpToSettingsSection("services", "about"),
                },
                {
                  id: "server",
                  label: isZh ? "DuoFlow Server 本地/远程服务" : "DuoFlow Server (HTTP)",
                  categoryLabel: isZh ? "服务与集成" : "Integrations",
                  keywords: [
                    "server",
                    "http",
                    "url",
                    "token",
                    "auth",
                    "bearer",
                    "basic",
                    "vps",
                    "duoflow-server",
                    "服务",
                    "本地服务",
                    "服务器",
                    "地址",
                    "令牌",
                    "鉴权",
                  ],
                  onSelect: () => jumpToSettingsSection("integrations", "services"),
                },
                {
                  id: "cloud-sync",
                  label: isZh ? "云端加密配置同步与快照管理" : "Cloud config sync & backups",
                  categoryLabel: isZh ? "服务与集成" : "Integrations",
                  keywords: [
                    "cloud",
                    "sync",
                    "config sync",
                    "snapshot",
                    "backup",
                    "prune",
                    "delete",
                    "restore",
                    "云端",
                    "云端同步",
                    "云端备份",
                    "加密同步",
                    "快照",
                    "清理旧备份",
                    "管理备份",
                    "一键上传",
                    "一键还原",
                  ],
                  onSelect: () => jumpToSettingsSection("integrations", "services"),
                },
                {
                  id: "archive-v5",
                  label: isZh ? "Archive v5 自动归档备份" : "Archive v5 auto backup",
                  categoryLabel: isZh ? "服务与集成" : "Integrations",
                  keywords: ["archive", "auto backup", "v5", "归档", "自动归档", "会话备份"],
                  onSelect: () => jumpToSettingsSection("integrations", "services"),
                },
                {
                  id: "remote-control",
                  label: isZh ? "远程控制（Remote Control）" : "Remote Control",
                  categoryLabel: isZh ? "服务与集成" : "Integrations",
                  keywords: [
                    "remote",
                    "remote control",
                    "client",
                    "device",
                    "远程",
                    "远程控制",
                    "设备名称",
                  ],
                  onSelect: () => jumpToSettingsSection("integrations", "services"),
                },
                {
                  id: "google-drive",
                  label: isZh ? "Google Drive 云备份" : "Google Drive backup",
                  categoryLabel: isZh ? "服务与集成" : "Integrations",
                  keywords: ["drive", "google drive", "oauth", "client id", "谷歌", "云盘", "网盘"],
                  onSelect: () => jumpToSettingsSection("integrations", "services"),
                },
                {
                  id: "shared-store",
                  label: isZh ? "共享资料库（Shared Store）" : "Shared Store",
                  categoryLabel: isZh ? "服务与集成" : "Integrations",
                  keywords: [
                    "shared",
                    "shared store",
                    "knowledge",
                    "file",
                    "共享",
                    "共享资料",
                    "资料库",
                  ],
                  onSelect: () => jumpToSettingsSection("integrations", "services"),
                },
                {
                  id: "native-companion",
                  label: isZh ? "Native Companion 本机宿主" : "Native Companion host",
                  categoryLabel: isZh ? "服务与集成" : "Integrations",
                  keywords: [
                    "companion",
                    "native",
                    "native messaging",
                    "com.duoflow.companion",
                    "host",
                    "tts",
                    "local",
                    "伴侣",
                    "本机宿主",
                    "本地能力",
                  ],
                  onSelect: () => {
                    setCompanionOpen(true);
                    jumpToSettingsSection("integrations", "native-services");
                  },
                },
              ]}
              summary={(() => {
                const protocolLabel =
                  profile?.kind === "anthropic"
                    ? "Anthropic"
                    : profile?.kind === "gemini"
                      ? "Gemini"
                      : profile?.kind === "openai-responses"
                        ? t("settings.protocol.openaiResponses")
                        : profile?.kind === "openai-compatible"
                          ? t("settings.protocol.openaiCompatible")
                          : undefined;
                const search = settings.services.search;
                const searchSummary = (() => {
                  if (search.provider === "anysearch") {
                    const count = parseAnySearchKeys(search.apiKey).keys.length;
                    return count > 0
                      ? { text: `AnySearch · ${count} Key`, configured: true }
                      : { text: t("settings.summaryUnconfigured"), configured: false };
                  }
                  if (search.provider === "searxng") {
                    return search.endpoint.trim()
                      ? { text: "SearXNG", configured: true }
                      : { text: t("settings.summaryUnconfigured"), configured: false };
                  }
                  if (search.apiKey.trim()) {
                    return {
                      text: search.provider === "tavily" ? "Tavily" : "Brave",
                      configured: true,
                    };
                  }
                  return { text: t("settings.summaryUnconfigured"), configured: false };
                })();
                const localeSummary =
                  settings.agent.uiLocale === "system"
                    ? t("settings.language.system")
                    : LOCALE_METADATA[settings.agent.uiLocale].nativeLabel;
                return [
                  {
                    label: t("settings.summaryStatus"),
                    value: settings.agent.extensionEnabled
                      ? t("settings.summaryRunning")
                      : t("settings.summaryPaused"),
                    tone: settings.agent.extensionEnabled
                      ? ("success" as const)
                      : ("warning" as const),
                    onClick: () => navigateToCategory("services"),
                  },
                  {
                    label: t("settings.summaryMode"),
                    value: executionModeLabel,
                    tone: "accent" as const,
                    onClick: () => navigateToCategory("agent"),
                  },
                  {
                    label: t("settings.summaryModel"),
                    value: profile?.model ?? t("settings.summaryUnconfigured"),
                    mono: true,
                    tone: profile?.model ? ("neutral" as const) : ("warning" as const),
                    title: profile?.model,
                    onClick: () => navigateToCategory("model"),
                  },
                  ...(protocolLabel
                    ? [
                        {
                          label: t("settings.summaryProtocol"),
                          value: protocolLabel,
                          onClick: () => navigateToCategory("model"),
                        },
                      ]
                    : []),
                  {
                    label: t("settings.summarySearch"),
                    value: searchSummary.text,
                    tone: searchSummary.configured ? ("neutral" as const) : ("muted" as const),
                    onClick: () => navigateToCategory("model"),
                  },
                  {
                    label: t("settings.summaryLanguage"),
                    value: localeSummary,
                    onClick: () => jumpToSettingsSection("services", "extension-state"),
                  },
                  {
                    label: t("settings.summaryCommands"),
                    value: t("settings.summaryCount", { count: COMPOSER_SLASH_COMMANDS.length }),
                    mono: true,
                    onClick: () => navigateToCategory("extensions"),
                  },
                  {
                    label: t("settings.summaryVersion"),
                    value: `v${extensionVersion()}`,
                    mono: true,
                    tone: "muted" as const,
                    onClick: () => navigateToCategory("services"),
                  },
                ];
              })()}
            >
              {settingsContent}
            </OptionsSettingsLayout>
          ) : (
            <div className="wa-settings-body">
              <div className="wa-options-layout">
                <aside className="wa-settings-discovery" aria-label="设置导航">
                  <div className="wa-options-nav-heading" aria-hidden="true">
                    <span>设置中心</span>
                    <small>按类别浏览</small>
                  </div>
                  <nav className="wa-settings-category-nav" aria-label="设置分类">
                    {settingsCategories.map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-current={activeCategory === key ? "true" : "false"}
                        onClick={() => navigateToCategory(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </nav>
                  <section className="wa-options-nav-summary" aria-label="当前配置摘要">
                    <strong>当前配置</strong>
                    <div>
                      <span>执行模式</span>
                      <span>
                        {settings.agent.executionMode === "read_only"
                          ? "只读"
                          : settings.agent.executionMode === "autonomous"
                            ? "自动执行"
                            : "按需确认"}
                      </span>
                    </div>
                    <div>
                      <span>默认模型</span>
                      <span title={profile?.model ?? "未配置"}>{profile?.model ?? "未配置"}</span>
                    </div>
                    <div>
                      <span>扩展状态</span>
                      <span>{settings.agent.extensionEnabled ? "运行中" : "已暂停"}</span>
                    </div>
                  </section>
                  <small className="wa-options-nav-hint" aria-hidden="true">
                    左右滑动查看更多分类
                  </small>
                </aside>
                <div className="wa-options-content">
                  <header className="wa-options-page-heading">
                    <span className="wa-options-page-eyebrow">
                      {PRODUCT_NAME.toUpperCase()} / SETTINGS
                    </span>
                    <h2>{settingsCategories.find(([key]) => key === activeCategory)?.[1]}</h2>
                    <p>{optionsCategoryDescriptions[activeCategory]}</p>
                  </header>
                  <div className="wa-settings-toolbar">
                    <label className="wa-settings-advanced-control">
                      <input
                        type="checkbox"
                        aria-label="显示高级选项"
                        checked={showAdvanced}
                        onChange={(event) => updateAdvanced(event.currentTarget.checked)}
                      />
                      <span>显示高级</span>
                    </label>
                  </div>
                  <section
                    className="wa-settings-card wa-extension-master-card"
                    aria-label={`${PRODUCT_NAME} 运行状态`}
                    data-enabled={settings.agent.extensionEnabled ? "true" : "false"}
                  >
                    <div
                      className="wa-capability-row wa-extension-master"
                      data-enabled={settings.agent.extensionEnabled ? "true" : "false"}
                    >
                      <span className="wa-extension-master-mark" aria-hidden="true">
                        <DuoFlowIcon name="sparkles" />
                      </span>
                      <label className="wa-capability-copy" htmlFor="wa-extension-enabled">
                        <strong>
                          {settings.agent.extensionEnabled
                            ? `${PRODUCT_NAME} 已启用`
                            : `${PRODUCT_NAME} 已暂停`}
                          <span className="wa-extension-master-status" aria-hidden="true">
                            {settings.agent.extensionEnabled ? "运行中" : "已暂停"}
                          </span>
                        </strong>
                        <span>
                          {settings.agent.extensionEnabled
                            ? "页面助手与快捷键已开启。"
                            : "已暂停：不注入页面、不响应快捷键。"}
                        </span>
                      </label>
                      <label className="wa-switch" htmlFor="wa-extension-enabled">
                        <input
                          id="wa-extension-enabled"
                          type="checkbox"
                          role="switch"
                          aria-label={`启用 ${PRODUCT_NAME}`}
                          aria-checked={settings.agent.extensionEnabled}
                          checked={settings.agent.extensionEnabled}
                          onChange={(event) => {
                            const agent = AgentBehaviorSettingsSchema.parse({
                              ...settingsRef.current.agent,
                              extensionEnabled: event.currentTarget.checked,
                            });
                            save({ ...settingsRef.current, agent }, persistAgent(agent));
                          }}
                        />
                        <span className="wa-switch-track" aria-hidden="true" />
                      </label>
                    </div>
                  </section>
                  {settingsContent}
                </div>
              </div>
            </div>
          )}
        </div>
      </main>
    </SettingsDesignContext>
  );
}
