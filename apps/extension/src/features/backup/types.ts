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
  ToolVariableRecordSchema,
} from "../../platform/storage/database";

export const PortableArtifactBlobSchema = z
  .object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    size: z.number().int().nonnegative(),
    mimeType: z.string().min(1),
    data: z.string(),
  })
  .strict();

export const PortableBackupSchema = z
  .object({
    schemaVersion: z.union([z.literal(2), z.literal(3)]),
    createdAt: z.number().int().nonnegative(),
    settings: SettingsSnapshotSchema,
    records: z
      .object({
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
        annotations: z.array(AnnotationRecordSchema),
        researchAnchors: z.array(ResearchAnchorRecordSchema),
        memories: z.array(MemoryEntrySchema),
        skills: z.array(StoredSkillSchema),
        toolVariables: z.array(ToolVariableRecordSchema),
        lifecycleHookStates: z.array(LifecycleHookStateRecordSchema).default([]),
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
      })
      .strict(),
  })
  .strict();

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
