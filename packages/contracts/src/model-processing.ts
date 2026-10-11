import { z } from "zod";
import { LlmHeadersSchema } from "./providers";

export const ModelFileRangeSchema = z
  .object({
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    limit: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    startLine: z.number().int().min(1).max(1000000000).optional(),
    endLine: z.number().int().min(1).max(1000000000).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.startLine !== undefined || value.endLine !== undefined) &&
      (value.offset !== undefined || value.limit !== undefined)
    )
      context.addIssue({ code: "custom", message: "行范围与字符范围不能混用" });
    if (value.endLine !== undefined && value.endLine < (value.startLine ?? 1))
      context.addIssue({ code: "custom", message: "endLine不能小于startLine" });
  });

const RefOrTextBaseSchema = z.object({
  ref: z.string().trim().min(1).max(512).optional(),
  text: z.string().max(100_000).optional(),
  fileRef: z.string().trim().min(1).max(4_096).optional(),
  range: ModelFileRangeSchema.optional(),
});

export const ModelInputValueSchema = RefOrTextBaseSchema.strict()
  .refine(
    (value) =>
      [value.ref, value.text, value.fileRef].filter((item) => item !== undefined).length === 1,
    "ref、text 与 fileRef 必须三选一",
  )
  .refine((value) => value.range === undefined || value.fileRef !== undefined, {
    message: "range 只能与 fileRef 一起使用",
    path: ["range"],
  });

export const ModelBindingTargetSchema = z
  .object({
    kind: z.enum(["text", "element"]),
    textRef: z.string().trim().min(1).max(512).optional(),
    elementRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const expected = value.kind === "text" ? value.textRef : value.elementRef;
    const other = value.kind === "text" ? value.elementRef : value.textRef;
    if (expected === undefined || other !== undefined) {
      context.addIssue({ code: "custom", message: "binding target 与 kind 不匹配" });
    }
  });

export const ModelItemSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    input: z.array(ModelInputValueSchema).min(1).max(20),
    binding: z.object({ target: ModelBindingTargetSchema }).strict().optional(),
  })
  .strict();

const JsonSchemaNode: z.ZodType<Record<string, unknown>> = z.lazy(() =>
  z
    .object({
      type: z.enum(["object", "array", "string", "number", "integer", "boolean", "null"]),
      properties: z.record(z.string(), JsonSchemaNode).optional(),
      required: z.array(z.string()).max(100).optional(),
      additionalProperties: z.boolean().optional(),
      items: JsonSchemaNode.optional(),
      enum: z.array(z.unknown()).min(1).max(100).optional(),
      minLength: z.number().int().nonnegative().optional(),
      maxLength: z.number().int().nonnegative().optional(),
      minimum: z.number().finite().optional(),
      maximum: z.number().finite().optional(),
      exclusiveMinimum: z.number().finite().optional(),
      exclusiveMaximum: z.number().finite().optional(),
      minItems: z.number().int().nonnegative().optional(),
      maxItems: z.number().int().nonnegative().optional(),
    })
    .strict()
    .superRefine((value, context) => {
      const structural = new Set(["properties", "required", "additionalProperties", "items"]);
      if (value.type === "object") {
        if (value.properties === undefined || value.additionalProperties !== false) {
          context.addIssue({
            code: "custom",
            message: "object schema 必须声明 properties 与 additionalProperties=false",
          });
        }
        const propertyNames = new Set(Object.keys(value.properties ?? {}));
        if (value.required?.some((name) => !propertyNames.has(name))) {
          context.addIssue({ code: "custom", message: "required 必须引用 properties 中的字段" });
        }
        if (
          ["items", "minLength", "maxLength", "minItems", "maxItems"].some((key) => key in value)
        ) {
          context.addIssue({ code: "custom", message: "object schema 包含不适用的约束" });
        }
      } else if (value.type === "array") {
        if (value.items === undefined)
          context.addIssue({ code: "custom", message: "array schema 必须声明 items" });
        if (
          ["properties", "required", "additionalProperties", "minLength", "maxLength"].some(
            (key) => key in value,
          )
        ) {
          context.addIssue({ code: "custom", message: "array schema 包含不适用的约束" });
        }
      } else if (["string"].includes(value.type)) {
        if (
          [
            "properties",
            "required",
            "additionalProperties",
            "items",
            "minItems",
            "maxItems",
            "minimum",
            "maximum",
            "exclusiveMinimum",
            "exclusiveMaximum",
          ].some((key) => key in value)
        ) {
          context.addIssue({ code: "custom", message: "string schema 包含不适用的约束" });
        }
      } else if (["number", "integer"].includes(value.type)) {
        if (
          [
            "properties",
            "required",
            "additionalProperties",
            "items",
            "minLength",
            "maxLength",
            "minItems",
            "maxItems",
          ].some((key) => key in value)
        ) {
          context.addIssue({ code: "custom", message: "number schema 包含不适用的约束" });
        }
      } else if (
        [...structural].some((key) => key in value) ||
        [
          "minLength",
          "maxLength",
          "minItems",
          "maxItems",
          "minimum",
          "maximum",
          "exclusiveMinimum",
          "exclusiveMaximum",
        ].some((key) => key in value)
      ) {
        context.addIssue({ code: "custom", message: "scalar schema 包含不适用的约束" });
      }
      if (
        value.minLength !== undefined &&
        value.maxLength !== undefined &&
        value.minLength > value.maxLength
      )
        context.addIssue({ code: "custom", message: "字符串长度范围无效" });
      if (
        value.minItems !== undefined &&
        value.maxItems !== undefined &&
        value.minItems > value.maxItems
      )
        context.addIssue({ code: "custom", message: "数组长度范围无效" });
      if (
        value.minimum !== undefined &&
        value.maximum !== undefined &&
        value.minimum > value.maximum
      )
        context.addIssue({ code: "custom", message: "数字范围无效" });
      if (
        value.exclusiveMinimum !== undefined &&
        value.exclusiveMaximum !== undefined &&
        value.exclusiveMinimum >= value.exclusiveMaximum
      )
        context.addIssue({ code: "custom", message: "排他数字范围无效" });
    }),
);

export const ModelOutputSchemaSchema = JsonSchemaNode;

export const ModelProcessingInputSchema = z
  .object({
    instruction: z.string().trim().min(1).max(100_000),
    context: z.array(ModelInputValueSchema).max(20).default([]),
    items: z
      .array(ModelItemSchema)
      .min(1)
      .max(20)
      .refine(
        (items) => new Set(items.map((item) => item.id)).size === items.length,
        "item id不能重复",
      ),
    execution: z.enum(["joint", "independent"]).default("joint"),
    outputSchema: ModelOutputSchemaSchema,
    model: z.enum(["default", "helper"]).default("default"),
    headers: LlmHeadersSchema.optional(),
    requestKey: z.string().trim().max(256).optional(),
    timeoutSec: z.number().positive().max(600).default(180),
    maxOutputTokens: z.number().int().min(1).max(8192).default(2048),
    output: z
      .object({
        path: z.string().trim().min(1).max(1_024),
        mode: z.enum(["create", "replace"]).default("create"),
        expectedRevision: z.string().trim().min(1).max(1_024).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const ReadModelResultInputSchema = z
  .object({
    resultRef: z.string().trim().min(1).max(512).optional(),
    itemIds: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    fields: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    cursor: z.string().trim().min(1).max(16_384).optional(),
    maxChars: z.number().int().min(1).max(32_000).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.resultRef === undefined) === (value.cursor === undefined)) {
      context.addIssue({ code: "custom", message: "resultRef 与 cursor 必须二选一" });
    }
    if (
      value.cursor !== undefined &&
      (value.itemIds !== undefined || value.fields !== undefined || value.maxChars !== undefined)
    ) {
      context.addIssue({ code: "custom", message: "cursor 续页不能携带筛选或 maxChars" });
    }
  })
  .transform((value) => ({ ...value, maxChars: value.maxChars ?? 8000 }));

export type ModelInputValue = z.infer<typeof ModelInputValueSchema>;
export type ModelBindingTarget = z.infer<typeof ModelBindingTargetSchema>;
export type ModelItem = z.infer<typeof ModelItemSchema>;
export type ModelOutputSchema = z.infer<typeof ModelOutputSchemaSchema>;
export type ModelProcessingInput = z.infer<typeof ModelProcessingInputSchema>;
export type ReadModelResultInput = z.infer<typeof ReadModelResultInputSchema>;
