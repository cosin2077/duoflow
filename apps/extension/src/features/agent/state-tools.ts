import {
  domainError,
  HttpOriginSchema,
  type PageTarget,
  type StoredSkill,
  StoredSkillSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ToolRegistry } from "../tools/registry";
import { ConversationStateStore } from "./conversation-state";
import { validateCustomToolImplementation } from "./runtime-customization";
import { defineTool, objectParameters } from "./tool-definition";

const KeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const StateNameSchema = z.string();
const JsonValueSchema = z.unknown();
const VarSaveSchema = z.object({ name: StateNameSchema, value: JsonValueSchema }).strict();
const VarLoadSchema = z.object({ name: z.string().optional() }).strict();
const VarClearSchema = z.object({ name: z.string().optional() }).strict();
const GlobalStoreSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("get"), key: KeySchema }).strict(),
  z.object({ action: z.literal("set"), key: KeySchema, value: JsonValueSchema }).strict(),
  z.object({ action: z.literal("delete"), key: KeySchema }).strict(),
  z.object({ action: z.literal("list") }).strict(),
]);
const MemoTitleSchema = z.string().trim().min(1).max(200);
const MemoSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("get"), title: MemoTitleSchema }).strict(),
  z
    .object({
      action: z.literal("save"),
      title: MemoTitleSchema,
      description: z.string().max(500).default(""),
      content: z.string().max(20_000).default(""),
    })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      title: MemoTitleSchema,
    })
    .strict(),
]);
const MemoRecordSchema = z
  .object({
    title: MemoTitleSchema,
    description: z.string().max(500),
    content: z.string().max(20_000),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
const memoKeyPrefix = "memo:";
const memoLimit = 50;
const SaveSkillSchema = z
  .object({
    name: KeySchema,
    description: z.string().min(1).max(1_000),
    parameters: z.record(z.string(), z.unknown()).default({
      type: "object",
      properties: {},
      additionalProperties: false,
    }),
    implementation: z.string().trim().min(1).max(200_000),
    scope: z.enum(["global", "site"]).default("site"),
    connect_origins: z.array(HttpOriginSchema).max(32).default([]),
  })
  .strict();
const SkillTargetShape = {
  name: KeySchema,
  scope: z.enum(["global", "site"]).default("global"),
};
const UpdateSkillSchema = z
  .object({
    action: z.literal("update"),
    ...SkillTargetShape,
    newDescription: z.string().min(1).max(1_000).optional(),
    newParameters: z.record(z.string(), z.unknown()).optional(),
    newImplementation: z.string().trim().min(1).max(200_000).optional(),
    newConnectOrigins: z.array(HttpOriginSchema).max(32).optional(),
  })
  .strict()
  .refine(
    ({ newDescription, newParameters, newImplementation, newConnectOrigins }) =>
      newDescription !== undefined ||
      newParameters !== undefined ||
      newImplementation !== undefined ||
      newConnectOrigins !== undefined,
    "Skill update requires a changed field",
  );
const ManageSkillsSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("verify"), ...SkillTargetShape }).strict(),
  UpdateSkillSchema,
  z
    .object({
      action: z.literal("delete"),
      ...SkillTargetShape,
    })
    .strict(),
]);

export class ToolStateService {
  private readonly conversationState: ConversationStateStore;
  private readonly now: () => number;

  constructor(
    private readonly database: WebAssistDatabase,
    now: () => number = Date.now,
  ) {
    this.now = now;
    this.conversationState = new ConversationStateStore(database, now);
  }

  async saveVariable(conversationId: string, key: string, value: unknown) {
    return this.conversationState.save(conversationId, key, value);
  }

  async loadVariable(conversationId: string, key?: string) {
    return this.conversationState.load(conversationId, key);
  }

  async clearVariables(conversationId: string, key?: string): Promise<number> {
    return this.conversationState.clear(conversationId, key);
  }

  async global(input: z.infer<typeof GlobalStoreSchema>): Promise<unknown> {
    if (input.action === "get") return (await this.database.globalState.get(input.key))?.value;
    if (input.action === "set") {
      await this.database.globalState.put({
        key: input.key,
        value: input.value,
        updatedAt: this.now(),
      });
      return { saved: true };
    }
    if (input.action === "delete") {
      await this.database.globalState.delete(input.key);
      return { deleted: true };
    }
    return this.database.globalState.orderBy("updatedAt").reverse().toArray();
  }

  async memo(input: z.infer<typeof MemoSchema>): Promise<unknown> {
    const records = async () => {
      const stored = await this.database.globalState
        .filter(({ key }) => key.startsWith(memoKeyPrefix))
        .toArray();
      return stored
        .flatMap(({ value }) => {
          const parsed = MemoRecordSchema.safeParse(value);
          return parsed.success ? [parsed.data] : [];
        })
        .sort((left, right) => right.updatedAt - left.updatedAt);
    };
    if (input.action === "list") {
      const items = (await records()).map(({ title, description, updatedAt }) => ({
        title,
        description,
        updatedAt,
      }));
      return { count: items.length, items };
    }
    const key = `${memoKeyPrefix}${encodeURIComponent(input.title)}`;
    if (input.action === "get") {
      const parsed = MemoRecordSchema.safeParse((await this.database.globalState.get(key))?.value);
      return parsed.success
        ? { found: true, ...parsed.data }
        : { found: false, title: input.title };
    }
    if (input.action === "delete") {
      const existed = await this.database.globalState.get(key);
      await this.database.globalState.delete(key);
      return { deleted: existed !== undefined, title: input.title };
    }
    if (
      (await this.database.globalState.get(key)) === undefined &&
      (await records()).length >= memoLimit
    ) {
      throw domainError("INVALID_CONFIGURATION", `Memo limit reached (${memoLimit})`);
    }
    const record = MemoRecordSchema.parse({
      title: input.title,
      description: input.description,
      content: input.content,
      updatedAt: this.now(),
    });
    await this.database.globalState.put({ key, value: record, updatedAt: record.updatedAt });
    return {
      saved: input.title,
      description: input.description,
      contentLength: input.content.length,
    };
  }

  async saveSkill(input: z.infer<typeof SaveSkillSchema>, pageUrl: string): Promise<StoredSkill> {
    validateCustomToolImplementation(input.implementation);
    const site = input.scope === "site" ? new URL(pageUrl).hostname : undefined;
    const id = input.scope === "global" ? `global:${input.name}` : `site:${site}:${input.name}`;
    const current = await this.database.skills.get(id);
    const now = this.now();
    const skill = StoredSkillSchema.parse({
      id,
      name: input.name,
      description: input.description,
      parameters: input.parameters,
      implementation: input.implementation,
      connectOrigins: input.connect_origins,
      scope: input.scope,
      ...(site === undefined ? {} : { site }),
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    });
    await this.database.skills.put(skill);
    return skill;
  }

  async relevantSkills(pageUrl: string): Promise<StoredSkill[]> {
    const site = new URL(pageUrl).hostname;
    return (await this.database.skills.orderBy("updatedAt").reverse().toArray()).filter(
      (skill) => skill.scope === "global" || skill.site === site,
    );
  }

  async manageSkills(input: z.infer<typeof ManageSkillsSchema>, pageUrl: string): Promise<unknown> {
    if (input.action === "list") return this.relevantSkills(pageUrl);
    const site = input.scope === "site" ? new URL(pageUrl).hostname : undefined;
    const id = input.scope === "global" ? `global:${input.name}` : `site:${site}:${input.name}`;
    const skill = await this.database.skills.get(id);
    if (!skill) throw domainError("NOT_FOUND", "Skill not found");
    if (input.action === "verify") {
      validateCustomToolImplementation(skill.implementation);
      return { valid: true, skill };
    }
    if (input.action === "delete") {
      await this.database.skills.delete(id);
      return { deleted: true, name: input.name, scope: input.scope };
    }
    if (input.newImplementation !== undefined) {
      validateCustomToolImplementation(input.newImplementation);
    }
    const updated = StoredSkillSchema.parse({
      ...skill,
      ...(input.newDescription === undefined ? {} : { description: input.newDescription }),
      ...(input.newParameters === undefined ? {} : { parameters: input.newParameters }),
      ...(input.newImplementation === undefined ? {} : { implementation: input.newImplementation }),
      ...(input.newConnectOrigins === undefined ? {} : { connectOrigins: input.newConnectOrigins }),
      updatedAt: this.now(),
    });
    await this.database.skills.put(updated);
    return updated;
  }
}

const localWrite = {
  scope: "local",
  effect: "reversible-write",
  risk: "low",
  executor: "background",
  replay: "reconcile",
  permissions: ["storage"],
  runtime: { outputTrust: "local-file", timeoutMs: 30_000, surfaces: ["agent"] },
} as const;
const browserWrite = {
  ...localWrite,
  scope: "browser",
  risk: "medium",
  runtime: { outputTrust: "trusted-status", timeoutMs: 60_000, surfaces: ["agent"] },
} as const;

export function registerStateTools(
  registry: ToolRegistry,
  state: ToolStateService,
  crossTab: {
    execute(runId: string, input: unknown, context: { source?: PageTarget }): Promise<unknown>;
  },
): ToolRegistry {
  return registry
    .register(
      defineTool(
        "var_save",
        "保存当前对话的结构化状态变量，供后续 Run 和 runtime.state 恢复",
        objectParameters({ name: { type: "string" }, value: {} }, ["name", "value"]),
        localWrite,
      ),
      async (call, context) => {
        const args = VarSaveSchema.parse(call.arguments);
        const name = args.name.trim();
        if (!name) {
          return { observation: JSON.stringify({ ok: false, error: "缺少 name" }) };
        }
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
          return {
            observation: JSON.stringify({
              ok: false,
              error: "变量名需字母或下划线开头，仅含字母数字下划线",
            }),
          };
        }
        const conversationId = context.conversationId ?? call.runId;
        return {
          observation: JSON.stringify(await state.saveVariable(conversationId, name, args.value)),
        };
      },
    )
    .register(
      defineTool(
        "var_load",
        "读取当前对话的状态变量；省略 name 时返回全部 keys 和 values",
        objectParameters({ name: { type: "string" } }),
        { ...localWrite, effect: "read", replay: "safe" },
      ),
      async (call, context) => {
        const { name } = VarLoadSchema.parse(call.arguments);
        const conversationId = context.conversationId ?? call.runId;
        return {
          observation: JSON.stringify(await state.loadVariable(conversationId, name)),
        };
      },
    )
    .register(
      defineTool(
        "var_clear",
        "清除当前对话的一个或全部状态变量",
        objectParameters({ name: { type: "string" } }),
        localWrite,
      ),
      async (call, context) => {
        const { name } = VarClearSchema.parse(call.arguments);
        const conversationId = context.conversationId ?? call.runId;
        const cleared = await state.clearVariables(conversationId, name);
        return {
          observation: JSON.stringify({
            ok: true,
            cleared,
            ...(cleared === 0 || name === undefined ? {} : { name }),
          }),
        };
      },
    )
    .register(
      defineTool(
        "global_store",
        "读取或修改跨 Run 的持久化全局状态",
        objectParameters(
          {
            action: { type: "string", enum: ["get", "set", "delete", "list"] },
            key: { type: "string" },
            value: {},
          },
          ["action"],
        ),
        localWrite,
      ),
      async (call) => ({
        observation:
          JSON.stringify(await state.global(GlobalStoreSchema.parse(call.arguments))) ?? "null",
      }),
    )
    .register(
      defineTool(
        "memo",
        "保存、读取或删除跨站点共享的任务交接备忘录；与注入上下文的长期记忆分开",
        objectParameters(
          {
            action: { type: "string", enum: ["list", "save", "get", "delete"] },
            title: { type: "string", maxLength: 200 },
            description: { type: "string", maxLength: 500 },
            content: { type: "string", maxLength: 20_000 },
          },
          [],
        ),
        { ...localWrite, risk: "medium" },
      ),
      async (call) => ({
        observation: JSON.stringify(
          await state.memo(MemoSchema.parse({ action: "list", ...call.arguments })),
        ),
      }),
    )
    .register(
      defineTool(
        "cross_page",
        "发现在线页面，并通过持久邮箱向精确 Tab 发送通知、Agent 任务或 Steering",
        objectParameters(
          {
            action: { type: "string", enum: ["send", "inbox", "mark_read", "clear", "peers"] },
            to: { type: "string" },
            payload: { type: "string", maxLength: 2_000 },
            mode: { type: "string", enum: ["notify", "run", "steer"] },
            target_tab_id: { type: "string" },
            conversation_mode: { type: "string", enum: ["last", "active", "new", "id"] },
            target_conv_id: { type: "string" },
            wait: { type: "boolean" },
            id: { type: "string" },
          },
          ["action"],
        ),
        {
          ...browserWrite,
          replay: "never",
          runtime: { outputTrust: "cross-tab", timeoutMs: 300_000, surfaces: ["agent"] },
        },
      ),
      async (call, context) => ({
        observation: JSON.stringify(
          await crossTab.execute(call.runId, call.arguments, {
            ...(context.target === undefined ? {} : { source: context.target }),
          }),
        ),
      }),
    )
    .register(
      defineTool(
        "save_skill",
        "把已验证的页面操作固化为可执行自定义工具",
        objectParameters(
          {
            name: { type: "string" },
            description: { type: "string" },
            parameters: { type: "object" },
            implementation: { type: "string" },
            scope: { type: "string", enum: ["global", "site"], default: "site" },
            connect_origins: { type: "array", items: { type: "string", format: "uri" } },
          },
          ["name", "description", "implementation"],
        ),
        { ...localWrite, risk: "medium" },
      ),
      async (call, context) => {
        const input = SaveSkillSchema.parse(call.arguments);
        if (registry.get(input.name)) {
          throw domainError("INVALID_CONFIGURATION", `Tool ${input.name} already exists`);
        }
        return {
          observation: JSON.stringify(await state.saveSkill(input, context.site)),
        };
      },
    )
    .register(
      defineTool(
        "manage_skills",
        "列出、验证、更新或删除已固化的可执行工具",
        objectParameters(
          {
            action: { type: "string", enum: ["list", "verify", "update", "delete"] },
            name: { type: "string" },
            scope: { type: "string", enum: ["global", "site"] },
            newDescription: { type: "string" },
            newParameters: { type: "object" },
            newImplementation: { type: "string" },
            newConnectOrigins: {
              type: "array",
              items: { type: "string", format: "uri" },
              maxItems: 32,
            },
          },
          ["action"],
        ),
        localWrite,
      ),
      async (call, context) => ({
        observation: JSON.stringify(
          await state.manageSkills(ManageSkillsSchema.parse(call.arguments), context.site),
        ),
      }),
    );
}
