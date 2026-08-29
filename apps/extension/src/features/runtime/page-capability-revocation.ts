import { SettingsSnapshotSchema } from "@web-assist/contracts";

export interface SettingsStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export function pageCapabilityRevocation(change: SettingsStorageChange): {
  enhancedControl: boolean;
  pageSource: boolean;
  pageExtensions: boolean;
  runtimePlugins: boolean;
} {
  const parsed = SettingsSnapshotSchema.safeParse(change.newValue);
  if (!parsed.success) {
    return {
      enhancedControl: true,
      pageSource: true,
      pageExtensions: true,
      runtimePlugins: true,
    };
  }
  const settings = parsed.data;
  const baseEnabled = settings.permissions.enhancedControl.enabled;
  return {
    enhancedControl: !baseEnabled,
    pageSource: !settings.permissions.pageSource.enabled,
    pageExtensions: !baseEnabled || !settings.permissions.pageExtensions.enabled,
    runtimePlugins: !baseEnabled || !settings.permissions.pageExtensions.enabled,
  };
}
