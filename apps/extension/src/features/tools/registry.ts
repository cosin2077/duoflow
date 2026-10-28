import type {
  AppsResourceRef,
  PageTarget,
  RunMode,
  ToolApprovalContext,
  ToolCall,
  ToolCapability,
  ToolDefinition,
} from "@web-assist/contracts";

export interface ToolExecutionContext {
  site: string;
  target?: PageTarget;
  conversationId?: string;
  parentRunId?: string;
  toolCallId?: string;
  sessionId?: string;
  approvalGranted?: boolean;
  signal?: AbortSignal;
  verifyLease?: () => Promise<boolean>;
  /** Read-only lease fence for a transaction; must never recover/rotate authority. */
  verifyWriteLease?: () => Promise<boolean>;
  researchMode?: boolean;
  taskCycleId?: string;
  approvalContext?: ToolApprovalContext;
  readOnly?: boolean;
  surface?: "agent" | "page-ui" | "subagent" | "translation";
  source?: "user" | "apps-ui" | "subagent" | "server-remote" | "page-ui" | "runtime" | "system";
  /** Approved, host-owned FileSystem data from a lifecycle hook; never supplied by the model. */
  lifecycleFileWrite?: { contentBytes?: Uint8Array; contentBase64?: string; operationId?: string };
  allowedConnectionIds?: readonly string[];
  allowedResources?: readonly AppsResourceRef[];
  /** Host-derived origins for importing a user-script's returned image URL. */
  assetConnectOrigins?: readonly string[];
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
  assetConnectOrigins?: readonly string[];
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
  ): this {
    if (this.tools.has(definition.name))
      throw new Error(`Tool already registered: ${definition.name}`);
    this.tools.set(definition.name, {
      definition,
      execute,
      ...(classifyCapability === undefined ? {} : { classifyCapability }),
      ...(requiresApproval === undefined ? {} : { requiresApproval }),
      ...(validateInput === undefined ? {} : { validateInput }),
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
