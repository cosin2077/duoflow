import { ProviderKindSchema } from "@duoflow/contracts";
import { z } from "zod";
import type { SettingsStore } from "./settings";

export const MANAGED_BOOTSTRAP_REVISION_KEY = "managedBootstrapRevision.v1";

const ManagedProviderSchema = z
  .object({
    id: z.string().trim().min(1).max(100).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    kind: ProviderKindSchema.default("openai-compatible"),
    baseUrl: z.string().trim().url(),
    model: z.string().trim().min(1).max(200),
    apiKey: z.string().trim().min(1).optional(),
    translationModel: z.string().trim().max(200).optional(),
    visionModel: z.string().trim().max(200).optional(),
    contextWindow: z.number().int().min(0).optional(),
    maxOutputTokens: z.number().int().min(1).optional(),
  })
  .strict();

const ManagedServerSchema = z
  .object({
    url: z.string().trim().url(),
    authMode: z.enum(["token", "basic"]).default("token"),
    token: z.string().max(2_000).default(""),
    username: z.string().max(512).default(""),
    password: z.string().max(2_000).default(""),
  })
  .strict();

const ManagedRemoteControlSchema = z
  .object({
    enabled: z.boolean(),
    clientName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const ManagedBootstrapPolicySchema = z.object({
  bootstrapRevision: z.string().trim().min(1).max(200).optional(),
  provider: ManagedProviderSchema.optional(),
  server: ManagedServerSchema.optional(),
  remoteControl: ManagedRemoteControlSchema.optional(),
  browserControlEnabled: z.boolean().optional(),
});

export type ManagedBootstrapPolicy = z.infer<typeof ManagedBootstrapPolicySchema>;

export interface ManagedStorageReader {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
}

export interface LocalRevisionStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

async function computePolicyRevision(policy: ManagedBootstrapPolicy): Promise<string> {
  if (policy.bootstrapRevision) return policy.bootstrapRevision;
  const bytes = new TextEncoder().encode(JSON.stringify(policy));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

/**
 * Applies Chrome Enterprise managed storage policy (e.g. from
 * `/etc/opt/chrome/policies/managed/duoflow.json` in a Docker browser node)
 * into DuoFlow's local SettingsStore once per policy revision.
 *
 * Manual user edits made after bootstrap are preserved until the managed
 * policy revision changes.
 */
export async function applyManagedBootstrap(
  settings: SettingsStore,
  localStorage: LocalRevisionStorage,
  managedStorage: ManagedStorageReader | undefined,
  now: () => number = Date.now,
): Promise<boolean> {
  if (!managedStorage) return false;

  let raw: Record<string, unknown>;
  try {
    raw = await managedStorage.get(null);
  } catch {
    return false;
  }
  if (!raw || typeof raw !== "object" || Object.keys(raw).length === 0) {
    return false;
  }

  const parsed = ManagedBootstrapPolicySchema.safeParse(raw);
  if (!parsed.success) {
    console.warn("[duoflow] Ignoring invalid managed bootstrap policy", parsed.error.issues);
    return false;
  }
  const policy = parsed.data;
  if (
    !policy.provider &&
    !policy.server &&
    !policy.remoteControl &&
    policy.browserControlEnabled === undefined
  ) {
    return false;
  }

  const revision = await computePolicyRevision(policy);
  const storedMarker = await localStorage.get(MANAGED_BOOTSTRAP_REVISION_KEY);
  if (storedMarker[MANAGED_BOOTSTRAP_REVISION_KEY] === revision) {
    return false;
  }

  if (policy.provider) {
    await settings.saveProviderProfile({
      id: policy.provider.id ?? "managed-default",
      name: policy.provider.name ?? "Managed Default",
      kind: policy.provider.kind,
      baseUrl: policy.provider.baseUrl,
      model: policy.provider.model,
      ...(policy.provider.apiKey ? { apiKey: policy.provider.apiKey } : {}),
      ...(policy.provider.translationModel
        ? { translationModel: policy.provider.translationModel }
        : {}),
      ...(policy.provider.visionModel ? { visionModel: policy.provider.visionModel } : {}),
      ...(policy.provider.contextWindow !== undefined
        ? { contextWindow: policy.provider.contextWindow }
        : {}),
      ...(policy.provider.maxOutputTokens !== undefined
        ? { maxOutputTokens: policy.provider.maxOutputTokens }
        : {}),
    });
  }

  if (policy.server) {
    const current = await settings.getSnapshot();
    await settings.saveDomain("services", {
      ...current.services,
      server: {
        ...current.services.server,
        url: policy.server.url,
        authMode: policy.server.authMode,
        token: policy.server.token,
        username: policy.server.username,
        password: policy.server.password,
      },
    });
  }

  if (policy.remoteControl !== undefined || policy.browserControlEnabled !== undefined) {
    const current = await settings.getSnapshot();
    const timestamp = now();
    const nextPermissions = { ...current.permissions };

    if (policy.remoteControl !== undefined) {
      nextPermissions.remoteControl = policy.remoteControl.enabled
        ? {
            enabled: true,
            acknowledgedAt: current.permissions.remoteControl.acknowledgedAt ?? timestamp,
            clientName:
              policy.remoteControl.clientName ?? current.permissions.remoteControl.clientName,
          }
        : {
            enabled: false,
            clientName:
              policy.remoteControl.clientName ?? current.permissions.remoteControl.clientName,
          };
    }

    if (policy.browserControlEnabled !== undefined) {
      nextPermissions.browserControl = policy.browserControlEnabled
        ? {
            enabled: true,
            acknowledgedAt: current.permissions.browserControl.acknowledgedAt ?? timestamp,
          }
        : { enabled: false };
    }

    await settings.savePermissions(nextPermissions);
  }

  await localStorage.set({ [MANAGED_BOOTSTRAP_REVISION_KEY]: revision });
  return true;
}
