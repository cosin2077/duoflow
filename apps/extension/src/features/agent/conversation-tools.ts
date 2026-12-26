import {
  AgentBehaviorSettingsSchema,
  type Conversation,
  ConversationIdSchema,
  ConversationSchema,
  domainError,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import { hydrateStoredMessages, type StoredMessageRecord } from "../../platform/storage/text-blobs";
import type { ArtifactService } from "../artifacts/service";
import type { ToolRegistry } from "../tools/registry";
import type { AgentConfigSettingsAdapter } from "./agent-config-tools";
import type { BrowserRuntimeToolDependencies } from "./browser-runtime-tools";
import { registerConversationExportTool } from "./conversation-export";
import { defineTool, objectParameters } from "./tool-definition";

const SearchConversationsSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    maxResults: z.number().int().min(1).max(20).default(8),
  })
  .strict();

const GetConversationSchema = z
  .object({
    conversationId: ConversationIdSchema,
    maxMessages: z.number().int().min(1).max(200).default(80),
    maxChars: z.number().int().min(1_000).max(100_000).default(30_000),
  })
  .strict();

const localRead = {
  scope: "browser",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: [],
  runtime: { outputTrust: "cross-tab", timeoutMs: 30_000, surfaces: ["agent"] },
} as const;

function normalizedText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function matchingSnippet(content: string, query: string, maxLength = 320): string {
  const text = normalizedText(content);
  if (text.length <= maxLength) return text;
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  const start = Math.max(0, Math.min(index - 80, text.length - maxLength));
  return `${start > 0 ? "..." : ""}${text.slice(start, start + maxLength)}${
    start + maxLength < text.length ? "..." : ""
  }`;
}

function conversationMetadata(conversation: Conversation) {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    revision: conversation.revision,
  };
}

export function registerConversationTools(
  registry: ToolRegistry,
  database: DuoFlowDatabase,
  exportDependencies?: {
    artifacts: Pick<ArtifactService, "get">;
    downloads: BrowserRuntimeToolDependencies["downloads"];
    agentConfig?: AgentConfigSettingsAdapter;
  },
): ToolRegistry {
  if (exportDependencies) {
    registerConversationExportTool(
      registry,
      database,
      exportDependencies.artifacts,
      exportDependencies.downloads,
      async () =>
        (await exportDependencies.agentConfig?.load()) ??
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          agent: AgentBehaviorSettingsSchema.parse({}),
        }),
    );
  }
  return registry
    .register(
      defineTool(
        "conversation_search",
        "按标题或消息正文搜索本地历史会话，返回会话 ID 和有限匹配片段",
        objectParameters(
          {
            query: { type: "string", minLength: 1, maxLength: 500 },
            maxResults: { type: "integer", minimum: 1, maximum: 20, default: 8 },
          },
          ["query"],
        ),
        localRead,
      ),
      async (call) => {
        const { query, maxResults } = SearchConversationsSchema.parse(call.arguments);
        const normalizedQuery = query.toLocaleLowerCase();
        const conversations = (
          await database.conversations.orderBy("updatedAt").reverse().toArray()
        )
          .map((conversation) => ConversationSchema.parse(conversation))
          .filter((conversation) => conversation.ephemeralTask !== true);
        const results: Array<{
          conversationId: Conversation["id"];
          title: string;
          updatedAt: number;
          match: "title" | "message";
          snippet: string;
        }> = [];

        for (const conversation of conversations) {
          if (results.length >= maxResults) break;
          if (conversation.title.toLocaleLowerCase().includes(normalizedQuery)) {
            results.push({
              conversationId: conversation.id,
              title: conversation.title,
              updatedAt: conversation.updatedAt,
              match: "title",
              snippet: matchingSnippet(conversation.title, query),
            });
            continue;
          }

          const storedMessages = (await database.messages.bulkGet(
            conversation.messageIds,
          )) as Array<StoredMessageRecord | undefined>;
          const hydratedMessages = await hydrateStoredMessages(
            database,
            storedMessages.filter(
              (message): message is StoredMessageRecord => message !== undefined,
            ),
          );
          const matchedMessage = hydratedMessages.find((message) =>
            message.content.toLocaleLowerCase().includes(normalizedQuery),
          );
          if (matchedMessage === undefined) continue;
          results.push({
            conversationId: conversation.id,
            title: conversation.title,
            updatedAt: conversation.updatedAt,
            match: "message",
            snippet: matchingSnippet(matchedMessage.content, query),
          });
        }

        return { observation: JSON.stringify({ query, count: results.length, results }) };
      },
    )
    .register(
      defineTool(
        "conversation_get",
        "读取本地历史会话的最近消息，并限制消息数和正文字符数",
        objectParameters(
          {
            conversationId: { type: "string" },
            maxMessages: { type: "integer", minimum: 1, maximum: 200, default: 80 },
            maxChars: { type: "integer", minimum: 1_000, maximum: 100_000, default: 30_000 },
          },
          ["conversationId"],
        ),
        localRead,
      ),
      async (call) => {
        const { conversationId, maxMessages, maxChars } = GetConversationSchema.parse(
          call.arguments,
        );
        const storedConversation = await database.conversations.get(conversationId);
        if (storedConversation === undefined) {
          throw domainError("NOT_FOUND", "Conversation not found");
        }
        const conversation = ConversationSchema.parse(storedConversation);
        if (conversation.ephemeralTask === true) {
          throw domainError("NOT_FOUND", "Conversation not found");
        }
        const candidateIds = conversation.messageIds.slice(-maxMessages);
        const storedMessages = (await database.messages.bulkGet(candidateIds)) as Array<
          StoredMessageRecord | undefined
        >;
        const hydratedMessages = await hydrateStoredMessages(
          database,
          storedMessages.filter((message): message is StoredMessageRecord => message !== undefined),
        );
        let remainingChars = maxChars;
        let contentTruncated = false;
        const messages = hydratedMessages.map((message) => {
          const content = message.content.slice(0, remainingChars);
          if (content.length < message.content.length) contentTruncated = true;
          remainingChars -= content.length;
          return {
            id: message.id,
            role: message.role,
            content,
            ...(message.reasoning === undefined ? {} : { reasoning: message.reasoning }),
            ...(message.toolCalls === undefined ? {} : { toolCalls: message.toolCalls }),
            ...(message.toolResult === undefined ? {} : { toolResult: message.toolResult }),
            status: message.status,
            createdAt: message.createdAt,
          };
        });

        return {
          observation: JSON.stringify({
            conversation: conversationMetadata(conversation),
            messageCount: conversation.messageIds.length,
            returnedMessageCount: messages.length,
            truncated: contentTruncated || conversation.messageIds.length > candidateIds.length,
            messages,
          }),
        };
      },
    );
}
