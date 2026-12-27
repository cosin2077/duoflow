import {
  AgentBehaviorSettingsSchema,
  type PermissionSettings,
  type ProviderProfile,
  type ProviderSiteOverride,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { type FocusEvent, type RefObject, useEffect, useRef, useState } from "react";
import { RpcClientError } from "../../platform/messaging/client";
import { deepActiveElement } from "../../platform/ui/ui-root";
import { dismissToast, type PageToast, upsertToast } from "../notifications/page-toasts";
import type { SettingsContext } from "./contracts";
import { findActiveProvider, findProviderForSite, splitProviderForSite } from "./model";
import {
  availablePermissions,
  buildRecommendedPermissions,
  type PermissionAvailability,
  type PermissionName,
  permissionUpdate,
} from "./permission-state";
import {
  isAdvancedSettingsSection,
  resolveSettingsCategory,
  type SettingsCategoryId,
} from "./settings-registry";
import type { SettingsSource } from "./source";

const emptySettings = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
});

export type SaveState = "idle" | "saving" | "saved" | "error";
type SettingsSaveScope = "全局" | "本站" | "全局与本站";

function settingsSaveScope(previous: SettingsSnapshot, next: SettingsSnapshot): SettingsSaveScope {
  const globalProjection = (settings: SettingsSnapshot) => {
    const { siteOverrides: _providerSites, ...providers } = settings.providers;
    const {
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

export function useSettingsController({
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
}: {
  settingsSource: SettingsSource;
  surface: "options" | "sidepanel";
  initialCategory?: string | undefined;
  initialSection?: string | undefined;
  initialSiteContext?: SettingsContext | undefined;
  initialTrajectoryManagerOpen: boolean;
  initialExtensionSection?: "tools" | "memory" | undefined;
  initialElementId?: string | undefined;
  initialShowAdvanced?: boolean | undefined;
  onClose?: (() => void) | undefined;
  settingsFlow: RefObject<HTMLDivElement | null>;
}) {
  const [settings, setSettings] = useState<SettingsSnapshot>(emptySettings);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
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
  const [loadedSiteContext, setLoadedSiteContext] = useState<SettingsContext>();
  const { siteKey, siteOrigin } = initialSiteContext ?? loadedSiteContext ?? {};
  const openAdvancedOnEntry =
    Boolean(initialTrajectoryManagerOpen) ||
    Boolean(initialExtensionSection) ||
    Boolean(initialShowAdvanced) ||
    Boolean(initialElementId) ||
    (initialSection !== undefined && isAdvancedSettingsSection(initialSection));
  const [showAdvanced, setShowAdvanced] = useState(openAdvancedOnEntry);
  const [hasInvalidSettings, setHasInvalidSettings] = useState(false);
  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>(() =>
    resolveSettingsCategory(initialCategory, surface),
  );
  const [permissionAvailabilityLoaded, setPermissionAvailabilityLoaded] = useState(
    () => surface === "sidepanel" || settingsSource.loadPermissionAvailability === undefined,
  );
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
    ) {
      onCloseRef.current?.();
    } else {
      setCloseConfirmation(true);
    }
  };

  useEffect(() => {
    let active = true;
    void settingsSource
      .load()
      .then((loaded) => {
        if (active) {
          setSettings(loaded);
          setSettingsLoaded(true);
          if (!showAdvancedDirty.current && !openAdvancedOnEntry) {
            setShowAdvanced(loaded.agent.showAdvancedSettings);
          }
          if (
            surface === "options" &&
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
    surface,
    initialCategory,
    initialSection,
    openAdvancedOnEntry,
  ]);

  useEffect(() => {
    if (settingsSource.subscribe === undefined) return;
    return settingsSource.subscribe((next) => {
      if (JSON.stringify(next) === JSON.stringify(settingsRef.current)) {
        return;
      }
      if (editing.current || saving.current) {
        queuedExternalSettings.current = next;
        return;
      }
      settingsRef.current = next;
      setSettings(next);
      if (!showAdvancedDirty.current && !openAdvancedOnEntry) {
        setShowAdvanced(next.agent.showAdvancedSettings);
      }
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
          if (active && current === revision) {
            setPermissionAvailability(availability);
            setPermissionAvailabilityLoaded(true);
          }
        })
        .catch(() => {
          if (active && current === revision) {
            setPermissionAvailabilityLoaded(true);
          }
        });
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
    if (!settingsLoaded || !permissionAvailabilityLoaded) return;
    const flow = settingsFlow.current;
    if (!flow) return;
    const check = () => setHasInvalidSettings(Boolean(flow.querySelector('[aria-invalid="true"]')));
    const observer = new MutationObserver(check);
    observer.observe(flow, { subtree: true, attributes: true, attributeFilter: ["aria-invalid"] });
    check();
    return () => observer.disconnect();
  }, [permissionAvailabilityLoaded, settingsFlow, settingsLoaded]);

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
        const rawFailureMessage = cause instanceof Error ? cause.message : "设置保存失败";
        const failureMessage =
          rawFailureMessage === "The RPC handler failed"
            ? "后台服务处理失败，请重试或重新加载扩展"
            : rawFailureMessage;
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
        if (savingClosePreference.current && operation === closePreferenceOperation.current) {
          setClosePreferenceError("关闭提醒偏好保存失败，请重试");
        }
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
              cause instanceof RpcClientError &&
              (cause.code === "INVALID_CONFIGURATION" || cause.code === "STALE_TARGET")
                ? cause.message
                : `${scope}配置保存失败，请重试`,
            action: {
              label: "重试",
              onClick: async () => {
                const retryFailureEpoch = saveFailureEpoch.current;
                const retryOp = retrySave();
                pendingSaves.current.add(retryOp);
                setPendingSaveCount(pendingSaves.current.size);
                saving.current = true;
                setSaveState("saving");
                setError(undefined);
                try {
                  const saved = await retryOp;
                  pendingSaves.current.delete(retryOp);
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
                  pendingSaves.current.delete(retryOp);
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

  const applyRestoredSettings = (restored: SettingsSnapshot) => {
    saveSequence.current += 1;
    latestSuccessFailureEpoch.current = saveFailureEpoch.current;
    showAdvancedDirty.current = false;
    settingsRef.current = restored;
    setSettings(restored);
    setShowAdvanced(restored.agent.showAdvancedSettings);
    setFormResetRevision((revision) => revision + 1);
    setSaveState(pendingSaves.current.size > 0 ? "saving" : "saved");
    setError(undefined);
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

  const refreshPermissionAvailability = () => {
    if (settingsSource.loadPermissionAvailability === undefined) return;
    void settingsSource
      .loadPermissionAvailability()
      .then((availability) => {
        setPermissionAvailability(availability);
      })
      .catch(() => undefined);
  };

  const enableRecommendedPermissions = () => {
    const current = settingsRef.current;
    const permissions = buildRecommendedPermissions(
      current.permissions,
      permissionAvailability.enhancedControl.available,
    );
    save({ ...current, permissions }, settingsSource.savePermissions(permissions));
  };

  const savePermission = (name: PermissionName, enabled: boolean) => {
    const current = settingsRef.current;
    const permissions: PermissionSettings = {
      ...current.permissions,
      [name]:
        name === "remoteControl"
          ? {
              ...permissionUpdate(enabled, current.permissions.remoteControl),
              clientName: current.permissions.remoteControl.clientName,
            }
          : permissionUpdate(enabled, current.permissions[name]),
    };
    save({ ...current, permissions }, settingsSource.savePermissions(permissions));
  };

  const saveChatPreference = (patch: Partial<SettingsSnapshot["agent"]>) => {
    const current = settingsRef.current;
    const agent = { ...current.agent, ...patch };
    save({ ...current, agent }, persistAgent(agent));
  };

  const saveCapabilityFlag = (patch: Partial<SettingsSnapshot["capabilities"]>) => {
    const current = settingsRef.current;
    const capabilities = { ...current.capabilities, ...patch };
    save({ ...current, capabilities }, settingsSource.saveCapabilities(capabilities));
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

  const handleFocusCapture = (event: FocusEvent<HTMLElement>) => {
    if (isSettingsEditor(event.target)) editing.current = true;
  };

  const handleBlurCapture = (event: FocusEvent<HTMLElement>) => {
    if (blurTimer.current !== undefined) window.clearTimeout(blurTimer.current);
    const blurredTarget = event.target;
    blurTimer.current = window.setTimeout(() => {
      blurTimer.current = undefined;
      // `document.activeElement` is the ShadowRoot host when settings are mounted inside the
      // extension's open Shadow DOM. Walk open roots so an editor that is still focused is not
      // overwritten by a cross-tab settings update.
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
  };

  return {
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
    saveProviderProfile: (nextProfile: ProviderProfile, options?: { clearApiKey?: boolean }) =>
      commitProvider(nextProfile, siteOverride, options),
    handleFocusCapture,
    handleBlurCapture,
  };
}
