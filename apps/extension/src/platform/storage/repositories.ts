import {
  type AgentRun,
  AgentRunSchema,
  type ArtifactId,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type Conversation,
  type ConversationId,
  ConversationSchema,
  type RunId,
  type RuntimeTask,
  RuntimeTaskSchema,
  type ToolCall,
  type ToolCallId,
  ToolCallSchema,
} from "@web-assist/contracts";

import {
  type ArtifactBlobRecord,
  ArtifactBlobRecordSchema,
  type StoredArtifact,
  StoredArtifactSchema,
  type WebAssistDatabase,
} from "./database";

export class RunRepository {
  constructor(private readonly database: WebAssistDatabase) {}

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
    return stored.map((run) => AgentRunSchema.parse(run));
  }
}

export interface ConversationAggregate {
  conversation: Conversation;
  messages: CanonicalMessage[];
}

export class ConversationRepository {
  constructor(private readonly database: WebAssistDatabase) {}

  async save(conversationInput: unknown, messageInputs: readonly unknown[]): Promise<void> {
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
      this.database.conversations,
      this.database.messages,
      async () => {
        const obsoleteMessageIds = await this.database.messages
          .where("conversationId")
          .equals(conversation.id)
          .primaryKeys();
        const retainedMessageIds = new Set(conversation.messageIds);
        await this.database.messages.bulkDelete(
          obsoleteMessageIds.filter((id) => !retainedMessageIds.has(id)),
        );
        await this.database.messages.bulkPut(messages);
        await this.database.conversations.put(conversation);
      },
    );
  }

  async get(id: ConversationId): Promise<ConversationAggregate | undefined> {
    const storedConversation = await this.database.conversations.get(id);
    if (storedConversation === undefined) {
      return undefined;
    }

    const conversation = ConversationSchema.parse(storedConversation);
    const storedMessages = await this.database.messages.bulkGet(conversation.messageIds);
    const messages = storedMessages.map((message, index) => {
      if (message === undefined) {
        throw new Error(`Conversation message is missing at index ${index}`);
      }
      return CanonicalMessageSchema.parse(message);
    });

    return { conversation, messages };
  }
}

export class ArtifactRepository {
  constructor(private readonly database: WebAssistDatabase) {}

  async put(input: unknown, blobInput: unknown): Promise<StoredArtifact> {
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
        await this.database.artifactBlobs.put(blob);
        await this.database.artifacts.put(artifact);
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
}

export class ToolCallRepository {
  constructor(private readonly database: WebAssistDatabase) {}

  async save(input: unknown): Promise<ToolCall> {
    const call = ToolCallSchema.parse(input);
    await this.database.toolCalls.put(call);
    return call;
  }

  async get(id: ToolCallId): Promise<ToolCall | undefined> {
    const stored = await this.database.toolCalls.get(id);
    return stored === undefined ? undefined : ToolCallSchema.parse(stored);
  }
}

export class RuntimeTaskRepository {
  constructor(
    private readonly database: WebAssistDatabase,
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
