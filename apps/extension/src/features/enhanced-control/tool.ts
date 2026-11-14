import { domainError, ToolDefinitionSchema } from "@web-assist/contracts";
import { z } from "zod";

import type { ToolRegistry } from "../tools/registry";
import type { UserScriptExecutor } from "./user-scripts";

const ExecuteScriptArgumentsSchema = z
  .object({
    world: z.enum(["USER_SCRIPT", "MAIN"]).default("MAIN"),
    code: z.string().min(1).max(200_000),
    persistAcrossNavigation: z.boolean().default(false),
  })
  .strict();

const runJavaScript = ToolDefinitionSchema.parse({
  name: "run_js",
  description:
    "Execute explicitly approved JavaScript in the current page through Chrome User Scripts. Code runs with eval/script expression semantics (returns the value of the last expression; top-level return/await is not supported—wrap in an IIFE like (async()=>{...})() when needed).",
  parameters: {
    type: "object",
    properties: {
      world: { type: "string", enum: ["USER_SCRIPT", "MAIN"] },
      code: { type: "string", minLength: 1, maxLength: 200_000 },
      persistAcrossNavigation: { type: "boolean", default: false },
    },
    required: ["code"],
    additionalProperties: false,
  },
  capability: {
    scope: "page",
    effect: "external-write",
    risk: "critical",
    executor: "user-script",
    replay: "never",
    permissions: ["userScripts"],
  },
  runtime: { outputTrust: "page", timeoutMs: 180_000, surfaces: ["agent"] },
});

export function registerEnhancedControlTool(
  registry: ToolRegistry,
  executor: UserScriptExecutor,
): ToolRegistry {
  return registry.register(runJavaScript, async (call, context) => {
    if (!context.target) throw domainError("STALE_TARGET", "The target page is not bound");
    const request = ExecuteScriptArgumentsSchema.parse(call.arguments);
    const executionContext = {
      runId: call.runId,
      site: context.site,
      target: {
        tabId: context.target.tabId,
        frameId: context.target.frameId,
        ...(context.target.documentId === undefined
          ? {}
          : { documentId: context.target.documentId }),
        ...(context.target.chromeDocumentId === undefined
          ? {}
          : { chromeDocumentId: context.target.chromeDocumentId }),
      },
      approvalGranted: context.approvalGranted === true,
      ...(context.signal ? { signal: context.signal } : {}),
      beforeInject: async () => {
        context.signal?.throwIfAborted();
        if (context.verifyLease && !(await context.verifyLease()))
          throw domainError("REVISION_CONFLICT", "脚本运行租约已失效，未派发执行");
        context.signal?.throwIfAborted();
      },
    };
    if (request.persistAcrossNavigation) {
      const registered = await executor.registerForRun(request, executionContext);
      return { observation: `Registered run-scoped user script: ${registered.id}` };
    }
    return executor.execute(request, executionContext);
  });
}
