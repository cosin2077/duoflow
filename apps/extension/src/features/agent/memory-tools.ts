import { MemoryIdSchema } from "@web-assist/contracts";
import { z } from "zod";

import type { MemoryService } from "../research/memory";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const MemorizeSchema = z
  .object({
    scope: z.enum(["site", "global"]),
    content: z.string().min(1).max(50_000),
    provenance: z.string().min(1).max(500),
  })
  .strict();
const ManageMemorySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("delete"), id: MemoryIdSchema }).strict(),
  z
    .object({
      action: z.literal("update"),
      id: MemoryIdSchema,
      content: z.string().min(1).max(50_000),
    })
    .strict(),
]);
const memoryWrite = {
  scope: "local",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: ["storage"],
} as const;

export function registerMemoryTools(registry: ToolRegistry, memories: MemoryService): ToolRegistry {
  return registry
    .register(
      defineTool(
        "memorize",
        "保存带来源的站点或全局记忆",
        objectParameters(
          {
            scope: { type: "string", enum: ["site", "global"] },
            content: { type: "string", maxLength: 50_000 },
            provenance: { type: "string", maxLength: 500 },
          },
          ["scope", "content", "provenance"],
        ),
        memoryWrite,
      ),
      async (call, context) => {
        const input = MemorizeSchema.parse(call.arguments);
        const memory = await memories.remember(
          input.scope === "site"
            ? { ...input, scope: "site", site: new URL(context.site).hostname }
            : { ...input, scope: "global" },
        );
        return { observation: JSON.stringify(memory) };
      },
    )
    .register(
      defineTool(
        "manage_memory",
        "列出、修改或删除与当前页面相关的记忆",
        objectParameters(
          {
            action: { type: "string", enum: ["list", "update", "delete"] },
            id: { type: "string" },
            content: { type: "string", maxLength: 50_000 },
          },
          ["action"],
        ),
        memoryWrite,
      ),
      async (call, context) => {
        const input = ManageMemorySchema.parse(call.arguments);
        if (input.action === "list") {
          return { observation: JSON.stringify(await memories.relevantTo(context.site)) };
        }
        if (input.action === "delete") {
          await memories.remove(input.id);
          return { observation: `已删除记忆 ${input.id}` };
        }
        return { observation: JSON.stringify(await memories.update(input.id, input.content)) };
      },
    );
}
