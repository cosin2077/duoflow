import { z } from "zod";

import type { MemoryService } from "../research/memory";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const MemorizeSchema = z
  .object({
    scope: z.enum(["site", "global"]).default("global"),
    content: z.string().min(1).max(50_000),
    provenance: z.string().min(1).max(500).default("Agent memory"),
  })
  .strict();
const ManageMemorySchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("list"), scope: z.enum(["global", "site"]).default("global") })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      scope: z.enum(["global", "site"]).default("global"),
      contains: z.string().trim().min(1).max(1_000),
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
  runtime: { outputTrust: "local-file", timeoutMs: 30_000, surfaces: ["agent"] },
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
          ["content"],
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
            action: { type: "string", enum: ["list", "delete"] },
            scope: { type: "string", enum: ["global", "site"], default: "global" },
            contains: { type: "string", maxLength: 1_000 },
          },
          ["action"],
        ),
        memoryWrite,
      ),
      async (call, context) => {
        const input = ManageMemorySchema.parse(call.arguments);
        const relevant = (await memories.relevantTo(context.site)).filter(
          ({ scope }) => scope === input.scope,
        );
        if (input.action === "list") return { observation: JSON.stringify(relevant) };
        const matches = relevant.filter(({ content }) => content.includes(input.contains));
        await Promise.all(matches.map(({ id }) => memories.remove(id)));
        return {
          observation: JSON.stringify({ deleted: matches.length, contains: input.contains }),
        };
      },
    );
}
