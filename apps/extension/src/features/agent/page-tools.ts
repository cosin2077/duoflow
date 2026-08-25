import { domainError, type PageTarget, type RunId } from "@web-assist/contracts";
import { z } from "zod";

import type { PageCommand } from "../page-control/types";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, emptyParameters, objectParameters } from "./tool-definition";

export type PageCommandSender = (target: PageTarget, command: PageCommand) => Promise<unknown>;

export interface BrowserNavigationExecutor {
  navigateRun(runId: RunId, url: string): Promise<unknown>;
  openRunTab(runId: RunId, url: string): Promise<unknown>;
  goBack(runId: RunId): Promise<unknown>;
  waitForDocument(runId: RunId): Promise<unknown>;
}

const contentRead = {
  scope: "page",
  effect: "read",
  risk: "low",
  executor: "content",
  replay: "safe",
  permissions: [],
} as const;
const contentWrite = {
  scope: "page",
  effect: "reversible-write",
  risk: "medium",
  executor: "content",
  replay: "reconcile",
  permissions: [],
} as const;
const sensitivePageWrite = {
  scope: "page",
  effect: "external-write",
  risk: "high",
  executor: "content",
  replay: "never",
  permissions: [],
} as const;
const browserWrite = {
  scope: "browser",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: ["tabs"],
} as const;

const IndexedSchema = z
  .object({ index: z.number().int().positive(), revision: z.number().int().positive() })
  .strict();
const InputSchema = IndexedSchema.extend({ value: z.string().max(200_000) }).strict();
const ModifierSchema = z.enum(["shift", "ctrl", "alt", "meta"]);
const ClickSchema = IndexedSchema.extend({
  button: z.enum(["left", "right", "middle"]).default("left"),
  clickCount: z.number().int().min(1).max(3).default(1),
  modifiers: z.array(ModifierSchema).max(4).default([]),
}).strict();
const PressKeySchema = IndexedSchema.extend({
  key: z.string().min(1).max(64),
  modifiers: z.array(ModifierSchema).max(4).default([]),
}).strict();
const SelectSchema = IndexedSchema.extend({ values: z.array(z.string()).min(1).max(100) }).strict();
const CheckSchema = IndexedSchema.extend({ checked: z.boolean().optional() }).strict();
const DragSchema = z
  .object({
    sourceIndex: z.number().int().positive(),
    targetIndex: z.number().int().positive().optional(),
    revision: z.number().int().positive(),
    deltaX: z.number().finite().default(0),
    deltaY: z.number().finite().default(0),
    mode: z.enum(["html5", "mouse"]).default("html5"),
  })
  .strict()
  .refine(
    ({ targetIndex, deltaX, deltaY }) => targetIndex !== undefined || deltaX !== 0 || deltaY !== 0,
    "A drag target or non-zero offset is required",
  );
const UploadSchema = IndexedSchema.extend({
  files: z
    .array(
      z
        .object({
          name: z.string().min(1).max(255),
          mimeType: z.string().min(1).max(255),
          base64: z.string().min(1).max(20_000_000),
        })
        .strict(),
    )
    .min(1)
    .max(20),
}).strict();
const ScrollSchema = z
  .object({
    index: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    direction: z.enum(["up", "down", "top", "bottom"]).optional(),
    x: z.number().finite().default(0),
    y: z.number().finite().default(0),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.index === undefined) !== (value.revision === undefined)) {
      context.addIssue({ code: "custom", message: "index and revision must be provided together" });
    }
  });
const PageTextSchema = z
  .object({ maxChars: z.number().int().min(1).max(200_000).default(50_000) })
  .strict();
const WaitSchema = z.object({ milliseconds: z.number().int().min(0).max(30_000) }).strict();
const WaitForSchema = z
  .object({
    selector: z.string().trim().min(1).max(4_000),
    state: z.enum(["present", "gone", "visible", "hidden", "clickable"]).default("visible"),
    timeout: z.number().int().min(0).max(60_000).default(15_000),
    poll: z.number().int().min(10).max(2_000).default(300),
  })
  .strict();
const StorageSchema = z
  .object({
    area: z.enum(["cookie", "localStorage", "sessionStorage"]).default("localStorage"),
    action: z.enum(["list", "get", "set", "remove", "clear"]).default("list"),
    key: z.string().max(4_000).optional(),
    value: z.string().max(5_000_000).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (["get", "set", "remove"].includes(value.action) && !value.key) {
      context.addIssue({ code: "custom", path: ["key"], message: "A storage key is required" });
    }
  });
const UrlSchema = z
  .object({ url: z.url().refine((value) => /^https?:\/\//i.test(value), "HTTP(S) required") })
  .strict();

const indexedParameters = objectParameters(
  { index: { type: "integer", minimum: 1 }, revision: { type: "integer", minimum: 1 } },
  ["index", "revision"],
);

function requireTarget(target: PageTarget | undefined): PageTarget & { documentId: string } {
  if (!target?.documentId) throw domainError("STALE_TARGET", "The target document is not bound");
  return { ...target, documentId: target.documentId };
}

function observation(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

export function registerPageTools(
  registry: ToolRegistry,
  send: PageCommandSender,
  navigation: BrowserNavigationExecutor,
): ToolRegistry {
  const execute = async (
    context: { target?: PageTarget },
    command: PageCommand,
  ): Promise<{ observation: string }> => ({
    observation: observation(await send(requireTarget(context.target), command)),
  });

  registry
    .register(
      defineTool(
        "page_snapshot",
        "读取当前页面的可交互结构、标题和地址",
        emptyParameters,
        contentRead,
      ),
      async (_call, context) => execute(context, { type: "snapshot" }),
    )
    .register(
      defineTool(
        "click_element",
        "点击最新页面快照中的元素，支持左右键、双击和组合键",
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            button: { type: "string", enum: ["left", "right", "middle"], default: "left" },
            clickCount: { type: "integer", minimum: 1, maximum: 3, default: 1 },
            modifiers: {
              type: "array",
              items: { type: "string", enum: ["shift", "ctrl", "alt", "meta"] },
              maxItems: 4,
            },
          },
          ["index", "revision"],
        ),
        contentWrite,
      ),
      async (call, context) =>
        execute(context, { type: "click", ...ClickSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "input_text",
        "向非敏感输入控件写入文本",
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            value: { type: "string" },
          },
          ["index", "revision", "value"],
        ),
        contentWrite,
      ),
      async (call, context) =>
        execute(context, { type: "input", ...InputSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "press_key",
        "在快照元素上发送键盘按键",
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            key: { type: "string" },
            modifiers: {
              type: "array",
              items: { type: "string", enum: ["shift", "ctrl", "alt", "meta"] },
              maxItems: 4,
            },
          },
          ["index", "revision", "key"],
        ),
        contentWrite,
      ),
      async (call, context) =>
        execute(context, { type: "pressKey", ...PressKeySchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "select_option",
        "按 value 或可见文本选择下拉控件中的一个或多个选项",
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            values: { type: "array", items: { type: "string" }, minItems: 1 },
          },
          ["index", "revision", "values"],
        ),
        contentWrite,
      ),
      async (call, context) =>
        execute(context, { type: "selectOption", ...SelectSchema.parse(call.arguments) }),
    )
    .register(
      defineTool("hover_element", "悬停最新页面快照中的元素", indexedParameters, contentWrite),
      async (call, context) =>
        execute(context, { type: "hover", ...IndexedSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "check_element",
        "设置复选框或单选框状态",
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            checked: { type: "boolean" },
          },
          ["index", "revision"],
        ),
        contentWrite,
      ),
      async (call, context) =>
        execute(context, { type: "check", ...CheckSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "drag_element",
        "将快照元素拖到另一元素或相对偏移位置",
        objectParameters(
          {
            sourceIndex: { type: "integer", minimum: 1 },
            targetIndex: { type: "integer", minimum: 1 },
            revision: { type: "integer", minimum: 1 },
            deltaX: { type: "number", default: 0 },
            deltaY: { type: "number", default: 0 },
            mode: { type: "string", enum: ["html5", "mouse"], default: "html5" },
          },
          ["sourceIndex", "revision"],
        ),
        contentWrite,
      ),
      async (call, context) =>
        execute(context, { type: "drag", ...DragSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "upload_files",
        "把已提供的文件内容写入页面文件控件",
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            files: { type: "array", items: { type: "object" }, minItems: 1, maxItems: 20 },
          },
          ["index", "revision", "files"],
        ),
        { ...contentWrite, risk: "high" },
      ),
      async (call, context) =>
        execute(context, { type: "uploadFiles", ...UploadSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "scroll",
        "滚动页面或把快照元素滚动到视口内",
        objectParameters({
          index: { type: "integer", minimum: 1 },
          revision: { type: "integer", minimum: 1 },
          direction: { type: "string", enum: ["up", "down", "top", "bottom"] },
          x: { type: "number", default: 0 },
          y: { type: "number", default: 0 },
        }),
        contentWrite,
      ),
      async (call, context) =>
        execute(context, { type: "scroll", ...ScrollSchema.parse(call.arguments) }),
    )
    .register(
      defineTool("get_element_text", "读取快照元素的可见文本", indexedParameters, contentRead),
      async (call, context) =>
        execute(context, { type: "getElementText", ...IndexedSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "get_page_text",
        "读取页面正文并排除敏感字段和 Web Assist 界面",
        objectParameters({
          maxChars: { type: "integer", minimum: 1, maximum: 200_000, default: 50_000 },
        }),
        contentRead,
      ),
      async (call, context) =>
        execute(context, { type: "getPageText", ...PageTextSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "wait",
        "等待页面状态变化一段有限时间",
        objectParameters({ milliseconds: { type: "integer", minimum: 0, maximum: 30_000 } }, [
          "milliseconds",
        ]),
        contentRead,
      ),
      async (call) => {
        const { milliseconds } = WaitSchema.parse(call.arguments);
        await new Promise((resolve) => setTimeout(resolve, milliseconds));
        return { observation: `已等待 ${milliseconds} 毫秒` };
      },
    )
    .register(
      defineTool(
        "wait_for",
        "轮询等待 CSS 选择器对应元素出现、消失、可见、隐藏或可点击",
        objectParameters(
          {
            selector: { type: "string", maxLength: 4_000 },
            state: {
              type: "string",
              enum: ["present", "gone", "visible", "hidden", "clickable"],
              default: "visible",
            },
            timeout: { type: "integer", minimum: 0, maximum: 60_000, default: 15_000 },
            poll: { type: "integer", minimum: 10, maximum: 2_000, default: 300 },
          },
          ["selector"],
        ),
        contentRead,
      ),
      async (call, context) =>
        execute(context, { type: "waitFor", ...WaitForSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "storage",
        "读取或修改当前页面存储；cookie 读取仅返回名称，敏感 Storage 值会脱敏",
        objectParameters({
          area: {
            type: "string",
            enum: ["cookie", "localStorage", "sessionStorage"],
            default: "localStorage",
          },
          action: {
            type: "string",
            enum: ["list", "get", "set", "remove", "clear"],
            default: "list",
          },
          key: { type: "string", maxLength: 4_000 },
          value: { type: "string", maxLength: 5_000_000 },
        }),
        sensitivePageWrite,
      ),
      async (call, context) =>
        execute(context, { type: "storage", ...StorageSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "navigate",
        "在当前运行标签页导航到 HTTP(S) 地址并等待新文档",
        objectParameters({ url: { type: "string", format: "uri" } }, ["url"]),
        browserWrite,
      ),
      async (call) => {
        const { url } = UrlSchema.parse(call.arguments);
        await navigation.navigateRun(call.runId, url);
        await navigation.waitForDocument(call.runId);
        return { observation: `已导航到 ${url}` };
      },
    )
    .register(
      defineTool("go_back", "返回当前运行标签页的上一页并等待文档", emptyParameters, browserWrite),
      async (call) => {
        await navigation.goBack(call.runId);
        await navigation.waitForDocument(call.runId);
        return { observation: "已返回上一页" };
      },
    );
  return registry;
}
