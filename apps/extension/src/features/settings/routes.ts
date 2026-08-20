import {
  EnhancedControlSettingsSchema,
  type ProviderProfile,
  ProviderProfileSchema,
  type SettingsSnapshot,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";

export interface SettingsRouteStore {
  getSnapshot(): Promise<SettingsSnapshot>;
  saveProviderProfile(profile: ProviderProfile): Promise<unknown>;
  saveEnhancedControl(settings: unknown): Promise<unknown>;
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
    );
  return router;
}
