import { type SettingsSnapshot, SettingsSnapshotSchema } from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { withoutProviderSecrets } from "../../platform/storage/provider-secrets";
import {
  bytesToBase64,
  deriveBackupKey,
  type EncryptedBackupEnvelope,
  type PortableBackup,
  PortableBackupSchema,
} from "./types";

const DEFAULT_PBKDF2_ITERATIONS = 310_000;

function portableSettings(settings: SettingsSnapshot): SettingsSnapshot {
  return SettingsSnapshotSchema.parse({
    ...settings,
    providers: withoutProviderSecrets(settings.providers),
    services: {
      ...settings.services,
      search: { apiKey: "" },
      server: { url: "", authMode: "token", username: "", password: "", token: "" },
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
  database: WebAssistDatabase,
  settings: SettingsSnapshot,
  createdAt = Date.now(),
): Promise<PortableBackup> {
  const [
    runs,
    runEvents,
    conversations,
    conversationAutomationStates,
    conversationDrafts,
    messages,
    toolCalls,
    approvalGrants,
    artifacts,
    blobs,
    annotations,
    researchAnchors,
    memories,
    skills,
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
  ] = await database.transaction("r", database.tables, () =>
    Promise.all([
      database.runs.toArray(),
      database.runEvents.toArray(),
      database.conversations.toArray(),
      database.conversationAutomationStates.toArray(),
      database.conversationDrafts.toArray(),
      database.messages.toArray(),
      database.toolCalls.toArray(),
      database.approvalGrants.toArray(),
      database.artifacts.toArray(),
      database.artifactBlobs.toArray(),
      database.annotations.toArray(),
      database.researchAnchors.toArray(),
      database.memories.toArray(),
      database.skills.toArray(),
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
    ]),
  );
  const mimeTypes = new Map(artifacts.map((artifact) => [artifact.sha256, artifact.mimeType]));
  const artifactBlobs = await Promise.all(
    blobs.map(async (record) => ({
      sha256: record.sha256,
      size: record.size,
      mimeType: mimeTypes.get(record.sha256) ?? "application/octet-stream",
      data: bytesToBase64(new Uint8Array(await record.blob.arrayBuffer())),
    })),
  );
  return PortableBackupSchema.parse({
    schemaVersion: 3,
    createdAt,
    settings: portableSettings(settings),
    records: {
      runs,
      runEvents,
      conversations,
      conversationAutomationStates,
      conversationDrafts,
      messages,
      toolCalls,
      approvalGrants,
      artifacts,
      artifactBlobs,
      annotations,
      researchAnchors,
      memories,
      skills,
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
    },
  });
}

export async function exportEncryptedBackup(
  input: PortableBackup,
  passphrase: string,
  options: { iterations?: number } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const payload = PortableBackupSchema.parse(input);
  const iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveBackupKey(passphrase, salt, iterations, "encrypt");
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const envelope: EncryptedBackupEnvelope = {
    format: "web-assist-backup",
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
