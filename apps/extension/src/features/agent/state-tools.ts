import {
  ConversationIdSchema,
  ConversationSchema,
  domainError,
  HttpOriginSchema,
  type PageTarget,
  type StoredSkill,
  StoredSkillSchema,
  type ToolCall,
  type ToolCapability,
} from "@web-assist/contracts";
import { z } from "zod";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ToolRegistry } from "../tools/registry";
import type { ToolExecutionContext } from "../tools/registry";
import { ConversationStateStore } from "./conversation-state";
import {
  assertGlobalMutationNotAborted,
  withAbortableGlobalStateTransaction,
  withGlobalStateMutationLock,
} from "./global-state-mutation-lock";
import { validateCustomToolImplementation } from "./runtime-customization";
import {
  renderSkillGuide,
  type SkillGuide,
  SkillGuideSchema,
  sanitizeSkillGuideDraft,
  sanitizeSkillGuideText,
  sanitizeSkillParameterSchema,
  skillGuideStorageKey,
  skillSchemaContainsEmptyEnum,
  validateSkillGuide,
  validateSkillGuideParameters,
} from "./skill-guides";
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
const SharedKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/u);
const SharedRevisionSchema = z.string().regex(/^shared_[A-Za-z0-9_-]{1,100}$/u);
const SharedNamespaceSchema = z
  .string()
  .max(256)
  .refine((value) => {
    const name = value.trim();
    if (name === "global" || /^task:[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(name)) return true;
    if (!name.startsWith("site:")) return false;
    try {
      const url = new URL(name.slice(5));
      return ["http:", "https:"].includes(url.protocol) && url.origin === name.slice(5);
    } catch {
      return false;
    }
  });
const SharedNamespaceField = SharedNamespaceSchema.optional();
const GlobalStoreSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("info"), namespace: SharedNamespaceField }).strict(),
  z
    .object({
      action: z.literal("list"),
      namespace: SharedNamespaceField,
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("search"),
      namespace: SharedNamespaceField,
      query: z.string().trim().min(1).max(160),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("get"),
      key: SharedKeySchema,
      namespace: SharedNamespaceField,
      pointer: z.string().max(4_096).optional(),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(20_000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("set"),
      key: SharedKeySchema,
      value: JsonValueSchema,
      namespace: SharedNamespaceField,
      expectedRevision: SharedRevisionSchema.nullable().optional(),
      description: z.string().max(500).optional(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      key: SharedKeySchema,
      namespace: SharedNamespaceField,
      expectedRevision: SharedRevisionSchema.optional(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
  z.object({ action: z.literal("link_task"), namespace: SharedNamespaceSchema }).strict(),
]);
const MemoTitleSchema = z.string().trim().min(1).max(200);
const MemoSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
      namespace: SharedNamespaceField,
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("search"),
      query: z.string().trim().min(1).max(160),
      namespace: SharedNamespaceField,
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("get"),
      title: MemoTitleSchema,
      namespace: SharedNamespaceField,
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(20_000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("save"),
      title: MemoTitleSchema,
      description: z.string().max(500).default(""),
      content: z.string().max(20_000).default(""),
      namespace: SharedNamespaceField,
      expectedRevision: SharedRevisionSchema.nullable().optional(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      title: MemoTitleSchema,
      namespace: SharedNamespaceField,
      expectedRevision: SharedRevisionSchema.optional(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
]);
const MemoRecordSchema = z
  .object({
    namespace: SharedNamespaceSchema.default("global"),
    title: MemoTitleSchema,
    description: z.string().max(500),
    content: z.string().max(20_000),
    revision: SharedRevisionSchema.optional(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
const memoKeyPrefix = "memo:";
const globalStoreKeyPrefix = "web-assist:shared-store:data:";
const globalStoreMemoKeyPrefix = "web-assist:shared-store:memo:";
const memoLimit = 50;
const MAX_SHARED_STORE_BYTES = 3 * 1024 * 1024;
const SharedStoreRevisionRecordSchema = z
  .object({
    kind: z.literal("shared_store_revision"),
    namespace: SharedNamespaceSchema.default("global"),
    key: SharedKeySchema,
    description: z.string().max(500),
    revision: SharedRevisionSchema,
    size: z.number().int().nonnegative(),
    value: JsonValueSchema,
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

function sharedRevision(): string {
  return `shared_${crypto.randomUUID()}`;
}

function legacySharedRevision(key: string, updatedAt: number): string {
  let hash = 2_166_136_261;
  for (const character of `${key}:${updatedAt}`) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 16_777_619);
  }
  return `shared_legacy_${Math.max(0, updatedAt).toString(36)}_${(hash >>> 0).toString(36)}`;
}

function serializeSharedJson(value: unknown): string {
  const seen = new Set<object>();
  const visit = (current: unknown, depth: number): void => {
    if (current === null || typeof current === "string" || typeof current === "boolean") return;
    if (typeof current === "number" && Number.isFinite(current)) return;
    if (typeof current !== "object" || depth > 64 || seen.has(current)) {
      throw domainError("INVALID_MESSAGE", "全局值必须是有限、无循环的 JSON 数据");
    }
    const prototype = Object.getPrototypeOf(current);
    if (!Array.isArray(current) && prototype !== Object.prototype && prototype !== null) {
      throw domainError("INVALID_MESSAGE", "全局值只能包含普通 JSON 对象和数组");
    }
    seen.add(current);
    const keys = Reflect.ownKeys(current).filter((key) => !(Array.isArray(current) && key === "length"));
    if (Array.isArray(current) && keys.length !== current.length) {
      throw domainError("INVALID_MESSAGE", "全局 JSON 数组不能有空位或额外属性");
    }
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (
        typeof key !== "string" ||
        !descriptor?.enumerable ||
        !Object.hasOwn(descriptor, "value") ||
        (Array.isArray(current) && !/^(?:0|[1-9][0-9]*)$/u.test(key))
      ) {
        throw domainError("INVALID_MESSAGE", "全局 JSON 不能包含隐藏属性、访问器或无效数组属性");
      }
      visit(descriptor.value, depth + 1);
    }
    seen.delete(current);
  };
  visit(value, 0);
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw domainError("INVALID_MESSAGE", "全局值不是 JSON 数据");
  if (new TextEncoder().encode(serialized).byteLength > 512 * 1024) {
    throw domainError("QUOTA_EXCEEDED", "全局条目超过 512 KiB");
  }
  return serialized;
}

function globalStoreRowKey(key: string, namespace = "global"): string {
  return `${globalStoreKeyPrefix}${encodeURIComponent(namespace)}:${key}`;
}

function memoStoreRowKey(title: string, namespace = "global"): string {
  return `${globalStoreMemoKeyPrefix}${encodeURIComponent(namespace)}:${encodeURIComponent(title)}`;
}

function hasSensitiveJsonKey(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object" || depth > 64) return false;
  return Object.entries(value).some(
    ([key, child]) =>
      /(?:^|[._-])(?:pat|token|secret|password|api[_-]?key|credentials?)$/iu.test(key) ||
      hasSensitiveJsonKey(child, depth + 1),
  );
}

function isOtherGlobalStateKey(key: string): boolean {
  return (
    key.startsWith(memoKeyPrefix) ||
    key.startsWith("skill-guide:") ||
    key.startsWith("agent-home:") ||
    key.startsWith("web-assist:global-json:")
  );
}

function confirmationRequired(action: string, details: Record<string, unknown>) {
  return {
    ok: false,
    code: "confirmation_required",
    needsConfirmation: true,
    action,
    ...details,
  };
}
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
    confirmed: z.boolean().default(false),
  })
  .strict();
const SaveSkillDraftSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
    description: z.string().trim().min(1).max(2_000),
    scope: z.enum(["global", "site"]).default("site"),
    parameters: z.record(z.string(), z.unknown()).optional(),
    preconditions: z.array(z.unknown()).max(20).optional(),
    steps: z.array(z.unknown()).min(1).max(80),
    successCriteria: z.array(z.unknown()).max(20).optional(),
    sourceKind: z.enum(["session", "page", "demo", "manual"]).default("manual"),
    sourceConvId: z.string().max(200).optional(),
    confirmed: z.boolean().default(false),
  })
  .strict();
const SkillTargetShape = {
  name: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
    .optional(),
  scope: z.enum(["global", "site"]).default("global"),
};
const ManageSkillsSchema = z
  .object({
    action: z.enum(["list", "verify", "test", "publish", "update", "delete", "record_result"]),
    ...SkillTargetShape,
    newDescription: z.string().min(1).max(1_000).optional(),
    newParameters: z.record(z.string(), z.unknown()).optional(),
    newImplementation: z.string().trim().min(1).max(200_000).optional(),
    newConnectOrigins: z.array(HttpOriginSchema).max(32).optional(),
    newSteps: z.array(z.unknown()).min(1).max(80).optional(),
    newPreconditions: z.array(z.unknown()).max(20).optional(),
    newSuccessCriteria: z.array(z.unknown()).max(20).optional(),
    expectedVersion: z.number().int().positive().optional(),
    result: z.enum(["success", "failed", "partial"]).optional(),
    notes: z.string().max(500).optional(),
    confirmed: z.boolean().default(false),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.action !== "list" && !input.name) {
      context.addIssue({ code: "custom", path: ["name"], message: "该操作需要 name" });
    }
  });

function mergeSkillParameters(
  raw: Record<string, unknown> | undefined,
  generated: Record<string, unknown>,
): Record<string, unknown> {
  if (raw === undefined) return generated;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("parameters 必须是对象 schema");
  }
  const sanitized = sanitizeSkillParameterSchema(raw);
  if (skillSchemaContainsEmptyEnum(sanitized)) {
    throw new Error("参数 schema 的 enum 至少保留一个可安全使用的选项");
  }
  const rawProperties =
    sanitized.properties &&
    typeof sanitized.properties === "object" &&
    !Array.isArray(sanitized.properties)
      ? (sanitized.properties as Record<string, unknown>)
      : {};
  const properties = Object.fromEntries(
    Object.entries(rawProperties).filter(([name]) => /^[A-Za-z][A-Za-z0-9_]{0,39}$/u.test(name)),
  );
  const generatedProperties =
    generated.properties && typeof generated.properties === "object"
      ? (generated.properties as Record<string, unknown>)
      : {};
  Object.assign(properties, generatedProperties);
  const requestedRequired = Array.isArray(sanitized.required)
    ? sanitized.required.filter(
        (key): key is string => typeof key === "string" && Object.hasOwn(properties, key),
      )
    : [];
  for (const key of Object.keys(generatedProperties)) requestedRequired.push(key);
  return {
    type: "object",
    properties,
    required: [...new Set(requestedRequired)],
    additionalProperties: false,
  };
}

function mergeSkillStepParameters(input: {
  previousSteps: readonly { action: string; parameter?: string | undefined }[];
  normalizedSteps: {
    steps: readonly { action: string; parameter?: string | undefined }[];
    parameters: Record<string, unknown>;
  };
  baseParameters: Record<string, unknown>;
  replaceParameters: boolean;
}): Record<string, unknown> {
  const previousStepParameters = new Set(
    input.previousSteps
      .filter((step) => ["input", "select", "upload"].includes(step.action))
      .map((step) => String(step.parameter ?? ""))
      .filter(Boolean),
  );
  const base = mergeSkillParameters(input.baseParameters, {});
  const baseProperties =
    base.properties && typeof base.properties === "object" && !Array.isArray(base.properties)
      ? (base.properties as Record<string, unknown>)
      : {};
  const properties = { ...baseProperties };
  if (!input.replaceParameters) {
    for (const parameter of previousStepParameters) delete properties[parameter];
  }
  const generatedProperties =
    input.normalizedSteps.parameters.properties &&
    typeof input.normalizedSteps.parameters.properties === "object" &&
    !Array.isArray(input.normalizedSteps.parameters.properties)
      ? (input.normalizedSteps.parameters.properties as Record<string, unknown>)
      : {};
  Object.assign(properties, generatedProperties);
  const required = new Set(
    (Array.isArray(base.required) ? base.required : []).filter(
      (parameter): parameter is string =>
        typeof parameter === "string" &&
        Object.hasOwn(properties, parameter) &&
        (input.replaceParameters || !previousStepParameters.has(parameter)),
    ),
  );
  for (const parameter of Object.keys(generatedProperties)) required.add(parameter);
  return {
    type: "object",
    properties,
    ...(required.size > 0 ? { required: [...required] } : {}),
    additionalProperties: false,
  };
}

function normalizeSkillGuideUpdate(guide: SkillGuide, input: z.infer<typeof ManageSkillsSchema>) {
  const sanitized = sanitizeSkillGuideDraft({
    name: guide.name,
    description: input.newDescription ?? guide.description,
    steps: input.newSteps ?? guide.steps,
    preconditions: input.newPreconditions ?? guide.preconditions,
    successCriteria: input.newSuccessCriteria ?? guide.successCriteria,
  });
  return {
    description:
      input.newDescription === undefined
        ? guide.description
        : sanitizeSkillGuideText(input.newDescription, 2_000),
    parameters:
      input.newParameters === undefined && input.newSteps === undefined
        ? guide.parameters
        : mergeSkillStepParameters({
            previousSteps: guide.steps,
            normalizedSteps: sanitized,
            baseParameters: input.newParameters ?? guide.parameters,
            replaceParameters: input.newParameters !== undefined,
          }),
    steps: input.newSteps === undefined ? guide.steps : sanitized.steps,
    preconditions:
      input.newPreconditions === undefined ? guide.preconditions : sanitized.preconditions,
    successCriteria:
      input.newSuccessCriteria === undefined ? guide.successCriteria : sanitized.successCriteria,
    warnings: input.newSteps === undefined ? [] : sanitized.warnings,
  };
}

function toolWritesSkill(call: ToolCall): boolean {
  if (call.name === "save_skill" || call.name === "save_skill_draft") return true;
  if (call.name !== "manage_skills") return false;
  const action = String(call.arguments.action ?? "");
  return ["publish", "update", "delete", "record_result"].includes(action);
}

function skillToolCapability(call: ToolCall): ToolCapability {
  const capability = !toolWritesSkill(call)
    ? { ...localWrite, effect: "read" as const, replay: "safe" as const }
    : call.arguments.confirmed === true
      ? { ...localWrite, risk: "high" as const, replay: "never" as const }
      : localWrite;
  return { ...capability, permissions: [...capability.permissions] };
}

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

  private async sharedDataRecords(): Promise<Array<{ namespace: string; key: string; record: z.infer<typeof SharedStoreRevisionRecordSchema> }>> {
    const rows = await this.database.globalState.toArray();
    return rows.flatMap((row) => {
      if (row.key.startsWith(globalStoreKeyPrefix)) {
        const suffix = row.key.slice(globalStoreKeyPrefix.length);
        const separator = suffix.indexOf(":");
        if (separator < 0) return [];
        let namespace: string;
        try {
          namespace = decodeURIComponent(suffix.slice(0, separator));
        } catch {
          return [];
        }
        const key = suffix.slice(separator + 1);
        const parsed = SharedStoreRevisionRecordSchema.safeParse(row.value);
        return parsed.success && parsed.data.namespace === namespace && parsed.data.key === key
          ? [{ namespace, key, record: parsed.data }]
          : [];
      }
      if (isOtherGlobalStateKey(row.key)) return [];
      const parsedKey = SharedKeySchema.safeParse(row.key);
      if (!parsedKey.success) return [];
      try {
        const serialized = serializeSharedJson(row.value);
        return [{
          namespace: "global",
          key: row.key,
          record: {
            kind: "shared_store_revision" as const,
            namespace: "global",
            key: row.key,
            value: row.value,
            description: "",
            revision: legacySharedRevision(row.key, row.updatedAt),
            size: new TextEncoder().encode(serialized).byteLength,
            updatedAt: row.updatedAt,
          },
        }];
      } catch {
        return [];
      }
    });
  }

  private async sharedMemoRecords(): Promise<Array<{ storageKey: string; record: z.infer<typeof MemoRecordSchema> }>> {
    const rows = await this.database.globalState.toArray();
    return rows.flatMap(({ key: storageKey, value }) => {
      if (!storageKey.startsWith(globalStoreMemoKeyPrefix) && !storageKey.startsWith(memoKeyPrefix)) {
        return [];
      }
      const parsed = MemoRecordSchema.safeParse(value);
      return parsed.success ? [{ storageKey, record: parsed.data }] : [];
    });
  }

  async global(
    input: z.infer<typeof GlobalStoreSchema>,
    context: Partial<ToolExecutionContext> = {},
  ): Promise<unknown> {
    const namespace = "namespace" in input ? input.namespace?.trim() || "global" : "global";
    if (input.action === "link_task") return this.linkSharedTask(input.namespace, context);
    if (context.surface === "subagent" || context.surface === "translation") {
      return { ok: false, code: "policy_denied", error: "当前执行域不能访问共享资料" };
    }
    const records = await this.sharedDataRecords();
    if (input.action === "info") {
      const namespaces = [...new Set(records.map((entry) => entry.namespace))];
      const selected = input.namespace === undefined
        ? records
        : records.filter((entry) => entry.namespace === namespace);
      return {
        ok: true,
        bytes: selected.reduce((total, entry) => total + entry.record.size, 0),
        maxBytes: MAX_SHARED_STORE_BYTES,
        maxItemBytes: 512 * 1024,
        dataCount: selected.length,
        memoCount: (await this.sharedMemoRecords()).filter(
          ({ record }) => input.namespace === undefined || record.namespace === namespace,
        ).length,
        namespaceCount: namespaces.length,
      };
    }
    if (input.action === "list" || input.action === "search") {
      const query = input.action === "search" ? input.query.toLocaleLowerCase() : "";
      const items = records
        .filter(({ namespace: candidate }) => input.namespace === undefined || candidate === namespace)
        .filter(({ key, record }) =>
          !query || `${key}\n${record.description}`.toLocaleLowerCase().includes(query),
        )
        .sort((left, right) =>
          `${left.namespace}\n${left.key}`.localeCompare(`${right.namespace}\n${right.key}`),
        )
        .map(({ namespace: itemNamespace, key, record }) => ({
          namespace: itemNamespace,
          key,
          description: record.description,
          revision: record.revision,
          updatedAt: record.updatedAt,
          bytes: record.size,
        }));
      const offset = input.offset ?? 0;
      const limit = input.limit ?? 15;
      const page = items.slice(offset, offset + limit);
      return {
        ok: true,
        ...(input.action === "search" ? { query: input.query } : {}),
        total: items.length,
        items: page,
        nextOffset: offset + page.length < items.length ? offset + page.length : null,
      };
    }
    if (input.action === "get") {
      const entry = records.find(
        (candidate) => candidate.namespace === namespace && candidate.key === input.key,
      );
      if (!entry) return { ok: true, found: false, namespace, key: input.key };
      let value = entry.record.value;
      if (input.pointer !== undefined) {
        if (input.pointer !== "" && !input.pointer.startsWith("/")) {
          return { ok: false, code: "invalid_arguments", error: "pointer 需为 JSON Pointer" };
        }
        for (const rawPart of input.pointer === "" ? [] : input.pointer.slice(1).split("/")) {
          if (/~(?![01])/u.test(rawPart)) {
            return { ok: false, code: "invalid_arguments", error: "JSON Pointer 转义无效" };
          }
          const part = rawPart.replace(/~1/gu, "/").replace(/~0/gu, "~");
          if (
            value === null ||
            typeof value !== "object" ||
            !Object.hasOwn(value, part) ||
            (Array.isArray(value) && !/^(?:0|[1-9][0-9]*)$/u.test(part))
          ) {
            return { ok: false, code: "not_found", error: "JSON Pointer 字段不存在" };
          }
          value = (value as Record<string, unknown>)[part];
        }
      }
      const hasRange = input.offset !== undefined || input.limit !== undefined;
      let range: Record<string, unknown> = {};
      if (hasRange) {
        if (!Array.isArray(value) && typeof value !== "string") {
          return { ok: false, code: "invalid_arguments", error: "范围读取只支持数组和字符串" };
        }
        const offset = input.offset ?? 0;
        const limit = input.limit ?? (typeof value === "string" ? 20_000 : 1_000);
        if (limit > (typeof value === "string" ? 20_000 : 1_000)) {
          return { ok: false, code: "invalid_arguments", error: "范围读取超出上限" };
        }
        const total = value.length;
        let start = Math.min(offset, total);
        let end = Math.min(start + limit, total);
        if (typeof value === "string") {
          if (start > 0 && /[\uDC00-\uDFFF]/u.test(value[start] ?? "") && /[\uD800-\uDBFF]/u.test(value[start - 1] ?? "")) start -= 1;
          if (end < total && /[\uD800-\uDBFF]/u.test(value[end - 1] ?? "") && /[\uDC00-\uDFFF]/u.test(value[end] ?? "")) end += 1;
        }
        value = value.slice(start, end) as typeof value;
        range = { offset: start, total, nextOffset: end < total ? end : null, partial: start !== 0 || end !== total };
      }
      return {
        ok: true,
        found: true,
        namespace,
        key: entry.key,
        description: entry.record.description,
        revision: entry.record.revision,
        updatedAt: entry.record.updatedAt,
        bytes: entry.record.size,
        ...(input.pointer === undefined ? {} : { pointer: input.pointer }),
        ...range,
        value,
      };
    }
    if (input.action === "set") {
      if (context.readOnly) return { ok: false, code: "policy_denied", error: "只读执行不能写入共享资料" };
      if (input.confirmed !== true) {
        return confirmationRequired("set", {
          namespace,
          key: input.key,
          value: input.value,
          expectedRevision: input.expectedRevision,
        });
      }
      if (input.expectedRevision === undefined) {
        return {
          ok: false,
          code: "invalid_arguments",
          error: "新建需 expectedRevision:null；覆盖需传入当前 revision",
        };
      }
      const serialized = serializeSharedJson(input.value);
      const value = JSON.parse(serialized) as unknown;
      if (/(?:^|[._-])(?:pat|token|secret|password|api[_-]?key|credentials?)$/iu.test(input.key)) {
        return {
          ok: false,
          code: "private_credential_required",
          error: "凭据不能写入共享资料",
        };
      }
      if (hasSensitiveJsonKey(value)) {
        return {
          ok: false,
          code: "private_credential_required",
          error: "包含凭据字段的数据不能写入共享资料",
        };
      }
      return withGlobalStateMutationLock(this.database, context, async () => {
        assertGlobalMutationNotAborted(context.signal);
        return withAbortableGlobalStateTransaction(this.database, context, async () => {
          assertGlobalMutationNotAborted(context.signal);
          const storageKey = globalStoreRowKey(input.key, namespace);
          const currentRow = await this.database.globalState.get(storageKey);
          const parsedCurrent = SharedStoreRevisionRecordSchema.safeParse(currentRow?.value);
          const legacyRow = namespace !== "global" || parsedCurrent.success || isOtherGlobalStateKey(input.key)
            ? undefined
            : await this.database.globalState.get(input.key);
          const legacyRevision = legacyRow
            ? legacySharedRevision(input.key, legacyRow.updatedAt)
            : undefined;
          const currentRevision = parsedCurrent.success
            ? parsedCurrent.data.revision
            : legacyRevision;
          if (
            currentRevision !== undefined
              ? currentRevision !== input.expectedRevision
              : input.expectedRevision !== null
          ) {
            return {
              ok: false,
              code: "revision_conflict",
              error: "共享条目已变化，请重新读取后再写入",
              actualRevision: currentRevision ?? null,
            };
          }
          const bytes = new TextEncoder().encode(serialized).byteLength;
          const rows = await this.sharedDataRecords();
          const totalBytes = rows.reduce(
            (total, row) => total + (row.namespace === namespace && row.key !== input.key ? row.record.size : 0),
            0,
          );
          if (bytes + totalBytes > MAX_SHARED_STORE_BYTES) {
            return {
              ok: false,
              code: "storage_quota_exceeded",
              error: `共享数据超过 ${MAX_SHARED_STORE_BYTES} 字节上限`,
            };
          }
          const updatedAt = this.now();
          const next = {
            kind: "shared_store_revision" as const,
            namespace,
            key: input.key,
            description: input.description ?? (parsedCurrent.success ? parsedCurrent.data.description : ""),
            revision: sharedRevision(),
            size: bytes,
            value,
            updatedAt,
          };
          await this.database.globalState.put({ key: storageKey, value: next, updatedAt });
          if (legacyRow !== undefined) await this.database.globalState.delete(input.key);
          return {
            ok: true,
            key: input.key,
            value,
            revision: next.revision,
            description: next.description,
            size: bytes,
            updatedAt,
            created: currentRevision === undefined,
            namespace,
          };
        });
      });
    }
    if (input.action === "delete") {
      if (context.readOnly) return { ok: false, code: "policy_denied", error: "只读执行不能删除共享资料" };
      if (input.confirmed !== true) {
        return confirmationRequired("delete", {
          namespace,
          key: input.key,
          expectedRevision: input.expectedRevision,
        });
      }
      if (input.expectedRevision === undefined) {
        return { ok: false, code: "invalid_arguments", error: "删除需传入当前 revision" };
      }
      return withGlobalStateMutationLock(this.database, context, async () => {
        assertGlobalMutationNotAborted(context.signal);
        return withAbortableGlobalStateTransaction(this.database, context, async () => {
          assertGlobalMutationNotAborted(context.signal);
          const storageKey = globalStoreRowKey(input.key, namespace);
          const stored = await this.database.globalState.get(storageKey);
          const current = SharedStoreRevisionRecordSchema.safeParse(stored?.value);
          const legacy = namespace !== "global" || current.success || isOtherGlobalStateKey(input.key)
            ? undefined
            : await this.database.globalState.get(input.key);
          const revision = current.success
            ? current.data.revision
            : legacy
              ? legacySharedRevision(input.key, legacy.updatedAt)
              : undefined;
          if (revision === undefined || revision !== input.expectedRevision) {
            return {
              ok: false,
              code: "revision_conflict",
              error: "共享条目已变化，请重新读取后再删除",
              actualRevision: revision ?? null,
            };
          }
          await this.database.globalState.delete(storageKey);
          if (legacy !== undefined) await this.database.globalState.delete(input.key);
          return { ok: true, key: input.key, deleted: true };
        });
      });
    }
    const totalBytes = records.reduce((total, entry) => total + entry.record.size, 0);
    const memos = await this.sharedMemoRecords();
    return {
      ok: true,
      bytes: totalBytes + memos.reduce((total, entry) => total + entry.record.content.length, 0),
      maxBytes: MAX_SHARED_STORE_BYTES,
      dataCount: records.length,
      memoCount: memos.length,
    };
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

  async saveSkill(
    input: z.infer<typeof SaveSkillSchema>,
    pageUrl: string,
  ): Promise<StoredSkill | { need_confirmation: true; preview: Record<string, unknown> }> {
    if (!input.confirmed) {
      return {
        need_confirmation: true,
        preview: {
          name: input.name,
          description: input.description,
          scope: input.scope,
          connectOrigins: input.connect_origins,
          runtime: "page",
        },
      };
    }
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

  async saveSkillDraft(
    input: z.infer<typeof SaveSkillDraftSchema>,
    pageUrl: string,
    conversationId?: string,
  ): Promise<unknown> {
    const site = input.scope === "site" ? new URL(pageUrl).hostname : undefined;
    const description = sanitizeSkillGuideText(input.description, 2_000);
    const sanitized = sanitizeSkillGuideDraft({
      name: input.name,
      description,
      steps: input.steps,
      preconditions: input.preconditions,
      successCriteria: input.successCriteria,
    });
    const parameters = mergeSkillParameters(input.parameters, sanitized.parameters);
    const warnings = [...sanitized.warnings];
    if (input.sourceKind === "demo") {
      warnings.push("演示记录是未验证的参考，发布前需要逐步复核页面目标和成功判据");
    }
    const key = skillGuideStorageKey(input.scope, site, input.name);
    const validation = {
      status: "not_run" as const,
      level: "none" as const,
      errors: [],
      warnings: [...new Set(warnings)],
    };
    const draft = SkillGuideSchema.parse({
      schemaVersion: 1,
      name: input.name,
      description,
      scope: input.scope,
      ...(site === undefined ? {} : { site }),
      status: "draft",
      version: 1,
      parameters,
      preconditions: sanitized.preconditions,
      successCriteria: sanitized.successCriteria,
      steps: sanitized.steps,
      sourceKind: input.sourceKind,
      ...(conversationId === undefined && input.sourceConvId === undefined
        ? {}
        : { sourceConvId: conversationId ?? input.sourceConvId }),
      validation,
      createdAt: this.now(),
      updatedAt: this.now(),
    });
    const id = input.scope === "global" ? `global:${input.name}` : `site:${site}:${input.name}`;
    const existingScript = await this.database.skills.get(id);
    const existingGuide = await this.database.globalState.get(key);
    if (existingScript || existingGuide) {
      throw domainError(
        "INVALID_CONFIGURATION",
        `技能 ${input.name} 已存在，请使用 manage_skills update`,
      );
    }
    if (!input.confirmed) {
      return {
        need_confirmation: true,
        preview: {
          name: draft.name,
          description: draft.description,
          scope: draft.scope,
          parameters: draft.parameters,
          preconditions: draft.preconditions,
          successCriteria: draft.successCriteria,
          steps: draft.steps,
          warnings: draft.validation.warnings,
        },
      };
    }
    await this.database.globalState.put({ key, value: draft, updatedAt: draft.updatedAt });
    return {
      ok: true,
      name: draft.name,
      scope: draft.scope,
      type: "guide",
      status: draft.status,
      version: draft.version,
      validation: draft.validation,
    };
  }

  async relevantSkills(pageUrl: string): Promise<StoredSkill[]> {
    const site = new URL(pageUrl).hostname;
    return (await this.database.skills.orderBy("updatedAt").reverse().toArray()).filter(
      (skill) => skill.scope === "global" || skill.site === site,
    );
  }

  async manageSkills(input: z.infer<typeof ManageSkillsSchema>, pageUrl: string): Promise<unknown> {
    if (input.action === "list") {
      const [scripts, guides] = await Promise.all([
        this.relevantSkills(pageUrl),
        this.relevantSkillGuides(pageUrl),
      ]);
      return [
        ...scripts.map((skill) => ({ type: "script", status: "published", version: 1, ...skill })),
        ...guides,
      ];
    }
    const name = input.name;
    if (!name) throw domainError("INVALID_MESSAGE", "该技能操作需要 name");
    const site = input.scope === "site" ? new URL(pageUrl).hostname : undefined;
    const id = input.scope === "global" ? `global:${name}` : `site:${site}:${name}`;
    const guideKey = skillGuideStorageKey(input.scope, site, name);
    const rawGuide = await this.database.globalState.get(guideKey);
    const guide = rawGuide === undefined ? undefined : SkillGuideSchema.parse(rawGuide.value);
    const skill = await this.database.skills.get(id);

    if (input.action === "verify" || input.action === "test") {
      if (guide) {
        const parameters = sanitizeSkillParameterSchema(guide.parameters);
        const validation = validateSkillGuide({ ...guide, parameters });
        return {
          ok: true,
          name,
          scope: input.scope,
          type: "guide",
          valid: validation.ok,
          validationLevel: "structure_only",
          executed: false,
          errors: validation.errors,
          warnings: validation.warnings,
          version: guide.version,
        };
      }
      if (!skill) throw domainError("NOT_FOUND", "Skill not found");
      try {
        validateCustomToolImplementation(skill.implementation);
        return {
          ok: true,
          name,
          scope: input.scope,
          type: "script",
          valid: true,
          validationLevel: "syntax_only",
          executed: false,
          warnings: [],
        };
      } catch (error) {
        return {
          ok: true,
          name,
          scope: input.scope,
          type: "script",
          valid: false,
          validationLevel: "syntax_only",
          executed: false,
          error: String(error),
        };
      }
    }

    if (input.action === "publish") {
      if (!guide) throw domainError("NOT_FOUND", "Skill guide not found");
      if (!input.confirmed) {
        return {
          need_confirmation: true,
          preview: {
            name,
            scope: input.scope,
            type: "guide",
            version: guide.version,
            description: guide.description,
            parameters: guide.parameters,
            preconditions: guide.preconditions,
            successCriteria: guide.successCriteria,
            steps: guide.steps,
          },
        };
      }
      const parameters = sanitizeSkillParameterSchema(guide.parameters);
      const validation = validateSkillGuide({ ...guide, parameters });
      if (!validation.ok) {
        throw domainError(
          "INVALID_CONFIGURATION",
          `技能指南未通过结构检查：${validation.errors.join("；")}`,
        );
      }
      const alreadyPublished = guide.status === "published";
      const schemaChanged = JSON.stringify(parameters) !== JSON.stringify(guide.parameters);
      if (alreadyPublished && !schemaChanged) {
        return {
          ok: true,
          name,
          scope: input.scope,
          type: "guide",
          status: "published",
          version: guide.version,
          message: "技能已发布",
        };
      }
      const published = SkillGuideSchema.parse({
        ...guide,
        parameters,
        ...(alreadyPublished
          ? {}
          : {
              status: "published" as const,
              validation: {
                status: "valid" as const,
                level: "structure_only" as const,
                checkedAt: this.now(),
                errors: [],
                warnings: validation.warnings,
              },
            }),
        updatedAt: this.now(),
      });
      await this.database.globalState.put({
        key: guideKey,
        value: published,
        updatedAt: published.updatedAt,
      });
      return {
        ok: true,
        name,
        scope: input.scope,
        type: "guide",
        status: "published",
        version: published.version,
        ...(alreadyPublished ? { message: "技能已发布" } : {}),
      };
    }

    if (input.action === "record_result") {
      if (!guide) throw domainError("NOT_FOUND", "Only a published guide can record a result");
      const updated = SkillGuideSchema.parse({
        ...guide,
        lastRun: {
          result: input.result ?? "partial",
          notes: sanitizeSkillGuideText(input.notes, 500),
          at: this.now(),
          version: guide.version,
        },
        updatedAt: this.now(),
      });
      await this.database.globalState.put({
        key: guideKey,
        value: updated,
        updatedAt: updated.updatedAt,
      });
      return { ok: true, name, result: updated.lastRun?.result, lastRun: updated.lastRun };
    }

    if (input.action === "delete") {
      if (!guide && !skill) throw domainError("NOT_FOUND", "Skill not found");
      if (!input.confirmed) {
        return {
          need_confirmation: true,
          preview: guide
            ? {
                name,
                scope: input.scope,
                type: "guide",
                version: guide.version,
                description: guide.description,
                steps: guide.steps,
              }
            : { name, scope: input.scope, type: "script", description: skill?.description },
        };
      }
      if (guide) await this.database.globalState.delete(guideKey);
      if (skill) await this.database.skills.delete(id);
      return { deleted: true, name, scope: input.scope };
    }

    if (input.action !== "update") throw domainError("INVALID_MESSAGE", "不支持的技能操作");
    if (guide) {
      const normalized = normalizeSkillGuideUpdate(guide, input);
      if (!input.confirmed) {
        return {
          need_confirmation: true,
          preview: {
            name,
            scope: input.scope,
            type: "guide",
            version: guide.version,
            description: normalized.description,
            parameters: normalized.parameters,
            preconditions: normalized.preconditions,
            successCriteria: normalized.successCriteria,
            steps: normalized.steps,
            warnings: normalized.warnings,
          },
        };
      }
      if (input.expectedVersion !== guide.version) {
        throw domainError("STALE_TARGET", "技能版本已变化，请重新读取并审查后再更新");
      }
      const updated = SkillGuideSchema.parse({
        ...guide,
        description: normalized.description,
        parameters: normalized.parameters,
        ...(input.newSteps === undefined ? {} : { steps: normalized.steps }),
        ...(input.newPreconditions === undefined
          ? {}
          : { preconditions: normalized.preconditions }),
        ...(input.newSuccessCriteria === undefined
          ? {}
          : { successCriteria: normalized.successCriteria }),
        status: "draft",
        version: guide.version + 1,
        validation: {
          status: "not_run",
          level: "none",
          errors: [],
          warnings: normalized.warnings,
        },
        updatedAt: this.now(),
      });
      await this.database.globalState.put({
        key: guideKey,
        value: updated,
        updatedAt: updated.updatedAt,
      });
      return {
        ok: true,
        name,
        scope: input.scope,
        type: "guide",
        status: "draft",
        version: updated.version,
      };
    }
    if (!skill) throw domainError("NOT_FOUND", "Skill not found");
    if (!input.confirmed) {
      return {
        need_confirmation: true,
        preview: {
          name,
          scope: input.scope,
          type: "script",
          description: input.newDescription ?? skill.description,
          parameters: input.newParameters ?? skill.parameters,
          connectOrigins: input.newConnectOrigins ?? skill.connectOrigins,
          implementationChanged: input.newImplementation !== undefined,
        },
      };
    }
    if (input.newImplementation !== undefined)
      validateCustomToolImplementation(input.newImplementation);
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

  async relevantSkillGuides(pageUrl: string): Promise<SkillGuide[]> {
    const site = new URL(pageUrl).hostname;
    const records = await this.database.globalState
      .filter(({ key }) => key.startsWith("skill-guide:"))
      .toArray();
    return records
      .flatMap(({ value }) => {
        const parsed = SkillGuideSchema.safeParse(value);
        if (!parsed.success) return [];
        if (parsed.data.scope !== "global" && parsed.data.site !== site) return [];
        if (parsed.data.status !== "published") return [parsed.data];
        const parameters = sanitizeSkillParameterSchema(parsed.data.parameters);
        const validation = validateSkillGuide({ ...parsed.data, parameters });
        if (!validation.ok) {
          throw domainError(
            "INVALID_CONFIGURATION",
            `技能指南 ${parsed.data.name} 校验失败：${validation.errors.join("；")}`,
          );
        }
        return [{ ...parsed.data, parameters }];
      })
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }

  async useSkillGuide(
    input: { name: string; scope: "global" | "site"; parameters: Record<string, unknown> },
    pageUrl: string,
  ): Promise<string> {
    const site = input.scope === "site" ? new URL(pageUrl).hostname : undefined;
    const key = skillGuideStorageKey(input.scope, site, input.name);
    const row = await this.database.globalState.get(key);
    if (!row) throw domainError("NOT_FOUND", `Skill guide ${input.name} not found`);
    const guide = SkillGuideSchema.parse(row.value);
    if (guide.status !== "published") throw domainError("PERMISSION_DENIED", "草稿指南尚未发布");
    const parameters = sanitizeSkillParameterSchema(guide.parameters);
    const validation = validateSkillGuide({ ...guide, parameters });
    if (!validation.ok) {
      throw domainError(
        "INVALID_CONFIGURATION",
        `技能指南 ${guide.name} 校验失败：${validation.errors.join("；")}`,
      );
    }
    const schema = parameters;
    const properties =
      schema.properties && typeof schema.properties === "object"
        ? (schema.properties as Record<string, unknown>)
        : {};
    const extraKeys = Object.keys(input.parameters).filter(
      (key) => !Object.hasOwn(properties, key),
    );
    if (extraKeys.length)
      throw domainError("INVALID_MESSAGE", `未知的技能参数：${extraKeys.join(", ")}`);
    const required = Array.isArray(schema.required)
      ? schema.required.filter((key): key is string => typeof key === "string")
      : [];
    const missing = required.filter((key) => input.parameters[key] === undefined);
    if (missing.length) throw domainError("INVALID_MESSAGE", `缺少技能参数：${missing.join(", ")}`);
    const parameterErrors = validateSkillGuideParameters(schema, input.parameters);
    if (parameterErrors.length) {
      throw domainError("INVALID_MESSAGE", parameterErrors.join("；"));
    }
    return renderSkillGuide({ ...guide, parameters }, input.parameters);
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
      async (call, context) => ({
        observation:
          JSON.stringify(await state.global(GlobalStoreSchema.parse(call.arguments), context)) ??
          "null",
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
        "将审核过的 JavaScript 流程保存为自定义工具。调用前必须向用户说明工具名、功能和页面/网络权限，并取得确认后传 confirmed:true。",
        objectParameters(
          {
            name: { type: "string" },
            description: { type: "string" },
            parameters: { type: "object" },
            implementation: { type: "string" },
            scope: { type: "string", enum: ["global", "site"], default: "site" },
            connect_origins: { type: "array", items: { type: "string", format: "uri" } },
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
        return {
          observation: JSON.stringify(await state.saveSkill(input, context.site)),
        };
      },
      skillToolCapability,
    )
    .register(
      defineTool(
        "save_skill_draft",
        "保存尚未执行的结构化操作指南草稿。输入值会替换成参数，页面临时编号和附件引用会被移除；保存前先向用户展示名称、用途、作用域、步骤和待确认项，取得确认后传 confirmed:true。",
        objectParameters(
          {
            name: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]{0,63}$" },
            description: { type: "string", maxLength: 2_000 },
            scope: { type: "string", enum: ["global", "site"], default: "site" },
            parameters: { type: "object" },
            preconditions: { type: "array", items: { type: "string" }, maxItems: 20 },
            steps: { type: "array", items: { type: "object" }, minItems: 1, maxItems: 80 },
            successCriteria: { type: "array", items: { type: "string" }, maxItems: 20 },
            sourceKind: { type: "string", enum: ["session", "page", "demo", "manual"] },
            sourceConvId: { type: "string", maxLength: 200 },
            confirmed: { type: "boolean" },
          },
          ["name", "description", "steps"],
        ),
        { ...localWrite, risk: "medium" },
      ),
      async (call, context) => {
        const input = SaveSkillDraftSchema.parse(call.arguments);
        return {
          observation: JSON.stringify(
            await state.saveSkillDraft(input, context.site, context.conversationId),
          ),
        };
      },
      skillToolCapability,
    )
    .register(
      defineTool(
        "run_skill_guide",
        "调用已发布的结构化技能指南并返回脱敏步骤。此工具只提供指导，不代替逐步网页操作或其审批。",
        objectParameters(
          {
            name: { type: "string" },
            scope: { type: "string", enum: ["global", "site"], default: "site" },
            parameters: { type: "object" },
          },
          ["name"],
        ),
        { ...localWrite, effect: "read", replay: "safe" },
      ),
      async (call, context) => {
        const input = z
          .object({
            name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
            scope: z.enum(["global", "site"]).default("site"),
            parameters: z.record(z.string(), z.unknown()).default({}),
          })
          .strict()
          .parse(call.arguments);
        return {
          observation: await state.useSkillGuide(input, context.site),
        };
      },
    )
    .register(
      defineTool(
        "manage_skills",
        "管理技能：list 列出指南和脚本；verify/test 只做结构或静态检查；publish 发布已确认的指南；update 生成需重新发布的新版本；delete 删除；record_result 记录指南结果。持久化修改先向用户展示并确认。",
        objectParameters(
          {
            action: {
              type: "string",
              enum: ["list", "verify", "test", "publish", "update", "delete", "record_result"],
            },
            name: { type: "string" },
            scope: { type: "string", enum: ["global", "site"] },
            newDescription: { type: "string" },
            newParameters: { type: "object" },
            newImplementation: { type: "string" },
            newSteps: { type: "array", items: { type: "object" }, maxItems: 80 },
            newPreconditions: { type: "array", items: { type: "string" }, maxItems: 20 },
            newSuccessCriteria: { type: "array", items: { type: "string" }, maxItems: 20 },
            newConnectOrigins: {
              type: "array",
              items: { type: "string", format: "uri" },
              maxItems: 32,
            },
            result: { type: "string", enum: ["success", "failed", "partial"] },
            notes: { type: "string", maxLength: 500 },
            expectedVersion: { type: "integer", minimum: 1 },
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
      skillToolCapability,
    );
}
