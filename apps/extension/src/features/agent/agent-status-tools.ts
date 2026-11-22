import { AgentStatusPatchSchema, type ToolDefinition } from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationRepository } from "../../platform/storage/repositories";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const updateAgentStatusDefinition: ToolDefinition = defineTool(
  "update_agent_status",
  "更新当前会话的轻量 Agent 工作记事本。记录当前关注点、未完成 TODO、近期事项和任务相关计数；内容会在后续模型请求末尾以不可信状态摘要提供。默认 merge；完全替换使用 replace，清空使用 clear。",
  objectParameters({
    action: {
      type: "string",
      enum: ["merge", "replace", "clear"],
      description: "更新方式，缺省 merge",
    },
    focus: { type: "string", maxLength: 220, description: "当前关注点，最多 220 字符" },
    todo: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          id: { type: "string", maxLength: 80 },
          text: { type: "string", maxLength: 180 },
          status: {
            type: "string",
            enum: ["pending", "in_progress", "completed", "cancelled"],
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    recent: { type: "array", maxItems: 3, items: { type: "string", maxLength: 180 } },
    counters: {
      type: "object",
      maxProperties: 8,
      additionalProperties: { type: "number", minimum: 0, maximum: 1_000_000 },
    },
    goal: { type: "string", maxLength: 500, description: "当前任务目标" },
    completionCriteria: { type: "string", maxLength: 500, description: "可核验的完成条件" },
    taskPhase: { type: "string", maxLength: 120, description: "当前阶段" },
    taskStatus: {
      type: "string",
      enum: ["running", "awaiting_user", "paused", "blocked", "completed"],
    },
    evidenceRefs: {
      type: "array",
      maxItems: 12,
      items: { type: "string", maxLength: 300 },
    },
    verification: {
      type: "string",
      enum: ["not_checked", "verified", "inconclusive"],
    },
    stopReason: { type: "string", maxLength: 160 },
    expected_revision: {
      type: "integer",
      minimum: 0,
      description: "可选，防止覆盖其他标签页刚写入的版本",
    },
  }),
  {
    scope: "local",
    effect: "reversible-write",
    risk: "low",
    executor: "background",
    replay: "reconcile",
    permissions: [],
    runtime: { outputTrust: "trusted-status", timeoutMs: 10_000, surfaces: ["agent"] },
  },
);

export function registerAgentStatusTools(
  registry: ToolRegistry,
  database: WebAssistDatabase,
): ToolRegistry {
  const conversations = new ConversationRepository(database);
  return registry.register(updateAgentStatusDefinition, async (call, context) => {
    const patch = AgentStatusPatchSchema.parse(call.arguments);
    if (patch.verification === "verified") {
      return {
        observation: JSON.stringify({
          ok: false,
          code: "verification_requires_runtime_evidence",
          error: "verified 需要运行时独立核验证据；请使用 not_checked 或 inconclusive",
        }),
      };
    }
    await context.verifyWriteLease?.();
    const result = await conversations.updateAgentStatus(call.runId, patch, context.signal);
    const observation = result.ok
      ? {
          ok: true,
          revision: result.revision,
          fields: result.fields,
          message: `Agent 工作记事本已更新（版本 ${result.revision}）`,
        }
      : result;
    return { observation: JSON.stringify(observation) };
  });
}
