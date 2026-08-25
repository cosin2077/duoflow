import {
  DomainErrorSchema,
  domainError,
  type PageTarget,
  type RunMode,
  type ToolCall,
} from "@web-assist/contracts";

import type { GrantService } from "./grants";
import type { RegisteredTool, ToolRegistry } from "./registry";

export interface DispatchContext {
  mode: RunMode;
  site: string;
  target?: PageTarget;
}

export type DispatchResult =
  | {
      ok: true;
      observation: string;
      artifactIds?: string[];
      modelArtifactIds?: string[];
    }
  | { ok: false; error: ReturnType<typeof domainError> };

export function requiresGrant(call: ToolCall, mode: RunMode): boolean {
  if (mode === "observe") return call.capability.effect !== "read";
  if (call.capability.risk === "critical") return true;
  if (call.capability.executor === "user-script" || call.capability.executor === "companion") {
    return call.capability.effect !== "read";
  }
  return mode !== "full-control" && call.capability.effect === "external-write";
}

export class ToolDispatcher {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly grants: GrantService,
    private readonly resolveTool?: (
      name: string,
      context: DispatchContext,
    ) => Promise<RegisteredTool | undefined>,
  ) {}

  requiresApproval(call: ToolCall, context: DispatchContext): boolean {
    return requiresGrant(call, context.mode);
  }

  async dispatch(call: ToolCall, context: DispatchContext): Promise<DispatchResult> {
    const registered =
      this.registry.get(call.name) ?? (await this.resolveTool?.(call.name, context));
    if (
      !registered ||
      JSON.stringify(registered.definition.capability) !== JSON.stringify(call.capability)
    ) {
      return { ok: false, error: domainError("INVALID_MESSAGE", "Tool definition does not match") };
    }

    let approvalGranted = false;
    if (requiresGrant(call, context.mode)) {
      if (
        !call.approvalGrantId ||
        !(await this.grants.verify(call.approvalGrantId, call, context.site))
      ) {
        return {
          ok: false,
          error: domainError("APPROVAL_REQUIRED", "This tool call requires user approval"),
        };
      }
      approvalGranted = true;
    }

    try {
      const result = await registered.execute(call, {
        approvalGranted,
        site: context.site,
        ...(context.target === undefined ? {} : { target: context.target }),
      });
      return { ok: true, ...result };
    } catch (error) {
      const typed = DomainErrorSchema.safeParse(error);
      if (typed.success) return { ok: false, error: typed.data };
      return { ok: false, error: domainError("INTERNAL", "The tool execution failed", true) };
    }
  }
}
