import { type SettingsSnapshot, SettingsSnapshotSchema } from "@duoflow/contracts";

import type { DuoFlowDatabase } from "../../platform/storage/database";
import {
  withoutCapabilitySecrets,
  withoutProviderSecrets,
  withoutSearchSecrets,
} from "../../platform/storage/provider-secrets";
import {
  hydrateStoredMessages,
  hydrateStoredToolCalls,
  type StoredMessageRecord,
  type StoredToolCallRecord,
} from "../../platform/storage/text-blobs";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "../agent/lifecycle-hooks";
import { LifecycleHookInputSchema } from "../agent/lifecycle-hooks-schema";
import { PAGE_AUTOMATION_STORAGE_KEY } from "../agent/page-automation";
import { PageAutomationRuleInputSchema } from "../agent/page-automation-schema";
import type { ConfigSyncStorageArea } from "../server/config-sync";
import {
  bytesToBase64,
  deriveBackupKey,
  type EncryptedBackupEnvelope,
  type PortableBackup,
  PortableBackupSchema,
} from "./types";

const DEFAULT_PBKDF2_ITERATIONS = 310_000;

function portableSettings(
  settings: SettingsSnapshot,
  options: { includeSiteApiKeys?: boolean } = {},
): SettingsSnapshot {
  const providers = withoutProviderSecrets(settings.providers);
  if (options.includeSiteApiKeys === true) {
    const siteOverrides = { ...providers.siteOverrides };
    for (const [siteKey, override] of Object.entries(settings.providers.siteOverrides)) {
      if (!Object.hasOwn(override, "apiKey")) continue;
      siteOverrides[siteKey] = {
        ...siteOverrides[siteKey],
        apiKey: override.apiKey,
      };
    }
    providers.siteOverrides = siteOverrides;
  }
  const defaultStorageProvider = settings.services.server.defaultStorageProvider;
  return SettingsSnapshotSchema.parse({
    ...settings,
    capabilities: withoutCapabilitySecrets(settings.capabilities),
    providers,
    services: {
      ...settings.services,
      search: withoutSearchSecrets(settings.services.search),
      server: {
        url: "",
        authMode: "token",
        username: "",
        password: "",
        token: "",
        ...(defaultStorageProvider === undefined ? {} : { defaultStorageProvider }),
      },
    },
    permissions: {
      remoteControl: { enabled: false },
      browserControl: { enabled: false },
      pageSource: { enabled: false },
      enhancedControl: { enabled: false },
      pageExtensions: { enabled: false },
      companion: { enabled: false },
    },
  });
}

export async function createPortableBackup(
  database: DuoFlowDatabase,
  settings: SettingsSnapshot,
  createdAt = Date.now(),
  options: {
    includeSiteApiKeys?: boolean;
    storageArea?: Pick<ConfigSyncStorageArea, "get">;
  } = {},
): Promise<PortableBackup> {
  const [
    runs,
    runEvents,
    conversations,
    conversationAutomationStates,
    conversationDrafts,
    messages,
    toolCalls,
    subAgentRuns,
    approvalGrants,
    artifacts,
    blobs,
    pageAnnotations,
    annotationOperations,
    researchAnchors,
    memories,
    toolVariables,
    globalState,
    crossPageMailbox,
    queuedInstructions,
    runtimeTasks,
    runtimePlugins,
    runtimeEvents,
    modelCapabilities,
    backgroundTabTasks,
    remoteTasks,
    remoteOutbox,
    pageSourceResources,
    pageSourceIndexes,
    queueClaims,
    pageSourceOverlays,
    reflectionLogs,
  ] = await database.transaction("r", database.tables, () =>
    Promise.all([
      database.runs.toArray(),
      database.runEvents.toArray(),
      database.conversations.toArray(),
      database.conversationAutomationStates.toArray(),
      database.conversationDrafts.toArray(),
      database.messages.toArray(),
      database.toolCalls.toArray(),
      database.subAgentRuns.toArray(),
      database.approvalGrants.toArray(),
      database.artifacts.toArray(),
      database.artifactBlobs.toArray(),
      database.pageAnnotations.toArray(),
      database.annotationOperations.toArray(),
      database.researchAnchors.toArray(),
      database.memories.toArray(),
      database.toolVariables.toArray(),
      database.globalState.toArray(),
      database.crossPageMailbox.toArray(),
      database.queuedInstructions.toArray(),
      database.runtimeTasks.toArray(),
      database.runtimePlugins.toArray(),
      database.runtimeEvents.toArray(),
      database.modelCapabilities.toArray(),
      database.backgroundTabTasks.toArray(),
      database.remoteTasks.toArray(),
      database.remoteOutbox.toArray(),
      database.pageSourceResources.toArray(),
      database.pageSourceIndexes.toArray(),
      database.queueClaims.toArray(),
      database.pageSourceOverlays.toArray().then((overlays) =>
        overlays
          .filter(({ persistent }) => persistent)
          .map(({ userScriptId: _, applications: __, ...overlay }) => ({
            ...overlay,
            enabled: false,
            applications: [],
          })),
      ),
      database.reflectionLogs.toArray(),
    ]),
  );
  const ephemeralConversationIds = new Set<string>(
    conversations.filter((conversation) => conversation.ephemeralTask === true).map(({ id }) => id),
  );
  const ephemeralRunIds = new Set<string>(
    runs
      .filter(({ conversationId }) => ephemeralConversationIds.has(conversationId))
      .map(({ id }) => id),
  );
  const visibleRuns = runs.filter((run) => !ephemeralConversationIds.has(run.conversationId));
  const visibleRunIds = new Set<string>(visibleRuns.map(({ id }) => id));
  const visibleMessages = await hydrateStoredMessages(
    database,
    messages.filter(
      (message) => !ephemeralConversationIds.has(message.conversationId),
    ) as StoredMessageRecord[],
  );
  const visibleToolCalls = await hydrateStoredToolCalls(
    database,
    toolCalls.filter((call) => visibleRunIds.has(call.runId)) as StoredToolCallRecord[],
  );
  const visibleSubAgentRuns = subAgentRuns
    .filter(({ ownerConversationId }) => !ephemeralConversationIds.has(ownerConversationId))
    .map((run) => ({
      ...run,
      status: run.status === "running" ? ("interrupted" as const) : run.status,
    }));
  const visibleDrafts = conversationDrafts.filter(
    ({ conversationId }) => !ephemeralConversationIds.has(conversationId),
  );
  const visibleQueuedInstructions = queuedInstructions.filter(
    ({ conversationId }) => !ephemeralConversationIds.has(conversationId),
  );
  const visibleArtifactIds = new Set([
    ...visibleMessages.flatMap((message) => [...message.artifactIds, ...message.modelArtifactIds]),
    ...visibleSubAgentRuns.flatMap((run) =>
      run.messages.flatMap((message) => [...message.artifactIds, ...message.modelArtifactIds]),
    ),
    ...visibleToolCalls.flatMap((call) => call.artifactIds),
    ...visibleDrafts.flatMap((draft) => draft.artifactIds),
    ...visibleQueuedInstructions.flatMap((item) => item.artifactIds),
  ]);
  const visibleArtifacts = artifacts.filter((artifact) => visibleArtifactIds.has(artifact.id));
  const visibleArtifactHashes = new Set(visibleArtifacts.map(({ sha256 }) => sha256));
  const visibleBlobs = blobs.filter((record) => visibleArtifactHashes.has(record.sha256));
  const visibleConversations = conversations.filter(
    (conversation) => !ephemeralConversationIds.has(conversation.id),
  );
  const mimeTypes = new Map(
    visibleArtifacts.map((artifact) => [artifact.sha256, artifact.mimeType]),
  );
  // Encoded one blob at a time on purpose: Promise.all here held every artifact's
  // ArrayBuffer and base64 string at once, so the peak grew with the whole
  // artifact store instead of with the largest single blob.
  const artifactBlobs: PortableBackup["records"]["artifactBlobs"] = [];
  for (const record of visibleBlobs) {
    const bytes =
      typeof record.blob.arrayBuffer === "function"
        ? new Uint8Array(await record.blob.arrayBuffer())
        : new Uint8Array(await new Response(record.blob).arrayBuffer());
    artifactBlobs.push({
      sha256: record.sha256,
      size: record.size,
      mimeType: mimeTypes.get(record.sha256) ?? "application/octet-stream",
      data: bytesToBase64(bytes),
    });
  }
  return PortableBackupSchema.parse({
    schemaVersion: 8,
    createdAt,
    settings: portableSettings(settings, options),
    records: {
      runs: visibleRuns,
      runEvents: runEvents.filter((event) => visibleRunIds.has(event.runId)),
      conversations: visibleConversations,
      conversationAutomationStates: conversationAutomationStates.filter(
        ({ conversationId }) => !ephemeralConversationIds.has(conversationId),
      ),
      conversationDrafts: visibleDrafts,
      messages: visibleMessages,
      toolCalls: visibleToolCalls,
      subAgentRuns: visibleSubAgentRuns,
      approvalGrants: approvalGrants.filter(({ runId }) => visibleRunIds.has(runId)),
      artifacts: visibleArtifacts,
      artifactBlobs,
      pageAnnotations,
      annotationOperations,
      researchAnchors: researchAnchors.filter(
        (anchor) =>
          !("conversationId" in anchor) || !ephemeralConversationIds.has(anchor.conversationId),
      ),
      memories,
      toolVariables: toolVariables.filter(
        ({ conversationId }) => !ephemeralConversationIds.has(conversationId),
      ),
      globalState: globalState.filter((row) => !row.key.startsWith("model-result-cache:v1:")),
      // Mailbox entries can outlive their source run (for example after a
      // completed cross-tab handoff). Preserve those entries; only suppress
      // entries that are provably owned by an ephemeral background run.
      crossPageMailbox: crossPageMailbox.filter(
        ({ sourceRunId }) => !ephemeralRunIds.has(sourceRunId),
      ),
      queuedInstructions: visibleQueuedInstructions,
      runtimeTasks: runtimeTasks.filter(
        ({ conversationId }) =>
          conversationId === undefined || !ephemeralConversationIds.has(conversationId),
      ),
      runtimePlugins,
      runtimeEvents,
      modelCapabilities,
      backgroundTabTasks,
      remoteTasks,
      remoteOutbox,
      pageSourceResources,
      pageSourceIndexes,
      queueClaims: queueClaims.filter(
        ({ conversationId }) => !ephemeralConversationIds.has(conversationId),
      ),
      pageSourceOverlays,
      reflectionLogs,
    },
    ...(options.storageArea === undefined
      ? {}
      : await (async (storageArea) => {
          const stored = await storageArea
            .get([PAGE_AUTOMATION_STORAGE_KEY, LIFECYCLE_HOOK_STORAGE_KEY])
            .catch(() => ({}) as Record<string, unknown>);
          const rawAutomations = stored[PAGE_AUTOMATION_STORAGE_KEY];
          const rawHooks = stored[LIFECYCLE_HOOK_STORAGE_KEY];
          const pageAutomations = Array.isArray(rawAutomations)
            ? rawAutomations.flatMap((item) => {
                const parsed = PageAutomationRuleInputSchema.safeParse(item);
                return parsed.success ? [parsed.data] : [];
              })
            : [];
          const lifecycleHooks = Array.isArray(rawHooks)
            ? rawHooks.flatMap((item) => {
                const parsed = LifecycleHookInputSchema.safeParse(item);
                return parsed.success ? [parsed.data] : [];
              })
            : [];
          return { runtimeState: { pageAutomations, lifecycleHooks } };
        })(options.storageArea)),
  });
}

/**
 * Encrypts with an already-derived key. The caller must pass the salt the key
 * was derived from, because decryption re-derives it from the passphrase and the
 * envelope's own salt field.
 */
export async function exportEncryptedBackupWithKey(
  input: PortableBackup,
  key: CryptoKey,
  options: { salt: Uint8Array<ArrayBuffer>; iterations: number },
): Promise<Uint8Array<ArrayBuffer>> {
  const payload = PortableBackupSchema.parse(input);
  const { salt, iterations } = options;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const envelope: EncryptedBackupEnvelope = {
    format: "duoflow-backup",
    version: 1,
    crypto: {
      cipher: "AES-256-GCM",
      kdf: "PBKDF2-SHA-256",
      iterations,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
    },
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
  return new TextEncoder().encode(JSON.stringify(envelope));
}

export async function exportEncryptedBackup(
  input: PortableBackup,
  passphrase: string,
  options: { iterations?: number } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveBackupKey(passphrase, salt, iterations, "encrypt");
  return exportEncryptedBackupWithKey(input, key, { salt, iterations });
}
