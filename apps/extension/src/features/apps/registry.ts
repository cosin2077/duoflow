import {
  type AppsConnectionRecord,
  type AppsConnectionSummary,
  AppsConnectionSummarySchema,
  type AppsDiscoverResult,
  AppsDiscoverResultSchema,
  type AppsJson,
  type AppsJsonSchemaNode,
  type AppsOperationSummary,
  AppsOperationSummarySchema,
  type AppsResourceRef,
  AppsResourceRefSchema,
  type AppsResourceScope,
  AppsResourceScopeSchema,
  validateAppsSchema,
  validateAppsValue,
} from "@web-assist/contracts";

import type { AppsOperationJournal } from "./journal";

export type AppsOperationEffect = "read" | "local_download" | "write" | "trash" | "restore";
export type AppsReplayPolicy = "safe_read" | "reconcile_only";

export interface AppsConnectorContext {
  connection: Readonly<AppsConnectionSummary & { epoch?: string }>;
  signal: AbortSignal;
  operationId: string;
}

export interface AppsOperationVisibilityContext {
  source?: "user" | "apps-ui" | "subagent" | "server-remote" | "page-ui" | "runtime" | "system";
  allowedConnectionIds?: readonly string[];
  allowedResources?: readonly AppsResourceRef[];
}

export interface AppsPreparedChange {
  args: AppsJson;
  targets: AppsResourceRef[];
  expected: AppsJson;
  summary: string;
}

export interface AppsConnectorResult {
  data: AppsJson;
  resources: AppsResourceRef[];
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

export interface AppsOperationExecutionOptions extends AppsOperationVisibilityContext {
  /** Mutating operations are only dispatched after ToolDispatcher approval. */
  approvalGranted?: boolean;
}

export interface AppsReconcileResult {
  state: "observed_applied" | "observed_not_applied" | "inconclusive";
  resources?: AppsResourceRef[];
  reason?: string;
}

/** Return whether an operation may be exposed to the given Apps caller. */
export function isAppsOperationVisible(
  operation: Pick<AppsOperationDescriptor, "effect" | "resourceScope" | "appId">,
  context: AppsOperationVisibilityContext = {},
): boolean {
  const source = context.source ?? "user";
  if (source !== "subagent") return true;
  if (operation.effect !== "read") return false;
  const scope = operation.resourceScope ?? "none";
  if (scope !== "file" && scope !== "folder") return false;
  const allowedConnectionIds = new Set(context.allowedConnectionIds ?? []);
  return (context.allowedResources ?? []).some(
    (resource) =>
      (operation.appId === undefined || resource.appId === operation.appId) &&
      allowedConnectionIds.has(resource.connectionId) &&
      resource.kind === scope &&
      resource.id.length > 0,
  );
}

/** Validate the concrete resource target before a delegated operation runs. */
export function assertAppsOperationResourceScope(
  operation: Pick<AppsOperationDescriptor, "effect" | "resourceScope" | "appId">,
  args: AppsJson,
  context: AppsOperationVisibilityContext = {},
): void {
  if ((context.source ?? "user") !== "subagent") return;
  if (operation.effect !== "read") throw new Error("Sub-agent Apps access is read-only");
  const scope = operation.resourceScope ?? "none";
  if (scope !== "file" && scope !== "folder")
    throw new Error("Apps operation has no delegable resource scope");
  if (args === null || typeof args !== "object" || Array.isArray(args))
    throw new Error("Apps operation arguments must be an object");
  const record = args as Record<string, AppsJson>;
  const connectionId = typeof record.connectionId === "string" ? record.connectionId : "";
  const resourceIdKey = scope === "file" ? "fileId" : "parentId";
  const resourceId = typeof record[resourceIdKey] === "string" ? record[resourceIdKey] : "";
  const allowedConnectionIds = new Set(context.allowedConnectionIds ?? []);
  if (
    !connectionId ||
    !resourceId ||
    !allowedConnectionIds.has(connectionId) ||
    !(context.allowedResources ?? []).some(
      (resource) =>
        (operation.appId === undefined || resource.appId === operation.appId) &&
        resource.connectionId === connectionId &&
        resource.kind === scope &&
        resource.id === resourceId,
    )
  ) {
    throw new Error("Apps operation target is outside the sub-agent resource scope");
  }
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
  resourceScope?: AppsResourceScope;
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
  getRuntimeConnection?(
    id: string,
  ): Promise<AppsConnectionRecord | null> | AppsConnectionRecord | null;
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
    resourceScope: operation.resourceScope ?? "none",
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
  AppsResourceScopeSchema.parse(operation.resourceScope ?? "none");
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
    private readonly journal?: AppsOperationJournal,
    private readonly ownerId = `extension-${crypto.randomUUID()}`,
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
    options: AppsOperationExecutionOptions = {},
  ): Promise<AppsConnectorResult> {
    const operation = this.getOperation(operationName);
    if (!operation) throw new Error(`Unknown Apps operation: ${operationName}`);
    if (operation.effect !== "read" && options.approvalGranted !== true) {
      throw Object.assign(new Error("Apps mutating operation requires approval"), {
        code: "approval_required",
      });
    }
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
    if (
      options.allowedConnectionIds !== undefined &&
      !options.allowedConnectionIds.includes(connectionId)
    ) {
      throw new Error("Apps connection is outside the caller scope");
    }
    if (options.source === "subagent" && options.allowedConnectionIds === undefined) {
      throw new Error("Sub-agent Apps execution requires an explicit connection scope");
    }
    const runtimeConnection = this.connections.getRuntimeConnection
      ? await this.connections.getRuntimeConnection(connection.id)
      : null;
    const connectionEpoch = runtimeConnection?.public.epoch ?? `summary:${connection.id}`;
    const operationRecord: AppsOperationRecord = {
      id: `apps-${crypto.randomUUID()}`,
      connectionId: connection.id,
      connectionEpoch,
      operationName: operation.id,
      ownerId: this.ownerId,
      state: "prepared",
      dispatched: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      reconcileData: { targets: [], expected: null },
      result: null,
    };
    const context: AppsConnectorContext = {
      connection: {
        ...connection,
        ...(runtimeConnection?.public.epoch === undefined
          ? {}
          : { epoch: runtimeConnection.public.epoch }),
      },
      signal,
      operationId: operationRecord.id,
    };
    if (this.journal !== undefined) await this.journal.begin(operationRecord);
    let change: AppsPreparedChange;
    try {
      change = await operation.prepare(args, context);
      for (const target of change.targets) {
        AppsResourceRefSchema.parse(target);
        if (target.appId !== operation.appId || target.connectionId !== connection.id)
          throw new Error("Apps connector returned an invalid target");
      }
      if (
        options.source === "subagent" &&
        change.targets.some(
          (target) =>
            !(options.allowedResources ?? []).some(
              (allowed) =>
                target.appId === allowed.appId &&
                target.connectionId === allowed.connectionId &&
                target.kind === allowed.kind &&
                target.id === allowed.id,
            ),
        )
      ) {
        throw new Error("Apps connector target is outside the caller scope");
      }
      if (this.journal !== undefined)
        await this.journal.mark(
          operationRecord.id,
          {
            reconcileData: { targets: change.targets, expected: change.expected },
          },
          { ownerId: this.ownerId },
        );
    } catch (caught) {
      if (this.journal !== undefined)
        await this.journal
          .mark(operationRecord.id, { state: "failed" }, { ownerId: this.ownerId })
          .catch(() => undefined);
      throw caught;
    }
    try {
      if (this.journal !== undefined)
        await this.journal.mark(
          operationRecord.id,
          { state: "running", dispatched: true },
          { ownerId: this.ownerId },
        );
      const result = await operation.execute(change, context);
      validateAppsValue(result.data, operation.outputSchema);
      for (const resource of result.resources) AppsResourceRefSchema.parse(resource);
      if (this.journal !== undefined) {
        const persistedResult: AppsJson = {
          data: result.data,
          resources: result.resources,
          ...(result.providerRequestId === undefined
            ? {}
            : { providerRequestId: result.providerRequestId }),
          verification: result.verification,
        };
        try {
          await this.journal.mark(
            operationRecord.id,
            { state: "succeeded", result: persistedResult },
            { ownerId: this.ownerId },
          );
        } catch {
          // The provider already returned a result, but the journal can no longer prove it.
          throw Object.assign(new Error("Apps operation result could not be persisted"), {
            code: "needs_verification",
          });
        }
      }
      return result;
    } catch (caught) {
      if (this.journal !== undefined) {
        await this.journal
          .mark(
            operationRecord.id,
            {
              state: "needs_verification",
              result: { error: { code: "needs_verification", message: "外部结果需要核实" } },
            },
            { ownerId: this.ownerId },
          )
          .catch(() => undefined);
      }
      throw caught;
    }
  }

  async reconcile(
    recordId: string,
    signal: AbortSignal = new AbortController().signal,
    options: AppsOperationVisibilityContext = {},
  ): Promise<AppsReconcileResult> {
    if (this.journal === undefined) throw new Error("Apps operation journal is unavailable");
    const record = await this.journal.get(recordId);
    if (!record) throw new Error("Apps operation does not exist");
    if (record.ownerId !== this.ownerId) throw new Error("Apps operation owner mismatch");
    if (
      options.source === "subagent" &&
      (!options.allowedConnectionIds?.includes(record.connectionId) ||
        !Array.isArray(options.allowedResources) ||
        options.allowedResources.length === 0)
    ) {
      throw new Error("Apps operation is outside the caller scope");
    }
    const operation = this.getOperation(record.operationName);
    if (!operation) throw new Error("Unknown Apps operation");
    const connection = (await this.connections.list())
      .map(projectAppsConnection)
      .find((item) => item.id === record.connectionId);
    const runtimeConnection =
      connection && this.connections.getRuntimeConnection
        ? await this.connections.getRuntimeConnection(connection.id)
        : null;
    if (
      !connection ||
      connection.appId !== operation.appId ||
      (runtimeConnection?.public.epoch ?? `summary:${connection.id}`) !== record.connectionEpoch
    )
      throw new Error("Apps connection is unavailable");
    const reconcileData =
      record.reconcileData &&
      typeof record.reconcileData === "object" &&
      !Array.isArray(record.reconcileData)
        ? (record.reconcileData as Record<string, AppsJson>)
        : { targets: [], expected: record.reconcileData };
    const targets = Array.isArray(reconcileData.targets) ? reconcileData.targets : [];
    for (const target of targets) AppsResourceRefSchema.parse(target);
    if (options.source === "subagent") {
      const allowed = options.allowedResources ?? [];
      if (
        targets.some(
          (target) =>
            !allowed.some(
              (candidate) =>
                candidate.appId === (target as AppsResourceRef).appId &&
                candidate.connectionId === (target as AppsResourceRef).connectionId &&
                candidate.kind === (target as AppsResourceRef).kind &&
                candidate.id === (target as AppsResourceRef).id,
            ),
        )
      ) {
        throw new Error("Apps operation target is outside the caller scope");
      }
    }
    const result = await operation.reconcile(record, {
      connection,
      signal,
      operationId: record.id,
    });
    for (const resource of result.resources ?? []) AppsResourceRefSchema.parse(resource);
    if (result.state === "observed_applied") {
      await this.journal.mark(
        record.id,
        {
          state: "succeeded",
          result: {
            verification: "observed",
            ...(result.resources === undefined ? {} : { resources: result.resources }),
          },
        },
        { ownerId: this.ownerId },
      );
    } else if (result.state === "observed_not_applied") {
      await this.journal.mark(record.id, { state: "failed" }, { ownerId: this.ownerId });
    }
    return result;
  }
}
