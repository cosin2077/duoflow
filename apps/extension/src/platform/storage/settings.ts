import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  domainError,
  ExtensionSettingsSchema,
  PageLayoutSettingsSchema,
  type PermissionDomain,
  type PermissionSettings,
  PermissionSettingsSchema,
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSiteConfiguration,
  ProviderSiteOverrideSchema,
  type PublicSettingsStatus,
  type ServerSettings,
  ServiceSettingsSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  ShortcutSettingsSchema,
} from "@duoflow/contracts";
import type { z } from "zod";
import {
  legacyMemoryRevision,
  reconcileLegacyMemorySettings,
} from "../../features/research/legacy-memory";
import {
  applyPublicSettingsPatch,
  PublicSettingsPatchSchema,
  type PublicSettingsSnapshot,
  projectPublicSettings,
} from "../../features/settings/public";
import { preserveLocalProviderSecrets, sameProviderOrigin } from "./provider-secrets";

export const SETTINGS_STORAGE_KEY = "settings.v1";

function withPermissionAcknowledgement(domain: PermissionDomain): PermissionDomain {
  return domain.enabled && domain.acknowledgedAt === undefined
    ? { ...domain, acknowledgedAt: 0 }
    : domain;
}

/** Old imports can store an enabled permission without the acknowledgement the schema now requires. */
export function repairPermissionAcknowledgements(snapshot: SettingsSnapshot): SettingsSnapshot {
  const permissions = snapshot.permissions;
  return {
    ...snapshot,
    permissions: {
      ...permissions,
      remoteControl: {
        ...withPermissionAcknowledgement(permissions.remoteControl),
        clientName: permissions.remoteControl.clientName,
      },
      browserControl: withPermissionAcknowledgement(permissions.browserControl),
      pageSource: withPermissionAcknowledgement(permissions.pageSource),
      enhancedControl: withPermissionAcknowledgement(permissions.enhancedControl),
      pageExtensions: withPermissionAcknowledgement(permissions.pageExtensions),
      companion: withPermissionAcknowledgement(permissions.companion),
    },
  };
}
const domainSchemas = {
  agent: AgentBehaviorSettingsSchema,
  capabilities: CapabilitySettingsSchema,
  shortcuts: ShortcutSettingsSchema,
  extensions: ExtensionSettingsSchema,
  services: ServiceSettingsSchema,
  pageLayout: PageLayoutSettingsSchema,
} as const;
type SettingsDomain = keyof typeof domainSchemas;

export async function remoteControlConnectionFingerprint(server: ServerSettings): Promise<string> {
  const identity = JSON.stringify({
    url: server.url,
    authMode: server.authMode,
    username: server.username,
    password: server.password,
    token: server.token,
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function preserveProviderCredentials(
  incoming: ProviderProfile,
  stored?: ProviderProfile,
  options: { clearApiKey?: boolean } = {},
): ProviderProfile {
  const inheritStored =
    stored !== undefined && sameProviderOrigin(incoming.baseUrl, stored.baseUrl);
  const apiKey = options.clearApiKey
    ? undefined
    : (incoming.apiKey ?? (inheritStored ? stored.apiKey : undefined));
  const customHeaders =
    incoming.customHeaders ?? (inheritStored ? stored.customHeaders : undefined);
  const profile: Record<string, unknown> = { ...incoming };
  if (options.clearApiKey) delete profile.apiKey;
  else if (apiKey === undefined) delete profile.apiKey;
  else profile.apiKey = apiKey;
  if (customHeaders === undefined) delete profile.customHeaders;
  else profile.customHeaders = customHeaders;
  return ProviderProfileSchema.parse({
    ...profile,
  });
}

function defaultSettings(): SettingsSnapshot {
  return SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
  });
}

export interface TrustedStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
  setAccessLevel(details: { accessLevel: chrome.storage.AccessLevel }): Promise<void>;
}

export class SettingsStore {
  private snapshotWrites: Promise<void> = Promise.resolve();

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
    const stored = await this.storage.get(SETTINGS_STORAGE_KEY);
    const value = stored[SETTINGS_STORAGE_KEY];
    if (value === undefined) return defaultSettings();
    const parsed = SettingsSnapshotSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    const repaired = SettingsSnapshotSchema.safeParse(
      repairPermissionAcknowledgements(value as SettingsSnapshot),
    );
    if (!repaired.success) throw parsed.error;
    // Persist the repaired copy so later strict reads do not throw again.
    // acknowledgedAt 0 marks a legacy enable, distinct from a UI acknowledgement.
    await this.set(SETTINGS_STORAGE_KEY, SettingsSnapshotSchema, repaired.data);
    return repaired.data;
  }

  private updateSnapshot(
    update: (current: SettingsSnapshot) => SettingsSnapshot | Promise<SettingsSnapshot>,
    beforeCommit?: () => Promise<void>,
  ): Promise<SettingsSnapshot> {
    const operation = this.snapshotWrites.then(async () => {
      const current = await this.getSnapshot();
      const proposed = SettingsSnapshotSchema.parse(await update(current));
      const next = SettingsSnapshotSchema.parse({
        ...proposed,
        extensions:
          (await legacyMemoryRevision(current.extensions)) ===
          (await legacyMemoryRevision(proposed.extensions))
            ? proposed.extensions
            : await reconcileLegacyMemorySettings(proposed.extensions),
      });
      await beforeCommit?.();
      await this.set(SETTINGS_STORAGE_KEY, SettingsSnapshotSchema, next);
      return next;
    });
    this.snapshotWrites = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async updateSnapshotForAgentConfig(
    update: (current: SettingsSnapshot) => SettingsSnapshot | Promise<SettingsSnapshot>,
    beforeCommit?: () => Promise<void>,
  ): Promise<SettingsSnapshot> {
    return this.updateSnapshot(update, beforeCommit);
  }

  async saveProviderProfile(
    input: unknown,
    siteConfiguration?: ProviderSiteConfiguration,
    options: { clearApiKey?: boolean } = {},
  ): Promise<SettingsSnapshot> {
    const incoming = ProviderProfileSchema.parse(input);
    const siteKey = siteConfiguration?.siteKey.trim();
    if (siteConfiguration !== undefined && !siteKey) {
      throw domainError("INVALID_CONFIGURATION", "Provider site key is required");
    }
    const override =
      siteConfiguration?.override === undefined
        ? undefined
        : ProviderSiteOverrideSchema.parse(siteConfiguration.override);
    return this.updateSnapshot((current) => {
      const stored = current.providers.profiles.find((profile) => profile.id === incoming.id);
      const profile = preserveProviderCredentials(incoming, stored, options);
      const profiles = current.providers.profiles.filter(
        (candidate) => candidate.id !== profile.id,
      );
      const siteOverrides = { ...current.providers.siteOverrides };
      if (siteKey !== undefined) {
        if (override === undefined || Object.keys(override).length === 0)
          delete siteOverrides[siteKey];
        else siteOverrides[siteKey] = override;
      }
      return SettingsSnapshotSchema.parse({
        ...current,
        providers: {
          profiles: [...profiles, profile],
          activeProfileId: profile.id,
          siteOverrides,
        },
      });
    });
  }

  async savePermissions(input: unknown): Promise<SettingsSnapshot> {
    const permissions: PermissionSettings = PermissionSettingsSchema.parse(input);
    return this.updateSnapshot(async (current) => {
      if (
        (permissions.enhancedControl.enabled && !current.permissions.enhancedControl.enabled) ||
        (permissions.pageExtensions.enabled && !current.permissions.pageExtensions.enabled)
      ) {
        try {
          await this.verifyUserScripts();
        } catch {
          throw domainError(
            "INVALID_CONFIGURATION",
            "请在 Chrome 扩展详情中开启“允许用户脚本”，然后重试。",
          );
        }
      }
      const boundPermissions: PermissionSettings = permissions.remoteControl.enabled
        ? {
            ...permissions,
            remoteControl: {
              ...permissions.remoteControl,
              connectionFingerprint: await remoteControlConnectionFingerprint(
                current.services.server,
              ),
            },
          }
        : permissions;
      return SettingsSnapshotSchema.parse({ ...current, permissions: boundPermissions });
    });
  }

  async saveDomain<K extends SettingsDomain>(
    domain: K,
    input: SettingsSnapshot[K],
    expectedMemoryRevision?: string,
    agentFields?: readonly (keyof SettingsSnapshot["agent"])[],
  ): Promise<SettingsSnapshot> {
    const value = domainSchemas[domain].parse(input);
    return this.updateSnapshot(async (current) => {
      if (
        domain === "extensions" &&
        expectedMemoryRevision !== undefined &&
        (await legacyMemoryRevision(current.extensions)) !== expectedMemoryRevision
      ) {
        throw domainError("STALE_TARGET", "记忆已被其他页面修改，请重新读取后保存");
      }
      // The last conversation selection is a remembered UI preference, not an
      // editable agent form field. A stale settings form must not reset it.
      if (domain === "agent") {
        const incoming = AgentBehaviorSettingsSchema.parse(value);
        const changed =
          agentFields === undefined
            ? incoming
            : Object.fromEntries(agentFields.map((field) => [field, incoming[field]]));
        return SettingsSnapshotSchema.parse({
          ...current,
          agent: {
            ...current.agent,
            ...changed,
            defaultConversationExecutionMode: current.agent.defaultConversationExecutionMode,
          },
        });
      }
      if (domain !== "services" || !current.permissions.remoteControl.enabled) {
        return SettingsSnapshotSchema.parse({ ...current, [domain]: value });
      }
      const services = ServiceSettingsSchema.parse(value);
      const fingerprint = await remoteControlConnectionFingerprint(services.server);
      const permissions =
        fingerprint === current.permissions.remoteControl.connectionFingerprint
          ? current.permissions
          : { ...current.permissions, remoteControl: { enabled: false as const } };
      return SettingsSnapshotSchema.parse({ ...current, services, permissions });
    });
  }

  async getPublicStatus(): Promise<PublicSettingsStatus> {
    const current = await this.getSnapshot();
    const active = current.providers.profiles.find(
      (profile) => profile.id === current.providers.activeProfileId,
    );
    return {
      providerConfigured: active !== undefined,
      ...(active === undefined ? {} : { providerName: active.name }),
      enhancedControlEnabled: current.permissions.enhancedControl.enabled,
      companionEnabled: current.permissions.companion.enabled,
      driveConfigured: Boolean(current.services.drive.clientId),
    };
  }

  async getPublicSnapshot(): Promise<PublicSettingsSnapshot> {
    return projectPublicSettings(await this.getSnapshot());
  }

  async savePublicSettings(input: unknown): Promise<PublicSettingsSnapshot> {
    const patch = PublicSettingsPatchSchema.parse(input);
    const next = await this.updateSnapshot((current) => applyPublicSettingsPatch(current, patch));
    return projectPublicSettings(next);
  }

  async replaceSnapshot(
    input: unknown,
    options: {
      includeIncomingSiteApiKeys?: boolean;
      includeIncomingSecretsAndPermissions?: boolean;
    } = {},
  ): Promise<SettingsSnapshot> {
    const incoming = SettingsSnapshotSchema.parse(input);
    return this.updateSnapshot(async (current) => {
      if (options.includeIncomingSecretsAndPermissions) {
        const permissions: PermissionSettings = incoming.permissions.remoteControl.enabled
          ? {
              ...incoming.permissions,
              remoteControl: {
                ...incoming.permissions.remoteControl,
                connectionFingerprint: await remoteControlConnectionFingerprint(
                  incoming.services.server,
                ),
              },
            }
          : incoming.permissions;
        return SettingsSnapshotSchema.parse({
          ...incoming,
          permissions,
        });
      }
      return SettingsSnapshotSchema.parse({
        ...incoming,
        permissions: current.permissions,
        services: {
          ...incoming.services,
          search: current.services.search,
          server: current.services.server,
        },
        providers: preserveLocalProviderSecrets(incoming.providers, current.providers, options),
      });
    });
  }
}
