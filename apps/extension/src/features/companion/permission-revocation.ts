import { SettingsSnapshotSchema } from "@web-assist/contracts";

interface SettingsStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

interface DisconnectableCompanion {
  disconnect(): void;
}

interface ChromePermissionRemover {
  remove(permissions: chrome.permissions.Permissions): Promise<boolean>;
}

export function companionPermissionRevoked(change: SettingsStorageChange): boolean {
  const previous = SettingsSnapshotSchema.safeParse(change.oldValue);
  if (!previous.success || !previous.data.permissions.companion.enabled) return false;
  const next = SettingsSnapshotSchema.safeParse(change.newValue);
  return !next.success || !next.data.permissions.companion.enabled;
}

export async function revokeCompanionPermission(
  companion: DisconnectableCompanion,
  permissions: ChromePermissionRemover,
): Promise<void> {
  companion.disconnect();
  await permissions.remove({ permissions: ["nativeMessaging"] });
}
