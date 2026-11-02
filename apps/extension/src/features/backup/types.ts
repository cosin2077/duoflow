import {
  AgentRunSchema,
  AnnotationRecordSchema,
  ApprovalGrantSchema,
  CanonicalMessageSchema,
  ConversationAutomationStateSchema,
  ConversationDraftSchema,
  ConversationSchema,
  MemoryEntrySchema,
  ModelCapabilityRecordSchema,
  PageAnnotationOperationSchema,
  PageAnnotationRecordSchema,
  PageSourceOverlaySchema,
  PageSourceResourceSchema,
  QueuedInstructionSchema,
  ResearchAnchorRecordSchema,
  RunEventSchema,
  RuntimeEventEnvelopeSchema,
  RuntimePluginSchema,
  RuntimeTaskSchema,
  SettingsSnapshotSchema,
  StoredSkillSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import {
  BackgroundTabTaskEnvelopeSchema,
  CrossPageEnvelopeSchema,
  GlobalStateRecordSchema,
  LifecycleHookStateRecordSchema,
  PageSourceIndexRecordSchema,
  QueueClaimRecordSchema,
  RemoteOutboxRecordSchema,
  StoredArtifactSchema,
  StoredRemoteTaskSchema,
  SubAgentRunRecordSchema as StoredSubAgentRunRecordSchema,
  ToolVariableRecordSchema,
  toolVariableRecordId,
} from "../../platform/storage/database";

export const PortableArtifactBlobSchema = z
  .object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    size: z.number().int().nonnegative(),
    mimeType: z.string().min(1),
    data: z.string(),
  })
  .strict();

const LegacyToolVariableRecordSchema = z
  .object({
    id: z.string().min(1),
    runId: AgentRunSchema.shape.id,
    key: z.string().min(1),
    value: z.unknown(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

const PortableBackupRecordCommonShape = {
  runs: z.array(AgentRunSchema),
  runEvents: z.array(RunEventSchema),
  conversations: z.array(ConversationSchema),
  conversationAutomationStates: z.array(ConversationAutomationStateSchema),
  conversationDrafts: z.array(ConversationDraftSchema),
  messages: z.array(CanonicalMessageSchema),
  toolCalls: z.array(ToolCallSchema),
  approvalGrants: z.array(ApprovalGrantSchema).default([]),
  artifacts: z.array(StoredArtifactSchema),
  artifactBlobs: z.array(PortableArtifactBlobSchema),
  // Older backups only carry this legacy table; the v3 pair below is the live
  // store, and omitting it silently dropped every highlight on cross-device restore.
  annotations: z.array(AnnotationRecordSchema),
  // Optional here so the v2-v6 schemas, which reuse this shape, still parse a file
  // written before annotations were backed up. The current schema requires both.
  pageAnnotations: z.array(PageAnnotationRecordSchema).default([]),
  annotationOperations: z.array(PageAnnotationOperationSchema).default([]),
  researchAnchors: z.array(ResearchAnchorRecordSchema),
  memories: z.array(MemoryEntrySchema),
  skills: z.array(StoredSkillSchema),
  globalState: z.array(GlobalStateRecordSchema),
  crossPageMailbox: z.array(CrossPageEnvelopeSchema),
  queuedInstructions: z.array(QueuedInstructionSchema),
  runtimeTasks: z.array(RuntimeTaskSchema),
  runtimePlugins: z.array(RuntimePluginSchema),
  runtimeEvents: z.array(RuntimeEventEnvelopeSchema),
  modelCapabilities: z.array(ModelCapabilityRecordSchema).default([]),
  backgroundTabTasks: z.array(BackgroundTabTaskEnvelopeSchema).default([]),
  remoteTasks: z.array(StoredRemoteTaskSchema).default([]),
  remoteOutbox: z.array(RemoteOutboxRecordSchema).default([]),
  pageSourceResources: z.array(PageSourceResourceSchema).default([]),
  pageSourceIndexes: z.array(PageSourceIndexRecordSchema).default([]),
  queueClaims: z.array(QueueClaimRecordSchema).default([]),
  pageSourceOverlays: z.array(PageSourceOverlaySchema),
};

const PortableBackupCurrentSchema = z
  .object({
    schemaVersion: z.literal(7),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    records: z
      .object({
        ...PortableBackupRecordCommonShape,
        // Old versions tolerate an absent pair; a v7 file that lost them is corrupt.
        pageAnnotations: z.array(PageAnnotationRecordSchema),
        annotationOperations: z.array(PageAnnotationOperationSchema),
        toolVariables: z.array(ToolVariableRecordSchema),
        subAgentRuns: z.array(StoredSubAgentRunRecordSchema),
      })
      .strict(),
  })
  .strict()
  .superRefine((backup, context) => {
    const conversations = new Set(backup.records.conversations.map(({ id }) => id));
    const taskKeys = new Set<string>();
    for (const run of backup.records.subAgentRuns) {
      if (!conversations.has(run.ownerConversationId)) {
        context.addIssue({
          code: "custom",
          path: ["records", "subAgentRuns"],
          message: "Sub-agent run has no owning conversation",
        });
      }
      const key = `${run.ownerConversationId}\0${run.toolCallId}`;
      if (taskKeys.has(key)) {
        context.addIssue({
          code: "custom",
          path: ["records", "subAgentRuns"],
          message: "Sub-agent call identity is duplicated",
        });
      }
      taskKeys.add(key);
      if (
        run.messages.some((message) => message.conversationId !== run.messages[0]?.conversationId)
      ) {
        context.addIssue({
          code: "custom",
          path: ["records", "subAgentRuns"],
          message: "Sub-agent transcript spans multiple conversations",
        });
      }
    }
  });

const PortableBackupV6Schema = z
  .object({
    schemaVersion: z.literal(6),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    records: z
      .object({
        ...PortableBackupRecordCommonShape,
        toolVariables: z.array(ToolVariableRecordSchema),
        subAgentRuns: z.array(StoredSubAgentRunRecordSchema),
      })
      .strict(),
  })
  .strict();

const PortableBackupV5Schema = z
  .object({
    schemaVersion: z.literal(5),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    records: z
      .object({
        ...PortableBackupRecordCommonShape,
        toolVariables: z.array(ToolVariableRecordSchema),
      })
      .strict(),
  })
  .strict();

const PortableBackupV4Schema = z
  .object({
    schemaVersion: z.literal(4),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    records: z
      .object({
        ...PortableBackupRecordCommonShape,
        toolVariables: z.array(ToolVariableRecordSchema),
      })
      .strict(),
  })
  .strict();

const PortableBackupLegacySchema = z
  .object({
    schemaVersion: z.union([z.literal(2), z.literal(3)]),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    records: z
      .object({
        ...PortableBackupRecordCommonShape,
        toolVariables: z.array(LegacyToolVariableRecordSchema),
        lifecycleHookStates: z.array(LifecycleHookStateRecordSchema).default([]),
      })
      .strict(),
  })
  .strict();

function migrateLegacyPortableBackup(
  backup: z.output<typeof PortableBackupLegacySchema>,
): z.output<typeof PortableBackupCurrentSchema> {
  const conversationByRun = new Map<string, string>(
    backup.records.runs.map((run) => [run.id, run.conversationId] as const),
  );
  const variables = new Map<string, z.infer<typeof ToolVariableRecordSchema>>();
  const add = (record: z.infer<typeof ToolVariableRecordSchema>) => {
    const current = variables.get(record.id);
    if (current === undefined || record.updatedAt > current.updatedAt) {
      variables.set(record.id, record);
    }
  };

  for (const variable of backup.records.toolVariables) {
    const conversationId = conversationByRun.get(variable.runId) ?? variable.runId;
    add({
      id: toolVariableRecordId(conversationId, variable.key),
      conversationId,
      key: variable.key,
      value: variable.value,
      updatedAt: variable.updatedAt,
    });
  }
  for (const state of backup.records.lifecycleHookStates) {
    add({
      id: toolVariableRecordId(state.conversationId, state.name),
      conversationId: state.conversationId,
      key: state.name,
      value: state.value,
      updatedAt: state.savedAt,
    });
  }

  const { lifecycleHookStates: _legacyHookStates, ...records } = backup.records;
  return {
    ...backup,
    schemaVersion: 7,
    records: { ...records, toolVariables: [...variables.values()], subAgentRuns: [] },
  };
}

function migratePortableBackupV6(
  backup: z.output<typeof PortableBackupV6Schema>,
): z.output<typeof PortableBackupCurrentSchema> {
  // v6 never carried the v3 annotation pair, so the shared shape's empty default
  // is the whole migration: there is nothing to reconstruct from the file.
  return { ...backup, schemaVersion: 7 };
}

function migratePortableBackupV5(
  backup: z.output<typeof PortableBackupV5Schema>,
): z.output<typeof PortableBackupCurrentSchema> {
  return {
    ...backup,
    schemaVersion: 7,
    records: { ...backup.records, subAgentRuns: [] },
  };
}

export const PortableBackupSchema = z.union([
  PortableBackupCurrentSchema,
  PortableBackupV6Schema.transform(migratePortableBackupV6),
  PortableBackupV5Schema.transform(migratePortableBackupV5),
  PortableBackupV4Schema.transform((backup) => ({
    ...backup,
    schemaVersion: 7 as const,
    records: { ...backup.records, subAgentRuns: [] },
  })),
  PortableBackupLegacySchema.transform(migrateLegacyPortableBackup),
]);

export const EncryptedBackupEnvelopeSchema = z
  .object({
    format: z.literal("web-assist-backup"),
    version: z.literal(1),
    crypto: z
      .object({
        cipher: z.literal("AES-256-GCM"),
        kdf: z.literal("PBKDF2-SHA-256"),
        iterations: z.number().int().min(1_000).max(2_000_000),
        salt: z.string().min(1),
        iv: z.string().min(1),
      })
      .strict(),
    ciphertext: z.string().min(1),
  })
  .strict();

export type PortableBackup = z.infer<typeof PortableBackupSchema>;
export type EncryptedBackupEnvelope = z.infer<typeof EncryptedBackupEnvelopeSchema>;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Derives the same AES-GCM key as deriveBackupKey but returns its raw bytes, so
 * a caller can keep the key (not the passphrase) for later automatic backups.
 * Anything that can unwrap the stored key can only ever read this extension's
 * own backups; the user's passphrase itself stays secret.
 */
export async function deriveBackupWrapKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (passphrase.length < 8)
    throw new Error("Backup passphrase must contain at least 8 characters");
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"],
  );
  return new Uint8Array(await crypto.subtle.exportKey("raw", key));
}

export async function importBackupWrapKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
}

export async function deriveBackupKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: KeyUsage,
): Promise<CryptoKey> {
  if (passphrase.length < 8)
    throw new Error("Backup passphrase must contain at least 8 characters");
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}
