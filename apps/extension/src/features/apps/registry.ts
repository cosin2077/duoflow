import {
  type AppsConnectionSummary,
  AppsConnectionSummarySchema,
  type AppsDiscoverResult,
  AppsDiscoverResultSchema,
  type AppsJson,
  type AppsJsonSchemaNode,
  type AppsOperationSummary,
  AppsOperationSummarySchema,
  validateAppsSchema,
  validateAppsValue,
} from "@web-assist/contracts";

export type AppsOperationEffect = "read" | "local_download" | "write" | "trash" | "restore";
export type AppsReplayPolicy = "safe_read" | "reconcile_only";

export interface AppsConnectorContext {
  connection: Readonly<AppsConnectionSummary>;
  signal: AbortSignal;
  operationId: string;
}

export interface AppsPreparedChange {
  args: AppsJson;
  targets: Array<{ appId: string; connectionId: string; kind: string; id: string }>;
  expected: AppsJson;
  summary: string;
}

export interface AppsConnectorResult {
  data: AppsJson;
  resources: Array<{ appId: string; connectionId: string; kind: string; id: string }>;
  providerRequestId?: string;
  verification: "provider_response" | "observed";
}

export interface AppsOperationRecord {
  id: string;
  connectionId: string;
  connectionEpoch: string;
  operationName: string;
  ownerId: string;
  state:
    | "prepared"
    | "awaiting_approval"
    | "running"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "needs_verification";
  dispatched: boolean;
  createdAt: number;
  updatedAt: number;
  reconcileData: AppsJson;
  result: AppsJson | null;
}

export interface AppsReconcileResult {
  state: "observed_applied" | "observed_not_applied" | "inconclusive";
  resources?: Array<{ appId: string; connectionId: string; kind: string; id: string }>;
  reason?: string;
}

export interface AppsOperationDescriptor {
  appId?: string;
  id: string;
  toolName: string;
  title: string;
  description: string;
  inputSchema: AppsJsonSchemaNode;
  outputSchema: AppsJsonSchemaNode;
  requiredCapabilities: readonly string[];
  effect: AppsOperationEffect;
  replay: AppsReplayPolicy;
  timeoutMs: number;
  prepare(args: AppsJson, context: AppsConnectorContext): Promise<AppsPreparedChange>;
  execute(change: AppsPreparedChange, context: AppsConnectorContext): Promise<AppsConnectorResult>;
  reconcile(
    record: AppsOperationRecord,
    context: AppsConnectorContext,
  ): Promise<AppsReconcileResult>;
}

export interface AppsConnector {
  appId: string;
  operations: AppsOperationDescriptor[];
}

type RegisteredAppsOperation = AppsOperationDescriptor & { appId: string };

export interface AppsConnectionCatalog {
  list(): Promise<AppsConnectionSummary[]> | AppsConnectionSummary[];
}

const APP_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/u;
const OPERATION_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,127}$/u;
const TOOL_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function projectOperation(operation: RegisteredAppsOperation): AppsOperationSummary {
  return AppsOperationSummarySchema.parse({
    appId: operation.appId,
    id: operation.id,
    toolName: operation.toolName,
    title: operation.title,
    description: operation.description,
    inputSchema: clone(operation.inputSchema),
    outputSchema: clone(operation.outputSchema),
    requiredCapabilities: [...operation.requiredCapabilities],
    effect: operation.effect,
    replay: operation.replay,
    timeoutMs: operation.timeoutMs,
  });
}

export function projectAppsConnection(value: unknown): AppsConnectionSummary {
  return AppsConnectionSummarySchema.parse(value);
}

function normaliseOperation(
  operation: AppsOperationDescriptor,
  appId: string,
): RegisteredAppsOperation {
  if (!OPERATION_ID_PATTERN.test(operation.id)) throw new Error("Invalid Apps operation id");
  if (!TOOL_NAME_PATTERN.test(operation.toolName))
    throw new Error("Invalid Apps operation tool name");
  if (!operation.title.trim() || !operation.description.trim())
    throw new Error("Apps operation text is required");
  if (
    !Number.isSafeInteger(operation.timeoutMs) ||
    operation.timeoutMs <= 0 ||
    operation.timeoutMs > 900_000
  )
    throw new Error("Apps operation timeout is out of range");
  if (new Set(operation.requiredCapabilities).size !== operation.requiredCapabilities.length)
    throw new Error("Apps operation capabilities must be unique");
  validateAppsSchema(operation.inputSchema);
  validateAppsSchema(operation.outputSchema);
  if (
    typeof operation.prepare !== "function" ||
    typeof operation.execute !== "function" ||
    typeof operation.reconcile !== "function"
  )
    throw new Error("Apps operation handlers are required");
  return Object.freeze({
    ...operation,
    appId,
    inputSchema: Object.freeze(clone(operation.inputSchema)),
    outputSchema: Object.freeze(clone(operation.outputSchema)),
    requiredCapabilities: Object.freeze([...operation.requiredCapabilities]),
  }) as RegisteredAppsOperation;
}

export class AppsOperationRegistry {
  private readonly operationsById = new Map<string, RegisteredAppsOperation>();
  private readonly operationsByToolName = new Map<string, RegisteredAppsOperation>();

  constructor(
    private readonly connections: AppsConnectionCatalog,
    connectors: readonly AppsConnector[] = [],
  ) {
    for (const connector of connectors) this.registerConnector(connector);
  }

  registerConnector(connector: AppsConnector): this {
    if (!APP_ID_PATTERN.test(connector.appId)) throw new Error("Invalid Apps connector appId");
    if (!Array.isArray(connector.operations) || connector.operations.length === 0)
      throw new Error("Apps connector must declare operations");
    for (const candidate of connector.operations) {
      const operation = normaliseOperation(candidate, connector.appId);
      if (this.operationsById.has(operation.id))
        throw new Error(`Duplicate Apps operation: ${operation.id}`);
      if (this.operationsByToolName.has(operation.toolName))
        throw new Error(`Duplicate Apps tool: ${operation.toolName}`);
      this.operationsById.set(operation.id, operation);
      this.operationsByToolName.set(operation.toolName, operation);
    }
    return this;
  }

  getOperation(name: string): AppsOperationDescriptor | undefined {
    return this.operationsById.get(name) ?? this.operationsByToolName.get(name);
  }

  listOperations(): AppsOperationSummary[] {
    return [...this.operationsById.values()]
      .sort((left, right) => left.toolName.localeCompare(right.toolName))
      .map(projectOperation);
  }

  async discover(
    input: { appId?: string } = {},
    allowedConnectionIds: readonly string[] = [],
  ): Promise<AppsDiscoverResult> {
    if (input.appId !== undefined && !APP_ID_PATTERN.test(input.appId))
      throw new Error("Invalid Apps appId");
    const allowed = new Set(allowedConnectionIds);
    const connections = (await this.connections.list())
      .map(projectAppsConnection)
      .filter(
        (connection) =>
          (!input.appId || connection.appId === input.appId) && allowed.has(connection.id),
      )
      .sort((left, right) => left.id.localeCompare(right.id));
    const byApp = new Map<string, AppsConnectionSummary[]>();
    for (const connection of connections) {
      const list = byApp.get(connection.appId) ?? [];
      list.push(connection);
      byApp.set(connection.appId, list);
    }
    const operations = [...this.operationsById.values()]
      .filter((operation) => !input.appId || operation.appId === input.appId)
      .filter((operation) =>
        (byApp.get(operation.appId) ?? []).some(
          (connection) =>
            connection.status === "ready" &&
            operation.requiredCapabilities.every((capability) =>
              connection.enabledCapabilities.includes(capability),
            ),
        ),
      )
      .sort((left, right) => left.toolName.localeCompare(right.toolName))
      .map(projectOperation);
    return AppsDiscoverResultSchema.parse({ connections, operations });
  }

  validateArguments(operationName: string, value: unknown): AppsJson {
    const operation = this.getOperation(operationName);
    if (!operation) throw new Error(`Unknown Apps operation: ${operationName}`);
    validateAppsValue(value, operation.inputSchema);
    return value;
  }

  async execute(
    operationName: string,
    connectionId: string,
    value: unknown,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<AppsConnectorResult> {
    const operation = this.getOperation(operationName);
    if (!operation) throw new Error(`Unknown Apps operation: ${operationName}`);
    const connection = (await this.connections.list())
      .map(projectAppsConnection)
      .find((item) => item.id === connectionId);
    if (connection?.status !== "ready" || connection.appId !== operation.appId)
      throw new Error("Apps connection is unavailable");
    if (
      !operation.requiredCapabilities.every((capability) =>
        connection.enabledCapabilities.includes(capability),
      )
    )
      throw new Error("Apps connection lacks required capability");
    const args = this.validateArguments(operationName, value);
    const context: AppsConnectorContext = { connection, signal, operationId: operation.id };
    const change = await operation.prepare(args, context);
    const result = await operation.execute(change, context);
    validateAppsValue(result.data, operation.outputSchema);
    return result;
  }
}
