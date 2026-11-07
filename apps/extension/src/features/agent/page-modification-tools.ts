import {
  ConversationIdSchema,
  domainError,
  type PageTarget,
  type ToolDefinition,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { z } from "zod";

import { type UiNodeSpec, UiNodeSpecSchema } from "../page-control/types";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import { defineTool, objectParameters } from "./tool-definition";

const modificationCapability = {
  scope: "page",
  effect: "reversible-write",
  risk: "high",
  executor: "content",
  replay: "reconcile",
  permissions: [],
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent", "page-ui"] },
} as const;
const IndexedSchema = z
  .object({ idx: z.number().int().positive(), revision: z.number().int().positive().optional() })
  .strict();
const AddSchema = z
  .object({
    html: z.string().trim().min(1).max(200_000),
    anchor: z.string().trim().max(4_000).optional(),
    revision: z.number().int().positive().optional(),
    position: z.enum(["append", "prepend", "before", "after"]).default("append"),
  })
  .strict();
const StyleSchema = IndexedSchema.extend({
  prop: z.string().trim().min(1).max(100),
  value: z.string().max(10_000),
}).strict();
const CssSchema = z.object({ css: z.string().min(1).max(200_000) }).strict();
const UiSchema = z
  .object({
    spec: UiNodeSpecSchema,
    anchor: z.string().trim().max(4_000).optional(),
    revision: z.number().int().positive().optional(),
    position: z.enum(["append", "prepend", "before", "after"]).default("append"),
  })
  .strict();

function anchorFields(anchor: string | undefined): {
  anchorIndex?: number;
  anchorSelector?: string;
} {
  if (!anchor) return {};
  return /^\d+$/u.test(anchor) ? { anchorIndex: Number(anchor) } : { anchorSelector: anchor };
}

function requireTarget(target: PageTarget | undefined): PageTarget & { documentId: string } {
  if (!target?.documentId) throw domainError("STALE_TARGET", "The target document is not bound");
  return { ...target, documentId: target.documentId };
}

export async function bindUiToolDefinitions(
  input: UiNodeSpec,
  resolveDefinition: (name: string) => Promise<ToolDefinition | undefined>,
): Promise<UiNodeSpec> {
  const spec = UiNodeSpecSchema.parse(input);
  const actions = await Promise.all(
    Object.entries(spec.on ?? {}).map(async ([event, action]) => {
      if (action.type !== "run_tool") return [event, action] as const;
      const definition = await resolveDefinition(action.name);
      if (!definition) throw domainError("NOT_FOUND", `UI tool is not registered: ${action.name}`);
      if (!definition.runtime.surfaces.includes("page-ui")) {
        throw domainError("PERMISSION_DENIED", `Tool is unavailable to page UI: ${action.name}`);
      }
      return [
        event,
        { ...action, definitionDigest: await toolDefinitionDigest(definition) },
      ] as const;
    }),
  );
  return UiNodeSpecSchema.parse({
    ...spec,
    ...(actions.length === 0 ? {} : { on: Object.fromEntries(actions) }),
    ...(spec.children === undefined
      ? {}
      : {
          children: await Promise.all(
            spec.children.map((child) => bindUiToolDefinitions(child, resolveDefinition)),
          ),
        }),
  });
}

export function registerPageModificationTools(
  registry: ToolRegistry,
  send: PageCommandSender,
  isEnabled: () => Promise<boolean>,
  resolveUiToolDefinition: (
    name: string,
    context: ToolExecutionContext,
  ) => Promise<ToolDefinition | undefined>,
): ToolRegistry {
  const requireEnabled = async () => {
    if (!(await isEnabled())) {
      throw domainError("PERMISSION_DENIED", "DOM editing tools are disabled in settings");
    }
  };
  return registry
    .register(
      defineTool(
        "add_element",
        "解析并净化 HTML 后向页面添加可回滚元素",
        objectParameters(
          {
            html: { type: "string", minLength: 1, maxLength: 200_000 },
            anchor: { type: "string", maxLength: 4_000 },
            revision: { type: "integer", minimum: 1 },
            position: { type: "string", enum: ["append", "prepend", "before", "after"] },
          },
          ["html"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        const input = AddSchema.parse(call.arguments);
        const result = await send(requireTarget(context.target), {
          type: "addHtml",
          html: input.html,
          ...anchorFields(input.anchor),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          position: input.position,
          ownerId: call.runId,
        });
        return { observation: JSON.stringify(result) };
      },
    )
    .register(
      defineTool(
        "remove_element",
        "移除快照元素，并允许在运行结束时恢复",
        objectParameters(
          { idx: { type: "integer", minimum: 1 }, revision: { type: "integer", minimum: 1 } },
          ["idx"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        const input = IndexedSchema.parse(call.arguments);
        return {
          observation: JSON.stringify(
            await send(requireTarget(context.target), {
              type: "removeElement",
              index: input.idx,
              ...(input.revision === undefined ? {} : { revision: input.revision }),
              ownerId: call.runId,
            }),
          ),
        };
      },
    )
    .register(
      defineTool(
        "set_style",
        "为快照元素设置受限的内联样式",
        objectParameters(
          {
            idx: { type: "integer", minimum: 1 },
            revision: { type: "integer", minimum: 1 },
            prop: { type: "string" },
            value: { type: "string" },
          },
          ["idx", "prop", "value"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        const input = StyleSchema.parse(call.arguments);
        return {
          observation: JSON.stringify(
            await send(requireTarget(context.target), {
              type: "setStyle",
              index: input.idx,
              ...(input.revision === undefined ? {} : { revision: input.revision }),
              styles: { [input.prop]: input.value },
              ownerId: call.runId,
            }),
          ),
        };
      },
    )
    .register(
      defineTool(
        "inject_css",
        "向当前文档注入可回滚的受限 CSS",
        objectParameters({ css: { type: "string", minLength: 1, maxLength: 200_000 } }, ["css"]),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        return {
          observation: JSON.stringify(
            await send(requireTarget(context.target), {
              type: "injectCss",
              ...CssSchema.parse(call.arguments),
              ownerId: call.runId,
            }),
          ),
        };
      },
    )
    .register(
      defineTool(
        "create_ui",
        "仅用于用户明确要求向宿主网页插入可回滚的结构化 UI 树，事件只能执行白名单动作；对话内卡片/Tab/按钮使用 render_ui，收集参数使用 ask_user",
        objectParameters(
          {
            spec: {
              type: "object",
              description:
                "UI 树：tag、id/class/text/value、style、attrs、on 和 children；on 动作支持 navigate/open_url/scroll_to/set_text/notify/copy/ask_agent/run_tool",
            },
            anchor: { type: "string", maxLength: 4_000 },
            revision: { type: "integer", minimum: 1 },
            position: { type: "string", enum: ["append", "prepend", "before", "after"] },
          },
          ["spec"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        const input = UiSchema.parse(call.arguments);
        return {
          observation: JSON.stringify(
            await send(requireTarget(context.target), {
              type: "createUi",
              ...anchorFields(input.anchor),
              ...(input.revision === undefined ? {} : { revision: input.revision }),
              position: input.position,
              ...(context.conversationId === undefined
                ? {}
                : { ownerConversationId: ConversationIdSchema.parse(context.conversationId) }),
              ownerRunId: call.runId,
              spec: await bindUiToolDefinitions(input.spec, (name) =>
                resolveUiToolDefinition(name, context),
              ),
              ownerId: call.runId,
            }),
          ),
        };
      },
    );
}
