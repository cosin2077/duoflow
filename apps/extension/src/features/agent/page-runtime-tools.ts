import {
  domainError,
  type PageProvidedTool,
  PageProvidedToolSchema,
  type PageTarget,
} from "@web-assist/contracts";

import type { RegisteredTool } from "../tools/registry";
import { defineTool } from "./tool-definition";

const pageProvidedCapability = {
  scope: "page",
  effect: "external-write",
  risk: "critical",
  executor: "page",
  replay: "never",
  permissions: [],
} as const;

export type PageRuntimeToolExecutor = (
  target: PageTarget,
  name: string,
  arguments_: Record<string, unknown>,
) => Promise<{ observation: string }>;

export function createPageRuntimeTools(
  input: PageProvidedTool[],
  reservedNames: ReadonlySet<string>,
  execute: PageRuntimeToolExecutor,
): RegisteredTool[] {
  const seen = new Set(reservedNames);
  const tools: RegisteredTool[] = [];
  for (const raw of input) {
    const tool = PageProvidedToolSchema.parse(raw);
    if (seen.has(tool.name)) continue;
    seen.add(tool.name);
    tools.push({
      definition: defineTool(
        tool.name,
        `[页面提供] ${tool.description}`,
        tool.parameters,
        pageProvidedCapability,
      ),
      execute: async (call, context) => {
        if (!context.target?.documentId) {
          throw domainError("STALE_TARGET", "页面工具所绑定的文档已失效");
        }
        return execute(context.target, tool.name, call.arguments);
      },
    });
  }
  return tools;
}
