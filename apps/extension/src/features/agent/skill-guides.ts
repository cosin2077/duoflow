import { z } from "zod";

const SkillNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const SkillScopeSchema = z.enum(["global", "site"]);
const SkillStepActionSchema = z.enum([
  "click",
  "right_click",
  "dblclick",
  "hover",
  "drag",
  "scroll",
  "input",
  "select",
  "check",
  "upload",
  "navigate",
  "keypress",
  "wait",
  "verify",
  "note",
]);
const SkillStepTargetSchema = z
  .object({
    role: z.string().max(80).optional(),
    name: z.string().max(160).optional(),
    label: z.string().max(160).optional(),
    region: z.string().max(160).optional(),
    anchor: z.string().max(160).optional(),
    selector: z.string().max(240).optional(),
    tag: z.string().max(32).optional(),
    placeholder: z.string().max(100).optional(),
    type: z.string().max(32).optional(),
  })
  .strict();
export const SkillStepLocatorCandidateSchema = z
  .object({
    role: z.string().max(80).optional(),
    name: z.string().max(160).optional(),
    testId: z.string().max(120).optional(),
    label: z.string().max(160).optional(),
    placeholder: z.string().max(100).optional(),
    css: z.string().max(240).optional(),
    textAnchor: z.string().max(160).optional(),
  })
  .strict();

export const SkillStepPostConditionSchema = z
  .object({
    urlIncludes: z.string().max(240).optional(),
    selectorVisible: z.string().max(240).optional(),
    networkStatus: z.number().int().min(100).max(599).optional(),
    valueEquals: z.string().max(200).optional(),
  })
  .strict();

export const SkillStepRiskHintSchema = z.enum(["read", "reversible-write", "commit"]);

export const SkillGuideStepSchema = z
  .object({
    action: SkillStepActionSchema,
    instruction: z.string().max(2_000).optional(),
    target: SkillStepTargetSchema.optional(),
    locatorCandidates: z.array(SkillStepLocatorCandidateSchema).max(5).optional(),
    postCondition: SkillStepPostConditionSchema.optional(),
    riskHint: SkillStepRiskHintSchema.optional(),
    parameter: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
      .optional(),
    state: z.boolean().optional(),
    needsReview: z.boolean().optional(),
    edits: z.number().int().min(0).max(999).optional(),
    at: z.number().int().nonnegative().optional(),
  })
  .strict();
export const SkillGuideSchema = z
  .object({
    schemaVersion: z.literal(1),
    name: SkillNameSchema,
    description: z.string().trim().min(1).max(2_000),
    content: z.string().trim().min(1).max(50_000).optional(),
    scope: SkillScopeSchema,
    site: z.string().min(1).max(500).optional(),
    status: z.enum(["draft", "published"]),
    version: z.number().int().positive(),
    enabled: z.boolean().default(true),
    parameters: z.record(z.string(), z.unknown()),
    preconditions: z.array(z.string().max(500)).max(20),
    successCriteria: z.array(z.string().max(500)).max(20),
    steps: z.array(SkillGuideStepSchema).max(80),
    sourceKind: z.enum(["session", "page", "demo", "manual"]),
    sourceConvId: z.string().max(200).optional(),
    validation: z
      .object({
        status: z.enum(["not_run", "valid", "invalid"]),
        level: z.enum(["none", "structure_only"]),
        checkedAt: z.number().int().nonnegative().optional(),
        errors: z.array(z.string().max(500)).max(40),
        warnings: z.array(z.string().max(500)).max(40),
      })
      .strict(),
    lastRun: z
      .object({
        result: z.enum(["success", "failed", "partial"]),
        notes: z.string().max(500),
        at: z.number().int().nonnegative(),
        version: z.number().int().positive(),
      })
      .strict()
      .optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((guide, context) => {
    if (guide.steps.length === 0 && !guide.content) {
      context.addIssue({
        code: "custom",
        path: ["steps"],
        message: "技能指南必须提供 content（Markdown 指南正文）或至少 1 条 steps",
      });
    }
    if (guide.scope === "site" && guide.site === undefined) {
      context.addIssue({ code: "custom", path: ["site"], message: "Site guide requires a site" });
    }
    if (guide.scope === "global" && guide.site !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["site"],
        message: "Global guide cannot have a site",
      });
    }
  });

export type SkillGuide = z.infer<typeof SkillGuideSchema>;
export type SkillGuideStep = z.infer<typeof SkillGuideStepSchema>;
export type SkillStepLocatorCandidate = z.infer<typeof SkillStepLocatorCandidateSchema>;
export type SkillStepPostCondition = z.infer<typeof SkillStepPostConditionSchema>;
export type SkillStepRiskHint = z.infer<typeof SkillStepRiskHintSchema>;

const transientKeys = new Set([
  "idx",
  "elementRef",
  "textRef",
  "fileRef",
  "sourceRef",
  "cursor",
  "pageKey",
  "documentId",
  "snapshotRef",
]);
const aliases: Record<string, SkillGuideStep["action"]> = {
  click_element: "click",
  click_at: "click",
  context_menu: "right_click",
  double_click: "dblclick",
  drag_path: "drag",
  drag_and_drop: "drag",
  scroll_page: "scroll",
  scroll_to: "scroll",
  input_text: "input",
  select_option: "select",
  check_element: "check",
  upload_files: "upload",
  wait_for: "wait",
  go_back: "navigate",
};
const skillSchemaSampleKeys = new Set(["default", "const", "examples", "example"]);
const skillSchemaAllowedKeys = new Set([
  "$ref",
  "$defs",
  "definitions",
  "type",
  "title",
  "description",
  "format",
  "pattern",
  "properties",
  "required",
  "enum",
  "items",
  "prefixItems",
  "additionalItems",
  "additionalProperties",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "propertyNames",
  "contains",
  "dependentRequired",
  "dependentSchemas",
  "contentEncoding",
  "contentMediaType",
  "readOnly",
  "writeOnly",
  "deprecated",
]);

export function skillGuideStorageKey(
  scope: "global" | "site",
  site: string | undefined,
  name: string,
) {
  return `skill-guide:${scope}:${encodeURIComponent(scope === "site" ? (site ?? "") : "")}:${encodeURIComponent(name)}`;
}

function redactSkillGuideSensitiveText(value: unknown): string {
  return String(value ?? "")
    .replace(
      /(password|passwd|passcode|token|secret|api[ _-]?key|otp|one[- ]time(?:\s+(?:password|code))?|verification(?:\s+code)?|验证码|密码)\s*[:=：]\s*[^\s,;，；、。]+/giu,
      "$1=[敏感值已省略]",
    )
    .replace(
      /\b((?:password|passwd|passcode|token|secret|api[ _-]?key))\s+(?:is|was|were|are|equals?)\s+["'`]?[^\s,;，；、。.!?]+/giu,
      "$1=[敏感值已省略]",
    )
    .replace(
      /\b((?:otp|one[- ]time\s+(?:password|code)|verification\s+code)\s*(?:(?:is|was|were|are|equals?|[:=])\s*)?)\d{4,10}\b/giu,
      "$1[敏感值已省略]",
    )
    .replace(
      /((?:验证码|动态码|校验码|短信码|一次性密码)\s*(?:(?:是|为|[:=：])\s*)?)\d{4,8}\b/giu,
      "$1[敏感值已省略]",
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "[邮箱参数]")
    .replace(/(?:\+?86[- ]?)?1[3-9]\d{9}/gu, "[手机号参数]")
    .replace(/([?&](?:token|key|password|code|secret)=)[^&#\s]+/giu, "$1[已省略]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/gu, "[高熵值已省略]")
    .replace(
      /\b(?:idx|elementRef|textRef|fileRef|sourceRef|cursor)\s*[:=]\s*[^\s,;，；]+/giu,
      "[页面临时引用已移除]",
    );
}

export function sanitizeSkillGuideText(value: unknown, max = 500): string {
  return redactSkillGuideSensitiveText(value).replace(/\s+/gu, " ").trim().slice(0, max);
}

export function sanitizeSkillGuideMarkdown(value: unknown, max = 50_000): string {
  return redactSkillGuideSensitiveText(value)
    .replace(/\r\n?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim()
    .slice(0, max);
}

export function sanitizeSkillParameterSchema(
  schema: unknown,
  depth = 0,
  state: { fields: number } = { fields: 0 },
): Record<string, unknown> {
  if (depth > 8) throw new Error("参数 schema 嵌套不能超过 8 层");
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return { type: "string" };

  // Support shorthand flat parameter maps like `{ recipient: "好友昵称", message: "私信正文" }`
  // at the root level by normalizing them into a standard JSON Schema object.
  if (depth === 0) {
    const rawEntries = Object.entries(schema);
    const hasStandardSchemaShape = rawEntries.some(([key]) => skillSchemaAllowedKeys.has(key));
    if (!hasStandardSchemaShape && rawEntries.length > 0) {
      const normalizedProperties: Record<string, unknown> = {};
      for (const [rawKey, rawVal] of rawEntries.slice(0, 80)) {
        const key = sanitizeSkillGuideText(rawKey, 80);
        if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/u.test(key)) continue;
        if (typeof rawVal === "string") {
          const desc = sanitizeSkillGuideText(rawVal, 240);
          normalizedProperties[key] = { type: "string", ...(desc ? { description: desc } : {}) };
        } else if (rawVal && typeof rawVal === "object" && !Array.isArray(rawVal)) {
          normalizedProperties[key] = sanitizeSkillParameterSchema(rawVal, depth + 1, state);
        } else {
          normalizedProperties[key] = { type: "string" };
        }
      }
      if (Object.keys(normalizedProperties).length > 0) {
        return {
          type: "object",
          properties: normalizedProperties,
          additionalProperties: false,
        };
      }
    }
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (skillSchemaSampleKeys.has(key) || !skillSchemaAllowedKeys.has(key)) continue;
    state.fields += 1;
    if (state.fields > 160) throw new Error("参数 schema 最多包含 160 个字段");

    if (["properties", "$defs", "definitions"].includes(key)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const entries = Object.entries(value);
      if (entries.length > 80) throw new Error("参数 schema 单层最多包含 80 个属性");
      result[key] = Object.fromEntries(
        entries
          .map(([name, child]) => [
            sanitizeSkillGuideText(name, 80),
            sanitizeSkillParameterSchema(child, depth + 1, state),
          ])
          .filter(([name]) => Boolean(name)),
      );
    } else if (
      [
        "items",
        "additionalItems",
        "contains",
        "not",
        "if",
        "then",
        "else",
        "propertyNames",
        "additionalProperties",
        "dependentSchemas",
      ].includes(key)
    ) {
      result[key] =
        typeof value === "boolean" ? value : sanitizeSkillParameterSchema(value, depth + 1, state);
    } else if (["allOf", "anyOf", "oneOf", "prefixItems"].includes(key)) {
      if (Array.isArray(value)) {
        result[key] = value
          .slice(0, 20)
          .map((child) => sanitizeSkillParameterSchema(child, depth + 1, state));
      }
    } else if (key === "enum") {
      if (Array.isArray(value)) {
        if (value.length > 100) throw new Error("参数 enum 最多包含 100 个候选选项");
        const options = value.filter((option) => {
          if (typeof option === "string") {
            const sanitized = sanitizeSkillGuideText(option, 240);
            const normalized = option.trim();
            const isIsoDate = /^\d{4}-\d{2}(?:-\d{2})?$/u.test(normalized);
            const digits = normalized.replace(/\D/gu, "");
            const looksNumeric = /^[+\d\s-]+$/u.test(normalized) && digits.length >= 4;
            const looksLongIdentifier = digits.length >= 13;
            const looksScientific = /^\d+(?:\.\d+)?e[+-]?\d+$/iu.test(normalized);
            return (
              sanitized === option &&
              (isIsoDate || !(looksNumeric || looksLongIdentifier || looksScientific))
            );
          }
          if (typeof option === "number") {
            const magnitude = Math.abs(option);
            const isCommonYear = Number.isInteger(option) && magnitude >= 1900 && magnitude <= 2100;
            return Number.isFinite(option) && (magnitude < 1000 || isCommonYear);
          }
          return option === null || typeof option === "boolean";
        });
        if (options.length > 20) throw new Error("参数 enum 最多保留 20 个安全选项");
        result.enum = options;
      }
    } else if (key === "required" || key === "dependentRequired") {
      if (Array.isArray(value)) {
        result[key] = value
          .filter((item): item is string => typeof item === "string")
          .slice(0, 80)
          .map((item) => sanitizeSkillGuideText(item, 80));
      }
    } else if (key === "type") {
      const allowedTypes = new Set([
        "object",
        "array",
        "string",
        "number",
        "integer",
        "boolean",
        "null",
      ]);
      const types = (Array.isArray(value) ? value : [value]).filter(
        (item): item is string => typeof item === "string" && allowedTypes.has(item),
      );
      if (types.length > 0) result.type = Array.isArray(value) ? types : types[0];
    } else if (["title", "description"].includes(key) && typeof value === "string") {
      result[key] = sanitizeSkillGuideText(value, key === "description" ? 240 : 120);
    } else if (
      ["format", "pattern", "$ref", "contentEncoding", "contentMediaType"].includes(key) &&
      typeof value === "string"
    ) {
      result[key] = sanitizeSkillGuideText(value, 240);
    } else if (["uniqueItems", "readOnly", "writeOnly", "deprecated"].includes(key)) {
      if (typeof value === "boolean") result[key] = value;
    } else if (
      [
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "multipleOf",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
        "minProperties",
        "maxProperties",
      ].includes(key) &&
      typeof value === "number" &&
      Number.isFinite(value)
    ) {
      result[key] = value;
    }
  }

  if (
    !result.type &&
    !result.$ref &&
    !result.allOf &&
    !result.anyOf &&
    !result.oneOf &&
    !result.not
  ) {
    result.type = "string";
  }
  return result;
}

export function skillSchemaContainsEmptyEnum(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(skillSchemaContainsEmptyEnum);
  return Object.entries(value).some(
    ([key, child]) =>
      (key === "enum" && Array.isArray(child) && child.length === 0) ||
      skillSchemaContainsEmptyEnum(child),
  );
}

export function validateSkillGuideParameters(
  schema: Record<string, unknown>,
  parameters: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  const properties =
    schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};

  const validateValue = (value: unknown, node: unknown, path: string): void => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const current = node as Record<string, unknown>;
    if (Array.isArray(current.enum) && !current.enum.some((option) => option === value)) {
      errors.push(`${path} 不在 enum 允许的范围内`);
    }
    if (current.type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
      const nestedProperties =
        current.properties &&
        typeof current.properties === "object" &&
        !Array.isArray(current.properties)
          ? (current.properties as Record<string, unknown>)
          : {};
      for (const [name, nestedValue] of Object.entries(value)) {
        if (Object.hasOwn(nestedProperties, name)) {
          validateValue(nestedValue, nestedProperties[name], `${path}.${name}`);
        }
      }
    } else if (current.type === "array" && Array.isArray(value) && current.items !== undefined) {
      value.forEach((item, index) => {
        validateValue(item, current.items, `${path}[${index}]`);
      });
    }
  };

  for (const [name, value] of Object.entries(parameters)) {
    if (Object.hasOwn(properties, name)) validateValue(value, properties[name], name);
  }
  return errors;
}

function sanitizeChecklist(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} 必须是字符串数组`);
  if (value.length > 20) throw new Error(`${label} 最多 20 项`);
  return value.map((item) => sanitizeSkillGuideText(item)).filter(Boolean);
}

export function sanitizeSkillGuideDraft(input: {
  name: string;
  description: string;
  content?: string | undefined;
  steps: unknown[];
  parameters?: unknown;
  preconditions?: unknown;
  successCriteria?: unknown;
}): {
  steps: SkillGuideStep[];
  parameters: Record<string, unknown>;
  preconditions: string[];
  successCriteria: string[];
  warnings: string[];
} {
  if (!Array.isArray(input.steps)) throw new Error("steps 必须是数组");
  const hasContent = typeof input.content === "string" && input.content.trim().length > 0;
  if ((!input.steps.length && !hasContent) || input.steps.length > 80)
    throw new Error("指南需提供 content（Markdown 指南正文）或包含 1-80 步 steps");
  const warnings: string[] = [];
  const steps: SkillGuideStep[] = [];
  const properties: Record<string, unknown> = {};
  const explicitParamKeys = (() => {
    const rawParams = input.parameters;
    if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) return [];
    const obj = rawParams as Record<string, unknown>;
    const props =
      obj.properties && typeof obj.properties === "object" && !Array.isArray(obj.properties)
        ? (obj.properties as Record<string, unknown>)
        : obj;
    return Object.keys(props).filter((key) => /^[A-Za-z][A-Za-z0-9_]{0,39}$/u.test(key));
  })();
  const usedExplicitParamKeys = new Set<string>();
  let parameterIndex = 0;
  let uploadParameterIndex = 0;

  for (const rawValue of input.steps) {
    const raw = typeof rawValue === "string" ? { action: "note", instruction: rawValue } : rawValue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("每个技能步骤必须是对象或字符串");
    }
    const source = raw as Record<string, unknown>;
    const rawAction = String(source.action ?? source.type ?? "note")
      .trim()
      .toLowerCase();
    const action = aliases[rawAction] ?? rawAction;
    const parsedAction = SkillStepActionSchema.safeParse(action);
    if (!parsedAction.success) throw new Error(`不支持的技能步骤 action: ${rawAction}`);

    const sourceTarget: Record<string, unknown> =
      source.target && typeof source.target === "object" && !Array.isArray(source.target)
        ? (source.target as Record<string, unknown>)
        : typeof source.target === "string" && source.target.trim()
          ? { selector: source.target.trim() }
          : {};
    const target: Record<string, string> = {};
    for (const key of [
      "role",
      "name",
      "label",
      "region",
      "anchor",
      "selector",
      "tag",
      "placeholder",
      "type",
    ]) {
      if (sourceTarget[key] === undefined || sourceTarget[key] === null) continue;
      const value = sanitizeSkillGuideText(sourceTarget[key], key === "selector" ? 240 : 160);
      if (!value) continue;
      if (key === "selector" && /:nth-(?:child|of-type)|:eq\(|#webassist/iu.test(value)) {
        warnings.push("已移除不稳定 selector，发布前需要补充语义定位");
        continue;
      }
      target[key] = value;
    }
    if (Object.keys(sourceTarget).some((key) => transientKeys.has(key))) {
      warnings.push("已移除页面临时引用，相关步骤需要重新定位");
    }

    const rawInstruction =
      source.instruction ??
      source.description ??
      source.text ??
      (typeof source.title === "string" && typeof source.content === "string"
        ? `${source.title}：${source.content}`
        : (source.content ?? source.title));
    const instruction = sanitizeSkillGuideText(rawInstruction, 2_000);
    const step: SkillGuideStep = {
      action: parsedAction.data,
      ...(instruction ? { instruction } : {}),
      ...(Object.keys(target).length ? { target } : {}),
    };
    if (Array.isArray(source.locatorCandidates)) {
      const sanitizedCandidates: SkillStepLocatorCandidate[] = [];
      for (const rawCandidate of source.locatorCandidates.slice(0, 5)) {
        if (!rawCandidate || typeof rawCandidate !== "object" || Array.isArray(rawCandidate))
          continue;
        const cand = rawCandidate as Record<string, unknown>;
        const next: SkillStepLocatorCandidate = {};
        for (const key of [
          "role",
          "name",
          "testId",
          "label",
          "placeholder",
          "css",
          "textAnchor",
        ] as const) {
          if (cand[key] === undefined || cand[key] === null) continue;
          const val = sanitizeSkillGuideText(cand[key], key === "css" ? 240 : 160);
          if (!val) continue;
          if (key === "css" && /:nth-(?:child|of-type)|:eq\(|#webassist/iu.test(val)) continue;
          next[key] = val;
        }
        if (Object.keys(next).length > 0) sanitizedCandidates.push(next);
      }
      if (sanitizedCandidates.length > 0) step.locatorCandidates = sanitizedCandidates;
    }
    if (
      source.postCondition &&
      typeof source.postCondition === "object" &&
      !Array.isArray(source.postCondition)
    ) {
      const rawPost = source.postCondition as Record<string, unknown>;
      const post: SkillStepPostCondition = {};
      if (typeof rawPost.urlIncludes === "string") {
        const val = sanitizeSkillGuideText(rawPost.urlIncludes, 240);
        if (val) post.urlIncludes = val;
      }
      if (typeof rawPost.selectorVisible === "string") {
        const val = sanitizeSkillGuideText(rawPost.selectorVisible, 240);
        if (val && !/:nth-(?:child|of-type)|:eq\(|#webassist/iu.test(val)) {
          post.selectorVisible = val;
        }
      }
      if (
        typeof rawPost.networkStatus === "number" &&
        Number.isInteger(rawPost.networkStatus) &&
        rawPost.networkStatus >= 100 &&
        rawPost.networkStatus <= 599
      ) {
        post.networkStatus = rawPost.networkStatus;
      }
      if (typeof rawPost.valueEquals === "string") {
        const val = sanitizeSkillGuideText(rawPost.valueEquals, 200);
        if (val) post.valueEquals = val;
      }
      if (Object.keys(post).length > 0) step.postCondition = post;
    }
    if (
      source.riskHint === "read" ||
      source.riskHint === "reversible-write" ||
      source.riskHint === "commit"
    ) {
      step.riskHint = source.riskHint;
    }
    if (parsedAction.data === "input" || parsedAction.data === "select") {
      parameterIndex += 1;
      const fallbackParam =
        explicitParamKeys.find((key) => !usedExplicitParamKeys.has(key)) ??
        `param${parameterIndex}`;
      const candidate = String(source.parameter ?? fallbackParam).replace(/[^A-Za-z0-9_]/gu, "_");
      const parameter = /^[A-Za-z][A-Za-z0-9_]{0,39}$/u.test(candidate)
        ? candidate
        : `param${parameterIndex}`;
      usedExplicitParamKeys.add(parameter);
      const fieldName = sanitizeSkillGuideText(
        target.label ?? target.name ?? target.placeholder ?? "文本输入",
        100,
      );
      properties[parameter] = {
        type: "string",
        description: `${fieldName}的运行时${parsedAction.data === "select" ? "选项" : "输入值"}`,
      };
      step.parameter = parameter;
      warnings.push(
        `${parsedAction.data === "select" ? "选项" : "输入样例值"}未保存，已替换为运行时参数`,
      );
    } else if (parsedAction.data === "upload") {
      uploadParameterIndex += 1;
      const candidate = String(source.parameter ?? `attachment${uploadParameterIndex}`).replace(
        /[^A-Za-z0-9_]/gu,
        "_",
      );
      const parameter = /^[A-Za-z][A-Za-z0-9_]{0,39}$/u.test(candidate)
        ? candidate
        : `attachment${uploadParameterIndex}`;
      properties[parameter] = {
        type: "string",
        description: "本次会话中要上传的附件 fileRef",
      };
      step.parameter = parameter;
      warnings.push("附件引用未写入技能，运行时需要重新选择当前会话附件");
    }
    if (parsedAction.data === "check" && typeof source.state === "boolean")
      step.state = source.state;
    if (!instruction && !Object.keys(target).length && parsedAction.data !== "note") {
      step.needsReview = true;
      warnings.push("步骤缺少稳定目标，需要发布前补充");
    }
    steps.push(step);
  }

  return {
    steps,
    parameters: { type: "object", properties, required: [], additionalProperties: false },
    preconditions: sanitizeChecklist(input.preconditions, "preconditions"),
    successCriteria: sanitizeChecklist(input.successCriteria, "successCriteria"),
    warnings: [...new Set(warnings)],
  };
}

export function validateSkillGuide(value: unknown): {
  ok: boolean;
  errors: string[];
  warnings: string[];
} {
  const parsed = SkillGuideSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map(({ message }) => message), warnings: [] };
  }
  const guide = parsed.data;
  const properties =
    guide.parameters.properties && typeof guide.parameters.properties === "object"
      ? (guide.parameters.properties as Record<string, unknown>)
      : {};
  const errors: string[] = [];
  const warnings = [...guide.validation.warnings];
  if (skillSchemaContainsEmptyEnum(guide.parameters)) {
    errors.push("参数 schema 的 enum 至少保留一个可安全使用的选项");
  }
  for (const [index, step] of guide.steps.entries()) {
    if (["input", "select", "upload"].includes(step.action)) {
      if (!step.parameter || !Object.hasOwn(properties, step.parameter)) {
        errors.push(`第 ${index + 1} 步缺少有效的运行时参数`);
      }
    }
    if (step.needsReview) warnings.push(`第 ${index + 1} 步需要人工补充稳定定位`);
    if (!step.instruction && !step.target)
      warnings.push(`第 ${index + 1} 步只有动作，无法可靠定位`);
  }
  return { ok: errors.length === 0, errors, warnings: [...new Set(warnings)] };
}

export function renderSkillGuide(guide: SkillGuide, input: Record<string, unknown>): string {
  const steps = guide.steps.map((step, index) => {
    const parameterValue = step.parameter === undefined ? undefined : input[step.parameter];
    return {
      index: index + 1,
      ...step,
      ...(parameterValue === undefined ? {} : { runtimeValue: parameterValue }),
    };
  });
  return JSON.stringify({
    type: "user-guide",
    name: guide.name,
    version: guide.version,
    description: guide.description,
    ...(guide.content ? { content: guide.content } : {}),
    preconditions: guide.preconditions,
    steps,
    successCriteria: guide.successCriteria,
    instruction:
      "逐步使用当前会话可用工具执行；每次页面变化后重新读取快照。遇到提交、删除、付款等外部写入时仍需单独确认。",
  });
}
