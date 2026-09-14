import { AgentStorageInputSchema, domainError } from "@web-assist/contracts";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { AgentStorageService } from "./agent-storage";
import { defineTool, objectParameters } from "./tool-definition";

const storagePolicy = {
  scope: "local",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: [],
  runtime: { outputTrust: "local-file", timeoutMs: 120_000, surfaces: ["agent", "page-ui"] },
} as const;

export function registerAgentStorageTool(
  registry: ToolRegistry,
  service: AgentStorageService | undefined,
) {
  return registry.register(
    defineTool(
      "agent_storage",
      "管理 Agent Home 持久文件；与页面 storage、Server fs 和备份目标分离",
      {
        ...objectParameters(
          {
            action: { type: "string", enum: ["list", "get", "put", "delete"] },
            provider: { type: "string", enum: ["default", "drive", "server"], default: "default" },
            path: { type: "string", minLength: 1, maxLength: 1024 },
            recursive: { type: "boolean", default: false },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 65_536,
              description: "list 默认 50、最大 100；get 默认 16384、最大 65536",
            },
            offset: {
              type: "integer",
              minimum: 0,
              description: "仅 get 使用：按 UTF-16 code unit 计数，不能超过正文长度",
            },
            cursor: { type: "string", maxLength: 16_384 },
            content: { type: "string" },
            contentType: { type: "string", enum: ["text/plain", "application/json"] },
            ifMatch: { type: "string", pattern: "^[a-f0-9]{64}$" },
            ifNoneMatch: { type: "boolean", const: true },
          },
          ["action"],
        ),
        oneOf: [
          {
            properties: {
              action: { enum: ["list"] },
              limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
            },
          },
          {
            properties: {
              action: { enum: ["get"] },
              limit: { type: "integer", minimum: 1, maximum: 65_536, default: 16_384 },
            },
          },
          { properties: { action: { enum: ["put", "delete"] } } },
        ],
      },
      storagePolicy,
    ),
    async (call, context) => {
      if (!service) throw domainError("INVALID_CONFIGURATION", "Agent Home provider 未配置");
      const input = AgentStorageInputSchema.parse(call.arguments);
      return { observation: JSON.stringify(await service.execute(input, storageContext(context))) };
    },
  );
}

function storageContext(context: ToolExecutionContext) {
  return { readOnly: context.readOnly === true };
}
