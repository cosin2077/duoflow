import {
  DomainErrorSchema,
  domainError,
  type PageTarget,
  type RunMode,
  type ToolCall,
  type ToolDefinition,
  toolDefinitionDigest,
} from "@web-assist/contracts";

import type { GrantService } from "./grants";
import type { RegisteredTool, ToolRegistry } from "./registry";

interface PreparedToolExecution {
  registered: RegisteredTool;
  approvalGranted: boolean;
}

export interface DispatchContext {
  mode: RunMode;
  site: string;
  target?: PageTarget;
  signal?: AbortSignal;
}

export type DispatchResult =
  | {
      ok: true;
      observation: string;
      outputTrust: ToolDefinition["runtime"]["outputTrust"];
      artifactIds?: string[];
      modelArtifactIds?: string[];
    }
  | { ok: false; error: ReturnType<typeof domainError> };

export function requiresGrant(call: ToolCall, mode: RunMode): boolean {
  if (mode !== "guarded" || call.capability.effect === "read") return false;
  if (call.capability.risk === "high" || call.capability.risk === "critical") return true;
  if (call.capability.executor === "user-script" || call.capability.executor === "companion") {
    return true;
  }
  if (call.capability.scope === "local") return true;
  return call.capability.effect === "external-write";
}

export class ToolDispatcher {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly grants: GrantService,
    private readonly resolveTool?: (
      name: string,
      context: DispatchContext,
    ) => Promise<RegisteredTool | undefined>,
    private readonly isToolAvailable?: (
      definition: ToolDefinition,
      context: DispatchContext,
    ) => boolean | Promise<boolean>,
  ) {}

  requiresApproval(call: ToolCall, context: DispatchContext): boolean {
    return requiresGrant(call, context.mode);
  }

  async prepare(
    call: ToolCall,
    context: DispatchContext,
  ): Promise<{ ok: true; value: PreparedToolExecution } | { ok: false; error: DispatchResult }> {
    const registered =
      this.registry.get(call.name) ?? (await this.resolveTool?.(call.name, context));
    if (
      !registered ||
      (await toolDefinitionDigest(registered.definition)) !== call.definitionDigest ||
      JSON.stringify(registered.definition.capability) !== JSON.stringify(call.capability)
    ) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError(
            "STALE_TOOL_DEFINITION",
            "The tool definition changed after this call was planned",
          ),
        },
      };
    }

    if (this.isToolAvailable && !(await this.isToolAvailable(registered.definition, context))) {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError("PERMISSION_DENIED", "This tool permission is disabled"),
        },
      };
    }

    if (context.mode === "read_only" && call.capability.effect !== "read") {
      return {
        ok: false,
        error: {
          ok: false,
          error: domainError("PERMISSION_DENIED", "Read-only mode blocks mutating tools"),
        },
      };
    }

    let approvalGranted = context.mode === "autonomous" && call.capability.effect !== "read";
    if (requiresGrant(call, context.mode)) {
      if (
        !call.approvalGrantId ||
        !(await this.grants.verify(call.approvalGrantId, call, context.site))
      ) {
        return {
          ok: false,
          error: {
            ok: false,
            error: domainError("APPROVAL_REQUIRED", "This tool call requires user approval"),
          },
        };
      }
      approvalGranted = true;
    }
    return { ok: true, value: { registered, approvalGranted } };
  }

  async dispatch(call: ToolCall, context: DispatchContext): Promise<DispatchResult> {
    const prepared = await this.prepare(call, context);
    if (!prepared.ok) return prepared.error;
    const { registered, approvalGranted } = prepared.value;
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(new DOMException("Tool execution timed out", "TimeoutError")),
      registered.definition.runtime.timeoutMs,
    );
    const signal =
      context.signal === undefined
        ? timeout.signal
        : AbortSignal.any([context.signal, timeout.signal]);
    let onAbort: (() => void) | undefined;

    try {
      if (signal.aborted) throw signal.reason;
      const execution = registered.execute(call, {
        approvalGranted,
        site: context.site,
        ...(context.target === undefined ? {} : { target: context.target }),
        signal,
      });
      void execution.catch(() => undefined);
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const result = await Promise.race([execution, aborted]);
      if (signal.aborted) throw signal.reason;
      return { ok: true, ...result, outputTrust: registered.definition.runtime.outputTrust };
    } catch (error) {
      if (timeout.signal.aborted) {
        return {
          ok: false,
          error: domainError("TOOL_TIMEOUT", "The tool execution timed out", true),
        };
      }
      if (
        context.signal?.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return { ok: false, error: domainError("ABORTED", "The tool execution was aborted", true) };
      }
      const typed = DomainErrorSchema.safeParse(error);
      if (typed.success) return { ok: false, error: typed.data };
      return { ok: false, error: domainError("INTERNAL", "The tool execution failed", true) };
    } finally {
      clearTimeout(timer);
      if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    }
  }
}
