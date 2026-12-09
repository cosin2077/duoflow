import {
  domainError,
  HttpOriginSchema,
  type PageTarget,
  type StoredSkill,
  StoredSkillSchema,
  type ToolCall,
  type ToolCapability,
} from "@duoflow/contracts";
import Dexie from "dexie";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import { CrossTabActionSchema } from "../runtime/cross-tab-agent";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import {
  describeDiscriminatedActionRequirements,
  parseDiscriminatedActionInput,
  schemaPropertyKeySet,
  stripInactiveActionKeys,
} from "./action-schema";
import { ConversationStateStore } from "./conversation-state";
import {
  assertManagementContext,
  assertManagementWrite,
  boundedExtensionBody,
} from "./extension-management-tools";
import { extensionRevision } from "./extension-source-protection";
import type { FileSystemService } from "./file-system";
import { validateCustomToolImplementation } from "./runtime-customization";
import {
  SharedMemoActionSchema,
  SharedStoreActionSchema,
  SharedStoreService,
  sharedStoreToolCapability,
} from "./shared-store";
import { SkillExecutionSchema, skillExecutionPrefix } from "./skill-execution";
import {
  renderSkillGuide,
  type SkillGuide,
  SkillGuideSchema,
  sanitizeSkillGuideDraft,
  sanitizeSkillGuideMarkdown,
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
    name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
    description: z.string().trim().min(1).max(2_000),
    content: z.string().trim().min(1).max(50_000).optional(),
    scope: z.enum(["global", "site"]).default("site"),
    parameters: z.record(z.string(), z.unknown()).optional(),
    preconditions: z.array(z.unknown()).max(20).optional(),
    steps: z.array(z.unknown()).max(80).default([]),
    successCriteria: z.array(z.unknown()).max(20).optional(),
    sourceKind: z.enum(["session", "page", "demo", "manual"]).default("manual"),
    sourceConvId: z.string().max(200).optional(),
    confirmed: z.boolean().default(false),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.steps.length === 0 && !input.content) {
      context.addIssue({
        code: "custom",
        path: ["steps"],
        message: "必须提供 content（Markdown 指南正文）或至少 1 条 steps",
      });
    }
  });
const SkillTargetShape = {
  name: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
    .optional(),
  scope: z.enum(["global", "site"]).default("global"),
};
const ManageSkillsSchema = z
  .object({
    action: z.enum(["list", "verify", "test", "publish", "update", "delete", "record_result"]),
    ...SkillTargetShape,
    newDescription: z.string().min(1).max(1_000).optional(),
    newContent: z.string().trim().min(1).max(50_000).optional(),
    newParameters: z.record(z.string(), z.unknown()).optional(),
    newImplementation: z.string().trim().min(1).max(200_000).optional(),
    newConnectOrigins: z.array(HttpOriginSchema).max(32).optional(),
    newSteps: z.array(z.unknown()).max(80).optional(),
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

const ManageSkillGuidesSchema = z
  .object({
    action: z.enum([
      "list",
      "get",
      "create",
      "update",
      "delete",
      "enable",
      "disable",
      "verify",
      "test",
      "publish",
      "record_result",
    ]),
    scope: z.enum(["global", "site", "all"]).optional(),
    site: z.string().max(200).optional(),
    name: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u)
      .optional(),
    skill: z.record(z.string(), z.unknown()).optional(),
    changes: z.record(z.string(), z.unknown()).optional(),
    view: z.enum(["metadata", "definition", "source"]).default("definition"),
    // Shared domain contract: guide resources have no executable source/edit tokens.
    sourceEditToken: z.string().max(128).optional(),
    schemaEditToken: z.string().max(128).optional(),
    descriptionEditToken: z.string().max(128).optional(),
    expectedVersion: z.number().int().positive().optional(),
    expectedRevision: z.string().max(128).optional(),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(50).default(20),
    result: z.enum(["success", "failed", "partial"]).optional(),
    notes: z.string().max(500).optional(),
    confirmed: z.boolean().optional(),
  })
  .strict();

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
  for (const [name, generatedSchema] of Object.entries(generatedProperties)) {
    const existing = properties[name];
    if (existing && typeof existing === "object" && !Array.isArray(existing)) {
      properties[name] = {
        ...(generatedSchema as Record<string, unknown>),
        ...(existing as Record<string, unknown>),
      };
    } else {
      properties[name] = generatedSchema;
    }
  }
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
  for (const [name, generatedSchema] of Object.entries(generatedProperties)) {
    const existing = properties[name];
    if (existing && typeof existing === "object" && !Array.isArray(existing)) {
      properties[name] = {
        ...(generatedSchema as Record<string, unknown>),
        ...(existing as Record<string, unknown>),
      };
    } else {
      properties[name] = generatedSchema;
    }
  }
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
    ...((input.newContent ?? guide.content) === undefined
      ? {}
      : { content: input.newContent ?? guide.content }),
    steps: input.newSteps ?? guide.steps,
    preconditions: input.newPreconditions ?? guide.preconditions,
    successCriteria: input.newSuccessCriteria ?? guide.successCriteria,
  });
  return {
    description:
      input.newDescription === undefined
        ? guide.description
        : sanitizeSkillGuideText(input.newDescription, 2_000),
    content:
      input.newContent === undefined
        ? guide.content
        : sanitizeSkillGuideMarkdown(input.newContent, 50_000),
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
  return ["create", "publish", "update", "delete", "record_result", "enable", "disable"].includes(
    action,
  );
}

function skillToolCapability(call: ToolCall): ToolCapability {
  const capability = !toolWritesSkill(call)
    ? { ...localWrite, effect: "read" as const, replay: "safe" as const }
    : call.arguments.confirmed === true
      ? { ...localWrite, risk: "high" as const, replay: "never" as const }
      : localWrite;
  return { ...capability, permissions: [...capability.permissions] };
}

const authorizedSkillSyntheses = new Map<string, { origin?: string; expiresAt: number }>();
let latestAuthorizedSkillSynthesis: { origin?: string; expiresAt: number } | undefined;

/**
 * Grants a one-shot, time-bounded authorization for `manage_skills` (action: "create" draft only)
 * when the user explicitly completes a "Teach / 教我做一遍" recording.
 */
export function authorizeSkillSynthesis(
  conversationId: string,
  origin?: string,
  now: number = Date.now(),
): void {
  const id = conversationId.trim();
  const entry = {
    ...(origin ? { origin } : {}),
    expiresAt: now + 180_000,
  };
  if (id) {
    authorizedSkillSyntheses.set(id, entry);
  }
  latestAuthorizedSkillSynthesis = {
    ...(origin ? { origin } : {}),
    expiresAt: now + 90_000,
  };
}

export function hasAuthorizedSkillSynthesis(
  conversationId?: string,
  now: number = Date.now(),
): boolean {
  if (conversationId) {
    const entry = authorizedSkillSyntheses.get(conversationId);
    if (entry) {
      if (entry.expiresAt <= now) {
        authorizedSkillSyntheses.delete(conversationId);
      } else {
        return true;
      }
    }
  }
  if (latestAuthorizedSkillSynthesis) {
    if (latestAuthorizedSkillSynthesis.expiresAt <= now) {
      latestAuthorizedSkillSynthesis = undefined;
    } else {
      return true;
    }
  }
  return false;
}

export function consumeAuthorizedSkillSynthesis(
  conversationId?: string,
  now: number = Date.now(),
): boolean {
  const valid = hasAuthorizedSkillSynthesis(conversationId, now);
  if (conversationId) {
    authorizedSkillSyntheses.delete(conversationId);
  }
  latestAuthorizedSkillSynthesis = undefined;
  return valid;
}

export class ToolStateService {
  private readonly conversationState: ConversationStateStore;
  private readonly sharedStore: SharedStoreService;
  private readonly now: () => number;

  constructor(
    private readonly database: DuoFlowDatabase,
    now: () => number = Date.now,
  ) {
    this.now = now;
    this.conversationState = new ConversationStateStore(database, now);
    this.sharedStore = new SharedStoreService(database, now);
  }

  authorizeSkillSynthesis(conversationId: string, origin?: string): void {
    authorizeSkillSynthesis(conversationId, origin, this.now());
  }

  hasAuthorizedSkillSynthesis(conversationId?: string): boolean {
    return hasAuthorizedSkillSynthesis(conversationId, this.now());
  }

  consumeAuthorizedSkillSynthesis(conversationId?: string): boolean {
    return consumeAuthorizedSkillSynthesis(conversationId, this.now());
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

  async global(
    input: z.infer<typeof SharedStoreActionSchema>,
    context: Partial<ToolExecutionContext> = {},
  ): Promise<unknown> {
    return this.sharedStore.executeData(input, context);
  }

  async memo(
    input: z.infer<typeof SharedMemoActionSchema>,
    context: Partial<ToolExecutionContext> = {},
  ): Promise<unknown> {
    return this.sharedStore.executeMemo(input, context);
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
    let sanitized: ReturnType<typeof sanitizeSkillGuideDraft>;
    try {
      sanitized = sanitizeSkillGuideDraft({
        name: input.name,
        description,
        ...(input.content === undefined ? {} : { content: input.content }),
        steps: input.steps,
        ...(input.parameters === undefined ? {} : { parameters: input.parameters }),
        preconditions: input.preconditions,
        successCriteria: input.successCriteria,
      });
    } catch (cause) {
      throw domainError(
        "INVALID_CONFIGURATION",
        cause instanceof Error ? cause.message : "技能草稿结构校验失败",
      );
    }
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
    const content =
      input.content === undefined ? undefined : sanitizeSkillGuideMarkdown(input.content, 50_000);
    const draft = SkillGuideSchema.parse({
      schemaVersion: 1,
      name: input.name,
      description,
      ...(content ? { content } : {}),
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
        ...scripts.map((skill) => ({ type: "script", status: "published", ...skill })),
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
        ...(normalized.content === undefined ? {} : { content: normalized.content }),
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

  async manageSkillGuides(raw: unknown, context: ToolExecutionContext): Promise<unknown> {
    assertManagementContext(context);
    const revisionFor = (value: unknown) =>
      Dexie.currentTransaction ? Dexie.waitFor(extensionRevision(value)) : extensionRevision(value);
    const checkWrite = () =>
      Dexie.currentTransaction
        ? Dexie.waitFor(Dexie.ignoreTransaction(() => assertManagementWrite(context)))
        : assertManagementWrite(context);
    const input = ManageSkillGuidesSchema.parse(raw);
    const read = ["list", "get", "verify", "test"].includes(input.action);
    if (!read) await checkWrite();
    if (input.action === "list") {
      const guides = (await this.relevantSkillGuides(context.site)).filter(
        (guide) =>
          input.scope === undefined || input.scope === "all" || guide.scope === input.scope,
      );
      const summaries = await Promise.all(
        guides.map(
          async ({ name, scope, description, version, status, steps, enabled, ...body }) => ({
            name,
            scope,
            description: sanitizeSkillGuideText(description, 300),
            version,
            enabled,
            status,
            type: "guide",
            stepCount: steps.length,
            revision: await revisionFor({
              name,
              scope,
              description,
              version,
              status,
              steps,
              enabled,
              ...body,
            }),
          }),
        ),
      );
      return {
        ok: true,
        count: summaries.length,
        skills: summaries.slice(input.offset, input.offset + input.limit),
        nextOffset:
          input.offset + input.limit < summaries.length ? input.offset + input.limit : null,
      };
    }
    if (input.scope !== "global" && input.scope !== "site")
      throw domainError("INVALID_CONFIGURATION", "需要明确scope:global/site");
    const scope = input.scope;
    const normalizeSiteHost = (rawSite: string): string | undefined => {
      const trimmed = rawSite.trim();
      if (!trimmed) return undefined;
      try {
        const parsed = /^https?:\/\//iu.test(trimmed)
          ? new URL(trimmed)
          : new URL(`https://${trimmed}`);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
        return parsed.hostname.toLowerCase();
      } catch {
        return undefined;
      }
    };
    const explicitSite = input.site ? normalizeSiteHost(input.site) : undefined;
    const contextSiteHost = context.site ? normalizeSiteHost(context.site) : undefined;
    const site = scope === "site" ? (explicitSite ?? contextSiteHost) : undefined;
    if (scope === "site" && !site) {
      throw domainError(
        "INVALID_CONFIGURATION",
        "scope 为 site 时需要绑定 HTTP(S) 页面或显式传入 site 域名",
      );
    }
    const effectiveSiteUrl = site ? `https://${site}` : context.site;
    if (input.action === "create") {
      const skill = input.skill;
      if (
        !skill ||
        skill.implementation !== undefined ||
        (skill.type !== undefined && skill.type !== "guide")
      )
        throw domainError("INVALID_CONFIGURATION", "Skill只接受流程指南；JS实现请使用manage_tools");
      const resolvedName =
        typeof skill.name === "string" && skill.name.trim()
          ? skill.name.trim()
          : input.name?.trim();
      if (!resolvedName) throw domainError("INVALID_CONFIGURATION", "需要提供 skill.name 或 name");
      if (input.name !== undefined && skill.name !== undefined && input.name !== skill.name)
        throw domainError("INVALID_CONFIGURATION", "name与skill.name必须一致");
      return this.database.transaction(
        "rw",
        this.database.skills,
        this.database.globalState,
        async () => {
          await checkWrite();
          const {
            type: _type,
            enabled,
            scope: _innerScope,
            title,
            version: _version,
            ...body
          } = skill;
          const resolvedDescription =
            typeof body.description === "string" && body.description.trim()
              ? body.description
              : typeof title === "string" && title.trim()
                ? title
                : undefined;
          await this.saveSkillDraft(
            SaveSkillDraftSchema.parse({
              ...body,
              name: resolvedName,
              ...(resolvedDescription === undefined ? {} : { description: resolvedDescription }),
              scope,
              confirmed: true,
            }),
            effectiveSiteUrl,
            context.conversationId,
          );
          const key = skillGuideStorageKey(scope, site, resolvedName);
          const record = await this.database.globalState.get(key);
          if (!record) throw domainError("INTERNAL", "指南保存失败");
          const baseGuide = SkillGuideSchema.parse({
            ...(record.value as Record<string, unknown>),
            enabled: enabled ?? true,
          });
          const publishValidation =
            context.approvalGranted === true
              ? validateSkillGuide({
                  ...baseGuide,
                  parameters: sanitizeSkillParameterSchema(baseGuide.parameters),
                })
              : null;
          const guide =
            publishValidation?.ok === true
              ? SkillGuideSchema.parse({
                  ...baseGuide,
                  status: "published",
                  validation: {
                    status: "valid",
                    level: "structure_only",
                    checkedAt: this.now(),
                    errors: [],
                    warnings: publishValidation.warnings,
                  },
                })
              : baseGuide;
          await checkWrite();
          await this.database.globalState.put({ ...record, value: guide });
          this.consumeAuthorizedSkillSynthesis(context.conversationId);
          return {
            ok: true,
            name: guide.name,
            description: guide.description,
            scope,
            ...(site ? { site } : {}),
            type: "guide",
            version: guide.version,
            revision: await revisionFor(guide),
            enabled: guide.enabled,
            status: guide.status,
            stepCount: guide.steps.length,
            parameters: guide.parameters,
          };
        },
      );
    }
    if (!input.name) throw domainError("INVALID_CONFIGURATION", "需要name");
    const name = input.name;
    const key = skillGuideStorageKey(scope, site, name);
    const perform = async () => {
      context.signal?.throwIfAborted();
      const record = await this.database.globalState.get(key);
      if (!record) throw domainError("NOT_FOUND", "Skill指南不存在；可执行JS请用manage_tools");
      const guide = SkillGuideSchema.parse(record.value);
      const revision = await revisionFor(guide);
      if (input.action === "get") {
        if (input.view === "metadata")
          return {
            ok: true,
            name,
            scope,
            type: "guide",
            version: guide.version,
            revision,
            enabled: guide.enabled,
            status: guide.status,
            stepCount: guide.steps.length,
          };
        const sanitized = sanitizeSkillGuideDraft(guide);
        return {
          ok: true,
          name,
          scope,
          type: "guide",
          version: guide.version,
          revision,
          enabled: guide.enabled,
          status: guide.status,
          skill: {
            ...guide,
            ...sanitized,
            parameters: sanitizeSkillParameterSchema(guide.parameters),
          },
        };
      }
      if (input.action === "verify" || input.action === "test")
        return this.manageSkills(
          ManageSkillsSchema.parse({ action: input.action, name, scope }),
          context.site,
        );
      await checkWrite();
      if (input.expectedVersion !== guide.version || input.expectedRevision !== revision)
        throw domainError("STALE_TARGET", "指南版本已变化，请重新get");
      if (input.action === "enable" || input.action === "disable") {
        const next = SkillGuideSchema.parse({
          ...guide,
          version: guide.version + 1,
          enabled: input.action === "enable",
          updatedAt: this.now(),
        });
        await this.database.globalState.put({ ...record, value: next, updatedAt: next.updatedAt });
        return {
          ok: true,
          name,
          scope,
          type: "guide",
          version: next.version,
          revision: await revisionFor(next),
          enabled: next.enabled,
          status: next.status,
        };
      }
      if (input.action === "delete") {
        await this.database.globalState.delete(key);
        await checkWrite();
        return { ok: true, name, scope, deleted: true };
      }
      const changes = input.changes ?? {};
      const allowed = [
        "name",
        "description",
        "content",
        "parameters",
        "steps",
        "preconditions",
        "successCriteria",
      ];
      if (
        input.action === "update" &&
        (!Object.keys(changes).length ||
          Object.keys(changes).some((field) => !allowed.includes(field)))
      )
        throw domainError(
          "INVALID_CONFIGURATION",
          "Skill changes只接收指南字段；JS请用manage_tools",
        );
      const nextName = changes.name === undefined ? name : String(changes.name);
      if (nextName !== name) {
        const nextKey = skillGuideStorageKey(scope, site, nextName);
        const toolId = scope === "global" ? `global:${nextName}` : `site:${site}:${nextName}`;
        if (
          (await this.database.globalState.get(nextKey)) ||
          (await this.database.skills.get(toolId))
        )
          throw domainError("INVALID_CONFIGURATION", "新名称与现有资源冲突");
      }
      const patch = Object.fromEntries(
        allowed
          .filter((field) => field !== "name")
          .filter((field) => changes[field] !== undefined)
          .map((field) => [`new${field[0]?.toUpperCase()}${field.slice(1)}`, changes[field]]),
      );
      const result = await this.manageSkills(
        ManageSkillsSchema.parse({
          action: input.action,
          name,
          scope,
          ...patch,
          expectedVersion: guide.version,
          result: input.result,
          notes: input.notes,
          confirmed: true,
        }),
        context.site,
      );
      await checkWrite();
      const saved = await this.database.globalState.get(key);
      if (!saved) throw domainError("INTERNAL", "指南保存回执缺失");
      const baseNext = SkillGuideSchema.parse({
        ...(saved.value as Record<string, unknown>),
        name: nextName,
        version: guide.version + 1,
      });
      const publishValidation =
        input.action === "update" && context.approvalGranted === true
          ? validateSkillGuide({
              ...baseNext,
              parameters: sanitizeSkillParameterSchema(baseNext.parameters),
            })
          : null;
      const next =
        publishValidation?.ok === true
          ? SkillGuideSchema.parse({
              ...baseNext,
              status: "published",
              validation: {
                status: "valid",
                level: "structure_only",
                checkedAt: this.now(),
                errors: [],
                warnings: publishValidation.warnings,
              },
            })
          : baseNext;
      const nextKey = skillGuideStorageKey(scope, site, nextName);
      await this.database.globalState.put({ ...saved, key: nextKey, value: next });
      if (nextKey !== key) await this.database.globalState.delete(key);
      return {
        ...(result as Record<string, unknown>),
        ok: true,
        name: nextName,
        description: next.description,
        scope,
        ...(site ? { site } : {}),
        type: "guide",
        version: next.version,
        revision: await revisionFor(next),
        enabled: next.enabled,
        status: next.status,
        stepCount: next.steps.length,
        parameters: next.parameters,
      };
    };
    if (read) return perform();
    return this.database.transaction(
      "rw",
      this.database.globalState,
      this.database.skills,
      perform,
    );
  }

  async listSkillGuideSites(): Promise<string[]> {
    const rows = await this.database.globalState
      .filter(({ key }) => key.startsWith("skill-guide:site:"))
      .toArray();
    const sites = new Set<string>();
    for (const { value } of rows) {
      const parsed = SkillGuideSchema.safeParse(value);
      if (parsed.success && parsed.data.scope === "site" && parsed.data.site) {
        sites.add(parsed.data.site);
      }
    }
    return [...sites].sort((a, b) => a.localeCompare(b));
  }

  async skillGuideCollection(
    scope: "global" | "site",
    site?: string,
  ): Promise<{ raw: string; revision: string }> {
    if (scope === "site" && !site) throw domainError("INVALID_CONFIGURATION", "本站指南需要站点");
    const rows = await this.database.globalState
      .filter(({ key }) => key.startsWith("skill-guide:"))
      .toArray();
    const guides = rows
      .flatMap(({ value }) => {
        const parsed = SkillGuideSchema.safeParse(value);
        return parsed.success &&
          parsed.data.scope === scope &&
          (scope === "global" || parsed.data.site === site)
          ? [parsed.data]
          : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const prefix = skillGuideStorageKey(scope, site, "");
    const revision = await extensionRevision(
      rows
        .filter((row) => row.key.startsWith(prefix))
        .sort((a, b) => a.key.localeCompare(b.key))
        .map(({ key, value }) => ({ key, value })),
    );
    const projected = guides.map((guide) => ({
      ...guide,
      type: "guide",
      ...sanitizeSkillGuideDraft(guide),
      parameters: sanitizeSkillParameterSchema(guide.parameters),
    }));
    return { raw: projected.length ? JSON.stringify(projected, null, 2) : "", revision };
  }

  async replaceSkillGuideCollection(input: {
    scope: "global" | "site";
    site?: string;
    raw: string;
    expectedRevision: string;
  }): Promise<{ raw: string; revision: string }> {
    const incoming = input.raw.trim()
      ? z.array(z.record(z.string(), z.unknown())).max(200).parse(JSON.parse(input.raw))
      : [];
    if (input.scope === "site" && !input.site)
      throw domainError("INVALID_CONFIGURATION", "本站指南需要站点");
    if (new TextEncoder().encode(input.raw).byteLength > 512 * 1024)
      throw domainError("QUOTA_EXCEEDED", "指南集合超过512KiB");
    await this.database.transaction("rw", this.database.globalState, async () => {
      const rows = await this.database.globalState
        .filter(({ key }) => key.startsWith("skill-guide:"))
        .toArray();
      const own = rows
        .flatMap((row) => {
          const parsed = SkillGuideSchema.safeParse(row.value);
          return parsed.success &&
            parsed.data.scope === input.scope &&
            (input.scope === "global" || parsed.data.site === input.site)
            ? [{ row, guide: parsed.data }]
            : [];
        })
        .sort((a, b) => a.guide.name.localeCompare(b.guide.name));
      if (
        input.expectedRevision !==
        (await Dexie.waitFor(
          extensionRevision(
            rows
              .filter((row) =>
                row.key.startsWith(skillGuideStorageKey(input.scope, input.site, "")),
              )
              .sort((a, b) => a.key.localeCompare(b.key))
              .map(({ key, value }) => ({ key, value })),
          ),
        ))
      )
        throw domainError("STALE_TARGET", "指南已被其他页面修改，请重新读取");
      const names = new Set<string>();
      const next: SkillGuide[] = [];
      for (const raw of incoming) {
        const fields = new Set([
          "type",
          "name",
          "description",
          "content",
          "parameters",
          "steps",
          "preconditions",
          "successCriteria",
          "enabled",
          "schemaVersion",
          "scope",
          "site",
          "status",
          "version",
          "sourceKind",
          "sourceConvId",
          "validation",
          "lastRun",
          "createdAt",
          "updatedAt",
          "warnings",
          "implementation",
        ]);
        if (
          Object.keys(raw).some((field) => !fields.has(field)) ||
          (raw.enabled !== undefined && typeof raw.enabled !== "boolean")
        )
          throw domainError("INVALID_CONFIGURATION", "指南包含未知字段或enabled不是boolean");
        if (raw.implementation !== undefined || (raw.type !== undefined && raw.type !== "guide"))
          throw domainError("INVALID_CONFIGURATION", "Skills只接受流程指南；JS实现请使用Tools");
        const name = String(raw.name ?? "");
        if (names.has(name)) throw domainError("INVALID_CONFIGURATION", "指南名称不能重复");
        names.add(name);
        const previous = own.find(({ guide }) => guide.name === name)?.guide;
        const key = skillGuideStorageKey(input.scope, input.site, name);
        if (!previous && rows.some((row) => row.key === key))
          throw domainError(
            "INVALID_CONFIGURATION",
            "同名旧指南无法读取，已保留；请先修复旧记录或使用新名称",
          );
        const draftInput = SaveSkillDraftSchema.parse({
          name: raw.name,
          description: raw.description,
          ...(raw.content === undefined ? {} : { content: raw.content }),
          ...(raw.steps === undefined ? {} : { steps: raw.steps }),
          parameters: raw.parameters,
          preconditions: raw.preconditions,
          successCriteria: raw.successCriteria,
          scope: input.scope,
          confirmed: true,
        });
        const normalized = sanitizeSkillGuideDraft(draftInput);
        const parameters = mergeSkillParameters(
          raw.parameters as Record<string, unknown> | undefined,
          normalized.parameters,
        );
        const description = sanitizeSkillGuideText(raw.description, 2000);
        const content =
          draftInput.content === undefined
            ? undefined
            : sanitizeSkillGuideText(draftInput.content, 50_000);
        const body = {
          name,
          description,
          ...(content ? { content } : {}),
          parameters,
          steps: normalized.steps,
          preconditions: normalized.preconditions,
          successCriteria: normalized.successCriteria,
          enabled: raw.enabled !== false,
        };
        const before = previous
          ? {
              name: previous.name,
              description: previous.description,
              ...(previous.content ? { content: previous.content } : {}),
              parameters: previous.parameters,
              steps: previous.steps,
              preconditions: previous.preconditions,
              successCriteria: previous.successCriteria,
              enabled: previous.enabled,
            }
          : undefined;
        const changed =
          before === undefined ||
          (await Dexie.waitFor(extensionRevision(body))) !==
            (await Dexie.waitFor(extensionRevision(before)));
        const guide = SkillGuideSchema.parse({
          ...(previous ?? {}),
          ...body,
          schemaVersion: 1,
          scope: input.scope,
          ...(input.site === undefined ? {} : { site: input.site }),
          status: changed ? "draft" : (previous?.status ?? "draft"),
          version: (previous?.version ?? 0) + (changed ? 1 : 0),
          sourceKind: previous?.sourceKind ?? "manual",
          validation: changed
            ? { status: "not_run", level: "none", errors: [], warnings: normalized.warnings }
            : previous?.validation,
          createdAt: previous?.createdAt ?? this.now(),
          updatedAt: changed ? this.now() : (previous?.updatedAt ?? this.now()),
        });
        const validation = validateSkillGuide(guide);
        if (!validation.ok)
          throw domainError("INVALID_CONFIGURATION", "指南结构无效，请补齐步骤和参数");
        next.push(guide);
      }
      for (const { row, guide } of own)
        if (!names.has(guide.name)) await this.database.globalState.delete(row.key);
      for (const guide of next)
        await this.database.globalState.put({
          key: skillGuideStorageKey(input.scope, input.site, guide.name),
          value: guide,
          updatedAt: guide.updatedAt,
        });
    });
    return this.skillGuideCollection(input.scope, input.site);
  }

  async publishSkillGuide(input: {
    name: string;
    scope: "global" | "site";
    site?: string;
  }): Promise<{
    published: true;
    name: string;
    scope: "global" | "site";
    site?: string;
    version: number;
  }> {
    const normalizedSite =
      input.scope === "site" && input.site
        ? (() => {
            const trimmed = input.site.trim();
            try {
              const parsed = /^https?:\/\//iu.test(trimmed)
                ? new URL(trimmed)
                : new URL(`https://${trimmed}`);
              return parsed.hostname.toLowerCase();
            } catch {
              return trimmed.toLowerCase();
            }
          })()
        : undefined;
    if (input.scope === "site" && !normalizedSite) {
      throw domainError("INVALID_CONFIGURATION", "本站指南需要站点");
    }
    const key = skillGuideStorageKey(input.scope, normalizedSite, input.name);
    let publishedVersion = 1;
    await this.database.transaction("rw", this.database.globalState, async () => {
      const record = await this.database.globalState.get(key);
      if (!record) {
        throw domainError("NOT_FOUND", `找不到待发布技能：${input.name}`);
      }
      const guide = SkillGuideSchema.parse(record.value);
      const parameters = sanitizeSkillParameterSchema(guide.parameters);
      const validation = validateSkillGuide({ ...guide, parameters });
      if (!validation.ok) {
        throw domainError(
          "INVALID_CONFIGURATION",
          `技能指南 ${guide.name} 校验失败：${validation.errors.join("；")}`,
        );
      }
      const now = this.now();
      const next = SkillGuideSchema.parse({
        ...guide,
        parameters,
        status: "published",
        enabled: true,
        validation: {
          status: "valid",
          level: "structure_only",
          checkedAt: now,
          errors: [],
          warnings: validation.warnings,
        },
        updatedAt: now,
      });
      publishedVersion = next.version;
      await this.database.globalState.put({
        key,
        value: next,
        updatedAt: now,
      });
    });
    return {
      published: true,
      name: input.name,
      scope: input.scope,
      ...(normalizedSite ? { site: normalizedSite } : {}),
      version: publishedVersion,
    };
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
    input: {
      name: string;
      scope: "global" | "site";
      site?: string | undefined;
      parameters: Record<string, unknown>;
      allowDraft?: boolean | undefined;
    },
    pageUrl: string,
    invocation?: { call: Pick<ToolCall, "id" | "runId">; context: ToolExecutionContext },
  ): Promise<string> {
    const explicitSite = (() => {
      const trimmed = input.site?.trim();
      if (!trimmed) return undefined;
      try {
        return new URL(
          trimmed.includes("://") ? trimmed : `https://${trimmed}`,
        ).hostname.toLowerCase();
      } catch {
        return undefined;
      }
    })();
    const resolvedSite =
      input.scope === "site" ? explicitSite || new URL(pageUrl).hostname : undefined;
    const key = skillGuideStorageKey(input.scope, resolvedSite, input.name);
    const row = await this.database.globalState.get(key);
    if (!row) throw domainError("NOT_FOUND", `Skill guide ${input.name} not found`);
    const guide = SkillGuideSchema.parse(row.value);
    if (!guide.enabled) throw domainError("PERMISSION_DENIED", "指南已停用");
    if (guide.status !== "published" && !input.allowDraft) {
      throw domainError(
        "PERMISSION_DENIED",
        "草稿指南尚未发布（如需试跑草稿，请传入 allowDraft: true，勿自动发布）",
      );
    }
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
    const renderedBody = renderSkillGuide({ ...guide, parameters }, input.parameters);
    const rendered =
      guide.status !== "published"
        ? `> ⚠️ 草稿试跑模式（status: ${guide.status}，尚未发布）。请按步骤试跑并在关键提交前向用户确认；试跑不会也不应自动发布该技能。\n\n${renderedBody}`
        : renderedBody;
    if (invocation?.context.conversationId && invocation.context.taskCycleId) {
      invocation.context.signal?.throwIfAborted();
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(guide)),
      );
      const receipt = SkillExecutionSchema.parse({
        runId: invocation.call.runId,
        conversationId: invocation.context.conversationId,
        taskCycleId: invocation.context.taskCycleId,
        callId: invocation.call.id,
        origin: new URL(pageUrl).origin,
        name: guide.name,
        scope: guide.scope,
        version: guide.version,
        guideSha256: [...new Uint8Array(hash)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join(""),
        inputKeys: Object.keys(input.parameters).sort(),
        observedAt: this.now(),
        stage: "guide-loaded",
      });
      invocation.context.signal?.throwIfAborted();
      await this.database.globalState.put({
        key: `${skillExecutionPrefix(receipt.conversationId, receipt.taskCycleId)}${receipt.callId}`,
        value: receipt,
        updatedAt: receipt.observedAt,
      });
    }
    return rendered;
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

const globalStoreRequirementsDescription =
  describeDiscriminatedActionRequirements(SharedStoreActionSchema);

const globalStoreParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: ["info", "list", "search", "get", "set", "delete", "link_task"],
      description: `操作类型（${globalStoreRequirementsDescription}）`,
    },
    namespace: { type: "string", maxLength: 256 },
    key: { type: "string" },
    value: {},
    description: { type: "string", maxLength: 500 },
    expectedRevision: { type: ["string", "null"] },
    pointer: { type: "string", maxLength: 4096 },
    offset: { type: "integer", minimum: 0 },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 20000,
      description:
        "list/search 返回条数上限（最多 100）；get 范围读取上限（字符串最多 20000，数组最多 1000）",
    },
    query: { type: "string", maxLength: 160 },
    confirmed: { type: "boolean" },
  },
  ["action"],
);
const globalStoreDeclaredKeys = schemaPropertyKeySet(globalStoreParameters);
function normalizeGlobalStoreArguments(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  if ((next.action === "list" || next.action === "search") && typeof next.limit === "number") {
    if (next.limit > 100) next.limit = 100;
  } else if (next.action === "get" && typeof next.limit === "number" && next.limit > 20_000) {
    next.limit = 20_000;
  }
  return stripInactiveActionKeys(next, SharedStoreActionSchema, globalStoreDeclaredKeys) as Record<
    string,
    unknown
  >;
}

const memoRequirementsDescription = describeDiscriminatedActionRequirements(SharedMemoActionSchema);

const memoParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: ["list", "search", "save", "get", "delete"],
      description: `操作类型（${memoRequirementsDescription}）`,
    },
    namespace: { type: "string", maxLength: 256 },
    title: { type: "string", maxLength: 160 },
    description: { type: "string", maxLength: 500 },
    content: { type: "string", maxLength: 600_000 },
    expectedRevision: { type: ["string", "null"] },
    offset: { type: "integer", minimum: 0 },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 20000,
      description: "list/search 返回条数上限（最多 100）；get 正文分段字符上限（最多 20000）",
    },
    query: { type: "string", maxLength: 160 },
    confirmed: { type: "boolean" },
  },
  ["action"],
);
const memoDeclaredKeys = schemaPropertyKeySet(memoParameters);
function normalizeMemoArguments(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  if ((next.action === "list" || next.action === "search") && typeof next.limit === "number") {
    if (next.limit > 100) next.limit = 100;
  } else if (next.action === "get" && typeof next.limit === "number" && next.limit > 20_000) {
    next.limit = 20_000;
  }
  return stripInactiveActionKeys(next, SharedMemoActionSchema, memoDeclaredKeys) as Record<
    string,
    unknown
  >;
}

const crossPageRequirementsDescription =
  describeDiscriminatedActionRequirements(CrossTabActionSchema);

const crossPageParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: ["send", "inbox", "mark_read", "clear", "peers"],
      description: `操作类型（${crossPageRequirementsDescription}）`,
    },
    to: { type: "string", description: "目标站点 hostname（广播通知可传 '*'）" },
    payload: { type: "string", maxLength: 2_000 },
    mode: { type: "string", enum: ["notify", "run", "steer"] },
    target_tab_id: {
      type: ["integer", "string"],
      description: "精确目标标签页 ID（整数或数字字符串，来自 browser_tabs_list 或 peers）",
    },
    conversation_mode: { type: "string", enum: ["last", "active", "new", "id"] },
    target_conv_id: { type: "string" },
    wait: { type: "boolean" },
    id: { type: "string" },
  },
  ["action"],
);

const crossPageDeclaredKeys = schemaPropertyKeySet(crossPageParameters);
function normalizeCrossPageArguments(raw: Record<string, unknown>): Record<string, unknown> {
  return stripInactiveActionKeys(raw, CrossTabActionSchema, crossPageDeclaredKeys) as Record<
    string,
    unknown
  >;
}

export function registerStateTools(
  registry: ToolRegistry,
  state: ToolStateService,
  crossTab: {
    execute(runId: string, input: unknown, context: { source?: PageTarget }): Promise<unknown>;
  },
  filesystem?: FileSystemService,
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
        "读写跨站结构化共享资料；get 返回实际 JSON，set/delete 使用 expectedRevision",
        globalStoreParameters,
        { ...localWrite, effect: "read", risk: "low", replay: "safe" },
      ),
      async (call, context) => ({
        observation:
          JSON.stringify(
            await state.global(
              parseDiscriminatedActionInput(
                SharedStoreActionSchema,
                normalizeGlobalStoreArguments(call.arguments),
                globalStoreDeclaredKeys,
              ),
              context,
            ),
          ) ?? "null",
      }),
      (call) => sharedStoreToolCapability(call),
      undefined,
      (call) => {
        parseDiscriminatedActionInput(
          SharedStoreActionSchema,
          normalizeGlobalStoreArguments(call.arguments),
          globalStoreDeclaredKeys,
        );
      },
      undefined,
      normalizeGlobalStoreArguments,
    )
    .register(
      defineTool(
        "memo",
        "按标题保存和检索跨站共享的交接说明；正文仅按需读取，与长期记忆分开",
        memoParameters,
        { ...localWrite, effect: "read", risk: "low", replay: "safe" },
      ),
      async (call, context) => ({
        observation: JSON.stringify(
          await state.memo(
            parseDiscriminatedActionInput(
              SharedMemoActionSchema,
              normalizeMemoArguments(call.arguments),
              memoDeclaredKeys,
            ),
            context,
          ),
        ),
      }),
      (call) => sharedStoreToolCapability(call),
      undefined,
      (call) => {
        parseDiscriminatedActionInput(
          SharedMemoActionSchema,
          normalizeMemoArguments(call.arguments),
          memoDeclaredKeys,
        );
      },
      undefined,
      normalizeMemoArguments,
    )
    .register(
      defineTool(
        "cross_page",
        "发现在线页面，并通过持久邮箱向精确 Tab 发送通知、Agent 任务或 Steering",
        crossPageParameters,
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
      (call) => {
        const action = String(call.arguments.action ?? "");
        if (action === "peers" || action === "inbox") {
          return {
            scope: "browser",
            effect: "read",
            risk: "low",
            executor: "background",
            replay: "safe",
            permissions: ["storage"],
          };
        }
        return {
          scope: "browser",
          effect: "reversible-write",
          risk: "medium",
          executor: "background",
          replay: "never",
          permissions: ["storage"],
        };
      },
      undefined,
      (call) => {
        parseDiscriminatedActionInput(
          CrossTabActionSchema,
          normalizeCrossPageArguments(call.arguments),
          crossPageDeclaredKeys,
        );
      },
      undefined,
      normalizeCrossPageArguments,
    )
    .register(
      defineTool(
        "run_skill_guide",
        "调用结构化技能指南并返回脱敏步骤（默认仅限已发布技能；用户明确要求试跑草稿时可传 allowDraft: true）。此工具只提供指导，不代替逐步网页操作或其审批。",
        objectParameters(
          {
            name: { type: "string" },
            scope: { type: "string", enum: ["global", "site"], default: "site" },
            site: {
              type: "string",
              description: "可选：scope 为 site 时显式指定目标站点域名（如 example.com）",
            },
            parameters: { type: "object" },
            allowDraft: {
              type: "boolean",
              description: "仅在用户明确要求试跑未发布草稿技能时设为 true；不会发布技能",
            },
          },
          ["name"],
        ),
        { ...localWrite, effect: "read", replay: "safe" },
      ),
      async (call, context) => {
        const input = z
          .object({
            name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
            scope: z.enum(["global", "site"]).default("site"),
            site: z.string().min(1).max(255).optional(),
            parameters: z.record(z.string(), z.unknown()).default({}),
            allowDraft: z.boolean().optional(),
          })
          .strict()
          .parse(call.arguments);
        return {
          observation: await state.useSkillGuide(input, context.site, { call, context }),
        };
      },
    )
    .register(
      defineTool(
        "manage_skills",
        "独立管理流程指南与工作流 Skills（支持 Markdown 指南 content 或结构化步骤 steps）。list目录→get精确name/scope；create保存草稿（scope 放在顶层 global/site，name 支持字母/数字/下划线/中划线）、publish结构校验后发布；所有非create写入必须expectedVersion和expectedRevision且逐次审批。JS实现请使用manage_tools，verify/test不执行网页操作。",
        objectParameters(
          {
            action: { type: "string", enum: ManageSkillGuidesSchema.shape.action.options },
            name: { type: "string", description: "Skill 标识（字母开头，允许字母/数字/_/-）" },
            scope: { type: "string", enum: ["global", "site", "all"] },
            site: {
              type: "string",
              description: "可选：scope 为 site 时显式指定目标站点域名（如 example.com）",
            },
            skill: {
              type: "object",
              description: "create 时传入的 Skill 定义对象",
              properties: {
                name: { type: "string", description: "Skill 标识（字母开头，允许字母/数字/_/-）" },
                description: { type: "string", description: "简短用途与触发条件（1-2000字）" },
                content: {
                  type: "string",
                  description:
                    "Markdown 流程指南或 SKILL.md 正文（与 steps 至少提供其一，最多50000字）",
                },
                steps: {
                  type: "array",
                  description:
                    "可选结构化操作步骤数组；每项可为字符串或 { action: 'note'|'click'|'right_click'|'dblclick'|'hover'|'drag'|'scroll'|'input'|'select'|'check'|'upload'|'navigate'|'keypress'|'wait'|'verify', instruction, target?, parameter? }；input/select/upload 步骤建议在 parameter 指定与 skill.parameters 一致的语义化参数名（如 keyword）",
                  items: { type: "object" },
                },
                preconditions: { type: "array", items: { type: "string" } },
                successCriteria: { type: "array", items: { type: "string" } },
                parameters: { type: "object" },
                enabled: { type: "boolean" },
              },
            },
            changes: { type: "object" },
            view: { type: "string", enum: ["metadata", "definition", "source"] },
            sourceEditToken: { type: "string" },
            schemaEditToken: { type: "string" },
            descriptionEditToken: { type: "string" },
            expectedVersion: { type: "integer", minimum: 1 },
            expectedRevision: { type: "string" },
            offset: { type: "integer", minimum: 0 },
            limit: { type: "integer", minimum: 1, maximum: 50 },
            confirmed: { type: "boolean" },
            result: { type: "string", enum: ["success", "failed", "partial"] },
            notes: { type: "string", maxLength: 500 },
          },
          ["action"],
        ),
        localWrite,
      ),
      async (call, context) => {
        const result = (await state.manageSkillGuides(call.arguments, context)) as Record<
          string,
          unknown
        >;
        if (call.arguments.action !== "get" || result.skill === undefined)
          return { observation: JSON.stringify(result) };
        const { skill, ...metadata } = result;
        return {
          observation: JSON.stringify({
            ...metadata,
            ...(await boundedExtensionBody({ skill }, context, "manage_skills", filesystem)),
          }),
        };
      },
      skillToolCapability,
      (call, context) =>
        (call.arguments.action === "create" || call.arguments.action === "update") &&
        state.hasAuthorizedSkillSynthesis(context.conversationId),
    );
}
