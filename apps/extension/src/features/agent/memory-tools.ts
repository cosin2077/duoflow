import { z } from "zod";

import type { MemoryService } from "../research/memory";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const MemorizeSchema = z
  .object({
    scope: z.enum(["site", "global"]).default("site"),
    content: z.string().min(1).max(50_000),
    provenance: z.string().min(1).max(500).default("Agent memory"),
  })
  .strict();
const ManageMemorySchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("list"), scope: z.enum(["global", "site", "all"]).default("all") })
    .strict(),
  z
    .object({
      action: z.literal("delete"),
      scope: z.enum(["global", "site", "both"]).default("both"),
      contains: z.string().trim().min(1).max(1_000),
      confirmed: z.boolean().optional(),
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
  runtime: { outputTrust: "local-file", timeoutMs: 60_000, surfaces: ["agent"] },
} as const;

export function registerMemoryTools(registry: ToolRegistry, memories: MemoryService): ToolRegistry {
  return registry
    .register(
      defineTool(
        "memorize",
        "保存带来源的站点或全局记忆",
        objectParameters(
          {
            scope: { type: "string", enum: ["site", "global"], default: "site" },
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
          {
            pageUrl: context.site,
            ...(context.signal === undefined ? {} : { signal: context.signal }),
          },
        );
        return { observation: JSON.stringify(memory) };
      },
    )
    .register(
      defineTool(
        "manage_memory",
        "列出或删除与当前页面相关的结构化记忆；list 可同时读取两域，delete 可跨两域匹配",
        objectParameters(
          {
            action: { type: "string", enum: ["list", "delete"] },
            scope: {
              type: "string",
              enum: ["global", "site", "all", "both"],
              description: "list 缺省 all；delete 缺省 both",
            },
            contains: { type: "string", maxLength: 1_000 },
            confirmed: { type: "boolean" },
          },
          ["action"],
        ),
        memoryWrite,
      ),
      async (call, context) => {
        const input = ManageMemorySchema.parse(call.arguments);
        if (input.action === "list") {
          const relevant = await memories.relevantTo(context.site);
          const selected =
            input.scope === "all"
              ? relevant
              : relevant.filter(({ scope }) => scope === input.scope);
          return { observation: JSON.stringify(selected) };
        }
        const scopes = input.scope === "both" ? (["global", "site"] as const) : [input.scope];
        const removed = await memories.removeMatching(context.site, scopes, input.contains);
        const deleted = removed.reduce((total, item) => total + item.removed, 0);
        return {
          observation: JSON.stringify({ deleted, contains: input.contains, removed }),
        };
      },
    );
}
