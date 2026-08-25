import { domainError, type PageTarget } from "@web-assist/contracts";
import { z } from "zod";

import { UiNodeSpecSchema } from "../page-control/types";
import type { ToolRegistry } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import { defineTool, objectParameters } from "./tool-definition";

const modificationCapability = {
  scope: "page",
  effect: "reversible-write",
  risk: "high",
  executor: "content",
  replay: "reconcile",
  permissions: [],
} as const;
const IndexedSchema = z
  .object({ index: z.number().int().positive(), revision: z.number().int().positive() })
  .strict();
const AddSchema = z
  .object({
    parentIndex: z.number().int().positive().optional(),
    revision: z.number().int().positive(),
    position: z.enum(["append", "prepend", "before", "after"]).default("append"),
    tag: z.enum([
      "article",
      "aside",
      "button",
      "div",
      "input",
      "label",
      "li",
      "p",
      "section",
      "span",
      "ul",
    ]),
    text: z.string().max(50_000).default(""),
    attributes: z.record(z.string(), z.string()).default({}),
  })
  .strict();
const StyleSchema = IndexedSchema.extend({
  styles: z.record(z.string(), z.string()).refine((value) => Object.keys(value).length > 0),
}).strict();
const CssSchema = z.object({ css: z.string().min(1).max(200_000) }).strict();
const UiSchema = z
  .object({
    spec: UiNodeSpecSchema,
    anchorIndex: z.number().int().positive().optional(),
    anchorSelector: z.string().trim().min(1).max(4_000).optional(),
    revision: z.number().int().positive().optional(),
    position: z.enum(["append", "prepend", "before", "after"]).default("append"),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.anchorIndex !== undefined && input.revision === undefined) {
      context.addIssue({
        code: "custom",
        path: ["revision"],
        message: "Anchor index requires revision",
      });
    }
    if (input.anchorIndex !== undefined && input.anchorSelector !== undefined) {
      context.addIssue({ code: "custom", message: "Use either anchor index or selector" });
    }
  });

function requireTarget(target: PageTarget | undefined): PageTarget & { documentId: string } {
  if (!target?.documentId) throw domainError("STALE_TARGET", "The target document is not bound");
  return { ...target, documentId: target.documentId };
}

export function registerPageModificationTools(
  registry: ToolRegistry,
  send: PageCommandSender,
  isEnabled: () => Promise<boolean>,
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
        "向页面安全地添加结构化元素",
        objectParameters(
          {
            parentIndex: { type: "integer", minimum: 1 },
            revision: { type: "integer", minimum: 1 },
            position: { type: "string", enum: ["append", "prepend", "before", "after"] },
            tag: { type: "string" },
            text: { type: "string" },
            attributes: { type: "object", additionalProperties: { type: "string" } },
          },
          ["revision", "tag"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        const { tag, text, attributes, ...args } = AddSchema.parse(call.arguments);
        const result = await send(requireTarget(context.target), {
          type: "addElement",
          ...args,
          element: { tag, text, attributes },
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
          { index: { type: "integer", minimum: 1 }, revision: { type: "integer", minimum: 1 } },
          ["index", "revision"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        return {
          observation: JSON.stringify(
            await send(requireTarget(context.target), {
              type: "removeElement",
              ...IndexedSchema.parse(call.arguments),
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
            index: { type: "integer", minimum: 1 },
            revision: { type: "integer", minimum: 1 },
            styles: { type: "object", additionalProperties: { type: "string" } },
          },
          ["index", "revision", "styles"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        return {
          observation: JSON.stringify(
            await send(requireTarget(context.target), {
              type: "setStyle",
              ...StyleSchema.parse(call.arguments),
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
        "在页面中创建可回滚的结构化 UI 树，事件只能执行白名单动作",
        objectParameters(
          {
            spec: {
              type: "object",
              description:
                "UI 树：tag、id/class/text/value、style、attrs、on 和 children；on 动作支持 navigate/open_url/scroll_to/set_text/notify/copy/ask_agent/run_tool",
            },
            anchorIndex: { type: "integer", minimum: 1 },
            anchorSelector: { type: "string", maxLength: 4_000 },
            revision: { type: "integer", minimum: 1 },
            position: { type: "string", enum: ["append", "prepend", "before", "after"] },
          },
          ["spec"],
        ),
        modificationCapability,
      ),
      async (call, context) => {
        await requireEnabled();
        return {
          observation: JSON.stringify(
            await send(requireTarget(context.target), {
              type: "createUi",
              ...UiSchema.parse(call.arguments),
              ownerId: call.runId,
            }),
          ),
        };
      },
    );
}
