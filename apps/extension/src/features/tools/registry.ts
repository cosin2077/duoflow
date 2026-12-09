import type {
  DomainError,
  PageTarget,
  RunMode,
  ToolApprovalContext,
  ToolCall,
  ToolCapability,
  ToolDefinition,
} from "@duoflow/contracts";

/**
 * Three-state image origin policy, deliberately not `string[] | undefined`:
 * a list validates origin by origin, "all" is an explicit full grant, and undefined means
 * "no policy was declared" — which must deny, never fall through to allow.
 */
export type AssetConnectOrigins = readonly string[] | "all";

export interface ToolFileReadBudgetState {
  remaining: number;
  consumed: number;
}

/** Undeclared ("undefined") fails closed; only the explicit "all" grant allows every origin. */
export function assetOriginAllowed(
  origins: AssetConnectOrigins | undefined,
  origin: string,
): boolean {
  if (origins === "all") return true;
  if (origins === undefined) return false;
  return origins.includes(origin);
}

export interface ToolExecutionContext {
  site: string;
  target?: PageTarget;
  conversationId?: string;
  parentRunId?: string;
  toolCallId?: string;
  sessionId?: string;
  approvalGranted?: boolean;
  signal?: AbortSignal;
  /** A tool with explicit cancellation can report whether its in-page work stopped. */
  registerAbortConfirmation?: (confirmation: Promise<DomainError | undefined>) => void;
  verifyLease?: () => Promise<boolean>;
  /** Read-only lease fence for a transaction; must never recover/rotate authority. */
  verifyWriteLease?: () => Promise<boolean>;
  researchMode?: boolean;
  taskCycleId?: string;
  fileReadBudgetState?: ToolFileReadBudgetState;
  toolName?: string;
  toolAction?: string;
  approvalContext?: ToolApprovalContext;
  readOnly?: boolean;
  /** 会话创建时的固定归属 origin，用于跨源导航时保持同一会话文件工作区不断链。 */
  workspaceOrigin?: string;
  surface?: "agent" | "page-ui" | "subagent" | "translation";
  source?: "user" | "subagent" | "server-remote" | "page-ui" | "runtime" | "system";
  /** Approved, host-owned FileSystem data from a lifecycle hook; never supplied by the model. */
  lifecycleFileWrite?: { contentBytes?: Uint8Array; contentBase64?: string; operationId?: string };
  /** Host-derived origin policy for importing a returned image URL; see AssetConnectOrigins. */
  assetConnectOrigins?: AssetConnectOrigins;
  /** PageContent refs explicitly delegated by the parent Agent to a sub-agent. */
  subagentResourceRefs?: readonly string[];
  /** Local FileSystem fileRefs explicitly delegated by the parent Agent to a sub-agent. */
  subagentFileRefs?: readonly string[];
}

/** Delegation is a caller identity, separate from the main Agent's read-only mode. */
export function isSubagentContext(
  context: Pick<ToolExecutionContext, "source" | "surface">,
): boolean {
  return context.source === "subagent" || context.surface === "subagent";
}

export function toolAbortSignal(context: ToolExecutionContext, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return context.signal === undefined ? timeout : AbortSignal.any([context.signal, timeout]);
}

export interface ToolExecutionResult {
  /** Host-derived source permissions for callable scripts; never read from the script receipt. */
  assetConnectOrigins?: AssetConnectOrigins;
  awaitingUser?: boolean;
  observation: string;
  artifactIds?: string[];
  modelArtifactIds?: string[];
}

export type ToolExecutor = (
  call: ToolCall,
  context: ToolExecutionContext,
) => Promise<ToolExecutionResult>;

export interface RegisteredTool {
  definition: ToolDefinition;
  execute: ToolExecutor;
  normalizeArguments?: (raw: Record<string, unknown>) => Record<string, unknown>;
  validateInput?: (call: ToolCall, context: ToolExecutionContext) => void | Promise<void>;
  prepareApproval?: (call: ToolCall, context: ToolExecutionContext) => Promise<ToolApprovalContext>;
  classifyCapability?: (call: ToolCall) => ToolCapability;
  requiresApproval?: (
    call: ToolCall,
    context: {
      mode: RunMode;
      site: string;
      target?: PageTarget;
      surface?: ToolExecutionContext["surface"];
      source?: ToolExecutionContext["source"];
      conversationId?: string;
    },
  ) => boolean;
  isPreAuthorized?: (
    call: ToolCall,
    context: {
      conversationId?: string;
      mode: RunMode;
      site: string;
      surface?: ToolExecutionContext["surface"];
      source?: ToolExecutionContext["source"];
    },
  ) => boolean;
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();

  register(
    definition: ToolDefinition,
    execute: ToolExecutor,
    classifyCapability?: RegisteredTool["classifyCapability"],
    requiresApproval?: RegisteredTool["requiresApproval"],
    validateInput?: RegisteredTool["validateInput"],
    isPreAuthorized?: RegisteredTool["isPreAuthorized"],
    normalizeArguments?: RegisteredTool["normalizeArguments"],
  ): this {
    if (this.tools.has(definition.name))
      throw new Error(`Tool already registered: ${definition.name}`);
    this.tools.set(definition.name, {
      definition,
      execute,
      ...(classifyCapability === undefined ? {} : { classifyCapability }),
      ...(requiresApproval === undefined ? {} : { requiresApproval }),
      ...(validateInput === undefined ? {} : { validateInput }),
      ...(isPreAuthorized === undefined ? {} : { isPreAuthorized }),
      ...(normalizeArguments === undefined ? {} : { normalizeArguments }),
    });
    return this;
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  definitions(): ToolDefinition[] {
    return [...this.tools.values()].map(({ definition }) => definition);
  }
}
