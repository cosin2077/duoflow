import {
  ConversationIdSchema,
  MemoryIdSchema,
  type ToolCall,
  type ToolCapability,
} from "@duoflow/contracts";
import { z } from "zod";

import { LegacyMemoryManager } from "../research/legacy-memory-manager";
import { MEMORY_SCOPE_MAX_CHARS, type MemoryService } from "../research/memory";
import type { ToolRegistry } from "../tools/registry";
import type { AgentConfigSettingsAdapter } from "./agent-config-tools";
import {
  assertManagementContext,
  assertManagementWrite,
  boundedExtensionBody,
} from "./extension-management-tools";
import type { FileSystemService } from "./file-system";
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
  MemorizeSchema.extend({
    action: z.literal("create"),
    content: z.string().trim().min(1).max(MEMORY_SCOPE_MAX_CHARS),
    title: z.string().max(100).optional(),
    active: z.boolean().optional(),
  }).strict(),
  z
    .object({
      action: z.enum(["enable", "disable"]),
      id: z.string().min(1),
      scope: MemoryScopeSchema.default("all"),
      expected_revision: z.number().int().positive(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("list"),
      scope: MemoryScopeSchema.default("all"),
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(50).default(20),
    })
    .strict(),
  z
    .object({
      action: z.literal("search"),
      query: z.string().trim().min(1).max(160),
      limit: z.number().int().min(1).max(50).default(20),
      offset: z.number().int().nonnegative().default(0),
      includeInactive: z.boolean().default(false),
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
      content: z.string().trim().min(1).max(MEMORY_SCOPE_MAX_CHARS).optional(),
      active: z.boolean().optional(),
      expected_revision: z.number().int().positive().optional(),
      confirmed: z.boolean().optional(),
    })
    .strict()
    .refine(
      (input) =>
        input.title !== undefined || input.active !== undefined || input.content !== undefined,
    ),
  z
    .object({
      action: z.literal("delete"),
      scope: MemoryScopeSchema.default("both"),
      id: z.string().min(1).optional(),
      expected_revision: z.number().int().positive().optional(),
      contains: z.string().trim().min(1).max(1_000).optional(),
      confirmed: z.boolean().optional(),
    })
    .strict()
    .refine((input) => (input.id !== undefined) !== (input.contains !== undefined)),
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
  if (["list", "search", "get"].includes(action)) {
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

export function registerMemoryTools(
  registry: ToolRegistry,
  memories: MemoryService,
  settings?: AgentConfigSettingsAdapter,
  filesystem?: FileSystemService,
): ToolRegistry {
  const legacy = settings ? new LegacyMemoryManager(settings) : undefined;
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
        "管理当前页面的全局/本站记忆，包括历史文本。list/search分页读取目录，get读取正文与revision；create/update/delete/enable/disable需要运行时审批，修改先get并提供expected_revision；停用项可get，search设includeInactive查看。",
        objectParameters(
          {
            action: {
              type: "string",
              enum: ["list", "search", "get", "create", "update", "delete", "enable", "disable"],
            },
            scope: {
              type: "string",
              enum: ["global", "site", "all", "both"],
              description: "list/search/get/update 缺省 all；delete 缺省 both",
            },
            query: { type: "string", maxLength: 160 },
            id: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 50 },
            offset: { type: "integer", minimum: 0 },
            includeInactive: { type: "boolean" },
            title: { type: "string", maxLength: 100 },
            content: { type: "string", minLength: 1, maxLength: 4000 },
            provenance: { type: "string", maxLength: 500 },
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
        assertManagementContext(context);
        const input = ManageMemorySchema.parse(call.arguments);
        const legacyList = (await legacy?.list(context.site)) ?? [];
        if (!["list", "search", "get"].includes(input.action)) {
          // Model-supplied confirmed never replaces the runtime approval grant.
          await assertManagementWrite(context);
        }
        if (input.action === "get") {
          const record = legacyList.find(
            (record) => record.id === input.id && scopeContains(input.scope, record.scope),
          );
          if (record)
            return {
              observation: JSON.stringify({
                ok: true,
                ...(await boundedExtensionBody({ record }, context, "manage_memory", filesystem)),
              }),
            };
        }
        if (
          (input.action === "update" ||
            input.action === "enable" ||
            input.action === "disable" ||
            (input.action === "delete" && input.id !== undefined)) &&
          legacyList.some((record) => record.id === input.id)
        ) {
          await assertManagementWrite(context);
          if (input.expected_revision === undefined)
            throw new Error("旧Memory修改需要expected_revision");
          const result = await legacy?.mutate(input.id ?? "", context, {
            action: input.action,
            expectedRevision: input.expected_revision,
            scope: input.scope,
            ...(input.action === "update" && input.content !== undefined
              ? { content: input.content }
              : {}),
            ...(input.action === "update" && input.title !== undefined
              ? { title: input.title }
              : {}),
            ...(input.action === "update" && input.active !== undefined
              ? { active: input.active }
              : {}),
          });
          return { observation: JSON.stringify(result) };
        }
        if (
          input.action === "create" ||
          input.action === "enable" ||
          input.action === "disable" ||
          (input.action === "update" && input.content !== undefined) ||
          (input.action === "delete" && input.id !== undefined)
        ) {
          await assertManagementWrite(context);
          if (input.action === "create") {
            if (legacy) return { observation: JSON.stringify(await legacy.create(context, input)) };
            const memory = await memories.remember(
              input.scope === "site"
                ? {
                    scope: "site",
                    site: new URL(context.site).hostname,
                    content: input.content,
                    provenance: input.provenance,
                  }
                : { scope: "global", content: input.content, provenance: input.provenance },
              {
                pageUrl: context.site,
                ...(input.title === undefined ? {} : { title: input.title }),
                ...(input.active === undefined ? {} : { active: input.active }),
                beforeWrite: () => assertManagementWrite(context),
                ...(context.signal === undefined ? {} : { signal: context.signal }),
              },
            );
            return { observation: JSON.stringify({ ok: true, record: memory }) };
          }
          if (input.expected_revision === undefined)
            throw new Error("记忆修改需要expected_revision，请先get");
          const result = await memories.manageRecord(
            MemoryIdSchema.parse(input.id),
            context.site,
            {
              action: input.action,
              expectedRevision: input.expected_revision,
              scope: input.scope,
              ...(input.action === "update" && input.content !== undefined
                ? { content: input.content }
                : {}),
              ...(input.action === "update" && input.title !== undefined
                ? { title: input.title }
                : {}),
              ...(input.action === "update" && input.active !== undefined
                ? { active: input.active }
                : {}),
            },
            () => assertManagementWrite(context),
          );
          return { observation: JSON.stringify(result) };
        }
        if (input.action === "list") {
          const relevant = [...(await memories.listRecords(context.site)), ...legacyList];
          const selected = relevant.filter((record) => scopeContains(input.scope, record.scope));
          return {
            observation: JSON.stringify({
              overview: selected
                .filter(({ active }) => active !== false)
                .slice(0, MEMORY_OVERVIEW_MAX_ITEMS)
                .map(({ content }) => content.slice(0, MEMORY_PREVIEW_MAX_CHARS)),
              count: selected.length,
              records: selected.slice(input.offset, input.offset + input.limit).map((record) => ({
                id: record.id,
                scope: record.scope,
                ...(record.site === undefined ? {} : { site: record.site }),
                title: record.title ?? record.content.split("\n", 1)[0]?.slice(0, 100) ?? "",
                active: record.active !== false,
                revision: record.revision ?? 1,
                ...(record.verifiedAt === undefined ? {} : { verifiedAt: record.verifiedAt }),
                ...(record.sourceConversationId === undefined
                  ? {}
                  : { sourceConversationId: record.sourceConversationId }),
              })),
              ok: true,
              nextOffset:
                input.offset + input.limit < selected.length ? input.offset + input.limit : null,
              message: "用 search 按关键词定位或分页list，再用 get 读取完整记忆正文",
            }),
          };
        }
        if (input.action === "search") {
          const records = [...(await memories.listRecords(context.site)), ...legacyList]
            .filter((record) => scopeContains(input.scope, record.scope))
            .filter((record) => input.includeInactive || record.active !== false);
          const query = input.query.toLocaleLowerCase();
          const chars = Array.from(query);
          const grams =
            chars.length < 3
              ? [query]
              : chars.slice(0, -1).map((char, index) => char + chars[index + 1]);
          const hits = records
            .map((record) => {
              const text = `${record.title ?? ""} ${record.content}`.toLocaleLowerCase();
              return {
                record,
                score: text.includes(query)
                  ? 20
                  : grams.reduce((sum, gram) => sum + Number(text.includes(gram)), 0),
              };
            })
            .filter(({ score }) => score > 0)
            .sort((a, b) => b.score - a.score);
          return {
            observation: JSON.stringify({
              ok: true,
              count: hits.length,
              items: hits.slice(input.offset, input.offset + input.limit).map(({ record }) => ({
                id: record.id,
                scope: record.scope,
                title: record.title,
                ...(record.site === undefined ? {} : { site: record.site }),
                preview: record.content.slice(0, MEMORY_PREVIEW_MAX_CHARS),
                active: record.active !== false,
                revision: record.revision ?? 1,
              })),
              nextOffset:
                input.offset + input.limit < hits.length ? input.offset + input.limit : null,
            }),
          };
        }
        if (input.action === "get") {
          const record = await memories.get(MemoryIdSchema.parse(input.id), context.site, true);
          if (record === undefined || !scopeContains(input.scope, record.scope)) {
            return {
              observation: JSON.stringify({
                ok: false,
                code: "memory_not_found",
                error: "记忆记录不存在",
              }),
            };
          }
          return {
            observation: JSON.stringify({
              ok: true,
              ...(await boundedExtensionBody({ record }, context, "manage_memory", filesystem)),
            }),
          };
        }
        if (input.action === "update") {
          if (input.expected_revision === undefined)
            throw new Error("记忆修改需要expected_revision，请先get");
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
          const result = await memories.updateMetadata(
            id,
            context.site,
            {
              scope: input.scope,
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.active === undefined ? {} : { active: input.active }),
              ...(input.expected_revision === undefined
                ? {}
                : { expectedRevision: input.expected_revision }),
            },
            () => assertManagementWrite(context),
          );
          return { observation: JSON.stringify(result) };
        }
        if (input.action !== "delete") throw new Error("不支持的Memory动作");
        const scopes =
          input.scope === "all" || input.scope === "both"
            ? (["global", "site"] as const)
            : [input.scope];
        const legacyRemoved =
          (await legacy?.removeMatching(context, scopes, input.contains ?? "")) ?? [];
        try {
          const removed = await memories.removeMatching(
            context.site,
            scopes,
            input.contains ?? "",
            () => assertManagementWrite(context),
          );
          removed.push(...legacyRemoved);
          const deleted = removed.reduce((total, item) => total + item.removed, 0);
          return {
            observation: JSON.stringify({ ok: true, deleted, contains: input.contains, removed }),
          };
        } catch (error) {
          // Chrome storage and IndexedDB cannot commit one shared transaction.
          // Preserve the committed receipt, rather than losing it as a generic failure.
          if (!legacyRemoved.some(({ removed }) => removed > 0)) throw error;
          return {
            observation: JSON.stringify({
              ok: false,
              code: "memory_partial_delete",
              deleted: legacyRemoved.reduce((sum, item) => sum + item.removed, 0),
              removed: legacyRemoved,
              committedStore: "legacy-settings",
              pendingStore: "structured-memory",
              error: "旧文本记忆已删除；结构化记忆未提交，请重新list核对后处理剩余记录",
            }),
          };
        }
      },
      classifyManageMemoryCapability,
      (call) =>
        ["create", "update", "delete", "enable", "disable"].includes(String(call.arguments.action)),
    );
}
