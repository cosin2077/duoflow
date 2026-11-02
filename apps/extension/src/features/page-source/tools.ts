import { domainError } from "@web-assist/contracts";
import { z } from "zod";

import { defineTool, objectParameters } from "../agent/tool-definition";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { PageSourceWorkspaceApi } from "./source";

const SearchSchema = z
  .object({
    text: z.string().min(1).max(1_000),
    regex: z.boolean().default(false),
    kinds: z
      .array(z.enum(["dom", "html", "script", "stylesheet", "source-map", "response"]))
      .max(6)
      .optional(),
  })
  .strict();
const ReadSchema = z
  .object({
    resource_id: z.string().min(1),
    start_line: z.number().int().min(1).default(1),
    line_count: z.number().int().min(1).max(500).default(100),
  })
  .strict();
const ApplyOverlaySchema = z
  .object({
    kind: z.enum(["css", "javascript"]),
    code: z.string().min(1).max(500_000),
    persistent: z.boolean().default(false),
    url_pattern: z.string().min(1).max(4_000).optional(),
  })
  .strict();
const RemoveOverlaySchema = z.object({ id: z.string().min(1) }).strict();

function target(context: ToolExecutionContext) {
  if (!context.target?.documentId || !context.target.url) {
    throw domainError("STALE_TARGET", "The page source tool requires a bound document");
  }
  return context.target as typeof context.target & { documentId: string; url: string };
}

/** A bound target can still be a non-HTTP(S) URL, where new URL().origin is "null" or throws. */
function targetOrigin(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw domainError("UNSUPPORTED_PAGE", "The bound page URL is invalid");
  }
  if (parsed.origin === "null") {
    throw domainError("UNSUPPORTED_PAGE", "The bound page has no HTTP(S) origin");
  }
  return parsed.origin;
}

const sourceRead = {
  scope: "browser",
  effect: "read",
  risk: "medium",
  executor: "cdp",
  replay: "safe",
  permissions: ["debugger", "scripting", "tabs"],
  runtime: { outputTrust: "page", timeoutMs: 120_000, surfaces: ["agent", "page-ui"] },
} as const;
const sourceOverlayApply = {
  scope: "page",
  effect: "external-write",
  risk: "critical",
  executor: "background",
  replay: "never",
  permissions: ["scripting", "userScripts"],
  runtime: { outputTrust: "page", timeoutMs: 120_000, surfaces: ["agent", "page-ui"] },
} as const;
const sourceOverlayManage = {
  scope: "page",
  effect: "reversible-write",
  risk: "high",
  executor: "background",
  replay: "reconcile",
  permissions: ["scripting", "userScripts"],
  runtime: { outputTrust: "page", timeoutMs: 120_000, surfaces: ["agent", "page-ui"] },
} as const;

export function registerPageSourceTools(
  registry: ToolRegistry,
  workspace: Pick<
    PageSourceWorkspaceApi,
    "capture" | "search" | "read" | "list" | "applyOverlay" | "removeOverlay" | "listOverlays"
  >,
): ToolRegistry {
  return registry
    .register(
      defineTool(
        "page_source_capture",
        "采集当前文档的 DOM、HTML、脚本、样式和可取得响应并建立源码索引",
        objectParameters({}),
        sourceRead,
      ),
      async (_call, context) => {
        const current = target(context);
        const resources = await workspace.capture({
          tabId: current.tabId,
          documentId: current.documentId,
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return {
          observation: JSON.stringify({
            resources: resources.length,
            unavailable: resources.filter(({ availability }) => availability === "unavailable")
              .length,
            artifactIds: resources.flatMap(({ artifactId }) => (artifactId ? [artifactId] : [])),
          }),
        };
      },
    )
    .register(
      defineTool(
        "page_source_search",
        "搜索当前文档源码索引；最多返回 50 个命中，每个片段最多 2 KiB",
        objectParameters(
          {
            text: { type: "string", maxLength: 1000 },
            regex: { type: "boolean", default: false },
            kinds: {
              type: "array",
              items: {
                type: "string",
                enum: ["dom", "html", "script", "stylesheet", "source-map", "response"],
              },
              maxItems: 6,
            },
          },
          ["text"],
        ),
        sourceRead,
      ),
      async (call, context) => {
        const current = target(context);
        const input = SearchSchema.parse(call.arguments);
        const hits = await workspace.search({
          tabId: current.tabId,
          documentId: current.documentId,
          text: input.text,
          regex: input.regex,
          limit: 50,
          ...(input.kinds ? { kinds: input.kinds } : {}),
        });
        return { observation: JSON.stringify({ hits }) };
      },
    )
    .register(
      defineTool(
        "page_source_read",
        "按行窗口读取单个源码资源，不返回整个源码库",
        objectParameters(
          {
            resource_id: { type: "string" },
            start_line: { type: "integer", minimum: 1, default: 1 },
            line_count: { type: "integer", minimum: 1, maximum: 500, default: 100 },
          },
          ["resource_id"],
        ),
        sourceRead,
      ),
      async (call, context) => {
        const current = target(context);
        const input = ReadSchema.parse(call.arguments);
        const resources = await workspace.list({
          tabId: current.tabId,
          documentId: current.documentId,
        });
        if (!resources.some(({ id }) => id === input.resource_id)) {
          throw domainError(
            "STALE_TARGET",
            "Page source resource does not belong to the bound document",
          );
        }
        return {
          observation: JSON.stringify(
            await workspace.read({
              resourceId: input.resource_id,
              startLine: input.start_line,
              lineCount: input.line_count,
              maxBytes: 16 * 1024,
            }),
          ),
        };
      },
    )
    .register(
      defineTool(
        "page_source_overlay_apply",
        "对当前文档应用 CSS 或 JavaScript Overlay；任意 JavaScript 执行不可回滚，持久脚本需要 Chrome User Scripts",
        objectParameters(
          {
            kind: { type: "string", enum: ["css", "javascript"] },
            code: { type: "string", maxLength: 500000 },
            persistent: { type: "boolean", default: false },
            url_pattern: { type: "string", maxLength: 4000 },
          },
          ["kind", "code"],
        ),
        sourceOverlayApply,
      ),
      async (call, context) => {
        const current = target(context);
        const input = ApplyOverlaySchema.parse(call.arguments);
        const overlay = await workspace.applyOverlay({
          tabId: current.tabId,
          documentId: current.documentId,
          url: current.url,
          kind: input.kind,
          code: input.code,
          persistent: input.persistent,
          ...(input.url_pattern ? { urlPattern: input.url_pattern } : {}),
        });
        return { observation: JSON.stringify({ overlay }) };
      },
    )
    .register(
      defineTool(
        "page_source_overlay_remove",
        "移除并回滚指定源码 Overlay",
        objectParameters({ id: { type: "string" } }, ["id"]),
        sourceOverlayManage,
      ),
      async (call, context) => {
        const current = target(context);
        const { id } = RemoveOverlaySchema.parse(call.arguments);
        const origin = targetOrigin(current.url);
        const overlay = (await workspace.listOverlays({ tabId: current.tabId, origin })).find(
          (candidate) => candidate.id === id,
        );
        if (
          !overlay ||
          overlay.tabId !== current.tabId ||
          overlay.origin !== origin ||
          (!overlay.persistent && overlay.documentId !== current.documentId)
        ) {
          throw domainError("PERMISSION_DENIED", "Overlay is outside the bound page scope");
        }
        return {
          observation: JSON.stringify({ removed: await workspace.removeOverlay(id) }),
        };
      },
    );
}
