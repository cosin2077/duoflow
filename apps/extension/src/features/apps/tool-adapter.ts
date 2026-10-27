import { type AppsJson, domainError, type ToolDefinition } from "@web-assist/contracts";
import { defineTool } from "../agent/tool-definition";
import type { RegisteredTool, ToolExecutionContext } from "../tools/registry";
import type { AppsConnectionStore } from "./connections";
import {
  type AppsOperationDescriptor,
  type AppsOperationRegistry,
  assertAppsOperationResourceScope,
  isAppsOperationVisible,
} from "./registry";

type AppsToolContext = Pick<
  ToolExecutionContext,
  "source" | "surface" | "allowedConnectionIds" | "allowedResources"
>;

const catalogNames = new Set([
  "apps_list_connections",
  "apps_list_operations",
  "apps_reconcile_operation",
]);

const catalogListSchema = {
  type: "object",
  properties: { appId: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

function appsCatalogDefinition(name: string): ToolDefinition {
  if (name === "apps_reconcile_operation") {
    return defineTool(
      name,
      "只读核实一次 Apps 操作的外部结果，不会重放原操作。",
      {
        type: "object",
        properties: { operationId: { type: "string", minLength: 1, maxLength: 256 } },
        required: ["operationId"],
        additionalProperties: false,
      },
      {
        scope: "network",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: ["apps:reconcile"],
        runtime: { outputTrust: "web", timeoutMs: 60_000, surfaces: ["agent", "settings"] },
      },
    );
  }
  return defineTool(
    name,
    name === "apps_list_connections"
      ? "列出当前会话明确启用的 Apps 连接公开状态，不返回凭据。"
      : "列出当前会话连接可用的 Apps 操作及其公开 schema。",
    catalogListSchema,
    {
      scope: "network",
      effect: "read",
      risk: "low",
      executor: "background",
      replay: "safe",
      permissions: ["apps:catalog"],
      runtime: { outputTrust: "web", timeoutMs: 30_000, surfaces: ["agent", "settings"] },
    },
  );
}

function isCatalogTool(name: string): boolean {
  return catalogNames.has(name);
}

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
    risk: effect === "restore" || effect === "trash" ? ("high" as const) : ("medium" as const),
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
): (name: string, context: ToolExecutionContext) => Promise<RegisteredTool | undefined> {
  return async (name, context) => {
    const source = context.source ?? (context.surface === "subagent" ? "subagent" : "user");
    if (source === "page-ui" || source === "server-remote") return undefined;
    if (isCatalogTool(name)) {
      const definition = appsCatalogDefinition(name);
      const allowedConnectionIds = await connectionIdsForContext(connections, context);
      if (
        source === "subagent" &&
        (context.allowedConnectionIds === undefined ||
          !context.allowedResources ||
          context.allowedResources.length === 0)
      )
        return undefined;
      const available = await registry.discover({}, allowedConnectionIds);
      if (available.connections.length === 0) return undefined;
      return {
        definition,
        execute: async (call, executionContext) => {
          const input =
            call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
              ? (call.arguments as Record<string, unknown>)
              : {};
          if (name === "apps_reconcile_operation") {
            const operationId = typeof input.operationId === "string" ? input.operationId : "";
            if (!operationId) throw new Error("operationId is required");
            const result = await registry.reconcile(operationId, executionContext.signal, {
              source,
              allowedConnectionIds,
              ...(executionContext.allowedResources === undefined
                ? {}
                : { allowedResources: executionContext.allowedResources }),
            });
            return { observation: JSON.stringify(result) };
          }
          const appId = typeof input.appId === "string" ? input.appId : undefined;
          const discovery = await registry.discover(
            appId === undefined ? {} : { appId },
            allowedConnectionIds,
          );
          if (name === "apps_list_connections")
            return { observation: JSON.stringify({ connections: discovery.connections }) };
          return { observation: JSON.stringify({ operations: discovery.operations }) };
        },
      };
    }
    const operation = registry.getOperation(name);
    const definition = appsOperationDefinition(operation);
    if (!operation || !definition) return undefined;
    const allowedConnectionIds = await connectionIdsForContext(connections, context);
    if (
      !isAppsOperationVisible(operation, {
        source,
        allowedConnectionIds,
        ...(context.allowedResources === undefined
          ? {}
          : { allowedResources: context.allowedResources }),
      })
    )
      return undefined;
    const visible = await registry.discover({}, allowedConnectionIds);
    const connection = visible.connections.find((candidate) =>
      isConnectionUsable(candidate, operation),
    );
    if (!connection) return undefined;
    const scopeContext = (executionContext: ToolExecutionContext): ToolExecutionContext => ({
      ...executionContext,
      allowedConnectionIds: executionContext.allowedConnectionIds ?? allowedConnectionIds,
    });
    return {
      definition,
      validateInput: (call, executionContext) => {
        const selected = validateAppsOperationInput(
          operation,
          connection.id,
          call.arguments as AppsJson,
          scopeContext(executionContext),
        );
        if (
          !visible.connections.some(
            (candidate) =>
              candidate.id === selected.requestedConnectionId &&
              isConnectionUsable(candidate, operation),
          )
        )
          throw domainError(
            "PERMISSION_DENIED",
            "Apps connection is unavailable for this operation",
          );
      },
      requiresApproval: (_call, dispatchContext) =>
        (["trash", "restore"].includes(operation.effect) &&
          !(
            dispatchContext.mode === "autonomous" &&
            (dispatchContext.surface ?? "agent") === "agent" &&
            dispatchContext.source === "user"
          )) ||
        (dispatchContext.mode === "guarded" && operation.effect !== "read"),
      prepareApproval: async (call, executionContext) => {
        const scoped = scopeContext(executionContext);
        const selected = validateAppsOperationInput(
          operation,
          connection.id,
          call.arguments as AppsJson,
          scoped,
        );
        return registry.prepareApproval(
          operation.toolName,
          selected.requestedConnectionId,
          call.arguments,
          { callId: call.id, runId: call.runId },
          scoped.signal,
          {
            source: selected.source,
            allowedConnectionIds: selected.allowedConnectionIds,
            ...(scoped.allowedResources === undefined
              ? {}
              : { allowedResources: scoped.allowedResources }),
          },
        );
      },
      execute: async (call, executionContext) => ({
        observation: JSON.stringify(
          await executeAppsOperation(
            registry,
            operation,
            connection.id,
            call.arguments as AppsJson,
            scopeContext(executionContext),
            { callId: call.id, runId: call.runId },
          ),
        ),
      }),
    };
  };
}

async function connectionIdsForContext(
  connections: AppsConnectionStore,
  context: Pick<ToolExecutionContext, "source" | "surface" | "allowedConnectionIds">,
): Promise<string[]> {
  if (context.allowedConnectionIds !== undefined) return [...new Set(context.allowedConnectionIds)];
  if ((context.source ?? (context.surface === "subagent" ? "subagent" : "user")) === "subagent")
    return [];
  return (await connections.list()).map(({ id }) => id);
}

function isConnectionUsable(
  connection: Awaited<ReturnType<AppsConnectionStore["list"]>>[number],
  operation: AppsOperationDescriptor,
): boolean {
  return (
    connection.appId === operation.appId &&
    connection.status === "ready" &&
    operation.requiredCapabilities.every((capability) =>
      connection.enabledCapabilities.includes(capability),
    )
  );
}

function validateAppsOperationInput(
  operation: AppsOperationDescriptor,
  fallbackConnectionId: string,
  args: Parameters<AppsOperationDescriptor["prepare"]>[0],
  context: ToolExecutionContext,
) {
  const source = context.source ?? (context.surface === "subagent" ? "subagent" : "user");
  const allowedConnectionIds =
    context.allowedConnectionIds === undefined
      ? [fallbackConnectionId]
      : [...new Set(context.allowedConnectionIds)];
  const requestedConnectionId =
    args &&
    typeof args === "object" &&
    !Array.isArray(args) &&
    typeof (args as Record<string, unknown>).connectionId === "string"
      ? String((args as Record<string, unknown>).connectionId)
      : fallbackConnectionId;
  if (!allowedConnectionIds.includes(requestedConnectionId)) {
    throw domainError("PERMISSION_DENIED", "Apps connection is outside the caller scope");
  }
  try {
    assertAppsOperationResourceScope(operation, args, {
      source,
      allowedConnectionIds,
      ...(context.allowedResources === undefined
        ? {}
        : { allowedResources: context.allowedResources }),
    });
  } catch {
    throw domainError("PERMISSION_DENIED", "Apps operation resource is outside the caller scope");
  }
  return { source, allowedConnectionIds, requestedConnectionId };
}

async function executeAppsOperation(
  registry: AppsOperationRegistry,
  operation: AppsOperationDescriptor,
  fallbackConnectionId: string,
  args: Parameters<AppsOperationDescriptor["prepare"]>[0],
  context: ToolExecutionContext,
  binding: { callId: string; runId: string },
) {
  const { source, allowedConnectionIds, requestedConnectionId } = validateAppsOperationInput(
    operation,
    fallbackConnectionId,
    args,
    context,
  );
  return registry.execute(operation.toolName, requestedConnectionId, args, context.signal, {
    source,
    approvalGranted: context.approvalGranted === true,
    allowedConnectionIds,
    approvalBinding: binding,
    ...(context.approvalContext?.kind === "apps_operation"
      ? { preparedApproval: context.approvalContext }
      : {}),
    beforeDispatch: async () => {
      context.signal?.throwIfAborted();
      const verify = context.verifyWriteLease ?? context.verifyLease;
      if (verify && !(await verify())) throw domainError("STALE_TARGET", "Apps执行租约已失效");
      context.signal?.throwIfAborted();
    },
    ...(context.allowedResources === undefined
      ? {}
      : { allowedResources: context.allowedResources }),
  });
}

export async function listAppsToolDefinitions(
  registry: AppsOperationRegistry,
  connections: AppsConnectionStore,
  context: AppsToolContext = {},
): Promise<ToolDefinition[]> {
  const source = context.source ?? (context.surface === "subagent" ? "subagent" : "user");
  const allowedConnectionIds = await connectionIdsForContext(connections, context);
  const visible = await registry.discover({}, allowedConnectionIds);
  const operationDefinitions = visible.operations
    .filter((operation) =>
      isAppsOperationVisible(operation, {
        source,
        allowedConnectionIds,
        ...(context.allowedResources === undefined
          ? {}
          : { allowedResources: context.allowedResources }),
      }),
    )
    .map((summary) => appsOperationDefinition(registry.getOperation(summary.toolName)))
    .filter((definition): definition is ToolDefinition => definition !== undefined);
  const catalogVisible =
    source !== "page-ui" &&
    source !== "server-remote" &&
    visible.connections.length > 0 &&
    (source !== "subagent" ||
      (context.allowedConnectionIds !== undefined && (context.allowedResources?.length ?? 0) > 0));
  return catalogVisible
    ? [...operationDefinitions, ...[...catalogNames].map(appsCatalogDefinition)]
    : operationDefinitions;
}

export async function listAppsTools(
  registry: AppsOperationRegistry,
  connections: AppsConnectionStore,
  context: ToolExecutionContext,
): Promise<RegisteredTool[]> {
  const definitions = await listAppsToolDefinitions(registry, connections, context);
  const tools: RegisteredTool[] = [];
  const allDefinitions = [...definitions, ...[...catalogNames].map(appsCatalogDefinition)];
  for (const definition of allDefinitions) {
    const resolved = await createAppsToolResolver(registry, connections)(definition.name, context);
    if (resolved) tools.push(resolved);
  }
  return tools;
}
