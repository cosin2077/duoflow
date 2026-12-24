import {
  AgentRunSchema,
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
  ToolCallSchema,
} from "@duoflow/contracts";
import { z } from "zod";

import {
  BackgroundTabTaskEnvelopeSchema,
  CrossPageEnvelopeSchema,
  GlobalStateRecordSchema,
  PageSourceIndexRecordSchema,
  QueueClaimRecordSchema,
  RemoteOutboxRecordSchema,
  StoredArtifactSchema,
  StoredRemoteTaskSchema,
  SubAgentRunRecordSchema as StoredSubAgentRunRecordSchema,
  ToolVariableRecordSchema,
} from "../../platform/storage/database";
import { LifecycleHookInputSchema } from "../agent/lifecycle-hooks-schema";
import { PageAutomationRuleInputSchema } from "../agent/page-automation-schema";
import { ReflectionRecordSchema } from "../agent/reflection-log";

export const PortableArtifactBlobSchema = z
  .object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    size: z.number().int().nonnegative(),
    mimeType: z.string().min(1),
    data: z.string(),
  })
  .strict();

const PortableBackupRecordShape = {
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
  pageAnnotations: z.array(PageAnnotationRecordSchema),
  annotationOperations: z.array(PageAnnotationOperationSchema),
  researchAnchors: z.array(ResearchAnchorRecordSchema),
  memories: z.array(MemoryEntrySchema),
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
  reflectionLogs: z.array(ReflectionRecordSchema).default([]),
};

export const PortableBackupRuntimeStateSchema = z
  .object({
    pageAutomations: z.array(PageAutomationRuleInputSchema).default([]),
    lifecycleHooks: z.array(LifecycleHookInputSchema).default([]),
  })
  .strict();

export type PortableBackupRuntimeState = z.infer<typeof PortableBackupRuntimeStateSchema>;

export const PortableBackupSchema = z
  .object({
    schemaVersion: z.literal(8),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    records: z
      .object({
        ...PortableBackupRecordShape,
        toolVariables: z.array(ToolVariableRecordSchema),
        subAgentRuns: z.array(StoredSubAgentRunRecordSchema),
      })
      .strict(),
    runtimeState: PortableBackupRuntimeStateSchema.optional(),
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

export const EncryptedBackupEnvelopeSchema = z
  .object({
    format: z.literal("duoflow-backup"),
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
