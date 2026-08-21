import type {
  AgentRun,
  AnnotationRecord,
  ApprovalGrant,
  CanonicalMessage,
  Conversation,
  MemoryEntry,
  RunEvent,
  ToolCall,
} from "@web-assist/contracts";
import { ArtifactIdSchema } from "@web-assist/contracts";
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

export interface ToolVariableRecord {
  id: string;
  runId: string;
  key: string;
  value: unknown;
  updatedAt: number;
}

export interface GlobalStateRecord {
  key: string;
  value: unknown;
  updatedAt: number;
}

export interface CrossPageEnvelope {
  id: string;
  channel: string;
  runId: string;
  payload: unknown;
  status: "pending" | "consumed";
  createdAt: number;
  consumedAt?: number;
}

export interface StoredSkill {
  name: string;
  description: string;
  instructions: string;
  site?: string;
  createdAt: number;
  updatedAt: number;
}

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
  memories!: EntityTable<MemoryEntry, "id">;
  toolVariables!: EntityTable<ToolVariableRecord, "id">;
  globalState!: EntityTable<GlobalStateRecord, "key">;
  crossPageMailbox!: EntityTable<CrossPageEnvelope, "id">;
  skills!: EntityTable<StoredSkill, "name">;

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
  }
}
