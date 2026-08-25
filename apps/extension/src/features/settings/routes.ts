import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  EnhancedControlSettingsSchema,
  ExtensionSettingsSchema,
  PageLayoutSettingsSchema,
  type ProviderProfile,
  ProviderProfileSchema,
  ServiceSettingsSchema,
  type SettingsSnapshot,
  ShortcutSettingsSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { ProviderConnectionResult, SettingsContext } from "./contracts";

export interface SettingsRouteStore {
  getSnapshot(): Promise<SettingsSnapshot>;
  saveProviderProfile(profile: ProviderProfile): Promise<unknown>;
  saveEnhancedControl(settings: unknown): Promise<unknown>;
  saveDomain<
    K extends "agent" | "capabilities" | "shortcuts" | "extensions" | "services" | "pageLayout",
  >(domain: K, value: SettingsSnapshot[K]): Promise<unknown>;
}

export interface SettingsRouteServices {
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
    .register(
      "settings.provider.test",
      z.object({ profile: ProviderProfileSchema }).strict(),
      ({ profile }) => services.testProvider(profile),
    )
    .register(
      "settings.provider.save",
      z.object({ profile: ProviderProfileSchema }).strict(),
      ({ profile }) => settings.saveProviderProfile(profile),
    )
    .register(
      "settings.enhanced.save",
      z.object({ settings: EnhancedControlSettingsSchema }).strict(),
      ({ settings: enhancedControl }) => settings.saveEnhancedControl(enhancedControl),
    )
    .register(
      "settings.agent.save",
      z.object({ settings: AgentBehaviorSettingsSchema }).strict(),
      ({ settings: value }) => settings.saveDomain("agent", value),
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
      z.object({ settings: ExtensionSettingsSchema }).strict(),
      ({ settings: value }) => settings.saveDomain("extensions", value),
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
