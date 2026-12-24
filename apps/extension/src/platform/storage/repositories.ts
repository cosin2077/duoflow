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
  return CanonicalMessageSchema.parse(raw);
}

export interface ConversationAggregate {
  conversation: Conversation;
  messages: CanonicalMessage[];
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
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async save(
    conversationInput: unknown,
    messageInputs: readonly unknown[],
    options: { expectedRevision?: number; lease?: ConversationLeaseAuthority } = {},
  ): Promise<void> {
    const conversation = ConversationSchema.parse(conversationInput);
    const messages = messageInputs.map((message) => CanonicalMessageSchema.parse(message));
    const messageIds = new Set(messages.map((message) => message.id));

    if (
      messages.some((message) => message.conversationId !== conversation.id) ||
      conversation.messageIds.length !== messageIds.size ||
      conversation.messageIds.some((id) => !messageIds.has(id))
    ) {
      throw new Error("Conversation message does not match its aggregate");
    }

    await this.database.transaction(
      "rw",
      [
        this.database.conversations,
        this.database.messages,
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
              ...storedState
            } = currentConversation;
            const {
              agentStatus: _incomingAgentStatus,
              revision: _incomingRevision,
              updatedAt: _incomingUpdatedAt,
              ...incomingState
            } = conversation;
            const storedMessages = await this.database.messages.bulkGet(
              messages.map(({ id }) => id),
            );
            const unchangedMessages = messages.every((message, index) => {
              const stored = storedMessages[index];
              if (stored === undefined) return false;
              const canonicalStored = CanonicalMessageSchema.parse(stored);
              const canonicalIncoming = CanonicalMessageSchema.parse({
                ...message,
                ...(canonicalStored.collapsed === undefined
                  ? {}
                  : { collapsed: canonicalStored.collapsed }),
              });
              return JSON.stringify(canonicalIncoming) === JSON.stringify(canonicalStored);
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
        for (const message of messages) {
          if (message.role === "user" && message.kind === undefined) {
            const messageTime = Math.max(message.updatedAt ?? 0, message.createdAt ?? 0);
            if (messageTime > latestUserMessageAt) latestUserMessageAt = messageTime;
          }
        }
        const persistedConversation = ConversationSchema.parse({
          ...conversation,
          revision: Math.max(conversation.revision, currentConversation?.revision ?? 0),
          updatedAt: Math.max(conversation.updatedAt, currentConversation?.updatedAt ?? 0),
          ...(latestUserMessageAt > 0 ? { lastUserMessageAt: latestUserMessageAt } : {}),
          ...(agentStatus === undefined ? {} : { agentStatus }),
        });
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
        const storedMessages = await this.database.messages.bulkGet(messages.map(({ id }) => id));
        const messagesToPut: CanonicalMessage[] = [];
        for (let index = 0; index < messages.length; index += 1) {
          const message = messages[index];
          if (message === undefined) continue;
          const stored = storedMessages[index];
          const next =
            stored?.collapsed === undefined || message.collapsed === stored.collapsed
              ? message
              : { ...message, collapsed: stored.collapsed };
          if (
            stored !== undefined &&
            stored.updatedAt === next.updatedAt &&
            stored.status === next.status &&
            stored.content === next.content &&
            stored.reasoning === next.reasoning &&
            stored.collapsed === next.collapsed &&
            stored.runOutcome === next.runOutcome &&
            stored.incompleteReason === next.incompleteReason &&
            stored.traceError === next.traceError &&
            (stored.toolCalls?.length ?? 0) === (next.toolCalls?.length ?? 0) &&
            stored.artifactIds.length === next.artifactIds.length &&
            JSON.stringify(stored) === JSON.stringify(next)
          ) {
            continue;
          }
          messagesToPut.push(next);
        }
        if (messagesToPut.length > 0) {
          await this.database.messages.bulkPut(messagesToPut);
        }
        await this.database.conversations.put(persistedConversation);
      },
    );
  }

  /**
   * O(1) single-message upsert for high-frequency streaming checkpoints: avoids loading,
   * re-parsing, and diffing the entire conversation transcript every 120ms.
   */
  async upsertStreamingMessage(
    conversationId: ConversationId,
    messageInput: unknown,
    updatedAt: number,
    options: { lease?: ConversationLeaseAuthority } = {},
  ): Promise<Conversation> {
    const message = CanonicalMessageSchema.parse(messageInput);
    if (message.conversationId !== conversationId) {
      throw new Error("Streaming message does not match its conversation");
    }
    let persistedConversation: Conversation | undefined;
    await this.database.transaction(
      "rw",
      [
        this.database.conversations,
        this.database.messages,
        ...(options.lease === undefined ? [] : [this.database.conversationLeases]),
      ],
      async () => {
        const storedConversation = await this.database.conversations.get(conversationId);
        if (!storedConversation) {
          throw domainError("INTERNAL", "Run conversation is missing");
        }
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
        const messageIds = currentConversation.messageIds.includes(message.id)
          ? currentConversation.messageIds
          : [...currentConversation.messageIds, message.id];
        persistedConversation = ConversationSchema.parse({
          ...currentConversation,
          messageIds,
          updatedAt,
          revision: currentConversation.revision + 1,
        });
        await this.database.messages.put(message);
        await this.database.conversations.put(persistedConversation);
      },
    );
    return persistedConversation!;
  }

  async setMessageCollapsed(messageId: CanonicalMessage["id"], collapsed: boolean): Promise<void> {
    await this.database.transaction("rw", this.database.messages, async () => {
      const stored = await this.database.messages.get(messageId);
      if (stored === undefined) throw new Error("Conversation message is missing");
      const message = CanonicalMessageSchema.parse(stored);
      // Only assistant messages persist collapsed state in the contract; ignore user messages
      // safely so we never write a record that fails CanonicalMessageSchema on read.
      if (message.role !== "assistant") return;
      const next = CanonicalMessageSchema.parse({ ...message, collapsed });
      await this.database.messages.put(next);
    });
  }

  async dismissNoticeMessage(
    conversationId: ConversationId,
    messageId: CanonicalMessage["id"],
  ): Promise<boolean> {
    return this.database.transaction(
      "rw",
      [this.database.conversations, this.database.messages],
      async () => {
        const storedConversation = await this.database.conversations.get(conversationId);
        if (storedConversation === undefined) return false;
        const conversation = ConversationSchema.parse(storedConversation);
        if (!conversation.messageIds.includes(messageId)) return false;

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
        const nextConversation = ConversationSchema.parse({
          ...conversation,
          messageIds: nextMessageIds,
          revision: conversation.revision + 1,
        });
        await this.database.messages.delete(messageId);
        await this.database.conversations.put(nextConversation);
        return true;
      },
    );
  }

  async get(id: ConversationId): Promise<ConversationAggregate | undefined> {
    return this.database.transaction(
      "r",
      [this.database.conversations, this.database.messages],
      async () => {
        const storedConversation = await this.database.conversations.get(id);
        if (storedConversation === undefined) return undefined;

        const conversation = ConversationSchema.parse(storedConversation);
        const storedMessages = await this.database.messages.bulkGet(conversation.messageIds);
        const messages = storedMessages.map((message, index) => {
          if (message === undefined) {
            throw new Error(`Conversation message is missing at index ${index}`);
          }
          return parseStoredCanonicalMessage(message);
        });

        return { conversation, messages };
      },
    );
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
        [this.database.runs, this.database.conversations, this.database.messages],
        async (transaction) => {
          activeTransaction = transaction;
          signal?.throwIfAborted();
          const storedRun = await this.database.runs.get(runId);
          if (storedRun === undefined) {
            return { ok: false, code: "not_found", error: "Agent Run 不存在" };
          }
          const run = AgentRunSchema.parse(storedRun);
          const storedConversation = await this.database.conversations.get(run.conversationId);
          if (storedConversation === undefined) {
            return { ok: false, code: "not_found", error: "Agent 会话不存在" };
          }
          const conversation = ConversationSchema.parse(storedConversation);
          const timestamp = this.now();
          const storedMessages = await this.database.messages.bulkGet(conversation.messageIds);
          const taskCycleId =
            currentTaskCycleId(
              storedMessages.filter(
                (message): message is CanonicalMessage => message !== undefined,
              ),
            ) ?? "";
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
      return await this.database.transaction(
        "rw",
        this.database.conversations,
        this.database.messages,
        async (transaction) => {
          activeTransaction = transaction;
          signal?.throwIfAborted();
          const stored = await this.database.messages.get(messageId);
          if (stored === undefined) throw new Error("Attachment message is missing");
          const message = CanonicalMessageSchema.parse(stored);
          const allowedIds = new Set([...message.artifactIds, ...message.modelArtifactIds]);
          if (Object.keys(descriptions).some((id) => !allowedIds.has(id as ArtifactId))) {
            throw new Error("Attachment description does not belong to the message");
          }
          const conversationInput = await this.database.conversations.get(message.conversationId);
          if (conversationInput === undefined)
            throw new Error("Attachment conversation is missing");
          const conversation = ConversationSchema.parse(conversationInput);
          const nextMessage = CanonicalMessageSchema.parse({
            ...message,
            artifactDescriptions: { ...message.artifactDescriptions, ...descriptions },
            updatedAt,
          });
          const nextConversation = ConversationSchema.parse({
            ...conversation,
            updatedAt,
            revision: conversation.revision + 1,
          });
          signal?.throwIfAborted();
          await this.database.messages.put(nextMessage);
          await this.database.conversations.put(nextConversation);
          signal?.throwIfAborted();
          return nextMessage;
        },
      );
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
    await this.database.toolCalls.put(call);
    return call;
  }

  async get(id: ToolCallId): Promise<ToolCall | undefined> {
    const stored = await this.database.toolCalls.get(id);
    return stored === undefined ? undefined : ToolCallSchema.parse(stored);
  }

  async markUncertainWithLease(
    id: ToolCallId,
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    now = Date.now(),
  ): Promise<ToolCall | undefined> {
    return this.database.transaction(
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
        const stored = await this.database.toolCalls.get(id);
        if (!stored) return undefined;
        const current = ToolCallSchema.parse(stored);
        if (!["dispatched", "acknowledged", "uncertain"].includes(current.status)) {
          return undefined;
        }
        const uncertain = ToolCallSchema.parse({ ...current, status: "uncertain", updatedAt: now });
        await this.database.toolCalls.put(uncertain);
        return uncertain;
      },
    );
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
