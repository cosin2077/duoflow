import { type BrowserTabSummary, domainError } from "@duoflow/contracts";
import { z } from "zod";
import {
  describeDiscriminatedActionRequirements,
  parseDiscriminatedActionInput,
  schemaPropertyKeySet,
  stripInactiveActionKeys,
} from "../agent/action-schema";
import { defineTool, objectParameters } from "../agent/tool-definition";
import type { ToolRegistry } from "../tools/registry";
import { assertOpenableUrl } from "./controller";

interface BrowserControlToolController {
  list(input: { windowId?: number }): Promise<BrowserTabSummary[]>;
  open(input: { url?: string; active?: boolean; windowId?: number }): Promise<unknown>;
  activate(tabId: number): Promise<unknown>;
  update(tabId: number, input: { pinned?: boolean; muted?: boolean }): Promise<unknown>;
  reload(tabId: number, bypassCache?: boolean): Promise<void>;
  duplicate(tabId: number): Promise<unknown>;
  move(tabIds: number[], input: { windowId?: number; index: number }): Promise<unknown>;
  group(tabIds: number[], input?: { title?: string; color?: string }): Promise<number>;
  ungroup(tabIds: number[]): Promise<void>;
  discard(tabId: number): Promise<unknown>;
  close(tabIds: number[]): Promise<{ closed: number[]; vanished: number[] }>;
  captureVisible(windowId: number): Promise<{ dataUrl: string }>;
}

interface StoredCapture {
  artifactId: string;
  size: number;
}

const TabIdSchema = z.number().int().nonnegative();
const TabIdsSchema = z
  .array(TabIdSchema)
  .min(1)
  .max(50)
  .transform((ids) => [...new Set(ids)]);
const ListSchema = z.object({ window_id: TabIdSchema.optional() }).strict();
const OpenSchema = z
  .object({
    url: z.url().optional(),
    active: z.boolean().default(false),
    window_id: TabIdSchema.optional(),
  })
  .strict();
const UpdateSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("activate"), tab_id: TabIdSchema }).strict(),
  z
    .object({
      action: z.literal("reload"),
      tab_id: TabIdSchema,
      bypass_cache: z.boolean().default(false),
    })
    .strict(),
  z.object({ action: z.literal("duplicate"), tab_id: TabIdSchema }).strict(),
  z.object({ action: z.literal("discard"), tab_id: TabIdSchema }).strict(),
  z.object({ action: z.enum(["pin", "mute"]), tab_id: TabIdSchema, value: z.boolean() }).strict(),
  z
    .object({
      action: z.literal("move"),
      tab_ids: TabIdsSchema,
      window_id: TabIdSchema.optional(),
      index: z.number().int().min(-1),
    })
    .strict(),
]);
const GroupSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("group"),
      tab_ids: TabIdsSchema,
      title: z.string().trim().max(128).optional(),
      color: z
        .enum(["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"])
        .optional(),
    })
    .strict(),
  z.object({ action: z.literal("ungroup"), tab_ids: TabIdsSchema }).strict(),
]);
const CloseSchema = z.object({ tab_ids: TabIdsSchema }).strict();
const CaptureSchema = z.object({ window_id: TabIdSchema }).strict();

const updateActionRequirementsDescription = describeDiscriminatedActionRequirements(UpdateSchema, {
  tab_ids: "tab_ids（或单标签别名 tab_id）",
});

const updateParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: ["activate", "reload", "duplicate", "discard", "pin", "mute", "move"],
      description: `操作类型（必填参数组：${updateActionRequirementsDescription}）`,
    },
    tab_id: {
      type: "integer",
      minimum: 0,
      description:
        "目标单标签页 ID（activate/reload/duplicate/discard/pin/mute 必填；move 也可作为单标签别名）",
    },
    tab_ids: {
      type: "array",
      items: { type: "integer", minimum: 0 },
      minItems: 1,
      maxItems: 50,
      description:
        "目标标签页 ID 列表（move 必填，也可传 tab_id；其他单标签动作传单元素数组时自动归一为 tab_id）",
    },
    value: { type: "boolean", description: "pin/mute 的目标布尔状态（pin/mute 必填）" },
    bypass_cache: {
      type: "boolean",
      default: false,
      description: "仅 reload 可选：是否跳过缓存强制刷新",
    },
    window_id: {
      type: "integer",
      minimum: 0,
      description: "仅 move 可选：目标窗口 ID",
    },
    index: {
      type: "integer",
      minimum: -1,
      description: "move 必填：目标标签位置索引（-1 表示移至窗口末尾）",
    },
  },
  ["action"],
);
const updateDeclaredKeys = schemaPropertyKeySet(updateParameters);
const groupActionRequirementsDescription = describeDiscriminatedActionRequirements(GroupSchema, {
  tab_ids: "tab_ids（或单标签别名 tab_id）",
});

const groupParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: ["group", "ungroup"],
      description: `分组操作（${groupActionRequirementsDescription}）`,
    },
    tab_ids: {
      type: "array",
      items: { type: "integer", minimum: 0 },
      minItems: 1,
      maxItems: 50,
      description: "要分组或取消分组的标签页 ID 列表",
    },
    title: { type: "string", maxLength: 128, description: "仅 group 可选：分组标题" },
    color: {
      type: "string",
      enum: ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"],
      description: "仅 group 可选：分组颜色",
    },
  },
  ["action", "tab_ids"],
);
const groupDeclaredKeys = schemaPropertyKeySet(groupParameters);

function normalizeUpdateArguments(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  if (next.action === "move") {
    if (next.tab_ids === undefined && typeof next.tab_id === "number") {
      next.tab_ids = [next.tab_id];
      delete next.tab_id;
    }
  } else if (
    next.tab_id === undefined &&
    Array.isArray(next.tab_ids) &&
    next.tab_ids.length === 1 &&
    typeof next.tab_ids[0] === "number"
  ) {
    next.tab_id = next.tab_ids[0];
    delete next.tab_ids;
  }
  return stripInactiveActionKeys(next, UpdateSchema, updateDeclaredKeys) as Record<string, unknown>;
}

function normalizeGroupArguments(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  if (next.tab_ids === undefined && typeof next.tab_id === "number") {
    next.tab_ids = [next.tab_id];
    delete next.tab_id;
  }
  return stripInactiveActionKeys(next, GroupSchema, groupDeclaredKeys) as Record<string, unknown>;
}

export const BROWSER_TABS_CLOSE_TOOL_NAME = "browser_tabs_close" as const;

const browserRead = {
  scope: "browser",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: ["tabs"],
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent", "page-ui"] },
} as const;
const browserWrite = {
  scope: "browser",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "never",
  permissions: ["tabs"],
  runtime: { outputTrust: "trusted-status", timeoutMs: 60_000, surfaces: ["agent", "page-ui"] },
} as const;

export function registerBrowserControlTools(
  registry: ToolRegistry,
  controller: BrowserControlToolController,
  storeCapture?: (dataUrl: string) => Promise<StoredCapture>,
): ToolRegistry {
  return registry
    .register(
      defineTool(
        "browser_tabs_list",
        "列出浏览器标签页；返回稳定 tab/window/group ID 与可注入、受保护、扩展或文件目标分类",
        objectParameters({ window_id: { type: "integer", minimum: 0 } }),
        browserRead,
      ),
      async (call) => {
        const input = ListSchema.parse(call.arguments);
        const tabs = await controller.list(
          input.window_id === undefined ? {} : { windowId: input.window_id },
        );
        return { observation: JSON.stringify({ tabs }) };
      },
    )
    .register(
      defineTool(
        "browser_tab_open",
        "原生打开 HTTP(S) 网页或本地 file:// 文件；不支持受保护浏览器页面、扩展页、javascript: 或 data: 地址。默认 active=false 在后台静默打开，不抢占用户当前浏览焦点（仅用户明确要求切到前台查看时才传 active=true）。注意：若当前会话尚未绑定网页，打开普通 HTTP(S) 网页后会自动后台绑定并解锁页面工具；若已绑定其他网页，新开标签页不会自动改变当前绑定目标，如需切换操作目标请调用 switch_tab({ tab_id })（默认后台静默绑定，不抢焦点）；如需后台并行派发独立子任务则用 open_tab，跨源请求请直接用 fetch_url",
        objectParameters({
          url: { type: "string" },
          active: {
            type: "boolean",
            default: false,
            description:
              "是否立即切到前台（默认 false，后台静默打开不抢占用户当前焦点；仅用户明确要求展示时传 true）",
          },
          window_id: { type: "integer", minimum: 0 },
        }),
        browserWrite,
      ),
      async (call) => {
        const input = OpenSchema.parse(call.arguments);
        // Reject here so the model gets the explicit PROTECTED_TARGET reason before any tab
        // exists; BrowserController.open enforces the same rule for every other caller.
        if (input.url !== undefined) assertOpenableUrl(input.url);
        const tab = await controller.open({
          ...(input.url === undefined ? {} : { url: input.url }),
          active: input.active,
          ...(input.window_id === undefined ? {} : { windowId: input.window_id }),
        });
        return { observation: JSON.stringify({ tab }) };
      },
    )
    .register(
      defineTool(
        "browser_tab_update",
        `激活、刷新、复制、移动、固定、静音或丢弃精确标签页（${updateActionRequirementsDescription}）。注意：action="activate" 仅将标签页切到用户前台展示（会抢占用户当前焦点）且不会改变 Agent 绑定的操作目标；如只是为了后台读取或操作该标签页，请使用 switch_tab 而不要调用 activate`,
        updateParameters,
        browserWrite,
      ),
      async (call) => {
        const input = parseDiscriminatedActionInput(
          UpdateSchema,
          normalizeUpdateArguments(call.arguments),
          updateDeclaredKeys,
        );
        switch (input.action) {
          case "activate":
            return {
              observation: JSON.stringify({ tab: await controller.activate(input.tab_id) }),
            };
          case "reload":
            await controller.reload(input.tab_id, input.bypass_cache);
            return { observation: JSON.stringify({ reloaded: input.tab_id }) };
          case "duplicate":
            return {
              observation: JSON.stringify({ tab: await controller.duplicate(input.tab_id) }),
            };
          case "discard":
            return { observation: JSON.stringify({ tab: await controller.discard(input.tab_id) }) };
          case "pin":
            return {
              observation: JSON.stringify({
                tab: await controller.update(input.tab_id, { pinned: input.value }),
              }),
            };
          case "mute":
            return {
              observation: JSON.stringify({
                tab: await controller.update(input.tab_id, { muted: input.value }),
              }),
            };
          case "move":
            return {
              observation: JSON.stringify({
                tabs: await controller.move(input.tab_ids, {
                  ...(input.window_id === undefined ? {} : { windowId: input.window_id }),
                  index: input.index,
                }),
              }),
            };
        }
      },
      undefined,
      undefined,
      (call) => {
        parseDiscriminatedActionInput(
          UpdateSchema,
          normalizeUpdateArguments(call.arguments),
          updateDeclaredKeys,
        );
      },
      undefined,
      normalizeUpdateArguments,
    )
    .register(
      defineTool(
        "browser_tab_group",
        "创建、命名、着色或取消浏览器标签页分组",
        groupParameters,
        browserWrite,
      ),
      async (call) => {
        const input = parseDiscriminatedActionInput(
          GroupSchema,
          normalizeGroupArguments(call.arguments),
          groupDeclaredKeys,
        );
        if (input.action === "ungroup") {
          await controller.ungroup(input.tab_ids);
          return { observation: JSON.stringify({ ungrouped: input.tab_ids }) };
        }
        const groupId = await controller.group(input.tab_ids, {
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.color === undefined ? {} : { color: input.color }),
        });
        return { observation: JSON.stringify({ groupId, tabIds: input.tab_ids }) };
      },
      undefined,
      undefined,
      (call) => {
        parseDiscriminatedActionInput(
          GroupSchema,
          normalizeGroupArguments(call.arguments),
          groupDeclaredKeys,
        );
      },
      undefined,
      normalizeGroupArguments,
    )
    .register(
      defineTool(
        BROWSER_TABS_CLOSE_TOOL_NAME,
        "关闭预先解析出的精确标签页 ID 集合；返回已关闭和执行前已消失的 ID。不能关闭当前任务正在绑定的标签页（关闭会导致任务中止），如需关闭请先调用 switch_tab 切换到其他存活标签页",
        objectParameters(
          {
            tab_ids: {
              type: "array",
              items: { type: "integer", minimum: 0 },
              minItems: 1,
              maxItems: 50,
            },
          },
          ["tab_ids"],
        ),
        {
          scope: "browser",
          effect: "external-write",
          risk: "high",
          executor: "background",
          replay: "never",
          permissions: ["tabs"],
          runtime: {
            outputTrust: "trusted-status",
            timeoutMs: 60_000,
            surfaces: ["agent", "page-ui"],
          },
        },
      ),
      async (call) => ({
        observation: JSON.stringify(
          await controller.close(CloseSchema.parse(call.arguments).tab_ids),
        ),
      }),
    )
    .register(
      defineTool(
        "browser_capture_visible",
        "截图指定窗口当前可见标签页并保存为图片 Artifact，不把 base64 放入模型上下文",
        objectParameters({ window_id: { type: "integer", minimum: 0 } }, ["window_id"]),
        browserRead,
      ),
      async (call) => {
        const capture = await controller.captureVisible(
          CaptureSchema.parse(call.arguments).window_id,
        );
        if (!storeCapture) throw domainError("INVALID_CONFIGURATION", "截图 Artifact 存储不可用");
        const stored = await storeCapture(capture.dataUrl);
        return {
          observation: JSON.stringify({
            captured: true,
            artifactId: stored.artifactId,
            size: stored.size,
          }),
          artifactIds: [stored.artifactId],
          modelArtifactIds: [stored.artifactId],
        };
      },
    );
}
