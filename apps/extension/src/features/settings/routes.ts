import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  domainError,
  ExtensionSettingsSchema,
  PageLayoutSettingsSchema,
  PermissionSettingsSchema,
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSiteConfiguration,
  ProviderSiteConfigurationSchema,
  ServiceSettingsSchema,
  type SettingsSnapshot,
  ShortcutSettingsSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { ProviderConnectionResult, SettingsContext } from "./contracts";

export interface SettingsRouteStore {
  getSnapshot(): Promise<SettingsSnapshot>;
  saveProviderProfile(
    profile: ProviderProfile,
    siteConfiguration?: ProviderSiteConfiguration,
    options?: { clearApiKey?: boolean },
  ): Promise<unknown>;
  savePermissions(settings: unknown): Promise<unknown>;
  saveDomain<
    K extends "agent" | "capabilities" | "shortcuts" | "extensions" | "services" | "pageLayout",
  >(
    domain: K,
    value: SettingsSnapshot[K],
    expectedMemoryRevision?: string,
    agentFields?: readonly (keyof SettingsSnapshot["agent"])[],
  ): Promise<unknown>;
}

export interface SettingsRouteServices {
  afterAgentSave?(settings: SettingsSnapshot["agent"]): Promise<void>;
  countConversations(): Promise<number>;
  testProvider(profile: ProviderProfile): Promise<ProviderConnectionResult>;
  loadContext(): Promise<SettingsContext>;
}

export function registerSettingsRoutes<T extends RpcRouter>(
  router: T,
  settings: SettingsRouteStore,
  services: SettingsRouteServices,
): T {
  router
    .register("settings.get", z.object({}).strict(), () => settings.getSnapshot())
    .register("settings.context.get", z.object({}).strict(), () => services.loadContext())
    .register("settings.conversations.count", z.object({}).strict(), () =>
      services.countConversations(),
    )
    .register(
      "settings.provider.test",
      z.object({ profile: ProviderProfileSchema }).strict(),
      ({ profile }) => services.testProvider(profile),
    )
    .register(
      "settings.provider.save",
      z
        .object({
          profile: ProviderProfileSchema,
          siteConfiguration: ProviderSiteConfigurationSchema.optional(),
          clearApiKey: z.boolean().optional(),
        })
        .strict(),
      ({ profile, siteConfiguration, clearApiKey }) =>
        clearApiKey
          ? settings.saveProviderProfile(profile, siteConfiguration, { clearApiKey })
          : settings.saveProviderProfile(profile, siteConfiguration),
    )
    .register(
      "settings.permissions.save",
      z.object({ settings: PermissionSettingsSchema }).strict(),
      ({ settings: permissions }) => settings.savePermissions(permissions),
    )
    .register(
      "settings.agent.save",
      z
        .object({
          settings: AgentBehaviorSettingsSchema,
          fields: z.array(AgentBehaviorSettingsSchema.keyof()).optional(),
        })
        .strict(),
      async ({ settings: value, fields }) => {
        const previous = await settings.getSnapshot();
        const snapshot = fields
          ? await settings.saveDomain("agent", value, undefined, fields)
          : await settings.saveDomain("agent", value);
        // Ordinary appearance/behavior saves must not depend on the Agent
        // workflow or prune conversations. Cleanup is only needed on a decrease.
        if (
          (fields === undefined || fields.includes("maxConversations")) &&
          value.maxConversations < previous.agent.maxConversations
        ) {
          try {
            await services.afterAgentSave?.(value);
          } catch {
            throw domainError(
              "INTERNAL",
              "配置已保存，但会话清理未完成；下次创建会话时会重试。",
              false,
              { settingsPersisted: true },
            );
          }
        }
        return snapshot;
      },
    )
    .register(
      "settings.capabilities.save",
      z.object({ settings: CapabilitySettingsSchema }).strict(),
      ({ settings: value }) => settings.saveDomain("capabilities", value),
    )
    .register(
      "settings.shortcuts.save",
      z.object({ settings: ShortcutSettingsSchema }).strict(),
      ({ settings: value }) => settings.saveDomain("shortcuts", value),
    )
    .register(
      "settings.extensions.save",
      z
        .object({
          settings: ExtensionSettingsSchema,
          expectedMemoryRevision: z
            .string()
            .regex(/^[a-f0-9]{64}$/u)
            .optional(),
        })
        .strict(),
      ({ settings: value, expectedMemoryRevision }) =>
        settings.saveDomain("extensions", value, expectedMemoryRevision),
    )
    .register(
      "settings.services.save",
      z.object({ settings: ServiceSettingsSchema }).strict(),
      ({ settings: value }) => settings.saveDomain("services", value),
    )
    .register(
      "settings.page-layout.save",
      z.object({ settings: PageLayoutSettingsSchema }).strict(),
      ({ settings: value }) => settings.saveDomain("pageLayout", value),
    );
  return router;
}
