import { domainError, type StoredSkill, StoredSkillSchema } from "@web-assist/contracts";
import { z } from "zod";

import type { CrossPageEnvelope, WebAssistDatabase } from "../../platform/storage/database";
import type { ToolRegistry } from "../tools/registry";
import type { BrowserNavigationExecutor } from "./page-tools";
import { validateCustomToolImplementation } from "./runtime-customization";
import { defineTool, objectParameters } from "./tool-definition";

const KeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const JsonValueSchema = z.unknown();
const VarSaveSchema = z.object({ key: KeySchema, value: JsonValueSchema }).strict();
const VarLoadSchema = z.object({ key: KeySchema }).strict();
const VarClearSchema = z.object({ key: KeySchema.optional() }).strict();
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
      confirmed: z.boolean().default(false),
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
const CrossPageSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send"), channel: KeySchema, payload: JsonValueSchema }).strict(),
  z
    .object({
      action: z.literal("receive"),
      channel: KeySchema,
      limit: z.number().int().min(1).max(100).default(20),
    })
    .strict(),
  z.object({ action: z.literal("clear"), channel: KeySchema }).strict(),
  z
    .object({
      action: z.literal("open"),
      url: z.url().refine((value) => /^https?:\/\//i.test(value), "HTTP(S) required"),
    })
    .strict(),
]);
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
    scope: z.enum(["global", "site"]).default("global"),
    confirmed: z.boolean().default(false),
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
    description: z.string().min(1).max(1_000).optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    implementation: z.string().trim().min(1).max(200_000).optional(),
    confirmed: z.boolean().default(false),
  })
  .strict()
  .refine(
    ({ description, parameters, implementation }) =>
      description !== undefined || parameters !== undefined || implementation !== undefined,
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
      confirmed: z.boolean().default(false),
    })
    .strict(),
]);

export class ToolStateService {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async saveVariable(runId: string, key: string, value: unknown): Promise<void> {
    await this.database.toolVariables.put({
      id: `${runId}:${key}`,
      runId,
      key,
      value,
      updatedAt: this.now(),
    });
  }

  async loadVariable(runId: string, key: string): Promise<unknown> {
    return (await this.database.toolVariables.get(`${runId}:${key}`))?.value;
  }

  async clearVariables(runId: string, key?: string): Promise<number> {
    if (key !== undefined) {
      const exists = await this.database.toolVariables.get(`${runId}:${key}`);
      await this.database.toolVariables.delete(`${runId}:${key}`);
      return exists === undefined ? 0 : 1;
    }
    return this.database.toolVariables.where("runId").equals(runId).delete();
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
      if (!input.confirmed) {
        return { requiresConfirmation: true, message: `确认删除备忘录「${input.title}」？` };
      }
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

  async crossPage(
    runId: string,
    input: Exclude<z.infer<typeof CrossPageSchema>, { action: "open" }>,
  ): Promise<unknown> {
    if (input.action === "send") {
      const envelope: CrossPageEnvelope = {
        id: `mailbox-${crypto.randomUUID()}`,
        channel: input.channel,
        runId,
        payload: input.payload,
        status: "pending",
        createdAt: this.now(),
      };
      await this.database.crossPageMailbox.put(envelope);
      return envelope;
    }
    if (input.action === "clear") {
      return {
        deleted: await this.database.crossPageMailbox
          .where("channel")
          .equals(input.channel)
          .delete(),
      };
    }
    const messages = await this.database.crossPageMailbox
      .where("channel")
      .equals(input.channel)
      .filter(({ status }) => status === "pending")
      .limit(input.limit)
      .toArray();
    const consumedAt = this.now();
    await this.database.crossPageMailbox.bulkPut(
      messages.map((message) => ({ ...message, status: "consumed" as const, consumedAt })),
    );
    return messages;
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
      if (!input.confirmed) {
        return { requiresConfirmation: true, message: `确认删除 skill「${input.name}」？` };
      }
      await this.database.skills.delete(id);
      return { deleted: true, name: input.name, scope: input.scope };
    }
    if (!input.confirmed) {
      return { requiresConfirmation: true, message: `确认更新 skill「${input.name}」？` };
    }
    if (input.implementation !== undefined) {
      validateCustomToolImplementation(input.implementation);
    }
    const updated = StoredSkillSchema.parse({
      ...skill,
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.parameters === undefined ? {} : { parameters: input.parameters }),
      ...(input.implementation === undefined ? {} : { implementation: input.implementation }),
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
} as const;
const browserWrite = { ...localWrite, scope: "browser", risk: "medium" } as const;

export function registerStateTools(
  registry: ToolRegistry,
  state: ToolStateService,
  navigation: BrowserNavigationExecutor,
): ToolRegistry {
  return registry
    .register(
      defineTool(
        "var_save",
        "保存当前 Run 的结构化变量",
        objectParameters({ key: { type: "string" }, value: {} }, ["key", "value"]),
        localWrite,
      ),
      async (call) => {
        const { key, value } = VarSaveSchema.parse(call.arguments);
        await state.saveVariable(call.runId, key, value);
        return { observation: `已保存变量 ${key}` };
      },
    )
    .register(
      defineTool(
        "var_load",
        "读取当前 Run 的变量",
        objectParameters({ key: { type: "string" } }, ["key"]),
        { ...localWrite, effect: "read", replay: "safe" },
      ),
      async (call) => {
        const { key } = VarLoadSchema.parse(call.arguments);
        return { observation: JSON.stringify(await state.loadVariable(call.runId, key)) ?? "null" };
      },
    )
    .register(
      defineTool(
        "var_clear",
        "清除当前 Run 的一个或全部变量",
        objectParameters({ key: { type: "string" } }),
        localWrite,
      ),
      async (call) => {
        const { key } = VarClearSchema.parse(call.arguments);
        return {
          observation: JSON.stringify({ deleted: await state.clearVariables(call.runId, key) }),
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
            confirmed: { type: "boolean" },
          },
          ["action"],
        ),
        { ...localWrite, risk: "medium" },
      ),
      async (call) => ({
        observation: JSON.stringify(await state.memo(MemoSchema.parse(call.arguments))),
      }),
    )
    .register(
      defineTool(
        "cross_page",
        "通过持久邮箱在页面与 Run 之间传递结构化消息",
        objectParameters(
          {
            action: { type: "string", enum: ["send", "receive", "clear", "open"] },
            channel: { type: "string" },
            payload: {},
            limit: { type: "integer", minimum: 1, maximum: 100 },
          },
          ["action"],
        ),
        browserWrite,
      ),
      async (call) => {
        const input = CrossPageSchema.parse(call.arguments);
        if (input.action === "open") {
          await navigation.openRunTab(call.runId, input.url);
          await navigation.waitForDocument(call.runId);
          return { observation: `已在新标签页打开 ${input.url}` };
        }
        return { observation: JSON.stringify(await state.crossPage(call.runId, input)) };
      },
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
            scope: { type: "string", enum: ["global", "site"], default: "global" },
            confirmed: { type: "boolean" },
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
        if (!input.confirmed) {
          return {
            observation: JSON.stringify({
              requiresConfirmation: true,
              message: `确认固化 ${input.scope} skill「${input.name}」？`,
            }),
          };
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
            description: { type: "string" },
            parameters: { type: "object" },
            implementation: { type: "string" },
            confirmed: { type: "boolean" },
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
