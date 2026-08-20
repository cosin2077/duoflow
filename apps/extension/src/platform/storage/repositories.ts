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
