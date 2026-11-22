export const BROWSER_OPTIONAL_PERMISSIONS: readonly chrome.runtime.ManifestPermissions[] = [
  "bookmarks",
  "history",
];
export const COMPANION_OPTIONAL_PERMISSIONS: readonly chrome.runtime.ManifestPermissions[] = [
  "nativeMessaging",
];

export interface ChromePermissionBundleStatus {
  browserDataGranted: boolean;
  companionGranted: boolean;
  userScriptsAvailable: boolean;
}

function permissionsApi(): typeof chrome.permissions | undefined {
  return typeof chrome !== "undefined" ? chrome.permissions : undefined;
}

export async function hasChromePermissions(
  permissions: readonly chrome.runtime.ManifestPermissions[],
): Promise<boolean> {
  const api = permissionsApi();
  if (!api?.contains) return true;
  try {
    return Boolean(await api.contains({ permissions: [...permissions] }));
  } catch {
    return false;
  }
}

/**
 * Requests optional browser data permissions (`bookmarks` + `history`) in a single
 * user-initiated prompt when enabling Browser Control, avoiding repeated per-tool prompts.
 */
export async function requestBrowserOptionalPermissions(): Promise<boolean> {
  const api = permissionsApi();
  if (!api?.request) return true;
  try {
    if (await hasChromePermissions(BROWSER_OPTIONAL_PERMISSIONS)) return true;
    return Boolean(await api.request({ permissions: [...BROWSER_OPTIONAL_PERMISSIONS] }));
  } catch {
    return false;
  }
}

export async function readChromePermissionOverview(): Promise<ChromePermissionBundleStatus> {
  const [browserDataGranted, companionGranted] = await Promise.all([
    hasChromePermissions(BROWSER_OPTIONAL_PERMISSIONS),
    hasChromePermissions(COMPANION_OPTIONAL_PERMISSIONS),
  ]);
  const userScriptsAvailable =
    typeof chrome !== "undefined" && typeof chrome.userScripts?.register === "function";
  return { browserDataGranted, companionGranted, userScriptsAvailable };
}
