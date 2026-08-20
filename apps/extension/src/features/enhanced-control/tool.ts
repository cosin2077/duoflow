import { domainError, ToolDefinitionSchema } from "@web-assist/contracts";
import { z } from "zod";

import type { ToolRegistry } from "../tools/registry";
import type { UserScriptExecutor } from "./user-scripts";

const ExecuteScriptArgumentsSchema = z
  .object({
    world: z.enum(["USER_SCRIPT", "MAIN"]),
    code: z.string().min(1).max(200_000),
    persistAcrossNavigation: z.boolean().default(false),
  })
  .strict();

const enhancedExecuteScript = ToolDefinitionSchema.parse({
  name: "enhanced_execute_script",
  description:
    "Execute explicitly approved JavaScript in the current page through Chrome User Scripts",
  parameters: {
    type: "object",
    properties: {
      world: { type: "string", enum: ["USER_SCRIPT", "MAIN"] },
      code: { type: "string", minLength: 1, maxLength: 200_000 },
      persistAcrossNavigation: { type: "boolean", default: false },
    },
    required: ["world", "code"],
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
});

export function registerEnhancedControlTool(
  registry: ToolRegistry,
  executor: UserScriptExecutor,
): ToolRegistry {
  return registry.register(enhancedExecuteScript, async (call, context) => {
    if (!context.target) throw domainError("STALE_TARGET", "The target page is not bound");
    const request = ExecuteScriptArgumentsSchema.parse(call.arguments);
    const executionContext = {
      runId: call.runId,
      site: context.site,
      target: { tabId: context.target.tabId, frameId: context.target.frameId },
      approvalGranted: context.approvalGranted === true,
    };
    if (request.persistAcrossNavigation) {
      const registered = await executor.registerForRun(request, executionContext);
      return { observation: `Registered run-scoped user script: ${registered.id}` };
    }
    return executor.execute(request, executionContext);
  });
}
