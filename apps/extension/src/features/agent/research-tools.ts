import {
  AnnotationColorSchema,
  AnnotationIdSchema,
  domainError,
  TextQuoteAnchorSchema,
} from "@web-assist/contracts";
import { type DefaultTreeAdapterMap, parse as parseHtml } from "parse5";
import { z } from "zod";
import { redactNetworkUrl } from "../../content/network-observer";
import type { CreateArtifactInput } from "../artifacts/service";
import type { CdpLease } from "../page-control/cdp/controller";
import type { AnnotationService } from "../research/annotations";
import {
  BatchSearchInputSchema,
  ExtractRequestSchema,
  type SearchProvider,
  SearchQuerySchema,
  SubDomainRequestSchema,
} from "../search/provider";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import { defineTool, objectParameters } from "./tool-definition";
import { assertPublicUrl, fetchPublicUrl } from "./url-policy";

export interface ResearchToolDependencies {
  search: SearchProvider;
  annotations: Pick<AnnotationService, "create" | "list" | "remove" | "update">;
  fetch: typeof fetch;
  cdp: { acquire(tabId: number): Promise<Pick<CdpLease, "release" | "send">> };
  artifacts: { create(input: CreateArtifactInput): Promise<{ id: string }> };
  interpretScreenshot?: (input: {
    blob: Blob;
    question: string;
    signal: AbortSignal;
  }) => Promise<string | undefined>;
  runSubAgent(
    input: { task: string; context?: string; maxRounds: number; timeoutSeconds: number },
    signal: AbortSignal,
    context: ToolExecutionContext,
  ): Promise<string>;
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
    text: z.string().trim().min(1).max(20_000),
    type: z.enum(["highlight", "note"]).default("highlight"),
    color: AnnotationColorSchema.default("yellow"),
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
const ignoredHtmlTextElements = new Set(["script", "style", "noscript", "svg", "iframe"]);
const SearchMagnetSchema = z
  .object({
    keyword: z.string().trim().min(1).max(200),
    sites: z
      .union([
        z.literal("all"),
        z.string().trim().min(1),
        z
          .array(z.enum(["wuji", "u3c3", "sukebei"]))
          .min(1)
          .max(3),
      ])
      .default(["wuji"]),
    limit: z.number().int().min(1).max(20).default(10),
  })
  .strict();

type HtmlNode = DefaultTreeAdapterMap["node"];

function htmlElements(node: HtmlNode): DefaultTreeAdapterMap["element"][] {
  const result: DefaultTreeAdapterMap["element"][] = [];
  const visit = (current: HtmlNode): void => {
    if ("tagName" in current) result.push(current);
    if ("childNodes" in current) {
      for (const child of current.childNodes) visit(child);
    }
  };
  visit(node);
  return result;
}

function htmlAttribute(element: DefaultTreeAdapterMap["element"], name: string): string {
  return element.attrs.find((attribute) => attribute.name === name)?.value ?? "";
}

function htmlClass(element: DefaultTreeAdapterMap["element"], name: string): boolean {
  return htmlAttribute(element, "class").split(/\s+/).includes(name);
}

function htmlText(node: HtmlNode): string {
  const text: string[] = [];
  const visit = (current: HtmlNode): void => {
    if ("value" in current && typeof current.value === "string") text.push(current.value);
    if ("childNodes" in current) {
      for (const child of current.childNodes) visit(child);
    }
  };
  visit(node);
  return text.join(" ").replace(/\s+/g, " ").trim();
}

function parseSizeMb(value: string): number | undefined {
  const match = value.match(/([\d.]+)\s*(KB|MB|GB|KiB|MiB|GiB)/i);
  if (!match) return undefined;
  const amount = Number.parseFloat(match[1] ?? "");
  if (!Number.isFinite(amount)) return undefined;
  const unit = (match[2] ?? "").toUpperCase();
  if (unit === "KB" || unit === "KIB") return Math.round((amount / 1024) * 100) / 100;
  if (unit === "GB" || unit === "GIB") return Math.round(amount * 1024 * 100) / 100;
  return Math.round(amount * 100) / 100;
}

interface MagnetCandidate {
  title: string;
  sizeMB?: number;
  date: string;
  magnet?: string;
  detailUrl?: string;
}

function rowCandidate(row: DefaultTreeAdapterMap["element"]): MagnetCandidate | undefined {
  const descendants = htmlElements(row);
  const magnet = descendants
    .map((element) => htmlAttribute(element, "href"))
    .find((href) => href.startsWith("magnet:"));
  const titleElement = descendants.find(
    (element) => htmlClass(element, "col-name") || htmlClass(element, "result-title"),
  );
  const titleAnchor = titleElement
    ? htmlElements(titleElement).find((element) => element.tagName === "a")
    : undefined;
  const title = htmlText(titleAnchor ?? titleElement ?? row);
  if (!title || (!magnet && !titleAnchor)) return undefined;
  const sizeText = htmlText(
    descendants.find(
      (element) => htmlClass(element, "col-size") || htmlClass(element, "result-meta"),
    ) ?? row,
  );
  const date = htmlText(
    descendants.find(
      (element) => htmlClass(element, "col-date") || htmlClass(element, "result-date"),
    ) ?? ({ childNodes: [] } as unknown as HtmlNode),
  );
  const sizeMB = parseSizeMb(sizeText);
  const detailUrl = titleAnchor ? htmlAttribute(titleAnchor, "href") : undefined;
  return {
    title,
    ...(sizeMB === undefined ? {} : { sizeMB }),
    date,
    ...(magnet ? { magnet } : {}),
    ...(detailUrl && !magnet ? { detailUrl } : {}),
  };
}

function magnetRows(source: string): MagnetCandidate[] {
  const document = parseHtml(source);
  return htmlElements(document)
    .filter((element) => element.tagName === "tr")
    .flatMap((row) => {
      const candidate = rowCandidate(row);
      return candidate ? [candidate] : [];
    });
}

function firstMagnet(source: string): string | undefined {
  return htmlElements(parseHtml(source))
    .map((element) => htmlAttribute(element, "href"))
    .find((href) => href.startsWith("magnet:"));
}

function extractHtmlText(source: string): string {
  const document = parseHtml(source);
  let body: DefaultTreeAdapterMap["node"] | undefined;
  const findBody = (node: DefaultTreeAdapterMap["node"]): void => {
    if (body) return;
    if ("tagName" in node && node.tagName === "body") {
      body = node;
      return;
    }
    if ("childNodes" in node) {
      for (const child of node.childNodes) findBody(child);
    }
  };
  findBody(document);

  const text: string[] = [];
  const collect = (node: DefaultTreeAdapterMap["node"]): void => {
    if ("tagName" in node && ignoredHtmlTextElements.has(node.tagName)) return;
    if ("value" in node && typeof node.value === "string") text.push(node.value);
    if ("childNodes" in node) {
      for (const child of node.childNodes) collect(child);
    }
  };
  collect(body ?? document);
  return text.join(" ").replace(/\s+/gu, " ").trim();
}
const ScreenshotSchema = z
  .object({
    fullPage: z.boolean().default(false),
    question: z.string().trim().max(2_000).default("描述截图中的页面内容和视觉状态"),
  })
  .strict();
const SubAgentSchema = z
  .object({
    task: z.string().trim().min(1).max(100_000),
    context: z.string().max(100_000).optional(),
    max_rounds: z.number().int().min(1).max(50).default(10),
    timeout_sec: z.number().int().min(30).max(900).default(300),
  })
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
            text: { type: "string", maxLength: 20_000 },
            type: { type: "string", enum: ["highlight", "note"], default: "highlight" },
            color: {
              type: "string",
              enum: ["yellow", "pink", "red", "blue", "green"],
              default: "yellow",
            },
            note: { type: "string", maxLength: 10_000 },
          },
          ["text"],
        ),
        annotationWrite,
      ),
      async (call, context) => {
        const input = AnnotateSchema.parse(call.arguments);
        if (!context.target?.documentId) {
          throw domainError("STALE_TARGET", "The target page is not bound");
        }
        const anchor = TextQuoteAnchorSchema.parse(
          await send(context.target, { type: "resolveTextQuote", text: input.text }),
        );
        const annotation = await dependencies.annotations.create({
          pageUrl: context.site,
          anchor,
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
            contentTypes: {
              type: "array",
              items: { type: "string", enum: ["news", "video", "image"] },
              maxItems: 3,
            },
            freshness: { type: "string", enum: ["day", "week", "month"] },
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
        "web_search_batch",
        "并行执行 1 至 5 个公开网络搜索查询",
        objectParameters(
          {
            queries: {
              type: "array",
              minItems: 1,
              maxItems: 5,
              items: {
                type: "object",
                properties: {
                  query: { type: "string" },
                  domain: { type: "string" },
                  subDomain: { type: "string" },
                  subDomainParams: { type: "object" },
                  contentTypes: {
                    type: "array",
                    items: { type: "string", enum: ["news", "video", "image"] },
                    maxItems: 3,
                  },
                  freshness: { type: "string", enum: ["day", "week", "month"] },
                  maxResults: { type: "integer", minimum: 1, maximum: 10 },
                },
                required: ["query"],
                additionalProperties: false,
              },
            },
          },
          ["queries"],
        ),
        backgroundRead,
      ),
      async (call) => ({
        observation: (
          await dependencies.search.batchSearch(
            BatchSearchInputSchema.parse(call.arguments),
            timeoutSignal(),
          )
        ).text,
      }),
    )
    .register(
      defineTool(
        "web_search_domains",
        "查询搜索服务支持的垂直领域和参数",
        objectParameters({
          domain: { type: "string" },
          domains: {
            type: "array",
            minItems: 1,
            maxItems: 5,
            items: { type: "string" },
          },
        }),
        backgroundRead,
      ),
      async (call) => ({
        observation: (
          await dependencies.search.getSubDomains(
            SubDomainRequestSchema.parse(call.arguments),
            timeoutSignal(),
          )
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
        "获取不允许重定向的公开 HTTP(S) 资源文本",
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
        const { response, url } = await fetchPublicUrl(dependencies.fetch, inputUrl, {
          credentials: "omit",
          signal: timeoutSignal(),
        });
        const text = extractHtmlText(await response.text()).slice(0, maxChars);
        return {
          observation: JSON.stringify({
            ok: response.ok,
            status: response.status,
            url: redactNetworkUrl(url.toString()),
            contentType: response.headers.get("content-type") ?? "",
            text,
          }),
        };
      },
    )
    .register(
      defineTool(
        "search_magnet",
        "在指定公开索引中搜索磁力链接候选",
        objectParameters(
          {
            keyword: { type: "string", maxLength: 200 },
            sites: {
              oneOf: [
                { type: "string" },
                {
                  type: "array",
                  items: { type: "string", enum: ["wuji", "u3c3", "sukebei"] },
                  maxItems: 3,
                },
              ],
              default: ["wuji"],
            },
            limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
          },
          ["keyword"],
        ),
        backgroundRead,
      ),
      async (call) => {
        const input = SearchMagnetSchema.parse(call.arguments);
        const requested =
          input.sites === "all"
            ? ["wuji", "u3c3", "sukebei"]
            : typeof input.sites === "string"
              ? input.sites.split(",").map((site) => site.trim())
              : input.sites;
        const sites = requested.filter(
          (site): site is "wuji" | "u3c3" | "sukebei" =>
            site === "wuji" || site === "u3c3" || site === "sukebei",
        );
        if (sites.length === 0) {
          throw domainError("INVALID_MESSAGE", "No supported magnet index was selected");
        }
        const searchSite = async (site: (typeof sites)[number]) => {
          const labels = {
            wuji: "example.test",
            u3c3: "example.test",
            sukebei: "example.test",
          } as const;
          try {
            let searchUrl: string;
            if (site === "wuji") {
              searchUrl = `https://example.test/search?q=${encodeURIComponent(input.keyword)}`;
            } else if (site === "sukebei") {
              searchUrl = `https://example.test/?f=0&c=0_0&q=${encodeURIComponent(input.keyword)}`;
            } else {
              const { response } = await fetchPublicUrl(dependencies.fetch, "https://example.test/", {
                credentials: "omit",
                signal: timeoutSignal(),
              });
              const token = (await response.text()).match(
                /^\s*var\s+nmefafej\s*=\s*["']([^"']+)["']/m,
              )?.[1];
              if (!token) throw new Error("u3c3 search token is unavailable");
              searchUrl = `https://example.test/?search2=${encodeURIComponent(token)}&search=${encodeURIComponent(input.keyword)}`;
            }
            const { response } = await fetchPublicUrl(dependencies.fetch, searchUrl, {
              credentials: "omit",
              signal: timeoutSignal(),
            });
            let items = magnetRows(await response.text())
              .filter(
                (item) =>
                  site !== "u3c3" || item.title.toLowerCase().includes(input.keyword.toLowerCase()),
              )
              .slice(0, input.limit);
            if (site === "wuji") {
              items = await Promise.all(
                items.map(async (item) => {
                  if (!item.detailUrl || item.magnet) return item;
                  const detailUrl = new URL(item.detailUrl, "https://example.test/").toString();
                  const { response: detail } = await fetchPublicUrl(dependencies.fetch, detailUrl, {
                    credentials: "omit",
                    signal: timeoutSignal(),
                  });
                  const { detailUrl: _detailUrl, ...candidate } = item;
                  const magnet = firstMagnet(await detail.text());
                  return { ...candidate, ...(magnet === undefined ? {} : { magnet }) };
                }),
              );
            }
            return {
              site,
              label: labels[site],
              ok: true as const,
              count: items.length,
              items: items.map(({ detailUrl: _detailUrl, ...item }) => item),
            };
          } catch (error) {
            return {
              site,
              label: labels[site],
              ok: false as const,
              error: error instanceof Error ? error.message : "Magnet search failed",
            };
          }
        };
        return {
          observation: JSON.stringify({
            ok: true,
            keyword: input.keyword,
            found: await Promise.all(sites.map(searchSite)),
          }),
        };
      },
    )
    .register(
      defineTool(
        "take_screenshot",
        "通过 Chrome DevTools Protocol 保存页面 PNG 截图",
        objectParameters({
          fullPage: { type: "boolean", default: false },
          question: { type: "string", maxLength: 2_000 },
        }),
        screenshotRead,
      ),
      async (call, context) => {
        if (!context.target) throw domainError("STALE_TARGET", "The target page is not bound");
        const { fullPage, question } = ScreenshotSchema.parse(call.arguments);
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
          const blob = new Blob([decodeBase64(captured.data)], { type: "image/png" });
          const artifact = await dependencies.artifacts.create({
            kind: "screenshot",
            mimeType: "image/png",
            name: fullPage ? "full-page.png" : "viewport.png",
            blob,
          });
          const interpretation = await dependencies.interpretScreenshot?.({
            blob,
            question,
            signal: AbortSignal.timeout(60_000),
          });
          return {
            observation: interpretation
              ? `截图已保存为产物 ${artifact.id}\n\n视觉模型解读：\n${interpretation}`
              : `截图已保存为产物 ${artifact.id}`,
            artifactIds: [artifact.id],
            modelArtifactIds: interpretation ? [] : [artifact.id],
          };
        } finally {
          lease.release();
        }
      },
    )
    .register(
      defineTool(
        "network_log",
        "读取或清空当前文档最近的已脱敏请求、资源、用户点击与 DOM 变化记录",
        objectParameters({
          action: { type: "string", enum: ["snapshot", "clear"], default: "snapshot" },
          type: {
            type: "string",
            enum: ["resource", "fetch", "xhr", "ws", "sse", "click", "dom"],
          },
          limit: { type: "integer", minimum: 1, maximum: 100, default: 30 },
        }),
        pageRead,
      ),
      async (call, context) => {
        if (!context.target?.documentId)
          throw domainError("STALE_TARGET", "The target page is not bound");
        const input = z
          .object({
            action: z.enum(["snapshot", "clear"]).default("snapshot"),
            type: z.enum(["resource", "fetch", "xhr", "ws", "sse", "click", "dom"]).optional(),
            limit: z.number().int().min(1).max(100).default(30),
          })
          .strict()
          .parse(call.arguments);
        return {
          observation: JSON.stringify(
            await send(context.target, {
              type: "networkLog",
              action: input.action,
              ...(input.type === undefined ? {} : { entryType: input.type }),
              limit: input.limit,
            }),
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
            task: { type: "string", maxLength: 100_000 },
            context: { type: "string", maxLength: 100_000 },
            max_rounds: { type: "integer", minimum: 1, maximum: 50, default: 10 },
            timeout_sec: { type: "integer", minimum: 30, maximum: 900, default: 300 },
          },
          ["task"],
        ),
        { ...backgroundRead, risk: "low", permissions: [] },
      ),
      async (call, context) => {
        const input = SubAgentSchema.parse(call.arguments);
        return {
          observation: await dependencies.runSubAgent(
            {
              task: input.task,
              ...(input.context === undefined ? {} : { context: input.context }),
              maxRounds: input.max_rounds,
              timeoutSeconds: input.timeout_sec,
            },
            timeoutSignal(input.timeout_sec * 1_000),
            context,
          ),
        };
      },
    );
}
