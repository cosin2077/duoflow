import {
  generateUniqueClientName,
  isGenericDefaultClientName,
} from "../../features/remote-control/client-name";
import { buildRecommendedPermissions } from "../../features/settings/permission-state";
import { SETTINGS_STORAGE_KEY, type SettingsStore, type TrustedStorageArea } from "./settings";

/**
 * On a brand-new installation (no settings record saved yet), enable high-value
 * everyday capabilities (Browser Control & Page Source, plus Enhanced Control /
 * Page Extensions when Chrome already permits userScripts) while keeping the
 * safe default `guarded` (ask-as-needed) approval mode intact, and assign a
 * unique persisted browser client name so multiple clients can be distinguished
 * on DuoFlow Server.
 *
 * Existing installations or imported profiles are never overwritten.
 */
export async function applyRecommendedInstallPermissions(options: {
  storage: Pick<TrustedStorageArea, "get">;
  settingsStore: Pick<SettingsStore, "getSnapshot" | "savePermissions">;
  checkUserScripts: () => Promise<boolean>;
  now?: () => number;
  userAgent?: string;
}): Promise<{ applied: boolean; userScriptsAvailable: boolean }> {
  const existing = await options.storage.get(SETTINGS_STORAGE_KEY);
  if (existing[SETTINGS_STORAGE_KEY] !== undefined) {
    return { applied: false, userScriptsAvailable: false };
  }
  let userScriptsAvailable = false;
  try {
    userScriptsAvailable = await options.checkUserScripts();
  } catch {
    userScriptsAvailable = false;
  }
  const current = await options.settingsStore.getSnapshot();
  const recommended = buildRecommendedPermissions(
    current.permissions,
    userScriptsAvailable,
    options.now?.() ?? Date.now(),
  );
  const nextPermissions = isGenericDefaultClientName(recommended.remoteControl.clientName)
    ? {
        ...recommended,
        remoteControl: {
          ...recommended.remoteControl,
          clientName: generateUniqueClientName(
            options.userAgent === undefined ? undefined : { userAgent: options.userAgent },
          ),
        },
      }
    : recommended;
  await options.settingsStore.savePermissions(nextPermissions);
  return { applied: true, userScriptsAvailable };
}
