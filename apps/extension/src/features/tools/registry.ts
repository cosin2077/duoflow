import type { PageTarget, ToolCall, ToolDefinition } from "@web-assist/contracts";

export interface ToolExecutionContext {
  site: string;
  target?: PageTarget;
  approvalGranted?: boolean;
  signal?: AbortSignal;
}

export function toolAbortSignal(context: ToolExecutionContext, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return context.signal === undefined ? timeout : AbortSignal.any([context.signal, timeout]);
}

export interface ToolExecutionResult {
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
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();

  register(definition: ToolDefinition, execute: ToolExecutor): this {
    if (this.tools.has(definition.name))
      throw new Error(`Tool already registered: ${definition.name}`);
    this.tools.set(definition.name, { definition, execute });
    return this;
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  definitions(): ToolDefinition[] {
    return [...this.tools.values()].map(({ definition }) => definition);
  }
}
