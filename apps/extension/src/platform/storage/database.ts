import type {
  AgentRun,
  AnnotationRecord,
  ApprovalGrant,
  CanonicalMessage,
  Conversation,
  MemoryEntry,
  QueuedInstruction,
  ResearchAnchorRecord,
  RunEvent,
  RuntimePlugin,
  RuntimeTask,
  StoredSkill,
  ToolCall,
} from "@web-assist/contracts";
import {
  ArtifactIdSchema,
  ConversationIdSchema,
  MessageIdSchema,
  QueuedInstructionIdSchema,
  RunIdSchema,
} from "@web-assist/contracts";
import Dexie, { type EntityTable } from "dexie";
import { z } from "zod";

export const StoredArtifactSchema = z
  .object({
    id: ArtifactIdSchema,
    kind: z.enum(["file", "screenshot", "export"]),
    mimeType: z.string().min(1),
    name: z.string().min(1).optional(),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();

export type StoredArtifact = z.infer<typeof StoredArtifactSchema>;

export const ArtifactBlobRecordSchema = z
  .object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    size: z.number().int().nonnegative(),
    blob: z.custom<Blob>((value) => value instanceof Blob, "Expected Blob"),
  })
  .strict();

export type ArtifactBlobRecord = z.infer<typeof ArtifactBlobRecordSchema>;

const StorageTimestampSchema = z.number().int().nonnegative();

export const ToolVariableRecordSchema = z
  .object({
    id: z.string().min(1),
    runId: z.string().min(1),
    key: z.string().min(1),
    value: z.unknown(),
    updatedAt: StorageTimestampSchema,
  })
  .strict();

export const GlobalStateRecordSchema = z
  .object({
    key: z.string().min(1),
    value: z.unknown(),
    updatedAt: StorageTimestampSchema,
  })
  .strict();

export const CrossPageEnvelopeSchema = z
  .object({
    id: z.string().min(1),
    channel: z.string().min(1),
    runId: z.string().min(1),
    payload: z.unknown(),
    status: z.enum(["pending", "consumed"]),
    createdAt: StorageTimestampSchema,
    consumedAt: StorageTimestampSchema.optional(),
  })
  .strict();

export type ToolVariableRecord = z.infer<typeof ToolVariableRecordSchema>;
export type GlobalStateRecord = z.infer<typeof GlobalStateRecordSchema>;
export type CrossPageEnvelope = z.infer<typeof CrossPageEnvelopeSchema>;

export const QueueClaimRecordSchema = z
  .object({
    conversationId: ConversationIdSchema,
    instructionId: QueuedInstructionIdSchema,
    claimId: z.string().min(1),
    ownerRunId: RunIdSchema.optional(),
    claimedAt: StorageTimestampSchema,
  })
  .strict();

export type QueueClaimRecord = z.infer<typeof QueueClaimRecordSchema>;

export const BackgroundTabTaskEnvelopeSchema = z
  .object({
    id: z.string().min(1),
    sourceRunId: RunIdSchema,
    childRunId: RunIdSchema,
    outcomeMessageId: MessageIdSchema,
    tabId: z.number().int().nonnegative(),
    url: z.string().url(),
    closeOnDone: z.boolean(),
    instruction: z.string().trim().min(1).max(32_000),
    status: z.enum(["preparing", "active", "completed", "failed", "closed"]),
    delivery: z.enum(["pending", "claimed", "finalized"]),
    deliveryClaim: z
      .object({
        owner: z.string().min(1),
        claimedAt: StorageTimestampSchema,
        expiresAt: StorageTimestampSchema,
      })
      .strict()
      .optional(),
    createdAt: StorageTimestampSchema,
    updatedAt: StorageTimestampSchema,
    settledAt: StorageTimestampSchema.optional(),
  })
  .strict();

export type BackgroundTabTaskEnvelope = z.infer<typeof BackgroundTabTaskEnvelopeSchema>;

export class WebAssistDatabase extends Dexie {
  runs!: EntityTable<AgentRun, "id">;
  runEvents!: EntityTable<RunEvent, "id">;
  conversations!: EntityTable<Conversation, "id">;
  messages!: EntityTable<CanonicalMessage, "id">;
  toolCalls!: EntityTable<ToolCall, "id">;
  approvalGrants!: EntityTable<ApprovalGrant, "id">;
  artifacts!: EntityTable<StoredArtifact, "id">;
  artifactBlobs!: EntityTable<ArtifactBlobRecord, "sha256">;
  annotations!: EntityTable<AnnotationRecord, "id">;
  researchAnchors!: EntityTable<ResearchAnchorRecord, "id">;
  memories!: EntityTable<MemoryEntry, "id">;
  toolVariables!: EntityTable<ToolVariableRecord, "id">;
  globalState!: EntityTable<GlobalStateRecord, "key">;
  crossPageMailbox!: EntityTable<CrossPageEnvelope, "id">;
  skills!: EntityTable<StoredSkill, "id">;
  queuedInstructions!: EntityTable<QueuedInstruction, "id">;
  queueClaims!: EntityTable<QueueClaimRecord, "conversationId">;
  runtimeTasks!: EntityTable<RuntimeTask, "id">;
  runtimePlugins!: EntityTable<RuntimePlugin, "id">;
  backgroundTabTasks!: EntityTable<BackgroundTabTaskEnvelope, "id">;

  constructor(name = "web-assist") {
    super(name);
    this.version(1).stores({
      runs: "id,status,updatedAt",
      runEvents: "id,runId,[runId+sequence],createdAt",
      conversations: "id,updatedAt",
      messages: "id,conversationId,createdAt",
      toolCalls: "id,runId,status,updatedAt",
      approvalGrants: "id,runId,expiresAt",
      artifacts: "id,sha256,kind,createdAt",
      artifactBlobs: "sha256,size",
      annotations: "id,pageKey,updatedAt",
      memories: "id,scope,site,updatedAt",
      toolVariables: "id,runId,[runId+key],updatedAt",
      globalState: "key,updatedAt",
      crossPageMailbox: "id,channel,runId,status,createdAt",
      skills: "name,site,updatedAt",
    });
    this.version(2).stores({
      queuedInstructions: "id,conversationId,[conversationId+position],updatedAt",
    });
    this.version(3).stores({
      skills: "id,name,scope,site,updatedAt",
    });
    this.version(4).stores({
      researchAnchors: "id,pageKey,kind,conversationId,updatedAt",
    });
    this.version(5).stores({
      queueClaims: "conversationId,instructionId,claimId,ownerRunId,claimedAt",
    });
    this.version(6).stores({
      runtimeTasks: "id,pluginId,conversationId,nextRunAt,enabled,updatedAt",
    });
    this.version(7).stores({
      runtimePlugins: "id,enabled,updatedAt",
    });
    this.version(8).stores({
      backgroundTabTasks: "id,childRunId,tabId,status,updatedAt",
    });
    this.version(9)
      .stores({
        backgroundTabTasks: "id,childRunId,tabId,status,delivery,updatedAt",
      })
      .upgrade((transaction) =>
        transaction.table("backgroundTabTasks").toCollection().modify({
          instruction: "恢复中的后台任务",
          delivery: "pending",
          deliveryClaim: undefined,
        }),
      );
  }
}
