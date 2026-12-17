import type { PermissionDomain, PermissionSettings } from "@duoflow/contracts";

export type PermissionName = keyof PermissionSettings;

export type PermissionAvailability = Record<
  PermissionName,
  { available: boolean; reason?: string }
>;

export const availablePermissions: PermissionAvailability = {
  remoteControl: { available: true },
  browserControl: { available: true },
  pageSource: { available: true },
  enhancedControl: { available: true },
  pageExtensions: { available: true },
  companion: { available: true },
};

export function permissionUpdate(enabled: boolean, current?: PermissionDomain): PermissionDomain {
  return enabled ? { ...current, enabled: true, acknowledgedAt: Date.now() } : { enabled: false };
}

export type RecommendedPermissionName =
  | "browserControl"
  | "pageSource"
  | "enhancedControl"
  | "pageExtensions";

export function missingRecommendedPermissions(
  permissions: PermissionSettings,
  userScriptsAvailable: boolean,
): RecommendedPermissionName[] {
  const missing: RecommendedPermissionName[] = [];
  if (!permissions.browserControl.enabled) missing.push("browserControl");
  if (!permissions.pageSource.enabled) missing.push("pageSource");
  if (userScriptsAvailable) {
    if (!permissions.enhancedControl.enabled) missing.push("enhancedControl");
    if (!permissions.pageExtensions.enabled) missing.push("pageExtensions");
  }
  return missing;
}

export function buildRecommendedPermissions(
  current: PermissionSettings,
  userScriptsAvailable: boolean,
  now = Date.now(),
): PermissionSettings {
  const enable = (domain: PermissionDomain): PermissionDomain =>
    domain.enabled
      ? domain
      : {
          ...domain,
          enabled: true,
          acknowledgedAt: domain.acknowledgedAt ?? now,
        };
  return {
    ...current,
    browserControl: enable(current.browserControl),
    pageSource: enable(current.pageSource),
    ...(userScriptsAvailable
      ? {
          enhancedControl: enable(current.enhancedControl),
          pageExtensions: enable(current.pageExtensions),
        }
      : {}),
  };
}

export async function openExtensionDetailsPage(): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.tabs?.create) return false;
  const extensionId = chrome.runtime?.id;
  const url = extensionId ? `chrome://extensions/?id=${extensionId}` : "chrome://extensions";
  try {
    await chrome.tabs.create({ url, active: true });
    return true;
  } catch {
    return false;
  }
}
