import { domainError } from "@web-assist/contracts";
import { z } from "zod";

import type {
  CrossPageEnvelope,
  StoredSkill,
  WebAssistDatabase,
} from "../../platform/storage/database";
import type { ToolRegistry } from "../tools/registry";
import type { BrowserNavigationExecutor } from "./page-tools";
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
    instructions: z.string().min(1).max(100_000),
    site: z.string().min(1).max(500).optional(),
  })
  .strict();
const ManageSkillsSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), site: z.string().min(1).max(500).optional() }).strict(),
  z.object({ action: z.literal("get"), name: KeySchema }).strict(),
  z.object({ action: z.literal("delete"), name: KeySchema }).strict(),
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

  async saveSkill(input: z.infer<typeof SaveSkillSchema>): Promise<StoredSkill> {
    const current = await this.database.skills.get(input.name);
    const now = this.now();
    const skill: StoredSkill = {
      name: input.name,
      description: input.description,
      instructions: input.instructions,
      ...(input.site === undefined ? {} : { site: input.site }),
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    await this.database.skills.put(skill);
    return skill;
  }

  async manageSkills(input: z.infer<typeof ManageSkillsSchema>): Promise<unknown> {
    if (input.action === "get") {
      const skill = await this.database.skills.get(input.name);
      if (!skill) throw domainError("NOT_FOUND", "Skill not found");
      return skill;
    }
    if (input.action === "delete") {
      await this.database.skills.delete(input.name);
      return { deleted: true };
    }
    const skills = await this.database.skills.orderBy("updatedAt").reverse().toArray();
    return input.site === undefined
      ? skills
      : skills.filter(({ site }) => site === undefined || site === input.site);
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
        "保存可复用的 Agent 技能说明",
        objectParameters(
          {
            name: { type: "string" },
            description: { type: "string" },
            instructions: { type: "string" },
            site: { type: "string" },
          },
          ["name", "description", "instructions"],
        ),
        { ...localWrite, risk: "medium" },
      ),
      async (call) => ({
        observation: JSON.stringify(await state.saveSkill(SaveSkillSchema.parse(call.arguments))),
      }),
    )
    .register(
      defineTool(
        "manage_skills",
        "列出、读取或删除已保存技能",
        objectParameters(
          {
            action: { type: "string", enum: ["list", "get", "delete"] },
            name: { type: "string" },
            site: { type: "string" },
          },
          ["action"],
        ),
        localWrite,
      ),
      async (call) => ({
        observation: JSON.stringify(
          await state.manageSkills(ManageSkillsSchema.parse(call.arguments)),
        ),
      }),
    );
}
