import {
  ConversationIdSchema,
  MemoryIdSchema,
  type ToolCall,
  type ToolCapability,
} from "@web-assist/contracts";
import { z } from "zod";

import type { MemoryService } from "../research/memory";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const MemorizeSchema = z
  .object({
    scope: z.enum(["site", "global"]).default("site"),
    content: z.string().min(1).max(50_000),
    provenance: z.string().min(1).max(500).default("Agent memory"),
    confirmed: z.boolean().optional(),
  })
  .strict();
const MemoryScopeSchema = z.enum(["global", "site", "all", "both"]);
const ManageMemorySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), scope: MemoryScopeSchema.default("all") }).strict(),
  z
    .object({
      action: z.literal("search"),
      query: z.string().trim().min(1).max(160),
      limit: z.number().int().min(1).max(20).optional(),
      scope: MemoryScopeSchema.default("all"),
    })
    .strict(),
  z
    .object({
      action: z.literal("get"),
      id: z.string().min(1),
      scope: MemoryScopeSchema.default("all"),
    })
    .strict(),
  z
    .object({
      action: z.literal("update"),
      id: z.string().min(1),
      scope: MemoryScopeSchema.default("all"),
      title: z.string().max(100).optional(),
      active: z.boolean().optional(),
      expected_revision: z.number().int().positive().optional(),
      confirmed: z.boolean().optional(),
    })
    .strict()
    .refine((input) => input.title !== undefined || input.active !== undefined),
  z
    .object({
      action: z.literal("delete"),
      scope: MemoryScopeSchema.default("both"),
      contains: z.string().trim().min(1).max(1_000),
      confirmed: z.boolean().optional(),
    })
    .strict(),
]);

const memoryReadCapability = {
  scope: "local",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: [],
} as const;
const memoryWrite = {
  scope: "local",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: ["storage"],
  runtime: { outputTrust: "local-file", timeoutMs: 60_000, surfaces: ["agent"] },
} as const;
const MEMORY_DIRECTORY_MAX_ITEMS = 20;
const MEMORY_OVERVIEW_MAX_ITEMS = 3;
const MEMORY_PREVIEW_MAX_CHARS = 180;

function classifiedMemoryWrite(): ToolCapability {
  return {
    scope: memoryWrite.scope,
    effect: memoryWrite.effect,
    risk: memoryWrite.risk,
    executor: memoryWrite.executor,
    replay: memoryWrite.replay,
    permissions: [...memoryWrite.permissions],
  };
}

function classifyManageMemoryCapability(call: ToolCall): ToolCapability {
  const action = String(call.arguments.action);
  const confirmed = call.arguments.confirmed === true;
  if (["list", "search", "get"].includes(action) || !confirmed) {
    return { ...memoryReadCapability, permissions: [...memoryReadCapability.permissions] };
  }
  return classifiedMemoryWrite();
}

function scopeContains(scope: "global" | "site" | "all" | "both", recordScope: "global" | "site") {
  return scope === "all" || scope === "both" || scope === recordScope;
}

function confirmationRequired(action: string, details: Record<string, unknown>) {
  return {
    observation: JSON.stringify({
      ok: false,
      code: "confirmation_required",
      needsConfirmation: true,
      action,
      ...details,
    }),
  };
}

export function registerMemoryTools(registry: ToolRegistry, memories: MemoryService): ToolRegistry {
  return registry
    .register(
      defineTool(
        "memorize",
        "用户确认后保存带来源的站点或全局记忆",
        objectParameters(
          {
            scope: { type: "string", enum: ["site", "global"], default: "site" },
            content: { type: "string", maxLength: 50_000 },
            provenance: { type: "string", maxLength: 500 },
            confirmed: { type: "boolean", description: "用户确认保存时设为 true" },
          },
          ["content"],
        ),
        memoryWrite,
      ),
      async (call, context) => {
        const input = MemorizeSchema.parse(call.arguments);
        if (input.confirmed !== true) {
          return confirmationRequired("memorize", { scope: input.scope, content: input.content });
        }
        const { confirmed: _confirmed, ...memoryInput } = input;
        const memory = await memories.remember(
          input.scope === "site"
            ? {
                ...memoryInput,
                scope: "site",
                site: new URL(context.site).hostname,
                ...(context.conversationId === undefined
                  ? {}
                  : { sourceConversationId: ConversationIdSchema.parse(context.conversationId) }),
              }
            : {
                ...memoryInput,
                scope: "global",
                ...(context.conversationId === undefined
                  ? {}
                  : { sourceConversationId: ConversationIdSchema.parse(context.conversationId) }),
              },
          {
            pageUrl: context.site,
            ...(context.signal === undefined ? {} : { signal: context.signal }),
          },
        );
        return { observation: JSON.stringify(memory) };
      },
      (call) =>
        call.arguments.confirmed === true
          ? classifiedMemoryWrite()
          : { ...memoryReadCapability, permissions: [...memoryReadCapability.permissions] },
      (call) => call.arguments.confirmed === true,
    )
    .register(
      defineTool(
        "manage_memory",
        "检索、读取、更新或删除与当前页面相关的结构化记忆；更新和删除需要用户确认",
        objectParameters(
          {
            action: { type: "string", enum: ["list", "search", "get", "update", "delete"] },
            scope: {
              type: "string",
              enum: ["global", "site", "all", "both"],
              description: "list/search/get/update 缺省 all；delete 缺省 both",
            },
            query: { type: "string", maxLength: 160 },
            id: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 20 },
            title: { type: "string", maxLength: 100 },
            active: { type: "boolean" },
            expected_revision: { type: "integer", minimum: 1 },
            contains: { type: "string", maxLength: 1_000 },
            confirmed: { type: "boolean" },
          },
          ["action"],
        ),
        memoryWrite,
      ),
      async (call, context) => {
        const input = ManageMemorySchema.parse(call.arguments);
        if (input.action === "list") {
          const relevant = await memories.relevantTo(context.site);
          const selected = relevant.filter((record) => scopeContains(input.scope, record.scope));
          return {
            observation: JSON.stringify({
              overview: selected
                .slice(0, MEMORY_OVERVIEW_MAX_ITEMS)
                .map(({ content }) => content.slice(0, MEMORY_PREVIEW_MAX_CHARS)),
              directory: selected.slice(0, MEMORY_DIRECTORY_MAX_ITEMS).map((record) => ({
                id: record.id,
                scope: record.scope,
                ...(record.site === undefined ? {} : { site: record.site }),
                title:
                  record.title ?? record.content.split("\n", 1)[0]?.slice(0, 100) ?? "",
                ...(record.verifiedAt === undefined ? {} : { verifiedAt: record.verifiedAt }),
                ...(record.sourceConversationId === undefined
                  ? {}
                  : { sourceConversationId: record.sourceConversationId }),
              })),
              ...(selected.length > MEMORY_DIRECTORY_MAX_ITEMS
                ? { more: selected.length - MEMORY_DIRECTORY_MAX_ITEMS }
                : {}),
              message: "用 search 按关键词定位，再用 get 读取完整记忆正文",
            }),
          };
        }
        if (input.action === "search") {
          const records = await memories.search(context.site, input.query, input.limit);
          return {
            observation: JSON.stringify(
              records.filter((record) => scopeContains(input.scope, record.scope)),
            ),
          };
        }
        if (input.action === "get") {
          const record = await memories.get(MemoryIdSchema.parse(input.id), context.site);
          if (record === undefined || !scopeContains(input.scope, record.scope)) {
            return {
              observation: JSON.stringify({
                ok: false,
                code: "memory_not_found",
                error: "记忆记录不存在",
              }),
            };
          }
          return { observation: JSON.stringify({ ok: true, record }) };
        }
        if (input.action === "update") {
          if (input.confirmed !== true) {
            return confirmationRequired("update", {
              id: input.id,
              title: input.title,
              active: input.active,
            });
          }
          const id = MemoryIdSchema.parse(input.id);
          const current = await memories.get(id, context.site, true);
          if (current === undefined || !scopeContains(input.scope, current.scope)) {
            return {
              observation: JSON.stringify({
                ok: false,
                code: "memory_not_found",
                error: "记忆记录不存在",
              }),
            };
          }
          const result = await memories.updateMetadata(id, context.site, {
            scope: input.scope,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.active === undefined ? {} : { active: input.active }),
            ...(input.expected_revision === undefined
              ? {}
              : { expectedRevision: input.expected_revision }),
          });
          return { observation: JSON.stringify(result) };
        }
        if (input.confirmed !== true) {
          return confirmationRequired("delete", {
            scope: input.scope,
            contains: input.contains,
          });
        }
        const scopes =
          input.scope === "all" || input.scope === "both"
            ? (["global", "site"] as const)
            : [input.scope];
        const removed = await memories.removeMatching(context.site, scopes, input.contains);
        const deleted = removed.reduce((total, item) => total + item.removed, 0);
        return { observation: JSON.stringify({ deleted, contains: input.contains, removed }) };
      },
      classifyManageMemoryCapability,
      (call) =>
        ["update", "delete"].includes(String(call.arguments.action)) &&
        call.arguments.confirmed === true,
    );
}
