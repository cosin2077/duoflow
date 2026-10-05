import { domainError, type ToolDefinition, toolDefinitionDigest } from "@web-assist/contracts";
import { z } from "zod";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const SearchSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    limit: z.number().int().min(1).max(5).default(5),
  })
  .strict();
const CallSchema = z
  .object({ name: z.string().min(1).max(100), arguments: z.record(z.string(), z.unknown()) })
  .strict();
const DiscoverySchema = z.object({
  binding: z.string(),
  definitions: z.record(z.string(), z.string()),
});
const capability = {
  scope: "local",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: [],
} as const;

export class ToolDiscoveryService {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly definitions: (context: ToolExecutionContext) => Promise<ToolDefinition[]>,
  ) {}

  private binding(context: ToolExecutionContext): { key: string; binding: string } {
    if (
      !context.parentRunId ||
      !context.target?.documentId ||
      (context.surface ?? "agent") !== "agent" ||
      ["runtime", "subagent", "translation", "page-ui", "apps-ui"].includes(
        context.source ?? "user",
      )
    )
      throw domainError("PERMISSION_DENIED", "工具发现仅供绑定当前文档的主 Agent 使用");
    return {
      key: `tool-discovery:${context.parentRunId}`,
      binding: JSON.stringify([
        context.site,
        context.target.tabId,
        context.target.frameId,
        context.target.documentId,
      ]),
    };
  }

  async search(input: unknown, context: ToolExecutionContext): Promise<Record<string, unknown>> {
    const args = SearchSchema.parse(input);
    const bound = this.binding(context);
    context.signal?.throwIfAborted();
    const terms = args.query.toLocaleLowerCase().split(/\s+/u);
    const definitions = (await this.definitions(context))
      .filter(
        (definition) =>
          !["search_tools", "call_tool"].includes(definition.name) &&
          terms.every((term) =>
            `${definition.name} ${definition.description}`.toLocaleLowerCase().includes(term),
          ),
      )
      .sort(
        (left, right) =>
          Number(right.name === args.query) - Number(left.name === args.query) ||
          left.name.localeCompare(right.name),
      )
      .slice(0, args.limit);
    const grants = Object.fromEntries(
      await Promise.all(
        definitions.map(async (definition) => [
          definition.name,
          await toolDefinitionDigest(definition),
        ]),
      ),
    );
    context.signal?.throwIfAborted();
    await this.database.transaction("rw", this.database.globalState, async () => {
      const stored = DiscoverySchema.safeParse(
        (await this.database.globalState.get(bound.key))?.value,
      );
      const prior =
        stored.success && stored.data.binding === bound.binding ? stored.data.definitions : {};
      await this.database.globalState.put({
        key: bound.key,
        value: { binding: bound.binding, definitions: { ...prior, ...grants } },
        updatedAt: Date.now(),
      });
    });
    return {
      ok: true,
      tools: definitions,
      count: definitions.length,
      instruction: "按完整参数定义调用 call_tool；审批、权限与取消规则仍按真实目标工具执行。",
    };
  }

  async resolve(
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<{ name: string; arguments: Record<string, unknown> }> {
    const args = CallSchema.parse(input);
    const bound = this.binding(context);
    const stored = DiscoverySchema.safeParse(
      (await this.database.globalState.get(bound.key))?.value,
    );
    if (
      !stored.success ||
      stored.data.binding !== bound.binding ||
      !stored.data.definitions[args.name]
    )
      throw domainError(
        "PERMISSION_DENIED",
        "先在本次运行和当前文档中通过 search_tools 发现目标工具",
      );
    const definition = (await this.definitions(context)).find((item) => item.name === args.name);
    if (
      !definition ||
      ["call_tool", "search_tools"].includes(args.name) ||
      stored.data.definitions[args.name] !== (await toolDefinitionDigest(definition))
    )
      throw domainError("STALE_TOOL_DEFINITION", "发现后工具定义或权限已变化，请重新 search_tools");
    context.signal?.throwIfAborted();
    return args;
  }
}

export function registerToolDiscovery(
  registry: ToolRegistry,
  service?: ToolDiscoveryService,
): ToolRegistry {
  registry.register(
    defineTool(
      "search_tools",
      "搜索当前运行可用工具并读取完整定义；发现绑定运行和文档，下一步用 call_tool 调用。",
      objectParameters(
        { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 5 } },
        ["query"],
      ),
      {
        ...capability,
        permissions: [],
        runtime: { outputTrust: "generated-data", timeoutMs: 30000, surfaces: ["agent"] },
      },
    ),
    async (call, context) => {
      if (!service) throw domainError("INVALID_CONFIGURATION", "工具发现服务不可用");
      return { observation: JSON.stringify(await service.search(call.arguments, context)) };
    },
  );
  return registry.register(
    defineTool(
      "call_tool",
      "调用本次运行和当前文档中已通过 search_tools 发现的工具；参数、权限、审批和恢复按实际目标工具执行。",
      objectParameters({ name: { type: "string" }, arguments: { type: "object" } }, [
        "name",
        "arguments",
      ]),
      {
        ...capability,
        permissions: [],
        runtime: { outputTrust: "generated-data", timeoutMs: 30000, surfaces: ["agent"] },
      },
    ),
    async () => {
      throw domainError(
        "PERMISSION_DENIED",
        "工具尚未通过当前运行的发现与版本检查，请重新 search_tools",
      );
    },
  );
}
