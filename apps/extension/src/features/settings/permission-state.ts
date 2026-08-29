import type { PermissionDomain, PermissionSettings } from "@web-assist/contracts";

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
