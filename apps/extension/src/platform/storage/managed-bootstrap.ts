import { ProviderKindSchema, RunModeSchema } from "@duoflow/contracts";
import { z } from "zod";
import {
  setSearchEndpoint,
  switchSearchProvider,
  updateSearchApiKey,
} from "../../features/search/config";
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

const ManagedSearchSchema = z
  .object({
    provider: z.enum(["anysearch", "tavily", "brave", "deepseek", "searxng"]).default("anysearch"),
    apiKey: z.string().max(10_000).default(""),
    endpoint: z.string().max(2_000).default(""),
  })
  .strict();

const ManagedAgentSchema = z
  .object({
    executionMode: RunModeSchema.optional(),
    fullAccessEnabled: z.boolean().optional(),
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
  search: ManagedSearchSchema.optional(),
  agent: ManagedAgentSchema.optional(),
  remoteControl: ManagedRemoteControlSchema.optional(),
  browserControlEnabled: z.boolean().optional(),
  pageSourceEnabled: z.boolean().optional(),
  enhancedControlEnabled: z.boolean().optional(),
  agentOperationPointerEnabled: z.boolean().optional(),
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
    !policy.search &&
    !policy.agent &&
    !policy.remoteControl &&
    policy.browserControlEnabled === undefined &&
    policy.pageSourceEnabled === undefined &&
    policy.enhancedControlEnabled === undefined &&
    policy.agentOperationPointerEnabled === undefined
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

  if (policy.server || policy.search) {
    const current = await settings.getSnapshot();
    const nextServices = { ...current.services };
    if (policy.server) {
      nextServices.server = {
        ...current.services.server,
        url: policy.server.url,
        authMode: policy.server.authMode,
        token: policy.server.token,
        username: policy.server.username,
        password: policy.server.password,
      };
    }
    if (policy.search) {
      const selected = switchSearchProvider(current.services.search, policy.search.provider);
      nextServices.search = updateSearchApiKey(
        setSearchEndpoint(selected, policy.search.endpoint),
        policy.search.apiKey,
      );
    }
    await settings.saveDomain("services", nextServices);
  }

  if (policy.agent) {
    const current = await settings.getSnapshot();
    const agentFields: Array<"executionMode" | "fullAccessEnabled"> = [];
    const nextAgent = { ...current.agent };
    if (policy.agent.executionMode !== undefined) {
      nextAgent.executionMode = policy.agent.executionMode;
      agentFields.push("executionMode");
    }
    if (policy.agent.fullAccessEnabled !== undefined) {
      nextAgent.fullAccessEnabled = policy.agent.fullAccessEnabled;
      agentFields.push("fullAccessEnabled");
    }
    if (agentFields.length > 0) {
      await settings.saveDomain("agent", nextAgent, agentFields);
    }
  }

  const desiredPointerEnabled =
    policy.agentOperationPointerEnabled ?? (policy.remoteControl?.enabled ? false : undefined);
  if (desiredPointerEnabled !== undefined) {
    const current = await settings.getSnapshot();
    await settings.saveDomain("capabilities", {
      ...current.capabilities,
      agentOperationPointerEnabled: desiredPointerEnabled,
    });
  }

  if (
    policy.remoteControl !== undefined ||
    policy.browserControlEnabled !== undefined ||
    policy.pageSourceEnabled !== undefined ||
    policy.enhancedControlEnabled !== undefined
  ) {
    const current = await settings.getSnapshot();
    const timestamp = now();
    const basePermissions = { ...current.permissions };

    if (policy.remoteControl !== undefined) {
      basePermissions.remoteControl = policy.remoteControl.enabled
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
      basePermissions.browserControl = policy.browserControlEnabled
        ? {
            enabled: true,
            acknowledgedAt: current.permissions.browserControl.acknowledgedAt ?? timestamp,
          }
        : { enabled: false };
    }

    if (policy.pageSourceEnabled !== undefined) {
      basePermissions.pageSource = policy.pageSourceEnabled
        ? {
            enabled: true,
            acknowledgedAt: current.permissions.pageSource.acknowledgedAt ?? timestamp,
          }
        : { enabled: false };
    }

    await settings.savePermissions(basePermissions);

    // enhancedControl requires Chrome's userScripts permission; attempt separately so a
    // missing userScripts toggle never blocks remoteControl/browserControl bootstrap.
    if (policy.enhancedControlEnabled !== undefined) {
      try {
        const latest = await settings.getSnapshot();
        await settings.savePermissions({
          ...latest.permissions,
          enhancedControl: policy.enhancedControlEnabled
            ? {
                enabled: true,
                acknowledgedAt: latest.permissions.enhancedControl.acknowledgedAt ?? timestamp,
              }
            : { enabled: false },
        });
      } catch (error) {
        console.warn("[duoflow] Managed enhancedControl bootstrap skipped", error);
      }
    }
  }

  await localStorage.set({ [MANAGED_BOOTSTRAP_REVISION_KEY]: revision });
  return true;
}
