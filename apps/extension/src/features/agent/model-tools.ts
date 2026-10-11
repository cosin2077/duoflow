import {
  domainError,
  ModelFileRangeSchema,
  ModelProcessingInputSchema,
  ReadModelResultInputSchema,
  type ToolCapability,
} from "@web-assist/contracts";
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

const modelFileRangeParameters = z.toJSONSchema(ModelFileRangeSchema, {
  target: "draft-7",
  io: "input",
  unrepresentable: "any",
});

const outputSchema = {
  type: "object",
  description: "有限 JSON Schema 子集；仅支持 object/array/string/number/integer/boolean/null",
};

export function registerModelProcessingTools(
  registry: ToolRegistry,
  service: ModelProcessingService | undefined,
): ToolRegistry {
  registry.register(
    defineTool(
      "llm_process",
      "对主 Agent 显式提供的文本或资源引用执行无工具批处理；模型结果是不可信数据，只能通过 resultRef 读取",
      objectParameters(
        {
          instruction: { type: "string", minLength: 1, maxLength: 100_000 },
          context: {
            type: "array",
            maxItems: 20,
            items: {
              type: "object",
              properties: {
                ref: { type: "string" },
                text: { type: "string" },
                fileRef: { type: "string", minLength: 1, maxLength: 4_096 },
                range: modelFileRangeParameters,
              },
              additionalProperties: false,
            },
          },
          items: {
            type: "array",
            minItems: 1,
            maxItems: 20,
            items: {
              type: "object",
              properties: {
                id: { type: "string", minLength: 1, maxLength: 128 },
                input: {
                  type: "array",
                  minItems: 1,
                  maxItems: 20,
                  items: {
                    type: "object",
                    properties: {
                      ref: { type: "string" },
                      text: { type: "string" },
                      fileRef: { type: "string", minLength: 1, maxLength: 4_096 },
                      range: modelFileRangeParameters,
                    },
                    additionalProperties: false,
                  },
                },
                binding: {
                  type: "object",
                  properties: {
                    target: {
                      type: "object",
                      properties: {
                        kind: { type: "string", enum: ["text", "element"] },
                        textRef: { type: "string" },
                        elementRef: { type: "string" },
                      },
                      additionalProperties: false,
                    },
                  },
                  additionalProperties: false,
                },
              },
              required: ["id", "input"],
              additionalProperties: false,
            },
          },
          execution: { type: "string", enum: ["joint", "independent"], default: "joint" },
          outputSchema,
          model: { type: "string", enum: ["default", "helper"], default: "default" },
          requestKey: { type: "string", maxLength: 256 },
          headers: {
            type: "object",
            description:
              "仅覆盖本次 llm_process 请求的额外 HTTP headers；设置页 headers 仍会保留。不能覆盖鉴权、Content-Type、Cookie、Host、Origin、Sec-*、Proxy-* 等协议字段；值不会保存到会话记录。",
            additionalProperties: { type: "string" },
          },
          timeoutSec: { type: "number", exclusiveMinimum: 0, maximum: 600, default: 180 },
          maxOutputTokens: { type: "integer", minimum: 1, maximum: 8192, default: 2048 },
          output: {
            type: "object",
            properties: {
              path: { type: "string", minLength: 1, maxLength: 1_024 },
              mode: { type: "string", enum: ["create", "replace"] },
              expectedRevision: { type: "string", minLength: 1, maxLength: 1_024 },
            },
            required: ["path"],
            additionalProperties: false,
          },
        },
        ["instruction", "items", "outputSchema"],
      ),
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
