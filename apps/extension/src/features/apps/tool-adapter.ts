import type { ToolDefinition } from "@web-assist/contracts";
import { defineTool } from "../agent/tool-definition";
import type { ToolExecutionContext, ToolExecutor } from "../tools/registry";
import type { AppsConnectionStore } from "./connections";
import type { AppsOperationRegistry } from "./registry";

function capabilityForEffect(effect: "read" | "local_download" | "write" | "trash" | "restore") {
  if (effect === "read")
    return { effect: "read" as const, risk: "low" as const, replay: "safe" as const };
  if (effect === "local_download")
    return {
      effect: "reversible-write" as const,
      risk: "medium" as const,
      replay: "reconcile" as const,
    };
  return {
    effect: "external-write" as const,
    risk: effect === "restore" ? ("high" as const) : ("medium" as const),
    replay: "reconcile" as const,
  };
}

export function appsOperationDefinition(
  operation: ReturnType<AppsOperationRegistry["getOperation"]>,
): ToolDefinition | undefined {
  if (!operation) return undefined;
  const capability = capabilityForEffect(operation.effect);
  return defineTool(
    operation.toolName,
    operation.description,
    operation.inputSchema as Record<string, unknown>,
    {
      scope: "network",
      effect: capability.effect,
      risk: capability.risk,
      executor: "background",
      replay: capability.replay,
      permissions: [`apps:${operation.appId}`],
      runtime: {
        outputTrust: "web",
        timeoutMs: Math.min(300_000, Math.max(100, operation.timeoutMs)),
        surfaces: ["agent", "settings"],
      },
    },
  );
}

export function createAppsToolResolver(
  registry: AppsOperationRegistry,
  connections: AppsConnectionStore,
): (
  name: string,
  context: ToolExecutionContext,
) => Promise<{ definition: ToolDefinition; execute: ToolExecutor } | undefined> {
  return async (name, _context) => {
    const operation = registry.getOperation(name);
    const definition = appsOperationDefinition(operation);
    if (!operation || !definition) return undefined;
    const visible = await registry.discover(
      {},
      (await connections.list()).map(({ id }) => id),
    );
    const connection = visible.connections.find(
      (candidate) =>
        candidate.appId === operation.appId &&
        candidate.status === "ready" &&
        operation.requiredCapabilities.every((capability) =>
          candidate.enabledCapabilities.includes(capability),
        ),
    );
    if (!connection) return undefined;
    return {
      definition,
      execute: async (call, executionContext) => ({
        observation: JSON.stringify(
          await registry.execute(
            operation.toolName,
            connection.id,
            call.arguments,
            executionContext.signal,
          ),
        ),
      }),
    };
  };
}

export async function listAppsToolDefinitions(
  registry: AppsOperationRegistry,
  connections: AppsConnectionStore,
): Promise<ToolDefinition[]> {
  const visible = await registry.discover(
    {},
    (await connections.list()).map(({ id }) => id),
  );
  return visible.operations
    .map((summary) => appsOperationDefinition(registry.getOperation(summary.toolName)))
    .filter((definition): definition is ToolDefinition => definition !== undefined);
}
