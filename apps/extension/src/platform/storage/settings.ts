import {
  CapabilitySettingsSchema,
  domainError,
  type EnhancedControlSettings,
  EnhancedControlSettingsSchema,
  ExtensionSettingsSchema,
  type ProviderProfile,
  ProviderProfileSchema,
  type PublicSettingsStatus,
  ServiceSettingsSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  ShortcutSettingsSchema,
} from "@web-assist/contracts";
import type { z } from "zod";

export const SETTINGS_STORAGE_KEY = "settings.v1";
const domainSchemas = {
  capabilities: CapabilitySettingsSchema,
  shortcuts: ShortcutSettingsSchema,
  extensions: ExtensionSettingsSchema,
  services: ServiceSettingsSchema,
} as const;
type SettingsDomain = keyof typeof domainSchemas;

function preserveProviderCredentials(
  incoming: ProviderProfile,
  stored?: ProviderProfile,
): ProviderProfile {
  const apiKey = incoming.apiKey ?? stored?.apiKey;
  const customHeaders = incoming.customHeaders ?? stored?.customHeaders;
  return ProviderProfileSchema.parse({
    ...incoming,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(customHeaders === undefined ? {} : { customHeaders }),
  });
}

function defaultSettings(): SettingsSnapshot {
  return SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    enhancedControl: { enabled: false },
  });
}

export interface TrustedStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
  setAccessLevel(details: { accessLevel: chrome.storage.AccessLevel }): Promise<void>;
}

export class SettingsStore {
  constructor(
    private readonly storage: TrustedStorageArea = chrome.storage.local,
    private readonly verifyUserScripts: () => Promise<void> = async () => undefined,
  ) {}

  async restrictToTrustedContexts(): Promise<void> {
    await this.storage.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  }

  async get<T>(key: string, schema: z.ZodType<T>): Promise<T | undefined> {
    const stored = await this.storage.get(key);
    const value = stored[key];
    return value === undefined ? undefined : schema.parse(value);
  }

  async set<T>(key: string, schema: z.ZodType<T>, value: unknown): Promise<T> {
    const parsed = schema.parse(value);
    await this.storage.set({ [key]: parsed });
    return parsed;
  }

  async remove(key: string): Promise<void> {
    await this.storage.remove(key);
  }

  async getSnapshot(): Promise<SettingsSnapshot> {
    return (await this.get(SETTINGS_STORAGE_KEY, SettingsSnapshotSchema)) ?? defaultSettings();
  }

  async saveProviderProfile(input: unknown): Promise<SettingsSnapshot> {
    const incoming = ProviderProfileSchema.parse(input);
    const current = await this.getSnapshot();
    const stored = current.providers.profiles.find((profile) => profile.id === incoming.id);
    const profile = preserveProviderCredentials(incoming, stored);
    const profiles = current.providers.profiles.filter((candidate) => candidate.id !== profile.id);
    const next = SettingsSnapshotSchema.parse({
      ...current,
      providers: {
        profiles: [...profiles, profile],
        activeProfileId: profile.id,
      },
    });
    await this.set(SETTINGS_STORAGE_KEY, SettingsSnapshotSchema, next);
    return next;
  }

  async saveEnhancedControl(input: unknown): Promise<SettingsSnapshot> {
    const enhancedControl: EnhancedControlSettings = EnhancedControlSettingsSchema.parse(input);
    if (enhancedControl.enabled) {
      try {
        await this.verifyUserScripts();
      } catch {
        throw domainError(
          "INVALID_CONFIGURATION",
          "Chrome User Scripts must be enabled for Web Assist",
        );
      }
    }
    const current = await this.getSnapshot();
    const next = SettingsSnapshotSchema.parse({ ...current, enhancedControl });
    await this.set(SETTINGS_STORAGE_KEY, SettingsSnapshotSchema, next);
    return next;
  }

  async saveDomain<K extends SettingsDomain>(
    domain: K,
    input: SettingsSnapshot[K],
  ): Promise<SettingsSnapshot> {
    const value = domainSchemas[domain].parse(input);
    const current = await this.getSnapshot();
    const next = SettingsSnapshotSchema.parse({ ...current, [domain]: value });
    await this.set(SETTINGS_STORAGE_KEY, SettingsSnapshotSchema, next);
    return next;
  }

  async getPublicStatus(): Promise<PublicSettingsStatus> {
    const current = await this.getSnapshot();
    const active = current.providers.profiles.find(
      (profile) => profile.id === current.providers.activeProfileId,
    );
    return {
      providerConfigured: active !== undefined,
      ...(active === undefined ? {} : { providerName: active.name }),
      enhancedControlEnabled: current.enhancedControl.enabled,
      companionEnabled: current.services.companion.enabled,
      driveConfigured: Boolean(current.services.drive.clientId),
    };
  }

  async replaceSnapshot(input: unknown): Promise<SettingsSnapshot> {
    const incoming = SettingsSnapshotSchema.parse(input);
    const current = await this.getSnapshot();
    const snapshot = SettingsSnapshotSchema.parse({
      ...incoming,
      providers: {
        ...incoming.providers,
        profiles: incoming.providers.profiles.map((profile) =>
          preserveProviderCredentials(
            profile,
            current.providers.profiles.find((stored) => stored.id === profile.id),
          ),
        ),
      },
    });
    await this.set(SETTINGS_STORAGE_KEY, SettingsSnapshotSchema, snapshot);
    return snapshot;
  }
}
