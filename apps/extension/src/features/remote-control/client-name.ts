import { PRODUCT_NAME } from "@duoflow/brand";
import {
  SETTINGS_STORAGE_KEY,
  type SettingsStore,
  type TrustedStorageArea,
} from "../../platform/storage/settings";

export const DEFAULT_LEGACY_CLIENT_NAME = `${PRODUCT_NAME} Browser`;

// Unambiguous lowercase alphanumeric characters (omits 0/o/1/i/l for visual clarity).
const CLIENT_NAME_SUFFIX_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const DEFAULT_SUFFIX_LENGTH = 4;

export function isGenericDefaultClientName(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return trimmed.toLowerCase() === DEFAULT_LEGACY_CLIENT_NAME.toLowerCase();
}

export function detectClientPlatformTag(userAgent?: string): string | undefined {
  const ua = userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (!ua) return undefined;
  if (/\bCrOS\b/i.test(ua)) return "CrOS";
  if (/\bWindows\b/i.test(ua)) return "Win";
  if (/\b(Macintosh|Mac OS X)\b/i.test(ua)) return "Mac";
  if (/\bLinux\b/i.test(ua)) return "Linux";
  return undefined;
}

export function generateRandomClientSuffix(
  length = DEFAULT_SUFFIX_LENGTH,
  randomBytes?: Uint8Array,
): string {
  const bytes = randomBytes ?? new Uint8Array(length);
  if (!randomBytes) {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
  }
  let suffix = "";
  for (let i = 0; i < length; i += 1) {
    const byte = bytes[i] ?? 0;
    suffix += CLIENT_NAME_SUFFIX_ALPHABET[byte % CLIENT_NAME_SUFFIX_ALPHABET.length];
  }
  return suffix;
}

export function generateUniqueClientName(options?: {
  userAgent?: string;
  randomBytes?: Uint8Array;
  previousName?: string;
}): string {
  const platform = detectClientPlatformTag(options?.userAgent);
  const previous = options?.previousName?.trim();
  const maxAttempts = options?.randomBytes ? 1 : 5;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const suffix = generateRandomClientSuffix(DEFAULT_SUFFIX_LENGTH, options?.randomBytes);
    const tag = platform ? `${platform}-${suffix}` : suffix;
    const candidate = `${DEFAULT_LEGACY_CLIENT_NAME} · ${tag}`;
    if (!previous || candidate !== previous) {
      return candidate;
    }
  }
  const fallbackSuffix = generateRandomClientSuffix(DEFAULT_SUFFIX_LENGTH + 1);
  return `${DEFAULT_LEGACY_CLIENT_NAME} · ${platform ? `${platform}-${fallbackSuffix}` : fallbackSuffix}`;
}

/**
 * Ensures the browser installation has a persisted, unique client name instead
 * of the shared legacy `"DuoFlow Browser"` fallback. User-customized names and
 * enterprise managed-policy names are never overwritten.
 */
export async function ensurePersistentClientName(
  settingsStore: Pick<SettingsStore, "getSnapshot" | "savePermissions">,
  options?: {
    storage?: Pick<TrustedStorageArea, "get">;
    onlyIfSettingsExist?: boolean;
    userAgent?: string;
  },
): Promise<{ updated: boolean; clientName: string }> {
  if (options?.onlyIfSettingsExist && options.storage) {
    const existing = await options.storage.get(SETTINGS_STORAGE_KEY);
    if (existing[SETTINGS_STORAGE_KEY] === undefined) {
      return { updated: false, clientName: "" };
    }
  }
  const current = await settingsStore.getSnapshot();
  const currentName = current.permissions.remoteControl.clientName;
  if (!isGenericDefaultClientName(currentName)) {
    return { updated: false, clientName: currentName };
  }
  const nextName = generateUniqueClientName(
    options?.userAgent === undefined ? undefined : { userAgent: options.userAgent },
  );
  await settingsStore.savePermissions({
    ...current.permissions,
    remoteControl: {
      ...current.permissions.remoteControl,
      clientName: nextName,
    },
  });
  return { updated: true, clientName: nextName };
}
