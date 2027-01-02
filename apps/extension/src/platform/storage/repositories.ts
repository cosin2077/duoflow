import {
  type AgentRun,
  AgentRunSchema,
  type AgentStatusUpdateResult,
  type ArtifactId,
  applyAgentStatusNotebook,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type Conversation,
  type ConversationAutomationState,
  ConversationAutomationStateSchema,
  type ConversationId,
  ConversationSchema,
  domainError,
  isRemoteAgentTabId,
  type RemoteTask,
  RemoteTaskSchema,
  type RunId,
  type RuntimeTask,
  RuntimeTaskSchema,
  type ToolCall,
  type ToolCallId,
  ToolCallSchema,
} from "@duoflow/contracts";
import Dexie from "dexie";

import { currentTaskCycleId } from "../../features/agent/task-usage";
import {
  type ArtifactBlobRecord,
  ArtifactBlobRecordSchema,
  type ConversationLeaseAuthority,
  type ConversationLeaseRecord,
  ConversationLeaseRecordSchema,
  type DuoFlowDatabase,
  type RemoteNavigationIntent,
  type StoredArtifact,
  StoredArtifactSchema,
  type StoredRemoteTask,
  type SubAgentRunRecord,
  SubAgentRunRecordSchema,
} from "./database";
import {
  cachePreparedTextBlobs,
  getCachedTextBlob,
  hashTextSha256,
  hydrateStoredMessage,
  hydrateStoredMessages,
  hydrateStoredToolCall,
  type MessagePageResult,
  type PreparedTextBlob,
  persistPreparedTextBlobsInTx,
  prepareStoredMessage,
  prepareStoredToolCall,
  STORED_MESSAGE_SCHEMA_VERSION,
  type StoredMessageRecord,
  type StoredToolCallRecord,
  stripMessageStorageFields,
  stripToolCallStorageFields,
} from "./text-blobs";

export class RunRepository {
  constructor(private readonly database: DuoFlowDatabase) {}

  async save(input: unknown): Promise<AgentRun> {
    const run = AgentRunSchema.parse(input);
    await this.database.runs.put(run);
    return run;
  }

  async get(id: RunId): Promise<AgentRun | undefined> {
    const stored = await this.database.runs.get(id);
    return stored === undefined ? undefined : AgentRunSchema.parse(stored);
  }

  async list(): Promise<AgentRun[]> {
    const stored = await this.database.runs.orderBy("updatedAt").reverse().toArray();
    const runs: AgentRun[] = [];
    for (const raw of stored) {
      const parsed = AgentRunSchema.safeParse(raw);
      if (parsed.success) {
        runs.push(parsed.data);
      } else {
        console.warn("[duoflow] 跳过无法解析的历史任务记录", {
          id: (raw as { id?: unknown } | null)?.id,
        });
      }
    }
    return runs;
  }

  async listByConversation(conversationId: ConversationId): Promise<AgentRun[]> {
    const stored = await this.database.runs
      .where("conversationId")
      .equals(conversationId)
      .toArray();
    return stored.flatMap((run) => {
      const parsed = AgentRunSchema.safeParse(run);
      return parsed.success ? [parsed.data] : [];
    });
  }
}

export function parseStoredCanonicalMessage(raw: unknown): CanonicalMessage {
  if (raw && typeof raw === "object") {
    const row = raw as StoredMessageRecord;
    const clean = stripMessageStorageFields(row);
    if (row._v === STORED_MESSAGE_SCHEMA_VERSION) {
      return clean;
    }
    return CanonicalMessageSchema.parse(clean);
  }
  return CanonicalMessageSchema.parse(raw);
}

export interface ConversationAggregate {
  conversation: Conversation;
  messages: CanonicalMessage[];
}

export interface ConversationActiveWindow extends ConversationAggregate {
  activeStartSeq: number;
  totalMessageCount: number;
  windowed: boolean;
}

export function canUseTableInCurrentTx(tableName: string): boolean {
  const tx = Dexie.currentTransaction;
  return tx === null || tx.storeNames.includes(tableName);
}

function storedMessageVersionKey(stored: StoredMessageRecord): string {
  return `${stored.id}\u0000${stored.updatedAt}\u0000${stored.seq ?? ""}\u0000${stored._contentBlob?.sha256 ?? ""}\u0000${stored._toolResultBlob?.sha256 ?? ""}`;
}

function canonicalMetadataEquals(
  stored: StoredMessageRecord,
  next: CanonicalMessage,
  contentAlreadyVerifiedEqual: boolean,
  toolResultAlreadyVerifiedEqual: boolean,
): boolean {
  const cleanStored = stripMessageStorageFields(stored);
  const left: Record<string, unknown> = { ...cleanStored };
  const right: Record<string, unknown> = { ...next };
  if (contentAlreadyVerifiedEqual) {
    left.content = "";
    right.content = "";
  }
  if (toolResultAlreadyVerifiedEqual) {
    if (cleanStored.toolResult) left.toolResult = { ...cleanStored.toolResult, result: "" };
    if (next.toolResult) right.toolResult = { ...next.toolResult, result: "" };
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Exact async comparison for pre-tx diffing: verifies externalized blob content via
 * in-memory LRU cache or SHA-256 hash (NEVER preview-only heuristics) and exhaustively
 * compares all canonical message metadata fields.
 */
async function isStoredMessageUnchangedAsync(
  stored: StoredMessageRecord | undefined,
  next: CanonicalMessage,
): Promise<boolean> {
  if (stored === undefined) return false;
  if (
    stored.updatedAt !== next.updatedAt ||
    stored.status !== next.status ||
    stored.role !== next.role ||
    stored.collapsed !== next.collapsed
  ) {
    return false;
  }
  let contentVerified = false;
  if (stored._contentBlob !== undefined) {
    if (!next.content.startsWith(stored.content)) return false;
    const cached = getCachedTextBlob(stored._contentBlob.sha256);
    if (cached !== undefined) {
      if (cached !== next.content) return false;
    } else {
      const digest = await hashTextSha256(next.content);
      if (digest !== stored._contentBlob.sha256) return false;
    }
    contentVerified = true;
  } else if (stored.content !== next.content) {
    return false;
  }

  let toolResultVerified = false;
  if (stored._toolResultBlob !== undefined) {
    const incomingResult = next.toolResult?.result;
    if (typeof incomingResult !== "string") return false;
    if (!incomingResult.startsWith(stored.toolResult?.result ?? "")) return false;
    const cached = getCachedTextBlob(stored._toolResultBlob.sha256);
    if (cached !== undefined) {
      if (cached !== incomingResult) return false;
    } else {
      const digest = await hashTextSha256(incomingResult);
      if (digest !== stored._toolResultBlob.sha256) return false;
    }
    toolResultVerified = true;
  } else if ((stored.toolResult?.result ?? undefined) !== (next.toolResult?.result ?? undefined)) {
    return false;
  }

  return canonicalMetadataEquals(stored, next, contentVerified, toolResultVerified);
}

/**
 * Exact synchronous comparison inside an active IndexedDB transaction.
 * Never returns `true` for externalized blobs unless proven equal by `verifiedUnchangedKeys`
 * or an exact in-memory LRU hit.
 */
function isStoredMessageUnchangedSync(
  stored: StoredMessageRecord | undefined,
  next: CanonicalMessage,
  verifiedUnchangedKeys?: ReadonlySet<string>,
): boolean {
  if (stored === undefined) return false;
  if (verifiedUnchangedKeys?.has(storedMessageVersionKey(stored))) {
    return true;
  }
  if (
    stored.updatedAt !== next.updatedAt ||
    stored.status !== next.status ||
    stored.role !== next.role ||
    stored.collapsed !== next.collapsed
  ) {
    return false;
  }
  let contentVerified = false;
  if (stored._contentBlob !== undefined) {
    const cached = getCachedTextBlob(stored._contentBlob.sha256);
    if (cached === undefined || cached !== next.content) return false;
    contentVerified = true;
  } else if (stored.content !== next.content) {
    return false;
  }

  let toolResultVerified = false;
  if (stored._toolResultBlob !== undefined) {
    const incomingResult = next.toolResult?.result;
    if (typeof incomingResult !== "string") return false;
    const cached = getCachedTextBlob(stored._toolResultBlob.sha256);
    if (cached === undefined || cached !== incomingResult) return false;
    toolResultVerified = true;
  } else if ((stored.toolResult?.result ?? undefined) !== (next.toolResult?.result ?? undefined)) {
    return false;
  }

  return canonicalMetadataEquals(stored, next, contentVerified, toolResultVerified);
}

function isBarePersistedSystemMessage(
  message: Pick<CanonicalMessage, "role" | "kind" | "contextSummary">,
): boolean {
  return (
    message.role === "system" && message.kind !== "notice" && message.contextSummary === undefined
  );
}

function computeSafeActiveStartSeq(
  messageIds: readonly CanonicalMessage["id"][],
  messages: readonly CanonicalMessage[],
): number | undefined {
  const summaryIdx = messages.findLastIndex((message) => message.contextSummary !== undefined);
  if (summaryIdx <= 0) return undefined;
  const summary = messages[summaryIdx];
  const throughId = summary?.contextSummary?.throughMessageId;
  if (!throughId) return undefined;
  const throughIdx = messageIds.lastIndexOf(throughId);
  if (throughIdx < 0) return undefined;
  const windowStartIdx = Math.min(throughIdx, summaryIdx);
  for (let i = 0; i < windowStartIdx; i += 1) {
    const candidate = messages[i];
    if (candidate && isBarePersistedSystemMessage(candidate)) {
      return undefined;
    }
  }
  return summaryIdx + 1;
}

function preserveStoredMessageEnvelope(
  stored: StoredMessageRecord,
  canonical: CanonicalMessage,
): StoredMessageRecord {
  const next: StoredMessageRecord = {
    ...canonical,
    ...(stored.seq === undefined ? {} : { seq: stored.seq }),
    ...(stored._v === undefined ? {} : { _v: stored._v }),
  };
  if (stored._contentBlob !== undefined) {
    next.content = stored.content;
    next._contentBlob = stored._contentBlob;
  }
  if (stored._toolResultBlob !== undefined && next.toolResult) {
    next.toolResult = {
      ...next.toolResult,
      result: stored.toolResult?.result ?? next.toolResult.result,
    };
    next._toolResultBlob = stored._toolResultBlob;
  }
  return next;
}

export type ConversationLeaseAcquireResult =
  | { acquired: true; lease: ConversationLeaseRecord }
  | { acquired: false; reason: "remote-lease"; conflict: ConversationLeaseRecord };

export type ConversationLeaseRecoverResult =
  | { acquired: true; lease: ConversationLeaseRecord }
  | { acquired: false; reason: "missing-lease" }
  | { acquired: false; reason: "remote-lease"; conflict: ConversationLeaseRecord };

export class ConversationLeaseRepository {
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  acquire(
    conversationId: ConversationId,
    owner: string,
    kind: ConversationLeaseRecord["kind"],
    ttlMs: number,
  ): Promise<ConversationLeaseAcquireResult> {
    return this.database.transaction("rw", this.database.conversationLeases, async () => {
      const now = this.now();
      const current = await this.database.conversationLeases.get(conversationId);
      if (current !== undefined && current.expiresAt > now && current.owner !== owner) {
        return { acquired: false, reason: "remote-lease", conflict: current };
      }
      const lease = ConversationLeaseRecordSchema.parse({
        conversationId,
        owner,
        token: `lease_${crypto.randomUUID()}`,
        kind,
        expiresAt: now + Math.max(1_000, ttlMs),
        updatedAt: now,
      });
      await this.database.conversationLeases.put(lease);
      return { acquired: true, lease };
    });
  }

  recover(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    kind: ConversationLeaseRecord["kind"],
    ttlMs: number,
  ): Promise<ConversationLeaseRecoverResult> {
    return this.database.transaction("rw", this.database.conversationLeases, async () => {
      const now = this.now();
      const current = await this.database.conversationLeases.get(conversationId);
      if (current === undefined) return { acquired: false, reason: "missing-lease" };
      if (!this.matches(current, authority)) {
        return { acquired: false, reason: "remote-lease", conflict: current };
      }
      if (current.expiresAt > now) {
        const lease = ConversationLeaseRecordSchema.parse({
          ...current,
          kind,
          expiresAt: now + Math.max(1_000, ttlMs),
          updatedAt: now,
        });
        await this.database.conversationLeases.put(lease);
        return { acquired: true, lease };
      }
      const lease = ConversationLeaseRecordSchema.parse({
        conversationId,
        owner: authority.owner,
        token: `lease_${crypto.randomUUID()}`,
        kind,
        expiresAt: now + Math.max(1_000, ttlMs),
        updatedAt: now,
      });
      await this.database.conversationLeases.put(lease);
      return { acquired: true, lease };
    });
  }

  renew(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    ttlMs: number,
  ): Promise<boolean> {
    return this.database.transaction("rw", this.database.conversationLeases, async () => {
      const current = await this.database.conversationLeases.get(conversationId);
      if (!this.matches(current, authority)) return false;
      const now = this.now();
      await this.database.conversationLeases.put({
        ...current,
        expiresAt: now + Math.max(1_000, ttlMs),
        updatedAt: now,
      });
      return true;
    });
  }

  async verify(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority | undefined,
  ): Promise<boolean> {
    if (authority === undefined) return false;
    const current = await this.database.conversationLeases.get(conversationId);
    return (
      current !== undefined && current.expiresAt > this.now() && this.matches(current, authority)
    );
  }

  release(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority | undefined,
  ): Promise<boolean> {
    return this.database.transaction("rw", this.database.conversationLeases, async () => {
      if (authority === undefined) return false;
      const current = await this.database.conversationLeases.get(conversationId);
      if (!this.matches(current, authority)) return false;
      await this.database.conversationLeases.delete(conversationId);
      return true;
    });
  }

  private matches(
    lease: ConversationLeaseRecord | undefined,
    authority: ConversationLeaseAuthority,
  ): lease is ConversationLeaseRecord {
    return lease?.owner === authority.owner && lease.token === authority.token;
  }
}

export class ConversationAutomationRepository {
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async get(conversationId: ConversationId): Promise<ConversationAutomationState> {
    const stored = await this.database.conversationAutomationStates.get(conversationId);
    return ConversationAutomationStateSchema.parse(
      stored ?? { conversationId, frozen: false, updatedAt: 0 },
    );
  }

  async freeze(
    conversationId: ConversationId,
    stopCode: string,
  ): Promise<ConversationAutomationState> {
    const timestamp = this.now();
    const state = ConversationAutomationStateSchema.parse({
      conversationId,
      frozen: true,
      stopCode,
      frozenAt: timestamp,
      updatedAt: timestamp,
    });
    await this.database.conversationAutomationStates.put(state);
    return state;
  }

  async clear(conversationId: ConversationId): Promise<ConversationAutomationState> {
    const state = ConversationAutomationStateSchema.parse({
      conversationId,
      frozen: false,
      updatedAt: this.now(),
    });
    await this.database.conversationAutomationStates.put(state);
    return state;
  }

  async isFrozen(conversationId: ConversationId): Promise<boolean> {
    return (await this.get(conversationId)).frozen;
  }
}

export class ConversationRepository {
  // One bounded transcript per repository. Never share mutable rows with the caller.
  private recentRows?: {
    id: ConversationId;
    token: string;
    rows: Map<string, StoredMessageRecord>;
  };
  private async transcriptRows(
    conversation: Conversation,
  ): Promise<Array<StoredMessageRecord | undefined>> {
    const { id, messageIds } = conversation;
    const tx = Dexie.currentTransaction?.idbtrans;
    if (messageIds.length < 256 || !tx?.objectStoreNames.contains("messageGeneration")) {
      return this.database.messages.bulkGet(messageIds);
    }
    const token = await new Dexie.Promise<string | undefined>((resolve, reject) => {
      const req = tx.objectStore("messageGeneration").get("current");
      req.onsuccess = () => resolve(req.result?.token);
      req.onerror = () => reject(req.error);
    });
    const cached = this.recentRows;
    if (token && cached?.id === id && cached.token === token) {
      return messageIds.map((key) => cached.rows.get(key));
    }
    // A single indexed range read instead of one IDB request per historical message.
    const all = await this.database.messages.where("conversationId").equals(id).toArray();
    const rows = new Map<string, StoredMessageRecord>(all.map((row) => [row.id, row]));
    // Do not stringify the whole transcript into one large temporary allocation.
    let budget = 24 * 1024 * 1024;
    if (
      token &&
      all.length <= 20000 &&
      all.every((row) => {
        budget -= JSON.stringify(row).length;
        return budget >= 0;
      })
    ) {
      this.recentRows = { id, token, rows };
    }
    return messageIds.map((key) => rows.get(key));
  }

  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Metadata-only header read directly from `database.conversations`.
   * Avoids reading or hydrating `database.messages` (note: the stored header still carries `messageIds`).
   */
  async getHeader(id: ConversationId): Promise<Conversation | undefined> {
    const storedConversation = await this.database.conversations.get(id);
    if (storedConversation === undefined) return undefined;
    return ConversationSchema.parse(storedConversation);
  }

  async save(
    conversationInput: unknown,
    messageInputs: readonly unknown[],
    options: { expectedRevision?: number; lease?: ConversationLeaseAuthority } = {},
  ): Promise<void> {
    const conversation = ConversationSchema.parse(conversationInput);
    const parsedMessages = messageInputs.map((message) => CanonicalMessageSchema.parse(message));
    const messageById = new Map(parsedMessages.map((message) => [message.id, message]));

    if (
      parsedMessages.some((message) => message.conversationId !== conversation.id) ||
      conversation.messageIds.length !== messageById.size ||
      conversation.messageIds.some((id) => !messageById.has(id))
    ) {
      throw new Error("Conversation message does not match its aggregate");
    }

    const orderedMessages = conversation.messageIds.map((id) => messageById.get(id)!);

    // Prepare externalized text blobs OUTSIDE the write transaction so IDB never auto-commits
    // during async SHA-256 / CompressionStream work. Blobs are committed atomically INSIDE the
    // main write transaction below so concurrent GC can never delete a blob before its reference.
    const preparedById = new Map<string, StoredMessageRecord>();
    const blobsToPersist: PreparedTextBlob[] = [];
    const verifiedUnchangedKeys = new Set<string>();
    const canPrepareExternally = Dexie.currentTransaction === null;
    if (canPrepareExternally && orderedMessages.length > 0) {
      const existingRows = (await this.database.messages.bulkGet(conversation.messageIds)) as Array<
        StoredMessageRecord | undefined
      >;
      const seenHashes = new Set<string>();
      const now = this.now();
      for (let index = 0; index < orderedMessages.length; index += 1) {
        const message = orderedMessages[index]!;
        const stored = existingRows[index];
        if (stored !== undefined && stored.conversationId !== conversation.id) {
          throw new Error("Message ID belongs to another conversation");
        }
        const next =
          stored?.collapsed === undefined || message.collapsed === stored.collapsed
            ? message
            : { ...message, collapsed: stored.collapsed };
        if (stored !== undefined && (await isStoredMessageUnchangedAsync(stored, next))) {
          verifiedUnchangedKeys.add(storedMessageVersionKey(stored));
          if (stored.seq === index + 1) continue;
        }
        const prepared = await prepareStoredMessage(next, {
          seq: index + 1,
          now,
        });
        preparedById.set(message.id, prepared.record);
        for (const blob of prepared.blobs) {
          if (!seenHashes.has(blob.record.sha256)) {
            seenHashes.add(blob.record.sha256);
            blobsToPersist.push(blob);
          }
        }
      }
    }

    const includeTextBlobs = canUseTableInCurrentTx("textBlobs");
    await this.database.transaction(
      "rw",
      [
        this.database.conversations,
        this.database.messages,
        ...(includeTextBlobs ? [this.database.textBlobs] : []),
        ...(options.lease === undefined ? [] : [this.database.conversationLeases]),
      ],
      async () => {
        const storedConversation = await this.database.conversations.get(conversation.id);
        const currentConversation =
          storedConversation === undefined
            ? undefined
            : ConversationSchema.parse(storedConversation);
        const actualRevision = currentConversation?.revision ?? 0;
        if (options.expectedRevision !== undefined && actualRevision !== options.expectedRevision) {
          throw domainError("REVISION_CONFLICT", "revision conflict", false, {
            actualRevision,
          });
        }
        if (
          currentConversation !== undefined &&
          options.expectedRevision === undefined &&
          options.lease === undefined
        ) {
          if (conversation.revision <= actualRevision) {
            const {
              agentStatus: _storedAgentStatus,
              revision: _storedRevision,
              updatedAt: _storedUpdatedAt,
              activeStartSeq: _storedActiveStartSeq,
              ...storedState
            } = currentConversation;
            const {
              agentStatus: _incomingAgentStatus,
              revision: _incomingRevision,
              updatedAt: _incomingUpdatedAt,
              activeStartSeq: _incomingActiveStartSeq,
              ...incomingState
            } = conversation;
            const storedMessages = (await this.database.messages.bulkGet(
              conversation.messageIds,
            )) as Array<StoredMessageRecord | undefined>;
            const unchangedMessages = orderedMessages.every((message, index) => {
              const stored = storedMessages[index];
              if (stored === undefined) return false;
              const next =
                stored.collapsed === undefined || message.collapsed === stored.collapsed
                  ? message
                  : { ...message, collapsed: stored.collapsed };
              return isStoredMessageUnchangedSync(stored, next, verifiedUnchangedKeys);
            });
            if (JSON.stringify(incomingState) === JSON.stringify(storedState) && unchangedMessages)
              return;
            throw domainError("REVISION_CONFLICT", "revision conflict", false, {
              actualRevision,
            });
          }
          if (conversation.revision !== actualRevision + 1) {
            throw domainError("REVISION_CONFLICT", "revision conflict", false, {
              actualRevision,
            });
          }
        }
        const agentStatus =
          currentConversation?.agentStatus === undefined
            ? conversation.agentStatus
            : conversation.agentStatus === undefined ||
                currentConversation.agentStatus.revision >= conversation.agentStatus.revision
              ? currentConversation.agentStatus
              : conversation.agentStatus;
        let latestUserMessageAt = Math.max(
          conversation.lastUserMessageAt ?? 0,
          currentConversation?.lastUserMessageAt ?? 0,
        );
        for (const message of orderedMessages) {
          if (message.role === "user" && message.kind === undefined) {
            const messageTime = Math.max(message.updatedAt ?? 0, message.createdAt ?? 0);
            if (messageTime > latestUserMessageAt) latestUserMessageAt = messageTime;
          }
        }
        if (options.lease !== undefined) {
          const lease = await this.database.conversationLeases.get(conversation.id);
          if (
            lease?.owner !== options.lease.owner ||
            lease.token !== options.lease.token ||
            lease.expiresAt <= this.now()
          ) {
            throw new Error("Conversation lease authority is stale");
          }
        }
        const obsoleteMessageIds = await this.database.messages
          .where("conversationId")
          .equals(conversation.id)
          .primaryKeys();
        const retainedMessageIds = new Set(conversation.messageIds);
        const idsToDelete = obsoleteMessageIds.filter((id) => !retainedMessageIds.has(id));
        if (idsToDelete.length > 0) {
          await this.database.messages.bulkDelete(idsToDelete);
        }
        const storedMessages = (await this.database.messages.bulkGet(
          conversation.messageIds,
        )) as Array<StoredMessageRecord | undefined>;
        const messagesToPut: StoredMessageRecord[] = [];
        for (let index = 0; index < orderedMessages.length; index += 1) {
          const message = orderedMessages[index];
          if (message === undefined) continue;
          const stored = storedMessages[index];
          if (stored !== undefined && stored.conversationId !== conversation.id) {
            throw new Error("Message ID belongs to another conversation");
          }
          const seq = index + 1;
          const next =
            stored?.collapsed === undefined || message.collapsed === stored.collapsed
              ? message
              : { ...message, collapsed: stored.collapsed };
          if (
            stored !== undefined &&
            stored.seq === seq &&
            isStoredMessageUnchangedSync(stored, next, verifiedUnchangedKeys)
          ) {
            continue;
          }
          const prepared = includeTextBlobs ? preparedById.get(message.id) : undefined;
          if (prepared !== undefined) {
            messagesToPut.push({
              ...prepared,
              seq,
              ...(stored?.collapsed === undefined ? {} : { collapsed: stored.collapsed }),
            });
          } else {
            messagesToPut.push({
              ...next,
              seq,
              _v: STORED_MESSAGE_SCHEMA_VERSION,
            });
          }
        }
        const safeActiveStartSeq = computeSafeActiveStartSeq(
          conversation.messageIds,
          orderedMessages,
        );
        const { activeStartSeq: _droppedActiveStartSeq, ...baseConversation } = conversation;
        const persistedConversation = ConversationSchema.parse({
          ...baseConversation,
          revision: Math.max(conversation.revision, currentConversation?.revision ?? 0),
          updatedAt: Math.max(conversation.updatedAt, currentConversation?.updatedAt ?? 0),
          ...(safeActiveStartSeq !== undefined && safeActiveStartSeq > 1
            ? { activeStartSeq: safeActiveStartSeq }
            : {}),
          ...(latestUserMessageAt > 0 ? { lastUserMessageAt: latestUserMessageAt } : {}),
          ...(agentStatus === undefined ? {} : { agentStatus }),
        });
        if (includeTextBlobs && blobsToPersist.length > 0) {
          await persistPreparedTextBlobsInTx(this.database, blobsToPersist);
        }
        if (messagesToPut.length > 0) {
          await this.database.messages.bulkPut(messagesToPut);
        }
        await this.database.conversations.put(persistedConversation);
      },
    );
    if (includeTextBlobs && blobsToPersist.length > 0) {
      cachePreparedTextBlobs(blobsToPersist);
    }
  }

  /**
   * Metadata-only update on the conversation header without reading or writing `database.messages`.
   */
  async patchConversation(
    conversationId: ConversationId,
    updater: (current: Conversation) => Conversation | null | undefined,
    options: {
      lease?: ConversationLeaseAuthority;
      bumpRevision?: boolean;
      alwaysPersist?: boolean;
    } = {},
  ): Promise<Conversation | undefined> {
    let persistedConversation: Conversation | undefined;
    await this.database.transaction(
      "rw",
      [
        this.database.conversations,
        ...(options.lease === undefined ? [] : [this.database.conversationLeases]),
      ],
      async () => {
        const storedConversation = await this.database.conversations.get(conversationId);
        if (!storedConversation) return;
        const currentConversation = ConversationSchema.parse(storedConversation);
        if (options.lease !== undefined) {
          const leaseRow = await this.database.conversationLeases.get(conversationId);
          if (
            leaseRow?.owner !== options.lease.owner ||
            leaseRow.token !== options.lease.token ||
            leaseRow.expiresAt <= this.now()
          ) {
            throw new Error("Conversation lease authority is stale");
          }
        }
        const updated = updater(currentConversation);
        if (!updated) {
          persistedConversation = currentConversation;
          if (options.alwaysPersist === true) {
            await this.database.conversations.put(currentConversation);
          }
          return;
        }
        const minRevision =
          options.bumpRevision === false
            ? currentConversation.revision
            : currentConversation.revision + 1;
        persistedConversation = ConversationSchema.parse({
          ...updated,
          id: currentConversation.id,
          revision: Math.max(updated.revision, minRevision),
          updatedAt: Math.max(updated.updatedAt, currentConversation.updatedAt),
        });
        await this.database.conversations.put(persistedConversation);
      },
    );
    return persistedConversation;
  }

  /**
   * Single-message-row append or update with atomic `textBlobs` + reference persistence,
   * cross-conversation ID protection, monotonic `seq` assignment, and safe `activeStartSeq` tracking.
   * Touches only the target message row (never re-reads or rewrites historical message rows),
   * while updating `database.conversations` (`revision + 1`) as the single source of truth for CAS.
   */
  async upsertMessage(
    conversationId: ConversationId,
    messageInput: unknown,
    options: {
      updatedAt?: number;
      expectedRevision?: number;
      lease?: ConversationLeaseAuthority;
      preserveCollapsed?: boolean;
      patchConversation?: (current: Conversation) => Partial<Conversation> | undefined;
    } = {},
  ): Promise<Conversation> {
    const message = CanonicalMessageSchema.parse(messageInput);
    if (message.conversationId !== conversationId) {
      throw new Error("Message does not match its conversation");
    }

    let preparedRecord: StoredMessageRecord | undefined;
    let preparedBlobs: PreparedTextBlob[] = [];
    if (Dexie.currentTransaction === null) {
      const prepared = await prepareStoredMessage(message, { now: this.now() });
      preparedRecord = prepared.record;
      preparedBlobs = prepared.blobs;
    }

    const includeTextBlobs = canUseTableInCurrentTx("textBlobs");
    let persistedConversation: Conversation | undefined;
    await this.database.transaction(
      "rw",
      [
        this.database.conversations,
        this.database.messages,
        ...(includeTextBlobs ? [this.database.textBlobs] : []),
        ...(options.lease === undefined ? [] : [this.database.conversationLeases]),
      ],
      async () => {
        const storedConversation = await this.database.conversations.get(conversationId);
        if (!storedConversation) {
          throw domainError("INTERNAL", "Run conversation is missing");
        }
        const currentConversation = ConversationSchema.parse(storedConversation);
        if (
          options.expectedRevision !== undefined &&
          currentConversation.revision !== options.expectedRevision
        ) {
          throw domainError("REVISION_CONFLICT", "revision conflict", false, {
            actualRevision: currentConversation.revision,
          });
        }
        if (options.lease !== undefined) {
          const leaseRow = await this.database.conversationLeases.get(conversationId);
          if (
            leaseRow?.owner !== options.lease.owner ||
            leaseRow.token !== options.lease.token ||
            leaseRow.expiresAt <= this.now()
          ) {
            throw new Error("Conversation lease authority is stale");
          }
        }
        const storedMessage = (await this.database.messages.get(message.id)) as
          | StoredMessageRecord
          | undefined;
        if (storedMessage !== undefined && storedMessage.conversationId !== conversationId) {
          throw new Error("Message ID belongs to another conversation");
        }
        const existingIndex = currentConversation.messageIds.indexOf(message.id);
        const alreadyPresent = existingIndex >= 0;
        let seq = storedMessage?.seq;
        if (seq === undefined) {
          const tailRow = (await this.database.messages
            .where("[conversationId+seq]")
            .between([conversationId, 0], [conversationId, Number.MAX_SAFE_INTEGER])
            .reverse()
            .first()) as StoredMessageRecord | undefined;
          const currentLastSeq = Math.max(tailRow?.seq ?? 0, currentConversation.messageIds.length);
          seq = alreadyPresent ? existingIndex + 1 : currentLastSeq + 1;
        }
        const messageIds = alreadyPresent
          ? currentConversation.messageIds
          : [...currentConversation.messageIds, message.id];
        const messagePos1Based = alreadyPresent ? existingIndex + 1 : messageIds.length;

        const baseRecord: StoredMessageRecord =
          includeTextBlobs && preparedRecord !== undefined
            ? preparedRecord
            : {
                ...message,
                _v: STORED_MESSAGE_SCHEMA_VERSION,
              };
        const recordToPut: StoredMessageRecord = {
          ...baseRecord,
          seq,
          ...(options.preserveCollapsed !== false && storedMessage?.collapsed !== undefined
            ? { collapsed: storedMessage.collapsed }
            : {}),
        };

        const extraPatch = options.patchConversation?.(currentConversation) ?? {};
        const nextUpdatedAt = Math.max(
          options.updatedAt ?? message.updatedAt,
          extraPatch.updatedAt ?? 0,
          currentConversation.updatedAt,
        );
        let nextActiveStartSeq: number | undefined =
          extraPatch.activeStartSeq ?? currentConversation.activeStartSeq;
        if (isBarePersistedSystemMessage(message)) {
          // A bare persisted system message must never be skipped by active-window reads.
          nextActiveStartSeq = undefined;
        } else if (message.contextSummary !== undefined && messagePos1Based > 1) {
          const throughId = message.contextSummary.throughMessageId;
          const throughIdx = throughId ? messageIds.lastIndexOf(throughId) : -1;
          if (throughIdx >= 0) {
            nextActiveStartSeq = messagePos1Based;
          }
        }
        let latestUserMessageAt = Math.max(
          extraPatch.lastUserMessageAt ?? 0,
          currentConversation.lastUserMessageAt ?? 0,
        );
        if (message.role === "user" && message.kind === undefined) {
          latestUserMessageAt = Math.max(
            latestUserMessageAt,
            message.updatedAt ?? 0,
            message.createdAt ?? 0,
          );
        }

        const { activeStartSeq: _prevActiveStartSeq, ...baseConv } = currentConversation;
        const { activeStartSeq: _extraActiveStartSeq, ...restExtraPatch } = extraPatch;
        persistedConversation = ConversationSchema.parse({
          ...baseConv,
          ...restExtraPatch,
          messageIds,
          ...(nextActiveStartSeq !== undefined && nextActiveStartSeq > 1
            ? { activeStartSeq: nextActiveStartSeq }
            : {}),
          ...(latestUserMessageAt > 0 ? { lastUserMessageAt: latestUserMessageAt } : {}),
          updatedAt: nextUpdatedAt,
          revision: currentConversation.revision + 1,
        });

        if (includeTextBlobs && preparedBlobs.length > 0) {
          await persistPreparedTextBlobsInTx(this.database, preparedBlobs);
        }
        await this.database.messages.put(recordToPut);
        await this.database.conversations.put(persistedConversation);
      },
    );
    if (includeTextBlobs && preparedBlobs.length > 0) {
      cachePreparedTextBlobs(preparedBlobs);
    }
    return persistedConversation!;
  }

  /**
   * Single-message-row patch: loads and updates ONLY the target message row.
   */
  async patchMessage(
    conversationId: ConversationId,
    messageId: CanonicalMessage["id"],
    updater: (current: CanonicalMessage) => CanonicalMessage | null | undefined,
    options: { updatedAt?: number; lease?: ConversationLeaseAuthority } = {},
  ): Promise<{ conversation: Conversation; message: CanonicalMessage } | undefined> {
    const raw = (await this.database.messages.get(messageId)) as StoredMessageRecord | undefined;
    if (!raw || raw.conversationId !== conversationId) return undefined;
    const hydrated = await hydrateStoredMessage(this.database, raw);
    const next = updater(hydrated);
    if (!next) return undefined;
    const validated = CanonicalMessageSchema.parse(next);
    const conversation = await this.upsertMessage(conversationId, validated, {
      updatedAt: options.updatedAt ?? validated.updatedAt,
      ...(options.lease === undefined ? {} : { lease: options.lease }),
    });
    return { conversation, message: validated };
  }

  /**
   * Single-message-row upsert for streaming assistant checkpoints.
   * Delegates to `upsertMessage` with `preserveCollapsed: false` so only the streaming message row
   * (+ atomic `textBlobs` if >=16KB) is written and `database.conversations.revision` stays the
   * single source of truth for optimistic CAS (`expectedRevision`) and concurrent metadata edits.
   */
  async upsertStreamingMessage(
    conversationId: ConversationId,
    messageInput: unknown,
    updatedAt: number,
    options: { lease?: ConversationLeaseAuthority } = {},
  ): Promise<Conversation> {
    return this.upsertMessage(conversationId, messageInput, {
      updatedAt,
      preserveCollapsed: false,
      ...(options.lease === undefined ? {} : { lease: options.lease }),
    });
  }

  async setMessageCollapsed(messageId: CanonicalMessage["id"], collapsed: boolean): Promise<void> {
    await this.database.transaction("rw", this.database.messages, async () => {
      const stored = (await this.database.messages.get(messageId)) as
        | StoredMessageRecord
        | undefined;
      if (stored === undefined) throw new Error("Conversation message is missing");
      const message = parseStoredCanonicalMessage(stored);
      // Only assistant messages persist collapsed state in the contract; ignore user messages
      // safely so we never write a record that fails CanonicalMessageSchema on read.
      if (message.role !== "assistant") return;
      const next = CanonicalMessageSchema.parse({ ...message, collapsed });
      await this.database.messages.put(preserveStoredMessageEnvelope(stored, next));
    });
  }

  async dismissNoticeMessage(
    conversationId: ConversationId,
    messageId: CanonicalMessage["id"],
  ): Promise<boolean> {
    return this.database.transaction(
      "rw",
      this.database.conversations,
      this.database.messages,
      async () => {
        const storedConversation = await this.database.conversations.get(conversationId);
        if (storedConversation === undefined) return false;
        const conversation = ConversationSchema.parse(storedConversation);
        const removedIndex = conversation.messageIds.indexOf(messageId);
        if (removedIndex < 0) return false;

        const storedMessage = await this.database.messages.get(messageId);
        if (storedMessage !== undefined) {
          const message = parseStoredCanonicalMessage(storedMessage);
          if (
            message.kind !== "notice" ||
            message.userInput !== undefined ||
            message.contextSummary !== undefined
          ) {
            throw domainError("INVALID_MESSAGE", "Only notice messages can be dismissed");
          }
        }

        const nextMessageIds = conversation.messageIds.filter((id) => id !== messageId);
        let nextActiveStartSeq = conversation.activeStartSeq;
        if (nextActiveStartSeq !== undefined) {
          if (removedIndex < nextActiveStartSeq - 1) {
            nextActiveStartSeq -= 1;
          }
          if (nextActiveStartSeq <= 1 || nextActiveStartSeq > nextMessageIds.length) {
            nextActiveStartSeq = undefined;
          }
        }
        const { activeStartSeq: _prevActiveStartSeq, ...baseConv } = conversation;
        const nextConversation = ConversationSchema.parse({
          ...baseConv,
          messageIds: nextMessageIds,
          ...(nextActiveStartSeq !== undefined && nextActiveStartSeq > 1
            ? { activeStartSeq: nextActiveStartSeq }
            : {}),
          revision: conversation.revision + 1,
        });
        await this.database.messages.delete(messageId);
        await this.database.conversations.put(nextConversation);
        return true;
      },
    );
  }

  async get(
    id: ConversationId,
    options: { hydrateBlobs?: boolean } = {},
  ): Promise<ConversationAggregate | undefined> {
    const raw = await this.database.transaction(
      "r",
      this.database.conversations,
      this.database.messages,
      async () => {
        const storedConversation = await this.database.conversations.get(id);
        if (storedConversation === undefined) return undefined;
        const conversation = ConversationSchema.parse(storedConversation);
        const storedMessages = await this.transcriptRows(conversation);
        const rows: StoredMessageRecord[] = storedMessages.map((message, index) => {
          if (message === undefined) {
            throw new Error(`Conversation message is missing at index ${index}`);
          }
          return message;
        });

        return { conversation, rows };
      },
    );
    if (raw === undefined) return undefined;
    const messages = await hydrateStoredMessages(this.database, raw.rows, options);
    if (raw.rows.length >= 256) {
      // Storage envelopes are stripped shallowly. Copy nested arrays/objects only.
      for (const message of messages) {
        for (const [key, value] of Object.entries(message)) {
          if (value !== null && typeof value === "object")
            Reflect.set(
              message,
              key,
              Array.isArray(value) && value.length === 0 ? [] : structuredClone(value),
            );
        }
      }
    }
    return { conversation: raw.conversation, messages };
  }

  /**
   * Loads only the active context window needed by `projectModelContext` without truncating
   * history or breaking model context:
   * - Verifies the compaction summary at `activeStartSeq` inside a single read transaction.
   * - Includes `anchorUserId` (if before the window), `throughMessageId` itself, ALL kept
   *   messages between `throughMessageId` and `summary`, `summary` itself, and all newer turns.
   * - Falls back cleanly to full `get()` whenever uncompacted, mixed/legacy without verified
   *   anchor, or if any invariant cannot be proven (e.g., bare persisted system messages).
   */
  async loadActiveWindow(
    id: ConversationId,
    options: { hydrateBlobs?: boolean } = {},
  ): Promise<ConversationActiveWindow | undefined> {
    const windowData = await this.database.transaction(
      "r",
      this.database.conversations,
      this.database.messages,
      async () => {
        const storedConversation = await this.database.conversations.get(id);
        if (storedConversation === undefined) return { found: false as const };
        const conversation = ConversationSchema.parse(storedConversation);
        const total = conversation.messageIds.length;
        const summaryIdx = (conversation.activeStartSeq ?? 0) - 1;
        if (summaryIdx <= 0 || summaryIdx >= total) {
          return { found: true as const, fallback: true as const };
        }
        const summaryId = conversation.messageIds[summaryIdx];
        if (summaryId === undefined) {
          return { found: true as const, fallback: true as const };
        }
        const summaryRow = (await this.database.messages.get(summaryId)) as
          | StoredMessageRecord
          | undefined;
        const throughId = summaryRow?.contextSummary?.throughMessageId;
        if (!summaryRow?.contextSummary || !throughId) {
          return { found: true as const, fallback: true as const };
        }
        const throughIdx = conversation.messageIds.lastIndexOf(throughId);
        if (throughIdx < 0) {
          return { found: true as const, fallback: true as const };
        }
        const windowStartIdx = Math.min(throughIdx, summaryIdx);
        const prefixIds: CanonicalMessage["id"][] = [];
        const anchorUserId = summaryRow.contextSummary.anchorUserId;
        if (anchorUserId) {
          const anchorIdx = conversation.messageIds.lastIndexOf(anchorUserId);
          if (anchorIdx >= 0 && anchorIdx < windowStartIdx) {
            prefixIds.push(anchorUserId);
          }
        }
        const selectedIds = [...prefixIds, ...conversation.messageIds.slice(windowStartIdx)];
        if (selectedIds.length >= total) {
          return { found: true as const, fallback: true as const };
        }
        const rawRows = (await this.database.messages.bulkGet(selectedIds)) as Array<
          StoredMessageRecord | undefined
        >;
        if (rawRows.some((row) => row === undefined)) {
          return { found: true as const, fallback: true as const };
        }
        return {
          found: true as const,
          fallback: false as const,
          conversation,
          rows: rawRows as StoredMessageRecord[],
          activeStartSeq: windowStartIdx + 1,
          totalMessageCount: total,
        };
      },
    );

    if (!windowData.found) return undefined;
    if (!windowData.fallback) {
      const messages = await hydrateStoredMessages(this.database, windowData.rows, options);
      return {
        conversation: windowData.conversation,
        messages,
        activeStartSeq: windowData.activeStartSeq,
        totalMessageCount: windowData.totalMessageCount,
        windowed: windowData.rows.length < windowData.totalMessageCount,
      };
    }

    const full = await this.get(id, options);
    if (!full) return undefined;
    return {
      conversation: full.conversation,
      messages: full.messages,
      activeStartSeq: 1,
      totalMessageCount: full.messages.length,
      windowed: false,
    };
  }

  /**
   * Reverse cursor pagination in canonical `conversation.messageIds` order.
   * Reads at most `limit` rows via `bulkGet(slice)` in a single `"r"` transaction so mixed
   * legacy/imported/bare-written/reordered conversations NEVER lose or misorder messages.
   */
  async loadMessagePage(
    id: ConversationId,
    options: {
      beforeSeq?: number;
      beforeMessageId?: CanonicalMessage["id"];
      limit?: number;
      hydrateBlobs?: boolean;
    } = {},
  ): Promise<MessagePageResult> {
    const limit = Math.max(1, Math.min(500, options.limit ?? 50));
    const pageData = await this.database.transaction(
      "r",
      this.database.conversations,
      this.database.messages,
      async () => {
        const storedConversation = await this.database.conversations.get(id);
        if (!storedConversation) return undefined;
        const conversation = ConversationSchema.parse(storedConversation);
        const total = conversation.messageIds.length;
        let endExclusive = total;
        if (options.beforeMessageId !== undefined) {
          const cursorIdx = conversation.messageIds.lastIndexOf(options.beforeMessageId);
          endExclusive = cursorIdx >= 0 ? cursorIdx : 0;
        } else if (options.beforeSeq !== undefined) {
          endExclusive = Math.max(0, Math.min(total, options.beforeSeq - 1));
        }
        const start = Math.max(0, endExclusive - limit);
        const sliceIds = conversation.messageIds.slice(start, endExclusive);
        const rawRows = (await this.database.messages.bulkGet(sliceIds)) as Array<
          StoredMessageRecord | undefined
        >;
        const existingRows = rawRows.filter((row): row is StoredMessageRecord => row !== undefined);
        return {
          existingRows,
          start,
          endExclusive,
          hasIds: sliceIds.length > 0,
        };
      },
    );

    if (!pageData) {
      return { messages: [], oldestSeq: null, newestSeq: null, hasMore: false };
    }
    const messages = await hydrateStoredMessages(this.database, pageData.existingRows, {
      ...(options.hydrateBlobs === undefined ? {} : { hydrateBlobs: options.hydrateBlobs }),
    });
    return {
      messages,
      oldestSeq: pageData.hasIds ? pageData.start + 1 : null,
      newestSeq: pageData.hasIds ? pageData.endExclusive : null,
      hasMore: pageData.start > 0,
    };
  }

  /**
   * Sliced message reader for Remote Control & Console pagination:
   * - Reads the conversation header manifest (`messageIds`) and fetches only O(limit)
   *   target message entities via `bulkGet`, avoiding loading or hydrating the entire
   *   transcript for multi-thousand-turn conversations.
   * - Supports backward (`beforeIndex`), incremental forward (`afterIndex`), centered jump
   *   (`aroundIndex`), and reverse-chunk filtered scans (`errors` / `compactions`) without
   *   decompressing cold textBlobs for non-matching rows.
   */
  async loadMessageSlice(
    id: ConversationId,
    options: {
      beforeIndex?: number;
      afterIndex?: number;
      aroundIndex?: number;
      limit?: number;
      filter?: "all" | "errors" | "compactions";
      hydrateBlobs?: boolean;
      hydrateToolBlobs?: boolean;
    } = {},
  ): Promise<
    | {
        conversation: Conversation;
        items: Array<{
          index: number;
          message: CanonicalMessage;
          contentBlobBytes?: number;
          toolResultBlobBytes?: number;
        }>;
        totalMessages: number;
        startIndex: number;
        endIndex: number;
        nextBeforeIndex: number | null;
        nextAfterIndex: number | null;
        hasMore: boolean;
        hasNewer: boolean;
        filter: "all" | "errors" | "compactions";
      }
    | undefined
  > {
    const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 50)));
    const filter =
      options.filter === "errors" || options.filter === "compactions" ? options.filter : "all";
    const isErrorRow = (row: StoredMessageRecord): boolean => {
      if (row.status === "error" || row.status === "aborted") return true;
      if (row.runOutcome === "error" || row.runOutcome === "aborted") return true;
      if (typeof row.traceError === "string" && row.traceError.trim().length > 0) return true;
      if (typeof row.incompleteReason === "string" && row.incompleteReason.trim().length > 0) {
        return true;
      }
      if (row.toolResult?.status === "failed") return true;
      if (row.noticeLevel === "error") return true;
      return false;
    };
    const isCompactionRow = (row: StoredMessageRecord): boolean => row.contextSummary !== undefined;

    const rawSlice = await this.database.transaction(
      "r",
      this.database.conversations,
      this.database.messages,
      async () => {
        const storedConversation = await this.database.conversations.get(id);
        if (!storedConversation) return undefined;
        const conversation = ConversationSchema.parse(storedConversation);
        const total = conversation.messageIds.length;

        if (filter !== "all") {
          const endExclusive =
            typeof options.beforeIndex === "number" && Number.isFinite(options.beforeIndex)
              ? Math.max(0, Math.min(total, Math.floor(options.beforeIndex)))
              : total;
          const predicate = filter === "errors" ? isErrorRow : isCompactionRow;
          const matched: Array<{ index: number; row: StoredMessageRecord }> = [];
          const CHUNK_SIZE = 200;
          const MAX_SCAN = 12_000;
          let scanned = 0;
          let cursor = endExclusive;
          while (cursor > 0 && matched.length < limit && scanned < MAX_SCAN) {
            const chunkStart = Math.max(0, cursor - CHUNK_SIZE);
            const chunkIds = conversation.messageIds.slice(chunkStart, cursor);
            const rows = (await this.database.messages.bulkGet(chunkIds)) as Array<
              StoredMessageRecord | undefined
            >;
            for (let i = rows.length - 1; i >= 0; i -= 1) {
              scanned += 1;
              const row = rows[i];
              if (row && predicate(row)) {
                matched.push({ index: chunkStart + i, row });
                if (matched.length >= limit) {
                  cursor = chunkStart + i;
                  break;
                }
              }
              if (scanned >= MAX_SCAN) {
                cursor = chunkStart + i;
                break;
              }
            }
            if (matched.length >= limit || scanned >= MAX_SCAN) break;
            cursor = chunkStart;
          }
          matched.reverse();
          const startIndex = matched.length > 0 ? matched[0]!.index : cursor;
          const sliceEndIndex =
            matched.length > 0 ? matched[matched.length - 1]!.index + 1 : endExclusive;
          return {
            conversation,
            total,
            entries: matched,
            startIndex,
            endIndex: sliceEndIndex,
            nextBeforeIndex: cursor > 0 ? cursor : null,
            nextAfterIndex: endExclusive < total ? endExclusive : null,
            hasMore: cursor > 0,
            hasNewer: endExclusive < total,
          };
        }

        let start = 0;
        let endExclusive = total;
        if (typeof options.aroundIndex === "number" && Number.isFinite(options.aroundIndex)) {
          const target = Math.max(
            0,
            Math.min(Math.max(0, total - 1), Math.floor(options.aroundIndex)),
          );
          start = Math.max(0, target - Math.floor(limit / 3));
          endExclusive = Math.min(total, start + limit);
          if (endExclusive - start < limit) {
            start = Math.max(0, endExclusive - limit);
          }
        } else if (typeof options.afterIndex === "number" && Number.isFinite(options.afterIndex)) {
          start = Math.max(0, Math.min(total, Math.floor(options.afterIndex)));
          endExclusive = Math.min(total, start + limit);
        } else {
          endExclusive =
            typeof options.beforeIndex === "number" && Number.isFinite(options.beforeIndex)
              ? Math.max(0, Math.min(total, Math.floor(options.beforeIndex)))
              : total;
          start = Math.max(0, endExclusive - limit);
        }

        const sliceIds = conversation.messageIds.slice(start, endExclusive);
        const rows = (await this.database.messages.bulkGet(sliceIds)) as Array<
          StoredMessageRecord | undefined
        >;
        const entries: Array<{ index: number; row: StoredMessageRecord }> = [];
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          if (row !== undefined) entries.push({ index: start + i, row });
        }
        return {
          conversation,
          total,
          entries,
          startIndex: start,
          endIndex: endExclusive,
          nextBeforeIndex: start > 0 ? start : null,
          nextAfterIndex: endExclusive < total ? endExclusive : null,
          hasMore: start > 0,
          hasNewer: endExclusive < total,
        };
      },
    );

    if (!rawSlice) return undefined;
    const hydrateBlobs = options.hydrateBlobs !== false;
    const hydrateToolBlobs = options.hydrateToolBlobs !== false;
    let hydratedMessages: CanonicalMessage[];
    if (!hydrateBlobs) {
      hydratedMessages = await hydrateStoredMessages(
        this.database,
        rawSlice.entries.map((entry) => entry.row),
        { hydrateBlobs: false },
      );
    } else if (!hydrateToolBlobs) {
      // Avoid decompressing large toolResult blobs in summary list mode while still hydrating
      // assistant/user/system message text blobs for clean previews.
      const toolIndices = new Set<number>();
      const nonToolRows: StoredMessageRecord[] = [];
      const toolRows: StoredMessageRecord[] = [];
      rawSlice.entries.forEach((entry, idx) => {
        if (entry.row.role === "tool") {
          toolIndices.add(idx);
          toolRows.push(entry.row);
        } else {
          nonToolRows.push(entry.row);
        }
      });
      const [nonToolHydrated, toolHydrated] = await Promise.all([
        hydrateStoredMessages(this.database, nonToolRows, { hydrateBlobs: true }),
        hydrateStoredMessages(this.database, toolRows, { hydrateBlobs: false }),
      ]);
      hydratedMessages = [];
      let nonToolCursor = 0;
      let toolCursor = 0;
      for (let i = 0; i < rawSlice.entries.length; i += 1) {
        if (toolIndices.has(i)) {
          hydratedMessages.push(toolHydrated[toolCursor++]!);
        } else {
          hydratedMessages.push(nonToolHydrated[nonToolCursor++]!);
        }
      }
    } else {
      hydratedMessages = await hydrateStoredMessages(
        this.database,
        rawSlice.entries.map((entry) => entry.row),
        { hydrateBlobs: true },
      );
    }

    return {
      conversation: rawSlice.conversation,
      items: rawSlice.entries.map((entry, idx) => ({
        index: entry.index,
        message: hydratedMessages[idx]!,
        ...(entry.row._contentBlob ? { contentBlobBytes: entry.row._contentBlob.bytes } : {}),
        ...(entry.row._toolResultBlob
          ? { toolResultBlobBytes: entry.row._toolResultBlob.bytes }
          : {}),
      })),
      totalMessages: rawSlice.total,
      startIndex: rawSlice.startIndex,
      endIndex: rawSlice.endIndex,
      nextBeforeIndex: rawSlice.nextBeforeIndex,
      nextAfterIndex: rawSlice.nextAfterIndex,
      hasMore: rawSlice.hasMore,
      hasNewer: rawSlice.hasNewer,
      filter,
    };
  }

  /**
   * Single-message detail reader for on-demand expansion in Console summary mode.
   * Reads the conversation header's `messageIds` manifest (O(N) ID scan via `lastIndexOf`), then
   * performs bounded IndexedDB entity & blob reads (`messages.get` + bounded lookahead `bulkGet`)
   * for the target message and its immediately following paired toolResult rows.
   */
  async getMessageDetail(
    id: ConversationId,
    messageId: CanonicalMessage["id"],
  ): Promise<
    | {
        conversation: Conversation;
        index: number;
        message: CanonicalMessage;
        toolResults: CanonicalMessage[];
      }
    | undefined
  > {
    const rawDetail = await this.database.transaction(
      "r",
      this.database.conversations,
      this.database.messages,
      async () => {
        const storedConversation = await this.database.conversations.get(id);
        if (!storedConversation) return undefined;
        const conversation = ConversationSchema.parse(storedConversation);
        const index = conversation.messageIds.lastIndexOf(messageId);
        if (index < 0) return undefined;
        const targetRow = (await this.database.messages.get(messageId)) as
          | StoredMessageRecord
          | undefined;
        if (!targetRow || targetRow.conversationId !== conversation.id) return undefined;

        const wantedToolCallIds = new Set(
          Array.isArray(targetRow.toolCalls)
            ? targetRow.toolCalls
                .map((tc) => (tc && typeof tc.id === "string" ? tc.id : ""))
                .filter(Boolean)
            : [],
        );
        const pairedToolRows: StoredMessageRecord[] = [];
        if (wantedToolCallIds.size > 0) {
          const lookaheadCount = Math.min(wantedToolCallIds.size + 12, 48);
          const candidateIds = conversation.messageIds.slice(index + 1, index + 1 + lookaheadCount);
          if (candidateIds.length > 0) {
            const candidateRows = (await this.database.messages.bulkGet(candidateIds)) as Array<
              StoredMessageRecord | undefined
            >;
            for (const candidate of candidateRows) {
              if (!candidate) continue;
              if (candidate.role === "user") break;
              const tcId = candidate.toolResult?.toolCallId;
              if (candidate.role === "tool" && tcId && wantedToolCallIds.has(tcId)) {
                pairedToolRows.push(candidate);
              }
            }
          }
        }
        return { conversation, index, targetRow, pairedToolRows };
      },
    );
    if (!rawDetail) return undefined;
    const [hydratedTarget, ...hydratedTools] = await hydrateStoredMessages(
      this.database,
      [rawDetail.targetRow, ...rawDetail.pairedToolRows],
      { hydrateBlobs: true },
    );
    return {
      conversation: rawDetail.conversation,
      index: rawDetail.index,
      message: hydratedTarget!,
      toolResults: hydratedTools,
    };
  }

  async updateAgentStatus(
    runId: RunId,
    patchInput: unknown = {},
    signal?: AbortSignal,
  ): Promise<AgentStatusUpdateResult> {
    let activeTransaction: { abort(): void } | undefined;
    const abort = () => activeTransaction?.abort();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      return await this.database.transaction(
        "rw",
        this.database.runs,
        this.database.conversations,
        this.database.messages,
        async (transaction) => {
          activeTransaction = transaction;
          signal?.throwIfAborted();
          const storedRun = await this.database.runs.get(runId);
          if (storedRun === undefined) {
            return { ok: false, code: "not_found", error: "Agent Run 不存在" } as const;
          }
          const run = AgentRunSchema.parse(storedRun);
          const storedConversation = await this.database.conversations.get(run.conversationId);
          if (storedConversation === undefined) {
            return { ok: false, code: "not_found", error: "Agent 会话不存在" } as const;
          }
          const conversation = ConversationSchema.parse(storedConversation);
          const timestamp = this.now();
          // O(1) tail scan: find the most recent user message without loading the entire transcript.
          let taskCycleId = "";
          const total = conversation.messageIds.length;
          const chunkSize = 32;
          for (let end = total; end > 0 && taskCycleId === ""; end -= chunkSize) {
            const start = Math.max(0, end - chunkSize);
            const sliceIds = conversation.messageIds.slice(start, end);
            const sliceMessages = await this.database.messages.bulkGet(sliceIds);
            const found = currentTaskCycleId(
              sliceMessages.filter((message): message is CanonicalMessage => message !== undefined),
            );
            if (found) {
              taskCycleId = found;
              break;
            }
          }
          const runtimePatch =
            typeof patchInput === "object" && patchInput !== null && !Array.isArray(patchInput)
              ? {
                  ...patchInput,
                  taskCycleId,
                }
              : patchInput;
          const result = applyAgentStatusNotebook(
            conversation.agentStatus,
            runtimePatch,
            timestamp,
          );
          if (!result.ok) return result;
          const nextConversation = ConversationSchema.parse({
            ...conversation,
            agentStatus: result.status,
            revision: conversation.revision + 1,
            updatedAt: timestamp,
          });
          signal?.throwIfAborted();
          await this.database.conversations.put(nextConversation);
          signal?.throwIfAborted();
          return result;
        },
      );
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }

  async saveArtifactDescriptions(
    messageId: CanonicalMessage["id"],
    descriptions: Record<string, string>,
    updatedAt: number,
    signal?: AbortSignal,
  ): Promise<CanonicalMessage> {
    let activeTransaction: { abort(): void } | undefined;
    const abort = () => activeTransaction?.abort();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const updatedRaw = await this.database.transaction(
        "rw",
        this.database.conversations,
        this.database.messages,
        async (transaction) => {
          activeTransaction = transaction;
          signal?.throwIfAborted();
          const stored = (await this.database.messages.get(messageId)) as
            | StoredMessageRecord
            | undefined;
          if (stored === undefined) throw new Error("Attachment message is missing");
          const message = parseStoredCanonicalMessage(stored);
          const allowedIds = new Set([...message.artifactIds, ...message.modelArtifactIds]);
          if (Object.keys(descriptions).some((id) => !allowedIds.has(id as ArtifactId))) {
            throw new Error("Attachment description does not belong to the message");
          }
          const storedConversation = await this.database.conversations.get(message.conversationId);
          if (storedConversation === undefined)
            throw new Error("Attachment conversation is missing");
          const conversation = ConversationSchema.parse(storedConversation);
          const nextMessage = CanonicalMessageSchema.parse({
            ...message,
            artifactDescriptions: { ...message.artifactDescriptions, ...descriptions },
            updatedAt,
          });
          const nextStored = preserveStoredMessageEnvelope(stored, nextMessage);
          const nextConversation = ConversationSchema.parse({
            ...conversation,
            updatedAt,
            revision: conversation.revision + 1,
          });
          signal?.throwIfAborted();
          await this.database.messages.put(nextStored);
          await this.database.conversations.put(nextConversation);
          signal?.throwIfAborted();
          return nextStored;
        },
      );
      return hydrateStoredMessage(this.database, updatedRaw);
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
}

export class ArtifactRepository {
  constructor(private readonly database: DuoFlowDatabase) {}

  async put(input: unknown, blobInput: unknown, signal?: AbortSignal): Promise<StoredArtifact> {
    signal?.throwIfAborted();
    const artifact = StoredArtifactSchema.parse(input);
    const blob = ArtifactBlobRecordSchema.parse(blobInput);
    if (blob.sha256 !== artifact.sha256 || blob.size !== artifact.size) {
      throw new Error("Artifact metadata does not match its blob");
    }
    await this.database.transaction(
      "rw",
      this.database.artifacts,
      this.database.artifactBlobs,
      async () => {
        signal?.throwIfAborted();
        await this.database.artifactBlobs.put(blob);
        signal?.throwIfAborted();
        await this.database.artifacts.put(artifact);
        signal?.throwIfAborted();
      },
    );
    return artifact;
  }

  async get(id: ArtifactId): Promise<StoredArtifact | undefined> {
    return this.database.artifacts.get(id);
  }

  list(): Promise<StoredArtifact[]> {
    return this.database.artifacts.orderBy("createdAt").reverse().toArray();
  }

  getBlob(sha256: string): Promise<ArtifactBlobRecord | undefined> {
    return this.database.artifactBlobs.get(sha256);
  }

  async discard(id: ArtifactId): Promise<boolean> {
    return this.database.transaction(
      "rw",
      this.database.artifacts,
      this.database.artifactBlobs,
      async () => {
        const artifact = await this.database.artifacts.get(id);
        if (!artifact) return false;
        await this.database.artifacts.delete(id);
        if ((await this.database.artifacts.where("sha256").equals(artifact.sha256).count()) === 0) {
          await this.database.artifactBlobs.delete(artifact.sha256);
        }
        return true;
      },
    );
  }
}

export class ToolCallRepository {
  constructor(private readonly database: DuoFlowDatabase) {}

  async save(input: unknown): Promise<ToolCall> {
    const call = ToolCallSchema.parse(input);
    if (Dexie.currentTransaction === null) {
      const prepared = await prepareStoredToolCall(call);
      await this.database.transaction(
        "rw",
        [this.database.toolCalls, this.database.textBlobs],
        async () => {
          if (prepared.blobs.length > 0) {
            await persistPreparedTextBlobsInTx(this.database, prepared.blobs);
          }
          await this.database.toolCalls.put(prepared.record);
        },
      );
      if (prepared.blobs.length > 0) {
        cachePreparedTextBlobs(prepared.blobs);
      }
      return call;
    }
    const inlineRecord: StoredToolCallRecord = {
      ...call,
      _v: STORED_MESSAGE_SCHEMA_VERSION,
    };
    await this.database.toolCalls.put(inlineRecord);
    return call;
  }

  async get(id: ToolCallId): Promise<ToolCall | undefined> {
    const stored = (await this.database.toolCalls.get(id)) as StoredToolCallRecord | undefined;
    return stored === undefined ? undefined : hydrateStoredToolCall(this.database, stored);
  }

  async markUncertainWithLease(
    id: ToolCallId,
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    now = Date.now(),
  ): Promise<ToolCall | undefined> {
    const updatedRaw = await this.database.transaction(
      "rw",
      [this.database.toolCalls, this.database.conversationLeases],
      async () => {
        const lease = await this.database.conversationLeases.get(conversationId);
        if (
          lease?.owner !== authority.owner ||
          lease.token !== authority.token ||
          lease.expiresAt <= now
        ) {
          throw new Error("Conversation lease authority is stale");
        }
        const stored = (await this.database.toolCalls.get(id)) as StoredToolCallRecord | undefined;
        if (!stored) return undefined;
        const current = ToolCallSchema.parse(stripToolCallStorageFields(stored));
        if (!["dispatched", "acknowledged", "uncertain"].includes(current.status)) {
          return undefined;
        }
        const uncertain = ToolCallSchema.parse({ ...current, status: "uncertain", updatedAt: now });
        const nextStored: StoredToolCallRecord = {
          ...uncertain,
          ...(stored._v === undefined ? {} : { _v: stored._v }),
          ...(stored._observationBlob === undefined
            ? {}
            : {
                observation: stored.observation,
                _observationBlob: stored._observationBlob,
              }),
        };
        await this.database.toolCalls.put(nextStored);
        return nextStored;
      },
    );
    return updatedRaw === undefined ? undefined : hydrateStoredToolCall(this.database, updatedRaw);
  }
}

export class SubAgentRunRepository {
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async get(
    ownerConversationId: ConversationId,
    toolCallId: string,
  ): Promise<SubAgentRunRecord | null> {
    const row = await this.database.subAgentRuns
      .where("[ownerConversationId+toolCallId]")
      .equals([ownerConversationId, toolCallId])
      .first();
    return row === undefined ? null : SubAgentRunRecordSchema.parse(row);
  }

  async list(ownerConversationId: ConversationId): Promise<SubAgentRunRecord[]> {
    const rows = await this.database.subAgentRuns
      .where("ownerConversationId")
      .equals(ownerConversationId)
      .sortBy("startedAt");
    return rows.map((row) => SubAgentRunRecordSchema.parse(row));
  }

  async save(
    input: Omit<SubAgentRunRecord, "id" | "updatedAt"> & { id?: string },
  ): Promise<SubAgentRunRecord> {
    return this.database.transaction("rw", this.database.subAgentRuns, async () => {
      const current = await this.get(input.ownerConversationId, input.toolCallId);
      const row = SubAgentRunRecordSchema.parse({
        ...input,
        id: current?.id ?? input.id ?? `subagent_${crypto.randomUUID()}`,
        updatedAt: Math.max(this.now(), (current?.updatedAt ?? 0) + 1),
        startedAt: current?.startedAt ?? input.startedAt,
      });
      await this.database.subAgentRuns.put(row);
      return row;
    });
  }

  async deleteForConversation(ownerConversationId: ConversationId): Promise<void> {
    await this.database.subAgentRuns
      .where("ownerConversationId")
      .equals(ownerConversationId)
      .delete();
  }
}

export class RuntimeTaskRepository {
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async put(input: unknown): Promise<RuntimeTask> {
    const task = RuntimeTaskSchema.parse(input);
    await this.database.runtimeTasks.put(task);
    return task;
  }

  async add(input: unknown): Promise<RuntimeTask> {
    const task = RuntimeTaskSchema.parse(input);
    await this.database.runtimeTasks.add(task);
    return task;
  }

  async get(id: string): Promise<RuntimeTask | undefined> {
    const task = await this.database.runtimeTasks.get(id);
    return task === undefined ? undefined : RuntimeTaskSchema.parse(task);
  }

  async list(options: { dueAt?: number; pluginId?: string } = {}): Promise<RuntimeTask[]> {
    const tasks = await this.database.runtimeTasks.toArray();
    return tasks
      .filter((task) => options.pluginId === undefined || task.pluginId === options.pluginId)
      .filter(
        (task) =>
          options.dueAt === undefined ||
          (task.nextRunAt !== null && task.nextRunAt <= options.dueAt),
      )
      .map((task) => RuntimeTaskSchema.parse(task))
      .sort((left, right) =>
        options.dueAt === undefined
          ? right.updatedAt - left.updatedAt
          : (left.nextRunAt ?? Number.MAX_SAFE_INTEGER) -
            (right.nextRunAt ?? Number.MAX_SAFE_INTEGER),
      );
  }

  async claimDue(
    id: string,
    owner: string,
    scheduledAt: number,
    ttlMs: number,
  ): Promise<RuntimeTask | undefined> {
    return this.database.transaction("rw", this.database.runtimeTasks, async () => {
      const current = await this.database.runtimeTasks.get(id);
      const now = this.now();
      if (
        current === undefined ||
        !current.enabled ||
        current.nextRunAt !== scheduledAt ||
        current.nextRunAt > now ||
        (current.claim !== undefined && current.claim.expiresAt > now)
      ) {
        return undefined;
      }
      const claim = {
        token: `claim_${crypto.randomUUID()}`,
        owner,
        scheduledAt,
        claimedAt: now,
        expiresAt: now + Math.max(1_000, ttlMs),
      };
      const next = RuntimeTaskSchema.parse({
        ...current,
        claim,
        lastStatus: "running",
        updatedAt: now,
      });
      await this.database.runtimeTasks.put(next);
      return next;
    });
  }

  async complete(id: string, claimToken: string, patch: Partial<RuntimeTask>): Promise<boolean> {
    return this.database.transaction("rw", this.database.runtimeTasks, async () => {
      const current = await this.database.runtimeTasks.get(id);
      if (current === undefined || current.claim?.token !== claimToken) return false;
      const next = RuntimeTaskSchema.parse({
        ...current,
        ...patch,
        claim: undefined,
        updatedAt: this.now(),
      });
      await this.database.runtimeTasks.put(next);
      return true;
    });
  }

  async renewClaim(id: string, claimToken: string, ttlMs: number): Promise<boolean> {
    return this.database.transaction("rw", this.database.runtimeTasks, async () => {
      const current = await this.database.runtimeTasks.get(id);
      if (current === undefined || current.claim?.token !== claimToken) return false;
      const now = this.now();
      if (!current.enabled || current.claim.expiresAt <= now) return false;
      const next = RuntimeTaskSchema.parse({
        ...current,
        claim: {
          ...current.claim,
          expiresAt: now + Math.max(1_000, ttlMs),
        },
        updatedAt: now,
      });
      await this.database.runtimeTasks.put(next);
      return true;
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.database.transaction("rw", this.database.runtimeTasks, async () => {
      const current = await this.database.runtimeTasks.get(id);
      if (current === undefined) return false;
      await this.database.runtimeTasks.delete(id);
      return true;
    });
  }
}

export class RemoteControlTaskRepository {
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async receiveClaim(input: unknown): Promise<void> {
    const task = RemoteTaskSchema.parse(input);
    if (!task.claimToken) throw new Error("Claimed Remote task has no claim token");
    await this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(task.taskId);
      const prepared = current?.runId !== undefined;
      await this.database.remoteTasks.put({
        id: task.taskId,
        task: prepared
          ? {
              ...task,
              resolvedTabId: current.task.resolvedTabId,
              resolvedConvId: current.task.resolvedConvId,
            }
          : task,
        ...(current?.tabId === undefined ? {} : { tabId: current.tabId }),
        ...(current?.runId === undefined ? {} : { runId: current.runId }),
        ...(current?.runOwnership === undefined ? {} : { runOwnership: current.runOwnership }),
        createdTab: current?.createdTab ?? false,
        executionStatus: prepared ? "prepared" : "claimed",
        receivedAt: current?.receivedAt ?? this.now(),
        updatedAt: this.now(),
      });
    });
  }

  async savePreparedTab(id: string, tabId: number, createdTab: boolean): Promise<void> {
    await this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(id);
      if (!current) throw new Error("Remote task claim is missing");
      await this.database.remoteTasks.put({
        ...current,
        task: RemoteTaskSchema.parse({ ...current.task, resolvedTabId: String(tabId) }),
        tabId,
        createdTab,
        updatedAt: this.now(),
      });
    });
  }

  async setNavigationIntent(
    id: string,
    navigationIntent: RemoteNavigationIntent | undefined,
  ): Promise<void> {
    await this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(id);
      if (!current) throw new Error("Remote task is missing from local storage");
      await this.database.remoteTasks.put({
        ...current,
        ...(navigationIntent === undefined
          ? { navigationIntent: undefined }
          : { navigationIntent }),
        updatedAt: this.now(),
      });
    });
  }

  async prepare(
    input: unknown,
    runId: RunId,
    createdTab: boolean,
    runOwnership: "none" | "draft" | "conversation" = "none",
  ): Promise<void> {
    const task = RemoteTaskSchema.parse(input);
    if (!task.claimToken) throw new Error("Prepared Remote task has no claim token");
    const tabless = isRemoteAgentTabId(task.resolvedTabId);
    const tabId = tabless ? undefined : Number(task.resolvedTabId);
    if (!tabless && (!Number.isInteger(tabId) || (tabId ?? -1) < 0)) {
      throw new Error("Prepared Remote task has no resolved Tab");
    }
    await this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(task.taskId);
      await this.database.remoteTasks.put({
        id: task.taskId,
        task,
        ...(tabId === undefined ? {} : { tabId }),
        runId,
        runOwnership,
        createdTab,
        executionStatus: "prepared",
        receivedAt: current?.receivedAt ?? this.now(),
        updatedAt: this.now(),
      });
    });
  }

  async receive(input: unknown): Promise<RemoteTask> {
    const task = RemoteTaskSchema.parse(input);
    const tabless = isRemoteAgentTabId(task.resolvedTabId) || isRemoteAgentTabId(task.target.tabId);
    await this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(task.taskId);
      const tabId =
        current?.tabId ??
        (tabless
          ? undefined
          : (() => {
              throw new Error("Remote task Tab binding is missing");
            })());
      await this.database.remoteTasks.put({
        id: task.taskId,
        task,
        ...(tabId === undefined ? {} : { tabId }),
        runId:
          current?.runId ??
          (() => {
            throw new Error("Remote task Run binding is missing");
          })(),
        ...(current.runOwnership === undefined ? {} : { runOwnership: current.runOwnership }),
        createdTab: current?.createdTab ?? false,
        executionStatus:
          current.executionStatus === "prepared" ? "received" : current.executionStatus,
        receivedAt: current?.receivedAt ?? this.now(),
        updatedAt: this.now(),
      });
    });
    return task;
  }

  discardPrepared(id: string): Promise<void> {
    return this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(id);
      if (current?.executionStatus === "claimed" || current?.executionStatus === "prepared") {
        await this.database.remoteTasks.delete(id);
      }
    });
  }

  async claimExecution(id: string): Promise<boolean> {
    return this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(id);
      if (current?.executionStatus !== "received") return false;
      await this.database.remoteTasks.put({
        ...current,
        executionStatus: "executing",
        updatedAt: this.now(),
      });
      return true;
    });
  }

  async listRecoverable(): Promise<StoredRemoteTask[]> {
    return this.database.transaction(
      "r",
      this.database.remoteTasks,
      this.database.remoteOutbox,
      async () => {
        const [records, outbox] = await Promise.all([
          this.database.remoteTasks.toArray(),
          this.database.remoteOutbox.toArray(),
        ]);
        const pendingTaskIds = new Set(outbox.map(({ taskId }) => taskId));
        return records.filter(
          ({ id, executionStatus }) =>
            executionStatus === "prepared" ||
            executionStatus === "claimed" ||
            executionStatus === "received" ||
            executionStatus === "executing" ||
            (executionStatus === "reported" && pendingTaskIds.has(id)),
        );
      },
    );
  }

  async refreshAcceptance(input: unknown): Promise<void> {
    const task = RemoteTaskSchema.parse(input);
    if (!task.executionToken) throw new Error("Recovered Remote task has no execution token");
    const executionToken = task.executionToken;
    await this.database.transaction(
      "rw",
      this.database.remoteTasks,
      this.database.remoteOutbox,
      async () => {
        const current = await this.database.remoteTasks.get(task.taskId);
        if (!current) throw new Error("Recovered Remote task is missing from local storage");
        await this.database.remoteTasks.put({
          ...current,
          task,
          executionStatus:
            current.executionStatus === "prepared" ? "received" : current.executionStatus,
          updatedAt: this.now(),
        });
        const pending = await this.database.remoteOutbox
          .where("taskId")
          .equals(task.taskId)
          .toArray();
        await this.database.remoteOutbox.bulkPut(
          pending.map((record) => ({ ...record, executionToken })),
        );
      },
    );
  }

  async allocateSequence(taskId: string, observedSequence: number): Promise<number> {
    return this.database.transaction("rw", this.database.remoteTasks, async () => {
      const current = await this.database.remoteTasks.get(taskId);
      if (!current?.task.execution) throw new Error("Remote task execution is missing");
      if (current.executionStatus === "reported") {
        throw new Error("Remote task is already terminal");
      }
      const sequence = Math.max(current.task.execution.lastSequence, observedSequence) + 1;
      await this.database.remoteTasks.put({
        ...current,
        task: {
          ...current.task,
          execution: { ...current.task.execution, lastSequence: sequence },
        },
        updatedAt: this.now(),
      });
      return sequence;
    });
  }

  async recordTerminal(
    taskId: string,
    executionToken: string,
    type: "completed" | "failed" | "cancelled",
    payload: Record<string, unknown>,
    outboxId: string,
  ): Promise<void> {
    await this.database.transaction(
      "rw",
      this.database.remoteTasks,
      this.database.remoteOutbox,
      async () => {
        const current = await this.database.remoteTasks.get(taskId);
        if (!current) throw new Error("Remote task is missing from local storage");
        if (current.executionStatus === "reported") return;
        const sequence = Math.max(current.task.execution?.lastSequence ?? 0, 1) + 1;
        await this.database.remoteOutbox.put({
          id: outboxId,
          taskId,
          executionToken,
          sequence,
          type,
          payload,
          createdAt: this.now(),
        });
        await this.database.remoteTasks.put({
          ...current,
          task:
            current.task.execution === null
              ? current.task
              : {
                  ...current.task,
                  execution: { ...current.task.execution, lastSequence: sequence },
                },
          executionStatus: "reported",
          updatedAt: this.now(),
        });
      },
    );
  }

  acknowledgeTerminal(outboxId: string): Promise<void> {
    return this.database.remoteOutbox.delete(outboxId).then(() => undefined);
  }
}
