import {
  type AgentBehaviorSettings,
  type CapabilitySettings,
  type ExtensionSettings,
  type PermissionSettings,
  type ProviderProfile,
  type ProviderSiteConfiguration,
  type ServiceSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  type ShortcutSettings,
} from "@web-assist/contracts";
import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { SETTINGS_STORAGE_KEY } from "../../platform/storage/settings";
import { legacyMemoryRevision } from "../research/legacy-memory";
import {
  type ProviderConnectionResult,
  ProviderConnectionResultSchema,
  type SettingsContext,
  SettingsContextSchema,
} from "./contracts";
import { availablePermissions, type PermissionAvailability } from "./permission-state";

export interface SettingsSource {
  countConversations(): Promise<number>;
  load(): Promise<SettingsSnapshot>;
  loadContext(): Promise<SettingsContext>;
  subscribe?(listener: (settings: SettingsSnapshot) => void): () => void;
  loadPermissionAvailability?(): Promise<PermissionAvailability>;
  testProvider(profile: ProviderProfile): Promise<ProviderConnectionResult>;
  saveProvider(
    profile: ProviderProfile,
    siteConfiguration?: ProviderSiteConfiguration,
    options?: { clearApiKey?: boolean },
  ): Promise<SettingsSnapshot>;
  savePermissions(settings: PermissionSettings): Promise<SettingsSnapshot>;
  saveAgent(
    settings: AgentBehaviorSettings,
    fields?: readonly (keyof AgentBehaviorSettings)[],
  ): Promise<SettingsSnapshot>;
  saveAgentChanges?(
    previous: AgentBehaviorSettings,
    next: AgentBehaviorSettings,
  ): Promise<SettingsSnapshot>;
  saveCapabilities(settings: CapabilitySettings): Promise<SettingsSnapshot>;
  saveShortcuts(settings: ShortcutSettings): Promise<SettingsSnapshot>;
  saveExtensions(
    settings: ExtensionSettings,
    previous?: ExtensionSettings,
  ): Promise<SettingsSnapshot>;
  saveServices(settings: ServiceSettings): Promise<SettingsSnapshot>;
}

async function callForSettings(method: string, params: unknown): Promise<SettingsSnapshot> {
  return SettingsSnapshotSchema.parse(await createChromeRpcClient().call(method, params));
}

export const chromeSettingsSource: SettingsSource = {
  countConversations: async () =>
    z
      .number()
      .int()
      .nonnegative()
      .parse(await createChromeRpcClient().call("settings.conversations.count", {})),
  load: () => callForSettings("settings.get", {}),
  loadContext: async () =>
    SettingsContextSchema.parse(await createChromeRpcClient().call("settings.context.get", {})),
  subscribe: (listener) => {
    if (typeof chrome === "undefined") return () => undefined;
    const handleChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== "local") return;
      const next = changes[SETTINGS_STORAGE_KEY]?.newValue;
      const parsed = SettingsSnapshotSchema.safeParse(next);
      if (parsed.success) listener(parsed.data);
    };
    chrome.storage.onChanged.addListener(handleChange);
    return () => chrome.storage.onChanged.removeListener(handleChange);
  },
  loadPermissionAvailability: async () => {
    let userScripts = { available: true, reason: "" };
    try {
      await chrome.userScripts.getScripts();
    } catch {
      const isZh =
        typeof chrome !== "undefined" &&
        typeof chrome.i18n?.getUILanguage === "function" &&
        chrome.i18n.getUILanguage().toLowerCase().startsWith("zh");
      userScripts = {
        available: false,
        reason: isZh
          ? "请在 Chrome 扩展详情中开启“允许用户脚本”，然后返回此处。"
          : 'Enable "Allow user scripts" in Chrome extension details, then return here.',
      };
    }
    return { ...availablePermissions, enhancedControl: userScripts, pageExtensions: userScripts };
  },
  testProvider: async (profile) =>
    ProviderConnectionResultSchema.parse(
      await createChromeRpcClient().call("settings.provider.test", { profile }),
    ),
  saveProvider: (profile, siteConfiguration, options) =>
    callForSettings("settings.provider.save", {
      profile,
      ...(siteConfiguration === undefined ? {} : { siteConfiguration }),
      ...(options?.clearApiKey ? { clearApiKey: true } : {}),
    }),
  savePermissions: (settings) => callForSettings("settings.permissions.save", { settings }),
  saveAgent: (settings, fields) =>
    callForSettings("settings.agent.save", {
      settings,
      ...(fields === undefined ? {} : { fields }),
    }),
  saveAgentChanges: (previous, next) => {
    const fields = (Object.keys(next) as (keyof AgentBehaviorSettings)[]).filter(
      (key) => JSON.stringify(previous[key]) !== JSON.stringify(next[key]),
    );
    return chromeSettingsSource.saveAgent(next, fields);
  },
  saveCapabilities: (settings) => callForSettings("settings.capabilities.save", { settings }),
  saveShortcuts: (settings) => callForSettings("settings.shortcuts.save", { settings }),
  saveExtensions: async (settings, previous) =>
    callForSettings("settings.extensions.save", {
      settings,
      ...(previous ? { expectedMemoryRevision: await legacyMemoryRevision(previous) } : {}),
    }),
  saveServices: (settings) => callForSettings("settings.services.save", { settings }),
};
