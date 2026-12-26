import type {
  AgentRun,
  ApprovalGrant,
  CanonicalMessage,
  Conversation,
  ConversationAutomationState,
  ConversationDraft,
  MemoryEntry,
  ModelCapabilityRecord,
  PageAnnotationOperation,
  PageAnnotationRecord,
  PageSourceOverlay,
  PageSourceResource,
  QueuedInstruction,
  RemoteTask,
  ResearchAnchorRecord,
  RunEvent,
  RuntimeEventEnvelope,
  RuntimePlugin,
  RuntimeTask,
  ToolCall,
} from "@duoflow/contracts";
import {
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationIdSchema,
  MessageIdSchema,
  QueuedInstructionIdSchema,
  RunIdSchema,
  SessionIdSchema,
} from "@duoflow/contracts";
import Dexie, { type EntityTable, type Table } from "dexie";
import { z } from "zod";
import { installConversationOrder } from "./conversation-order";

export const StoredArtifactSchema = z
  .object({
    id: ArtifactIdSchema,
    kind: z.enum(["file", "screenshot", "export", "source"]),
    pdf: z
      .object({
        state: z.enum(["ready", "partial", "empty", "encrypted", "failed"]),
        readable: z.number().int().nonnegative(),
        total: z.number().int().nonnegative(),
      })
      .optional(),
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

export interface TextBlobRecord {
  sha256: string;
  bytes: number;
  encoding: "gzip" | "utf8";
  data: ArrayBuffer;
  createdAt: number;
  lastUsedAt: number;
}

export const PendingDownloadRecordSchema = z
  .object({
    id: z.string().min(1),
    filename: z.string().min(1).max(255),
    blob: z.custom<Blob>((value) => value instanceof Blob, "Expected Blob"),
    createdAt: z.number().int().nonnegative(),
    objectUrl: z.string().startsWith("blob:").optional(),
    downloadId: z.number().int().nonnegative().optional(),
  })
  .strict();

export type PendingDownloadRecord = z.infer<typeof PendingDownloadRecordSchema>;

const StorageTimestampSchema = z.number().int().nonnegative();

export const ToolVariableRecordSchema = z
  .object({
    id: z.string().min(1),
    conversationId: z.string().min(1),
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
    sourceRunId: z.string().min(1),
    sourceTabId: z.number().int().nonnegative(),
    sourceHost: z.string().min(1),
    targetTabId: z.number().int().nonnegative().optional(),
    targetHost: z.string().min(1),
    mode: z.enum(["notify", "run", "steer"]),
    payload: z.string().min(1).max(2_000),
    status: z.enum(["pending", "running", "completed", "failed", "rejected", "read"]),
    targetConversationId: z.string().min(1).optional(),
    targetRunId: RunIdSchema.optional(),
    queuedInstructionId: QueuedInstructionIdSchema.optional(),
    result: z.string().max(2_000).optional(),
    error: z.string().max(300).optional(),
    createdAt: StorageTimestampSchema,
    updatedAt: StorageTimestampSchema,
    expiresAt: StorageTimestampSchema,
    readAt: StorageTimestampSchema.optional(),
  })
  .strict();

export type ToolVariableRecord = z.infer<typeof ToolVariableRecordSchema>;
export type GlobalStateRecord = z.infer<typeof GlobalStateRecordSchema>;
export type CrossPageEnvelope = z.infer<typeof CrossPageEnvelopeSchema>;

export const SubAgentRunRecordSchema = z
  .object({
    id: z.string().min(1).max(256),
    ownerConversationId: ConversationIdSchema,
    parentRunId: RunIdSchema,
    toolCallId: z.string().trim().min(1).max(256),
    runId: RunIdSchema,
    sessionId: SessionIdSchema,
    taskCycleId: MessageIdSchema.optional(),
    task: z.string().max(100_000),
    requestFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    status: z.enum(["running", "interrupted", "completed", "partial", "failed", "cancelled"]),
    stopReason: z.string().max(160).default(""),
    summary: z.string().max(200_000).default(""),
    artifactRefs: z.array(z.string().max(4_096)).max(100).default([]),
    usage: z
      .object({
        inputTokens: z.number().int().nonnegative().default(0),
        outputTokens: z.number().int().nonnegative().default(0),
        cacheReadTokens: z.number().int().nonnegative().nullable().default(null),
        cacheWriteTokens: z.number().int().nonnegative().nullable().default(null),
        reasoningTokens: z.number().int().nonnegative().nullable().default(null),
      })
      .strict()
      .optional(),
    messages: z.array(CanonicalMessageSchema).max(10_000),
    startedAt: StorageTimestampSchema,
    updatedAt: StorageTimestampSchema,
  })
  .strict();
export type SubAgentRunRecord = z.infer<typeof SubAgentRunRecordSchema>;

export function toolVariableRecordId(conversationId: string, key: string): string {
  return `state:${JSON.stringify([conversationId, key])}`;
}

export interface FileSystemEntryRecord {
  workspaceId: string;
  path: string;
  fileId: string;
  currentVersionId: string;
  currentFileRef: string;
  updatedAt: number;
  deletedAt?: number;
}

export interface FileSystemVersionRecord {
  workspaceId: string;
  versionId: string;
  fileId: string;
  fileRef: string;
  path: string;
  contentType: string;
  encoding: "utf-8" | "binary";
  bytes: number;
  contentHash: string;
  revision: string;
  createdAt: number;
  chunks: Array<{ chunkIndex: number; bytes: number; hash: string }>;
}

export interface FileSystemChunkRecord {
  workspaceId: string;
  versionId: string;
  chunkIndex: number;
  bytes: ArrayBuffer;
}

export interface FileSystemOperationRecord {
  workspaceId: string;
  operationId: string;
  status: "completed";
  fingerprint?: string;
  provenance?: { runId: string; callId: string; taskCycleId?: string };
  result: unknown;
  createdAt: number;
}

export interface LifecycleHookRuntimeGrantRecord {
  token: string;
  expiresAt: number;
  hookId: string;
  hookName: string;
  revision: number;
  allowedToolNames: string[];
  stateConversationId?: string;
  parentRunId?: string;
  parentToolCallId?: string;
  target: {
    tabId: number;
    frameId: number;
    documentId: string;
    origin: string;
  };
}

export interface LifecycleHookFileStageRecord {
  id: string;
  token: string;
  expiresAt: number;
  bytes: number;
  nextSequence: number;
  status: "receiving" | "complete" | "submitted";
  sha256?: string;
}

export interface LifecycleHookFileChunkRecord {
  streamId: string;
  sequence: number;
  bytes: ArrayBuffer;
}

export interface TrajectoryTraceRecord {
  id: string;
  traceId: string;
  scope: "site" | "global";
  storageOrigin: string;
  rootOrigin: string;
  origins: string[];
  conversationId: string;
  title: string;
  status: "running" | "complete" | "incomplete";
  complete: boolean;
  captureMode?: "full" | "requests";
  recordingFailedAt?: number;
  startedAt: number;
  updatedAt: number;
  runCount: number;
  eventCount: number;
  bytes: number;
  activeRuns: Array<{
    runId: string;
    leaseUntil: number;
    startedAt: number;
    parentRunId: string;
    sessionId: string;
    conversationId: string;
    taskCycleId: string;
    origin: string;
    partialStart: boolean;
    captureMode?: "full" | "requests";
    target?: AgentRun["target"];
  }>;
  failureReasons: string[];
  partialStartRunIds: string[];
}

export interface TrajectoryEventRecord {
  id: string;
  traceRecordId: string;
  traceId: string;
  scope: "site" | "global";
  storageOrigin: string;
  origin: string;
  runId: string;
  parentRunId: string;
  sessionId: string;
  conversationId: string;
  taskCycleId: string;
  writerId: string;
  sequence: number;
  recordedOrder?: number;
  timestamp: number;
  type: string;
  data: unknown;
  missing: boolean;
  redacted: boolean;
}

export interface TrajectoryPayloadRecord {
  id: string;
  traceRecordId: string;
  hash: string;
  text: string;
  bytes: number;
  codec?: "gzip";
  compressed?: ArrayBuffer;
  rawBytes?: number;
}

export const PageSourceIndexRecordSchema = z
  .object({
    resourceId: z.string().min(1),
    tabId: z.number().int().nonnegative(),
    documentId: z.string().min(1),
    text: z.string().max(2_000_000),
  })
  .strict();
export type PageSourceIndexRecord = z.infer<typeof PageSourceIndexRecordSchema>;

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
    childRunId: RunIdSchema.optional(),
    outcomeMessageId: MessageIdSchema,
    tabId: z.number().int().nonnegative().optional(),
    url: z.string().url(),
    closeOnDone: z.boolean(),
    instruction: z.string().trim().min(1).max(32_000),
    remoteTaskId: z.string().min(1).optional(),
    status: z.enum(["preparing", "active", "completed", "failed", "closed", "cancelled"]),
    failureReason: z.string().max(512).optional(),
    phase: z.enum([
      "opening",
      "waiting-document",
      "creating-draft",
      "continuing",
      "monitoring",
      "terminal",
    ]),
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

export const RemoteNavigationIntentSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("navigate"),
      url: z.string().url().max(4_096),
      expiresAt: StorageTimestampSchema,
    })
    .strict(),
  z.object({ kind: z.literal("history-back"), expiresAt: StorageTimestampSchema }).strict(),
]);
export type RemoteNavigationIntent = z.infer<typeof RemoteNavigationIntentSchema>;

export const StoredRemoteTaskSchema = z
  .object({
    id: z.string().min(1),
    task: z.custom<RemoteTask>(),
    tabId: z.number().int().nonnegative().optional(),
    runId: RunIdSchema.optional(),
    runOwnership: z.enum(["none", "draft", "conversation"]).optional(),
    navigationIntent: RemoteNavigationIntentSchema.optional(),
    createdTab: z.boolean(),
    executionStatus: z.enum(["claimed", "prepared", "received", "executing", "reported"]),
    receivedAt: StorageTimestampSchema,
    updatedAt: StorageTimestampSchema,
  })
  .strict();
export type StoredRemoteTask = z.infer<typeof StoredRemoteTaskSchema>;

export const RemoteOutboxRecordSchema = z
  .object({
    id: z.string().min(1),
    taskId: z.string().min(1),
    executionToken: z.string().min(1),
    sequence: z.number().int().positive(),
    type: z.enum(["completed", "failed", "cancelled"]),
    payload: z.record(z.string(), z.unknown()),
    createdAt: StorageTimestampSchema,
  })
  .strict();
export type RemoteOutboxRecord = z.infer<typeof RemoteOutboxRecordSchema>;

export const ConversationLeaseRecordSchema = z
  .object({
    conversationId: ConversationIdSchema,
    owner: z.string().min(1),
    token: z.string().min(1),
    kind: z.enum(["running", "compacting"]),
    expiresAt: StorageTimestampSchema,
    updatedAt: StorageTimestampSchema,
  })
  .strict();
export type ConversationLeaseRecord = z.infer<typeof ConversationLeaseRecordSchema>;
export type ConversationLeaseAuthority = Pick<ConversationLeaseRecord, "owner" | "token">;

export const RestoreSnapshotRecordSchema = z
  .object({
    id: z.literal("pending"),
    createdAt: StorageTimestampSchema,
    owner: z.string().min(1).optional(),
    phase: z.enum(["preparing", "applying", "rollback_pending"]).optional(),
    payload: z.unknown(),
  })
  .strict();
export type RestoreSnapshotRecord = z.infer<typeof RestoreSnapshotRecordSchema>;

export class DuoFlowDatabase extends Dexie {
  reflectionLogs!: EntityTable<
    import("../../features/agent/reflection-log").ReflectionRecord,
    "id"
  >;
  runs!: EntityTable<AgentRun, "id">;
  subAgentRuns!: EntityTable<SubAgentRunRecord, "id">;
  runEvents!: EntityTable<RunEvent, "id">;
  conversations!: EntityTable<Conversation, "id">;
  conversationAutomationStates!: EntityTable<ConversationAutomationState, "conversationId">;
  conversationDrafts!: EntityTable<ConversationDraft, "conversationId">;
  messages!: EntityTable<CanonicalMessage, "id">;
  toolCalls!: EntityTable<ToolCall, "id">;
  approvalGrants!: EntityTable<ApprovalGrant, "id">;
  artifacts!: EntityTable<StoredArtifact, "id">;
  artifactBlobs!: EntityTable<ArtifactBlobRecord, "sha256">;
  textBlobs!: EntityTable<TextBlobRecord, "sha256">;
  pendingDownloads!: EntityTable<PendingDownloadRecord, "id">;
  pageAnnotations!: EntityTable<PageAnnotationRecord, "id">;
  annotationOperations!: EntityTable<PageAnnotationOperation, "operationId">;
  researchAnchors!: EntityTable<ResearchAnchorRecord, "id">;
  memories!: EntityTable<MemoryEntry, "id">;
  toolVariables!: EntityTable<ToolVariableRecord, "id">;
  globalState!: EntityTable<GlobalStateRecord, "key">;
  crossPageMailbox!: EntityTable<CrossPageEnvelope, "id">;
  fileSystemEntries!: Table<FileSystemEntryRecord, [string, string]>;
  fileSystemVersions!: Table<FileSystemVersionRecord, [string, string]>;
  fileSystemChunks!: Table<FileSystemChunkRecord, [string, string, number]>;
  fileSystemOperations!: Table<FileSystemOperationRecord, [string, string]>;
  queuedInstructions!: EntityTable<QueuedInstruction, "id">;
  queueClaims!: EntityTable<QueueClaimRecord, "conversationId">;
  runtimeTasks!: EntityTable<RuntimeTask, "id">;
  runtimePlugins!: EntityTable<RuntimePlugin, "id">;
  runtimeEvents!: EntityTable<RuntimeEventEnvelope, "id">;
  modelCapabilities!: EntityTable<ModelCapabilityRecord, "key">;
  backgroundTabTasks!: EntityTable<BackgroundTabTaskEnvelope, "id">;
  remoteTasks!: EntityTable<StoredRemoteTask, "id">;
  remoteOutbox!: EntityTable<RemoteOutboxRecord, "id">;
  pageSourceResources!: EntityTable<PageSourceResource, "id">;
  pageSourceIndexes!: EntityTable<PageSourceIndexRecord, "resourceId">;
  pageSourceOverlays!: EntityTable<PageSourceOverlay, "id">;
  conversationLeases!: EntityTable<ConversationLeaseRecord, "conversationId">;
  restoreSnapshots!: EntityTable<RestoreSnapshotRecord, "id">;
  lifecycleHookRuntimeGrants!: EntityTable<LifecycleHookRuntimeGrantRecord, "token">;
  lifecycleHookFileStages!: EntityTable<LifecycleHookFileStageRecord, "id">;
  lifecycleHookFileChunks!: Table<LifecycleHookFileChunkRecord, [string, number]>;
  trajectoryTraces!: EntityTable<TrajectoryTraceRecord, "id">;
  trajectoryEvents!: EntityTable<TrajectoryEventRecord, "id">;
  trajectoryPayloads!: EntityTable<TrajectoryPayloadRecord, "id">;

  constructor(name = "duoflow") {
    super(name);
    // Beta has no released database. Declare only the current store map.
    // Dexie diffs this against an already-open profile and adds missing tables;
    // historical upgrade callbacks are not replayed.
    this.version(1).stores({
      runs: "id,conversationId,status,updatedAt",
      runEvents: "id,runId,[runId+sequence],createdAt",
      conversations: "id,updatedAt",
      messages: "id,conversationId,createdAt",
      toolCalls: "id,runId,status,updatedAt",
      approvalGrants: "id,runId,expiresAt",
      artifacts: "id,sha256,kind,createdAt",
      artifactBlobs: "sha256,size",
      memories: "id,scope,site,updatedAt",
      toolVariables: "id,conversationId,[conversationId+key],updatedAt",
      globalState: "key,updatedAt",
      crossPageMailbox: "id,sourceRunId,targetTabId,targetHost,status,createdAt,expiresAt",
      queuedInstructions: "id,conversationId,[conversationId+position],updatedAt",
      researchAnchors: "id,pageKey,kind,conversationId,updatedAt",
      queueClaims: "conversationId,instructionId,claimId,ownerRunId,claimedAt",
      runtimeTasks: "id,pluginId,conversationId,nextRunAt,enabled,updatedAt",
      runtimePlugins: "id,enabled,updatedAt",
      backgroundTabTasks: "id,childRunId,tabId,status,delivery,updatedAt",
      runtimeEvents: "id,type,correlationId,scopeKey,[scopeKey+sequence],createdAt",
      modelCapabilities: "key,vision,updatedAt",
      remoteTasks: "id,task.status,updatedAt",
      remoteOutbox: "id,taskId,createdAt",
      pageSourceResources: "id,tabId,documentId,kind,url,capturedAt",
      pageSourceIndexes: "resourceId,tabId,documentId",
      pageSourceOverlays: "id,tabId,documentId,origin,kind,persistent,enabled,updatedAt",
      conversationDrafts: "conversationId,updatedAt",
      conversationAutomationStates: "conversationId,frozen,updatedAt",
      conversationLeases: "conversationId,owner,expiresAt",
      restoreSnapshots: "id,createdAt",
      pageAnnotations: "id,pageKey,updatedAt,[pageKey+updatedAt]",
      annotationOperations: "operationId,requestKey,pageKey,createdAt",
      fileSystemEntries:
        "[workspaceId+path],workspaceId,[workspaceId+updatedAt],[workspaceId+currentFileRef]",
      fileSystemVersions:
        "[workspaceId+versionId],workspaceId,[workspaceId+fileRef],[workspaceId+fileId]",
      fileSystemChunks: "[workspaceId+versionId+chunkIndex],[workspaceId+versionId]",
      fileSystemOperations: "[workspaceId+operationId],workspaceId,createdAt",
      lifecycleHookRuntimeGrants: "token,expiresAt",
      lifecycleHookFileStages: "id,token,expiresAt,status",
      lifecycleHookFileChunks: "[streamId+sequence],streamId",
      subAgentRuns:
        "id,&[ownerConversationId+toolCallId],ownerConversationId,runId,status,updatedAt",
      trajectoryTraces:
        "id,traceId,scope,storageOrigin,rootOrigin,conversationId,status,startedAt,updatedAt,[scope+storageOrigin+updatedAt]",
      trajectoryEvents:
        "id,traceRecordId,traceId,scope,storageOrigin,origin,runId,[traceRecordId+sequence],[scope+storageOrigin+timestamp]",
      trajectoryPayloads: "id,traceRecordId,hash",
      pendingDownloads: "id,createdAt,downloadId",
      reflectionLogs: "id,createdAt",
    });
    // v2: Add ordered compound index `[conversationId+seq]` for ordered message lookups
    // and content-addressed `textBlobs` table for cold/hot large-text separation.
    this.version(2).stores({
      messages: "id,conversationId,[conversationId+seq],createdAt",
      textBlobs: "sha256,bytes,lastUsedAt",
    });
    this.version(3).stores({
      conversationOrder: "id",
      messageGeneration: "id",
      messages:
        "id,conversationId,[conversationId+seq],createdAt,[conversationId+userInput.status]",
    });
    installConversationOrder(this);
    // Stamp even direct table writes, imports, deletes and metadata-only message edits.
    // The marker commits/rolls back with the write, including writes from other contexts.
    this.use({
      stack: "dbcore",
      name: "message-generation",
      level: -2,
      create(core) {
        if (!core.schema.tables.some((table) => table.name === "messageGeneration")) {
          return core;
        }
        return {
          transaction(stores, mode, options) {
            return core.transaction(
              stores.includes("messages") && !stores.includes("messageGeneration")
                ? [...stores, "messageGeneration"]
                : stores,
              mode,
              options,
            );
          },
          table(name) {
            const table = core.table(name);
            if (name !== "messages") return table;
            return {
              ...table,
              mutate(req) {
                const tx = req.trans as IDBTransaction;
                if (tx.objectStoreNames.contains("messageGeneration"))
                  tx.objectStore("messageGeneration").put({
                    id: "current",
                    token: crypto.randomUUID(),
                  });
                return table.mutate(req);
              },
            };
          },
        };
      },
    });
    // Yield immediately when another extension context initiates a schema upgrade so
    // secondary pages (Options / Side Panel / Offscreen) never deadlock IndexedDB versionchange.
    this.on("versionchange", () => {
      this.close();
      return false;
    });
  }
}

/**
 * Runs a short-lived IndexedDB read/write against a temporary connection and guarantees
 * `close()` in `finally` so UI helpers do not leak open IndexedDB handles.
 */
export async function withTransientDatabase<T>(
  work: (database: DuoFlowDatabase) => Promise<T>,
  name?: string,
): Promise<T> {
  const database = new DuoFlowDatabase(name);
  try {
    return await work(database);
  } finally {
    database.close();
  }
}
