import {
  domainError,
  ModelBindingTargetSchema,
  ModelFileRangeSchema,
  ModelInputValueSchema,
  ModelProcessingInputSchema,
  ReadModelResultInputSchema,
  type ToolCapability,
} from "@duoflow/contracts";
import { z } from "zod";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { ModelProcessingService } from "./model-processing";
import { defineTool, objectParameters } from "./tool-definition";

const modelRead = {
  scope: "page",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: [],
  runtime: { outputTrust: "generated-data", timeoutMs: 300_000, surfaces: ["agent", "page-ui"] },
} as const;

const modelWrite = {
  ...modelRead,
  effect: "reversible-write",
  risk: "medium",
  replay: "reconcile",
} as const;

function draft7Schema(schema: z.ZodType): Record<string, unknown> {
  const result = z.toJSONSchema(schema, {
    target: "draft-7",
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  stripRedundantPropertyNames(result);
  return result;
}

function stripRedundantPropertyNames(schema: unknown): void {
  if (Array.isArray(schema)) {
    for (const child of schema) stripRedundantPropertyNames(child);
    return;
  }
  if (!schema || typeof schema !== "object") return;
  const record = schema as Record<string, unknown>;
  const propertyNames = record.propertyNames;
  if (
    propertyNames &&
    typeof propertyNames === "object" &&
    !Array.isArray(propertyNames) &&
    Object.keys(propertyNames).length === 1 &&
    (propertyNames as Record<string, unknown>).type === "string"
  ) {
    // JSON object keys are already strings; this generated constraint adds no validation.
    delete record.propertyNames;
  }
  for (const child of Object.values(record)) stripRedundantPropertyNames(child);
}

const modelFileRangeParameters = draft7Schema(ModelFileRangeSchema);
modelFileRangeParameters.not = {
  anyOf: [
    {
      required: ["offset"],
      anyOf: [{ required: ["startLine"] }, { required: ["endLine"] }],
    },
    {
      required: ["limit"],
      anyOf: [{ required: ["startLine"] }, { required: ["endLine"] }],
    },
  ],
};

const inputValueSchema = draft7Schema(ModelInputValueSchema);
const inputValueProperties = inputValueSchema.properties as Record<string, unknown>;
const modelInputValueParameters = {
  oneOf: [
    {
      type: "object",
      properties: { ref: inputValueProperties.ref },
      required: ["ref"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { text: inputValueProperties.text },
      required: ["text"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        fileRef: inputValueProperties.fileRef,
        range: modelFileRangeParameters,
      },
      required: ["fileRef"],
      additionalProperties: false,
    },
  ],
};

const bindingTargetSchema = draft7Schema(ModelBindingTargetSchema);
const bindingTargetProperties = bindingTargetSchema.properties as Record<string, unknown>;
const modelBindingTargetParameters = {
  oneOf: [
    {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["text"] },
        textRef: bindingTargetProperties.textRef,
      },
      required: ["kind", "textRef"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["element"] },
        elementRef: bindingTargetProperties.elementRef,
      },
      required: ["kind", "elementRef"],
      additionalProperties: false,
    },
  ],
};

const modelProcessingParameters = draft7Schema(ModelProcessingInputSchema);
const modelProcessingProperties = modelProcessingParameters.properties as Record<string, unknown>;
const contextParameters = modelProcessingProperties.context as Record<string, unknown>;
const itemParameters = modelProcessingProperties.items as Record<string, unknown>;
const itemSchema = itemParameters.items as Record<string, unknown>;
const itemProperties = itemSchema.properties as Record<string, unknown>;
const inputParameters = itemProperties.input as Record<string, unknown>;
const bindingParameters = itemProperties.binding as Record<string, unknown>;
const bindingProperties = bindingParameters.properties as Record<string, unknown>;
const definitions = modelProcessingParameters.definitions as Record<string, unknown>;
const outputSchemaDefinition = definitions.__schema0 as Record<string, unknown>;

contextParameters.items = modelInputValueParameters;
inputParameters.items = modelInputValueParameters;
const bindingTarget = bindingProperties.target as Record<string, unknown>;
bindingTarget.oneOf = modelBindingTargetParameters.oneOf;
delete bindingTarget.type;
delete bindingTarget.properties;
delete bindingTarget.required;
delete bindingTarget.additionalProperties;

const outputNodeFields = [
  "properties",
  "required",
  "additionalProperties",
  "items",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
];
const forbiddenFields = (fields: string[]) => ({
  not: { anyOf: fields.map((field) => ({ required: [field] })) },
});
const jsonSchemaConditional = (
  condition: Record<string, unknown>,
  constraints: Record<string, unknown>,
) => ({ anyOf: [{ not: condition }, constraints] });
outputSchemaDefinition.description =
  "有限 JSON Schema 子集；仅支持 object/array/string/number/integer/boolean/null";
outputSchemaDefinition.allOf = [
  jsonSchemaConditional(
    { properties: { type: { enum: ["object"] } }, required: ["type"] },
    {
      required: ["properties", "additionalProperties"],
      properties: { additionalProperties: { const: false } },
      ...forbiddenFields(["items", "minLength", "maxLength", "minItems", "maxItems"]),
    },
  ),
  jsonSchemaConditional(
    { properties: { type: { enum: ["array"] } }, required: ["type"] },
    {
      required: ["items"],
      ...forbiddenFields([
        "properties",
        "required",
        "additionalProperties",
        "minLength",
        "maxLength",
      ]),
    },
  ),
  jsonSchemaConditional(
    { properties: { type: { enum: ["string"] } }, required: ["type"] },
    {
      ...forbiddenFields([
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
      ]),
    },
  ),
  jsonSchemaConditional(
    {
      properties: { type: { enum: ["number", "integer"] } },
      required: ["type"],
    },
    {
      ...forbiddenFields([
        "properties",
        "required",
        "additionalProperties",
        "items",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
      ]),
    },
  ),
  jsonSchemaConditional(
    { properties: { type: { enum: ["null", "boolean"] } }, required: ["type"] },
    { ...forbiddenFields(outputNodeFields) },
  ),
];
const outputSchemaParameters = modelProcessingProperties.outputSchema as Record<string, unknown>;
outputSchemaParameters.description = outputSchemaDefinition.description;
const headerParameters = modelProcessingProperties.headers as Record<string, unknown>;
headerParameters.description =
  "仅覆盖本次 llm_process 请求的额外 HTTP headers；设置页 headers 仍会保留。不能覆盖鉴权、Content-Type、Cookie、Host、Origin、Sec-*、Proxy-* 等协议字段；值不会保存到会话记录。";

export function registerModelProcessingTools(
  registry: ToolRegistry,
  service: ModelProcessingService | undefined,
): ToolRegistry {
  registry.register(
    defineTool(
      "llm_process",
      "对主 Agent 显式提供的文本或资源引用执行无工具批处理；模型结果是不可信数据，只能通过 resultRef 读取",
      modelProcessingParameters,
      { ...modelRead, replay: "never" },
    ),
    async (call, context) => {
      if (!service)
        throw domainError("INVALID_CONFIGURATION", "当前扩展未配置 ModelProcessing provider");
      const input = ModelProcessingInputSchema.parse(call.arguments);
      return {
        observation: JSON.stringify(
          await service.process(input, {
            ...modelContext(context),
            operationId: call.id,
            callId: call.id,
            runId: call.runId,
            ...(context.subagentFileRefs === undefined
              ? {}
              : { allowedFileRefs: context.subagentFileRefs }),
          }),
        ),
      };
    },
    (call) => {
      const output =
        call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
          ? (call.arguments as { output?: unknown }).output
          : undefined;
      return (output && typeof output === "object"
        ? modelWrite
        : modelRead) as unknown as ToolCapability;
    },
    undefined,
    (call) => {
      ModelProcessingInputSchema.parse(call.arguments);
    },
  );
  registry.register(
    defineTool(
      "read_result",
      "分页读取 llm_process 的临时模型结果；内容保持不可信数据等级",
      objectParameters({
        resultRef: { type: "string", minLength: 1, maxLength: 512 },
        itemIds: { type: "array", maxItems: 20, items: { type: "string" } },
        fields: { type: "array", maxItems: 20, items: { type: "string" } },
        cursor: { type: "string", maxLength: 16_384 },
        maxChars: { type: "integer", minimum: 1, maximum: 32_000, default: 8_000 },
      }),
      modelRead,
    ),
    async (call, context) => {
      if (!service)
        throw domainError("INVALID_CONFIGURATION", "当前扩展未配置 ModelProcessing provider");
      return {
        observation: JSON.stringify(
          await service.readResult(call.arguments, modelContext(context)),
        ),
      };
    },
    undefined,
    undefined,
    (call) => {
      ReadModelResultInputSchema.parse(call.arguments);
    },
  );
  return registry;
}

function modelContext(context: ToolExecutionContext) {
  return {
    ownerConvId: context.conversationId ?? "",
    sessionId: context.sessionId ?? context.conversationId ?? "",
    ...(context.target?.documentId ? { documentId: context.target.documentId } : {}),
    ...(context.target?.url ? { pageKey: context.target.url } : {}),
    site: context.site,
    ...(context.workspaceOrigin === undefined ? {} : { workspaceOrigin: context.workspaceOrigin }),
    ...(context.signal ? { signal: context.signal } : {}),
    ...(context.readOnly === undefined ? {} : { readOnly: context.readOnly }),
    ...(context.target ? { target: context.target } : {}),
    ...(context.verifyLease === undefined ? {} : { verifyLease: context.verifyLease }),
    ...(context.verifyWriteLease === undefined
      ? {}
      : { verifyWriteLease: context.verifyWriteLease }),
    ...(context.parentRunId === undefined ? {} : { runId: context.parentRunId }),
    ...(context.toolCallId === undefined ? {} : { callId: context.toolCallId }),
    ...(context.taskCycleId === undefined ? {} : { taskCycleId: context.taskCycleId }),
  };
}
