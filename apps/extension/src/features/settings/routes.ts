import {
  CapabilitySettingsSchema,
  EnhancedControlSettingsSchema,
  ExtensionSettingsSchema,
  type ProviderProfile,
  ProviderProfileSchema,
  ServiceSettingsSchema,
  ShortcutSettingsSchema,
  type SettingsSnapshot,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";

export interface SettingsRouteStore {
  getSnapshot(): Promise<SettingsSnapshot>;
  saveProviderProfile(profile: ProviderProfile): Promise<unknown>;
  saveEnhancedControl(settings: unknown): Promise<unknown>;
  saveDomain<K extends "capabilities" | "shortcuts" | "extensions" | "services">(
    domain: K,
    value: SettingsSnapshot[K],
  ): Promise<unknown>;
}

export function registerSettingsRoutes<T extends RpcRouter>(
  router: T,
  settings: SettingsRouteStore,
): T {
  router
    .register("settings.get", z.object({}).strict(), () => settings.getSnapshot())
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
    );
  return router;
}
