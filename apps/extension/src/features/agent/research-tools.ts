import {
  AnnotationColorSchema,
  AnnotationIdSchema,
  domainError,
  TextQuoteAnchorSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import { redactNetworkUrl } from "../../content/network-observer";
import type { CreateArtifactInput } from "../artifacts/service";
import type { CdpLease } from "../page-control/cdp/controller";
import type { AnnotationService } from "../research/annotations";
import { ExtractRequestSchema, type SearchProvider, SearchQuerySchema } from "../search/provider";
import type { ToolRegistry } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import { defineTool, objectParameters } from "./tool-definition";

export interface ResearchToolDependencies {
  search: SearchProvider;
  annotations: Pick<AnnotationService, "create" | "list" | "remove" | "update">;
  fetch: typeof fetch;
  cdp: { acquire(tabId: number): Promise<Pick<CdpLease, "release" | "send">> };
  artifacts: { create(input: CreateArtifactInput): Promise<{ id: string }> };
  runSubAgent(input: { prompt: string; context?: string }, signal: AbortSignal): Promise<string>;
}

const backgroundRead = {
  scope: "network",
  effect: "read",
  risk: "medium",
  executor: "background",
  replay: "safe",
  permissions: ["<all_urls>"],
} as const;
const pageRead = {
  scope: "page",
  effect: "read",
  risk: "low",
  executor: "content",
  replay: "safe",
  permissions: [],
} as const;
const annotationWrite = {
  scope: "page",
  effect: "reversible-write",
  risk: "low",
  executor: "background",
  replay: "reconcile",
  permissions: [],
} as const;
const screenshotRead = {
  scope: "page",
  effect: "read",
  risk: "medium",
  executor: "cdp",
  replay: "safe",
  permissions: ["debugger"],
} as const;

const AnnotateSchema = z
  .object({
    anchor: TextQuoteAnchorSchema,
    color: AnnotationColorSchema,
    note: z.string().max(10_000).optional(),
  })
  .strict();
const ManageAnnotationsSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("delete"), id: AnnotationIdSchema }).strict(),
  z
    .object({
      action: z.literal("update"),
      id: AnnotationIdSchema,
      color: AnnotationColorSchema.optional(),
      note: z.string().max(10_000).optional(),
    })
    .strict(),
]);
const FetchSchema = z
  .object({ url: z.url(), maxChars: z.number().int().min(1).max(200_000).default(50_000) })
  .strict();
const ScreenshotSchema = z.object({ fullPage: z.boolean().default(false) }).strict();
const SubAgentSchema = z
  .object({ prompt: z.string().min(1).max(100_000), context: z.string().max(100_000).optional() })
  .strict();
const ScreenshotResultSchema = z.object({ data: z.string().min(1) }).passthrough();
const LayoutMetricsSchema = z
  .object({
    cssContentSize: z
      .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
      .passthrough()
      .optional(),
    contentSize: z
      .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
      .passthrough()
      .optional(),
  })
  .passthrough();

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function assertPublicUrl(input: string): URL {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw domainError("PERMISSION_DENIED", "Only public HTTP(S) URLs are allowed");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const privateIpv4 = /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname === "::1" ||
    hostname.startsWith("fc") ||
    hostname.startsWith("fd") ||
    hostname.startsWith("fe80:") ||
    privateIpv4.test(hostname)
  ) {
    throw domainError("PERMISSION_DENIED", "Local and private network URLs are not allowed");
  }
  return url;
}

function timeoutSignal(milliseconds = 20_000): AbortSignal {
  return AbortSignal.timeout(milliseconds);
}

export function registerResearchTools(
  registry: ToolRegistry,
  send: PageCommandSender,
  dependencies: ResearchToolDependencies,
): ToolRegistry {
  return registry
    .register(
      defineTool(
        "annotate",
        "在当前页面创建持久化文本批注",
        objectParameters(
          {
            anchor: { type: "object" },
            color: { type: "string", enum: ["yellow", "red", "blue", "green"] },
            note: { type: "string", maxLength: 10_000 },
          },
          ["anchor", "color"],
        ),
        annotationWrite,
      ),
      async (call, context) => {
        const input = AnnotateSchema.parse(call.arguments);
        const annotation = await dependencies.annotations.create({
          pageUrl: context.site,
          anchor: input.anchor,
          color: input.color,
          ...(input.note === undefined ? {} : { note: input.note }),
        });
        return { observation: JSON.stringify(annotation) };
      },
    )
    .register(
      defineTool(
        "manage_annotations",
        "列出、修改或删除当前页面批注",
        objectParameters(
          {
            action: { type: "string", enum: ["list", "update", "delete"] },
            id: { type: "string" },
            color: { type: "string", enum: ["yellow", "red", "blue", "green"] },
            note: { type: "string" },
          },
          ["action"],
        ),
        annotationWrite,
      ),
      async (call, context) => {
        const input = ManageAnnotationsSchema.parse(call.arguments);
        if (input.action === "list") {
          return { observation: JSON.stringify(await dependencies.annotations.list(context.site)) };
        }
        if (input.action === "delete") {
          await dependencies.annotations.remove(input.id);
          return { observation: `已删除批注 ${input.id}` };
        }
        const annotation = await dependencies.annotations.update(input.id, {
          ...(input.color === undefined ? {} : { color: input.color }),
          ...(input.note === undefined ? {} : { note: input.note }),
        });
        return { observation: JSON.stringify(annotation) };
      },
    )
    .register(
      defineTool(
        "web_search",
        "使用搜索服务检索公开网络信息",
        objectParameters(
          {
            query: { type: "string" },
            domain: { type: "string" },
            subDomain: { type: "string" },
            subDomainParams: { type: "object" },
            maxResults: { type: "integer", minimum: 1, maximum: 10 },
          },
          ["query"],
        ),
        backgroundRead,
      ),
      async (call) => ({
        observation: (
          await dependencies.search.search(SearchQuerySchema.parse(call.arguments), timeoutSignal())
        ).text,
      }),
    )
    .register(
      defineTool(
        "web_extract",
        "通过搜索服务提取公开网页正文",
        objectParameters({ url: { type: "string", format: "uri" } }, ["url"]),
        backgroundRead,
      ),
      async (call) => {
        const input = ExtractRequestSchema.parse(call.arguments);
        assertPublicUrl(input.url);
        return { observation: (await dependencies.search.extract(input, timeoutSignal())).text };
      },
    )
    .register(
      defineTool(
        "fetch_url",
        "获取公开 HTTP(S) 资源的文本响应",
        objectParameters(
          {
            url: { type: "string", format: "uri" },
            maxChars: { type: "integer", minimum: 1, maximum: 200_000, default: 50_000 },
          },
          ["url"],
        ),
        backgroundRead,
      ),
      async (call) => {
        const { url: inputUrl, maxChars } = FetchSchema.parse(call.arguments);
        const url = assertPublicUrl(inputUrl);
        const response = await dependencies.fetch(url, {
          redirect: "follow",
          credentials: "omit",
          signal: timeoutSignal(),
        });
        const text = (await response.text()).slice(0, maxChars);
        return {
          observation: JSON.stringify({
            ok: response.ok,
            status: response.status,
            url: redactNetworkUrl(response.url || url.toString()),
            contentType: response.headers.get("content-type") ?? "",
            text,
          }),
        };
      },
    )
    .register(
      defineTool(
        "take_screenshot",
        "通过 Chrome DevTools Protocol 保存页面 PNG 截图",
        objectParameters({ fullPage: { type: "boolean", default: false } }),
        screenshotRead,
      ),
      async (call, context) => {
        if (!context.target) throw domainError("STALE_TARGET", "The target page is not bound");
        const { fullPage } = ScreenshotSchema.parse(call.arguments);
        const lease = await dependencies.cdp.acquire(context.target.tabId);
        try {
          let clip:
            | { x: number; y: number; width: number; height: number; scale: number }
            | undefined;
          if (fullPage) {
            const metrics = LayoutMetricsSchema.parse(await lease.send("Page.getLayoutMetrics"));
            const size = metrics.cssContentSize ?? metrics.contentSize;
            if (!size) throw domainError("INTERNAL", "CDP did not return page dimensions");
            clip = {
              x: size.x,
              y: size.y,
              width: Math.ceil(size.width),
              height: Math.ceil(size.height),
              scale: 1,
            };
          }
          const captured = ScreenshotResultSchema.parse(
            await lease.send("Page.captureScreenshot", {
              format: "png",
              captureBeyondViewport: fullPage,
              ...(clip === undefined ? {} : { clip }),
            }),
          );
          const artifact = await dependencies.artifacts.create({
            kind: "screenshot",
            mimeType: "image/png",
            name: fullPage ? "full-page.png" : "viewport.png",
            blob: new Blob([decodeBase64(captured.data)], { type: "image/png" }),
          });
          return { observation: `截图已保存为产物 ${artifact.id}`, artifactIds: [artifact.id] };
        } finally {
          lease.release();
        }
      },
    )
    .register(
      defineTool(
        "network_log",
        "读取当前文档最近的已脱敏网络资源记录",
        objectParameters({}),
        pageRead,
      ),
      async (_call, context) => {
        if (!context.target?.documentId)
          throw domainError("STALE_TARGET", "The target page is not bound");
        return {
          observation: JSON.stringify(
            await send(context.target, { type: "networkLog", action: "snapshot" }),
          ),
        };
      },
    )
    .register(
      defineTool(
        "spawn_sub_agent",
        "启动一个隔离的只读子任务并返回结果",
        objectParameters(
          {
            prompt: { type: "string", maxLength: 100_000 },
            context: { type: "string", maxLength: 100_000 },
          },
          ["prompt"],
        ),
        { ...backgroundRead, risk: "low", permissions: [] },
      ),
      async (call) => {
        const input = SubAgentSchema.parse(call.arguments);
        return {
          observation: await dependencies.runSubAgent(
            {
              prompt: input.prompt,
              ...(input.context === undefined ? {} : { context: input.context }),
            },
            timeoutSignal(60_000),
          ),
        };
      },
    );
}
