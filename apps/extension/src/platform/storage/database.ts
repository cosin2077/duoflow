import type {
  AgentRun,
  AnnotationRecord,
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
  StoredSkill,
  ToolCall,
} from "@web-assist/contracts";
import {
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationIdSchema,
  convertLegacyAnnotationRecord,
  MessageIdSchema,
  QueuedInstructionIdSchema,
  RunIdSchema,
  SessionIdSchema,
} from "@web-assist/contracts";
import Dexie, { type EntityTable, type Table } from "dexie";
import { z } from "zod";

export const StoredArtifactSchema = z
  .object({
    id: ArtifactIdSchema,
    kind: z.enum(["file", "screenshot", "export", "source"]),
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

interface LegacyToolVariableRecord {
  id: string;
  runId: AgentRun["id"];
  key: string;
  value: unknown;
  updatedAt: number;
}

export const LifecycleHookStateRecordSchema = z
  .object({
    conversationId: z.string().min(1).max(200),
    name: z.string().max(256),
    value: z.unknown(),
    savedAt: StorageTimestampSchema,
    size: z.number().int().nonnegative(),
  })
  .strict();

export type LifecycleHookStateRecord = z.infer<typeof LifecycleHookStateRecordSchema>;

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

export class WebAssistDatabase extends Dexie {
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
  pendingDownloads!: EntityTable<PendingDownloadRecord, "id">;
  annotations!: EntityTable<AnnotationRecord, "id">;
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
  skills!: EntityTable<StoredSkill, "id">;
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
    this.version(10).stores({
      runtimeEvents: "id,type,correlationId,scopeKey,[scopeKey+sequence],createdAt",
    });
    this.version(11).stores({
      modelCapabilities: "key,vision,updatedAt",
    });
    this.version(12).stores({
      remoteTasks: "id,task.status,updatedAt",
      remoteOutbox: "id,taskId,createdAt",
    });
    this.version(13).stores({
      pageSourceResources: "id,tabId,documentId,kind,url,capturedAt",
      pageSourceIndexes: "resourceId,tabId,documentId",
      pageSourceOverlays: "id,tabId,documentId,origin,kind,persistent,enabled,updatedAt",
    });
    this.version(14).stores({
      conversationDrafts: "conversationId,updatedAt",
    });
    this.version(15).stores({
      conversationAutomationStates: "conversationId,frozen,updatedAt",
    });
    this.version(16)
      .stores({
        crossPageMailbox: "id,sourceRunId,targetTabId,status,createdAt,expiresAt",
      })
      .upgrade((transaction) => transaction.table("crossPageMailbox").clear());
    this.version(17).stores({
      crossPageMailbox: "id,sourceRunId,targetTabId,targetHost,status,createdAt,expiresAt",
    });
    this.version(18).stores({
      conversationLeases: "conversationId,owner,expiresAt",
    });
    this.version(19).stores({
      restoreSnapshots: "id,createdAt",
    });
    this.version(20)
      .stores({
        pageAnnotations: "id,pageKey,updatedAt,[pageKey+updatedAt]",
        annotationOperations: "operationId,requestKey,pageKey,createdAt",
      })
      .upgrade(async (transaction) => {
        const legacy = (await transaction.table<AnnotationRecord>("annotations").toArray()).map(
          convertLegacyAnnotationRecord,
        );
        if (legacy.length > 0) {
          await transaction.table<PageAnnotationRecord>("pageAnnotations").bulkPut(legacy);
        }
      });
    this.version(21).stores({
      fileSystemEntries:
        "[workspaceId+path],workspaceId,[workspaceId+updatedAt],[workspaceId+currentFileRef]",
      fileSystemVersions:
        "[workspaceId+versionId],workspaceId,[workspaceId+fileRef],[workspaceId+fileId]",
      fileSystemChunks: "[workspaceId+versionId+chunkIndex],[workspaceId+versionId]",
      fileSystemOperations: "[workspaceId+operationId],workspaceId,createdAt",
    });
    this.version(22).stores({
      lifecycleHookRuntimeGrants: "token,expiresAt",
      lifecycleHookFileStages: "id,token,expiresAt,status",
      lifecycleHookFileChunks: "[streamId+sequence],streamId",
    });
    this.version(23).stores({
      lifecycleHookStates: "[conversationId+name],conversationId,savedAt",
    });
    this.version(24)
      .stores({
        toolVariables: "id,conversationId,[conversationId+key],updatedAt",
        lifecycleHookStates: null,
      })
      .upgrade(async (transaction) => {
        // Fold Run-scoped variables and Hook state into the owning conversation.
        const [runs, variables, hookStates] = await Promise.all([
          transaction.table<Pick<AgentRun, "id" | "conversationId">>("runs").toArray(),
          transaction.table<LegacyToolVariableRecord>("toolVariables").toArray(),
          transaction.table<LifecycleHookStateRecord>("lifecycleHookStates").toArray(),
        ]);
        const conversationByRun = new Map<string, string>(
          runs.map((run) => [run.id, run.conversationId] as const),
        );
        const merged = new Map<string, ToolVariableRecord>();
        const add = (record: ToolVariableRecord) => {
          const current = merged.get(record.id);
          if (current === undefined || record.updatedAt > current.updatedAt) {
            merged.set(record.id, record);
          }
        };

        for (const variable of variables) {
          const conversationId = conversationByRun.get(variable.runId) ?? variable.runId;
          add({
            id: toolVariableRecordId(conversationId, variable.key),
            conversationId,
            key: variable.key,
            value: variable.value,
            updatedAt: variable.updatedAt,
          });
        }
        for (const state of hookStates) {
          add({
            id: toolVariableRecordId(state.conversationId, state.name),
            conversationId: state.conversationId,
            key: state.name,
            value: state.value,
            updatedAt: state.savedAt,
          });
        }

        const variableTable = transaction.table<ToolVariableRecord>("toolVariables");
        await variableTable.clear();
        if (merged.size > 0) await variableTable.bulkPut([...merged.values()]);
      });
    this.version(25).stores({
      subAgentRuns:
        "id,&[ownerConversationId+toolCallId],ownerConversationId,runId,status,updatedAt",
    });
    this.version(26).stores({
      trajectoryTraces:
        "id,traceId,scope,storageOrigin,rootOrigin,conversationId,status,startedAt,updatedAt,[scope+storageOrigin+updatedAt]",
      trajectoryEvents:
        "id,traceRecordId,traceId,scope,storageOrigin,origin,runId,[traceRecordId+sequence],[scope+storageOrigin+timestamp]",
      trajectoryPayloads: "id,traceRecordId,hash",
    });
    this.version(27).stores({
      pendingDownloads: "id,createdAt,downloadId",
    });
    this.version(28).stores({ reflectionLogs: "id,createdAt" });
  }
}
