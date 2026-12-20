import { domainError, type RunId } from "@duoflow/contracts";
import { z } from "zod";

import type { CdpLease, PageConsoleEntry } from "../page-control/cdp/controller";
import type { ToolRegistry } from "../tools/registry";
import { toolAbortSignal } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";
import { assertBrowserFetchUrl, fetchBrowserPublicUrl, isPrivateOrLocalUrl } from "./url-policy";

interface DownloadsApi {
  download(options: {
    url: string;
    filename?: string;
    conflictAction: "uniquify" | "overwrite" | "prompt";
    saveAs: boolean;
  }): Promise<number>;
  cancel?(downloadId: number): Promise<void>;
}

export interface BrowserRuntimeToolDependencies {
  downloads: DownloadsApi;
  clearConsoleLogs(tabId: number): Promise<void>;
  flushConsoleLogs(tabId: number): Promise<void>;
  requestCompaction(runId: RunId, mode?: "normal" | "super"): Promise<{ throughMessageId: string }>;
  cdp: {
    acquire(tabId: number): Promise<Pick<CdpLease, "release" | "send">>;
    consoleLogs(
      tabId: number,
      options: { level?: string; limit: number; clear?: boolean },
    ): PageConsoleEntry[];
  };
  openBackgroundTask?(
    runId: RunId,
    input: {
      url: string;
      instruction: string;
      wait: boolean;
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>;
  switchTab?(
    runId: RunId,
    input: {
      tabId: number;
      activate: boolean;
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>;
}

const DownloadSchema = z
  .object({
    url: z.url(),
    filename: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .refine(
        (value) =>
          !value.startsWith("/") &&
          !value.startsWith("\\") &&
          !value.split(/[\\/]/u).includes(".."),
        "The download filename must be relative",
      )
      .optional(),
    path: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .refine(
        (value) =>
          !value.startsWith("/") &&
          !value.startsWith("\\") &&
          !value.split(/[\\/]/u).includes(".."),
        "The download path must be a relative subdirectory",
      )
      .optional(),
    headers: z.unknown().optional(),
    saveAs: z.boolean().optional(),
    conflictAction: z.enum(["uniquify", "overwrite", "prompt"]).optional(),
  })
  .strict();
const ConsoleLogsSchema = z
  .object({
    level: z.enum(["log", "info", "warn", "error", "debug"]).optional(),
    limit: z.number().int().min(1).max(500).default(50),
    clear: z.boolean().default(false),
  })
  .strict();
const OpenTabSchema = z
  .object({
    url: z.url().refine((value) => /^https?:\/\//iu.test(value), "HTTP(S) required"),
    instruction: z.string().trim().min(1).max(32_000),
    wait: z.boolean().default(true),
  })
  .strict();
const SwitchTabSchema = z
  .object({
    tab_id: z.number().int().min(0),
    activate: z.boolean().default(false),
  })
  .strict();

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const MAX_DOWNLOAD_HEADERS = 32;
const MAX_DOWNLOAD_HEADER_BYTES = 16 * 1024;
const SENSITIVE_DOWNLOAD_HEADER =
  /^(?:authorization|api[-_]?key|token|access_token|refresh_token|credential|credentials|nonce)$/iu;
const MANAGED_DOWNLOAD_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "cookie",
  "host",
  "origin",
  "proxy-authorization",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

interface NormalizedDownloadHeaders {
  headers: Headers;
  output: Record<string, string>;
  referrer?: string;
}

function normalizeDownloadHeaders(
  input: unknown,
  site: string,
): NormalizedDownloadHeaders | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const entries = Object.entries(input);
  if (entries.length > MAX_DOWNLOAD_HEADERS) {
    throw domainError("QUOTA_EXCEEDED", `Download headers cannot exceed ${MAX_DOWNLOAD_HEADERS}`);
  }
  const headers = new Headers();
  const output: Record<string, string> = {};
  let referrer: string | undefined;
  let size = 0;
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (!name || rawValue === null || rawValue === undefined) continue;
    const value = String(rawValue).trim();
    if (!value) continue;
    size += new TextEncoder().encode(`${name}: ${value}\r\n`).byteLength;
    if (size > MAX_DOWNLOAD_HEADER_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "Download headers exceed 16 KiB");
    }
    const normalizedName = name.toLowerCase();
    if (
      MANAGED_DOWNLOAD_HEADERS.has(normalizedName) ||
      normalizedName.startsWith("proxy-") ||
      normalizedName.startsWith("sec-")
    ) {
      throw domainError("PERMISSION_DENIED", `Download cannot set the ${name} header`);
    }
    if (normalizedName === "referer") {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw domainError("INVALID_MESSAGE", "Download Referer must be an absolute HTTP(S) URL");
      }
      const siteUrl = new URL(site);
      if (
        !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        parsed.origin !== siteUrl.origin
      ) {
        throw domainError("PERMISSION_DENIED", "Download Referer must use the current page origin");
      }
      referrer = parsed.href;
      output[name] = parsed.href;
      continue;
    }
    try {
      headers.append(name, value);
    } catch {
      throw domainError("INVALID_MESSAGE", `Download header ${name} is invalid`);
    }
    output[name] = SENSITIVE_DOWNLOAD_HEADER.test(normalizedName) ? "[redacted]" : value;
  }
  return Object.keys(output).length === 0
    ? undefined
    : { headers, output, ...(referrer === undefined ? {} : { referrer }) };
}

function requiresCrossOriginDownloadHeaderApproval(
  call: { arguments: Record<string, unknown> },
  context: { mode: string; site: string; fullAccessEnabled?: boolean },
): boolean {
  if (context.fullAccessEnabled === true) return false;
  if (typeof call.arguments.url === "string" && isPrivateOrLocalUrl(call.arguments.url)) {
    return context.mode !== "autonomous";
  }
  if (context.mode !== "autonomous") return false;
  const headers = call.arguments.headers;
  if (
    headers === null ||
    typeof headers !== "object" ||
    Array.isArray(headers) ||
    !Object.entries(headers).some(
      ([name, value]) => name.trim() && value != null && String(value).trim(),
    )
  ) {
    return false;
  }
  try {
    return new URL(String(call.arguments.url)).origin !== new URL(context.site).origin;
  } catch {
    return true;
  }
}

async function readBoundedBody(response: Response, signal: AbortSignal): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_DOWNLOAD_BYTES) {
    throw domainError("PERMISSION_DENIED", "Downloads larger than 20 MiB are not allowed");
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  if (signal.aborted) {
    await reader.cancel(signal.reason).catch(() => undefined);
    signal.throwIfAborted();
  }
  const cancel = () => void reader.cancel(signal.reason).catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_DOWNLOAD_BYTES) {
        await reader.cancel();
        throw domainError("PERMISSION_DENIED", "Downloads larger than 20 MiB are not allowed");
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function responseMimeType(response: Response): string {
  const mimeType = response.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? "";
  return /^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/iu.test(mimeType)
    ? mimeType
    : "application/octet-stream";
}

const downloadWrite = {
  scope: "browser",
  effect: "external-write",
  risk: "high",
  executor: "background",
  replay: "never",
  permissions: ["downloads"],
  runtime: { outputTrust: "web", timeoutMs: 120_000, surfaces: ["agent"] },
} as const;
const consoleRead = {
  scope: "page",
  effect: "read",
  risk: "medium",
  executor: "cdp",
  replay: "safe",
  permissions: ["debugger"],
  runtime: { outputTrust: "page", timeoutMs: 60_000, surfaces: ["agent"] },
} as const;

export function registerBrowserRuntimeTools(
  registry: ToolRegistry,
  dependencies: BrowserRuntimeToolDependencies,
): ToolRegistry {
  return registry
    .register(
      defineTool(
        "open_tab",
        "在后台新标签页启动独立 Agent 任务；默认 wait=true 等待结果返回并在终态自动关闭标签页；父会话结束或停止时会自动中止并关闭其派生的后台标签页任务",
        objectParameters(
          {
            url: { type: "string" },
            instruction: { type: "string" },
            wait: { type: "boolean", default: true },
          },
          ["url", "instruction"],
        ),
        {
          scope: "browser",
          effect: "external-write",
          risk: "high",
          executor: "background",
          replay: "never",
          permissions: ["tabs"],
          runtime: {
            outputTrust: "cross-tab",
            timeoutMs: 300_000,
            surfaces: ["agent"],
          },
        },
      ),
      async (call, context) => {
        if (!dependencies.openBackgroundTask) {
          throw domainError("INVALID_CONFIGURATION", "后台标签页任务能力不可用");
        }
        const input = OpenTabSchema.parse(call.arguments);
        return {
          observation: JSON.stringify(
            await dependencies.openBackgroundTask(
              call.runId,
              {
                url: input.url,
                instruction: input.instruction,
                wait: input.wait,
              },
              context.signal,
            ),
          ),
        };
      },
    )
    .register(
      defineTool(
        "switch_tab",
        "将当前会话的页面操作目标无损切换到指定标签页（默认后台静默绑定，不抢占用户当前浏览焦点，也不导航或破坏原标签页状态），并返回 previousTabId 便于完成后切回。底层 DOM/CDP 交互与截图均原生支持后台标签页，也支持将未绑定网页的纯对话升级绑定到普通 HTTP(S) 标签页；禁止抢占其他运行中任务的标签页",
        objectParameters(
          {
            tab_id: {
              type: "integer",
              minimum: 0,
              description: "目标标签页 ID（来自 browser_tab_open 或 browser_tabs_list）",
            },
            activate: {
              type: "boolean",
              default: false,
              description:
                "是否同时将该标签页切到前台（默认 false，在后台静默绑定并操作而不打断用户当前浏览；仅当用户明确要求切到前台，或目标页因后台节流/原生弹窗必须前台可见时才传 true）",
            },
          },
          ["tab_id"],
        ),
        {
          scope: "browser",
          effect: "reversible-write",
          risk: "low",
          executor: "background",
          replay: "safe",
          permissions: ["tabs"],
          runtime: {
            outputTrust: "trusted-status",
            timeoutMs: 30_000,
            surfaces: ["agent"],
          },
        },
      ),
      async (call, context) => {
        if (!dependencies.switchTab) {
          throw domainError("INVALID_CONFIGURATION", "切换绑定标签页能力不可用");
        }
        const input = SwitchTabSchema.parse(call.arguments);
        const signal = toolAbortSignal(context, 25_000);
        return {
          observation: JSON.stringify(
            await dependencies.switchTab(
              call.runId,
              {
                tabId: input.tab_id,
                activate: input.activate,
              },
              signal,
            ),
          ),
        };
      },
    )
    .register(
      defineTool(
        "compact_history",
        "在当前工具组全部完成后压缩历史并更新模型上下文。compact 保留近期历史，super 全量压缩仅保留摘要；完整记录仍保留",
        objectParameters({ mode: { type: "string", enum: ["compact", "super"] } }),
        {
          scope: "local",
          effect: "reversible-write",
          risk: "low",
          executor: "background",
          replay: "reconcile",
          permissions: [],
          runtime: {
            outputTrust: "trusted-status",
            timeoutMs: 60_000,
            surfaces: ["agent"],
          },
        },
      ),
      async (call) => {
        const input = z
          .object({ mode: z.enum(["compact", "super"]).default("compact") })
          .strict()
          .parse(call.arguments);
        const request = await dependencies.requestCompaction(
          call.runId,
          input.mode === "super" ? "super" : "normal",
        );
        return {
          observation: JSON.stringify({
            scheduled: true,
            throughMessageId: request.throughMessageId,
            mode: input.mode,
            message: "Context compaction is scheduled after this tool round commits",
          }),
        };
      },
    )
    .register(
      defineTool(
        "download_file",
        "通过 Chrome 原生下载管理器下载 HTTP(S) 文件（默认直连下载，支持大文件、重定向、断点续传与当前浏览器登录态；支持公网域名及经审批的本地/局域网地址；传自定义 headers 时走后台 fetch，上限 100 MiB 且需审批）",
        objectParameters(
          {
            url: { type: "string" },
            filename: { type: "string", maxLength: 240 },
            path: {
              type: "string",
              description:
                "保存文件夹：相对浏览器默认下载目录的子目录（如 reports/2026，自动创建）；仅相对路径",
            },
            headers: {
              type: "object",
              description:
                "可选 HTTP headers；敏感值需中央授权，Cookie、Host、Origin、Sec-* 与 Proxy-* 等浏览器管理字段禁止设置",
              additionalProperties: { type: "string" },
            },
            saveAs: {
              type: "boolean",
              description: "是否弹出 Chrome 文件选择对话框",
            },
            conflictAction: {
              type: "string",
              enum: ["uniquify", "overwrite", "prompt"],
              description: "Chrome 处理同名文件的策略",
            },
          },
          ["url"],
        ),
        downloadWrite,
      ),
      async (call, context) => {
        const input = DownloadSchema.parse(call.arguments);
        const normalizedHeaders = normalizeDownloadHeaders(input.headers, context.site);
        const isLocalTarget = isPrivateOrLocalUrl(input.url);
        if (
          (normalizedHeaders !== undefined || isLocalTarget) &&
          context.approvalGranted !== true
        ) {
          throw domainError(
            "APPROVAL_REQUIRED",
            isLocalTarget
              ? "Download requests to local or private network addresses require user approval"
              : "Download requests with custom headers require user approval",
          );
        }
        const signal = toolAbortSignal(context, 30_000);
        let url: string;
        let downloadUrl: string;
        if (normalizedHeaders === undefined) {
          const validated = assertBrowserFetchUrl(input.url, { allowLocal: isLocalTarget });
          url = validated.toString();
          downloadUrl = url;
        } else {
          const fetched = await fetchBrowserPublicUrl(
            globalThis.fetch,
            input.url,
            {
              credentials: "omit",
              headers: normalizedHeaders.headers,
              ...(normalizedHeaders.referrer === undefined
                ? {}
                : { referrer: normalizedHeaders.referrer }),
              signal,
            },
            { allowLocal: isLocalTarget },
          );
          signal.throwIfAborted();
          const { response, url: finalUrl } = fetched;
          if (!response.ok) {
            throw domainError("INTERNAL", `Download request failed with status ${response.status}`);
          }
          const bytes = await readBoundedBody(response, signal);
          signal.throwIfAborted();
          url = finalUrl.toString();
          downloadUrl = `data:${responseMimeType(response)};base64,${encodeBase64(bytes)}`;
        }
        let fallback: string;
        try {
          fallback = decodeURIComponent(
            new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "download",
          );
        } catch {
          fallback = "download";
        }
        const filename = input.filename ?? (fallback.slice(0, 240) || "download");
        const downloadPath = input.path === undefined ? undefined : `${input.path}/${filename}`;
        signal.throwIfAborted();
        const downloadId = await dependencies.downloads.download({
          url: downloadUrl,
          filename: downloadPath ?? filename,
          conflictAction: input.conflictAction ?? "uniquify",
          saveAs: input.saveAs ?? false,
        });
        if (!Number.isInteger(downloadId)) {
          throw domainError("INTERNAL", "Chrome did not return a download identifier");
        }
        if (signal.aborted) {
          await dependencies.downloads.cancel?.(downloadId).catch(() => undefined);
          signal.throwIfAborted();
        }
        return {
          observation: JSON.stringify({
            downloadId,
            status: "accepted_by_chrome",
            accepted: true,
            completionUnknown: true,
            url,
            filename,
            ...(normalizedHeaders === undefined ? {} : { headers: normalizedHeaders.output }),
            ...(input.saveAs === undefined ? {} : { saveAs: input.saveAs }),
            ...(input.conflictAction === undefined ? {} : { conflictAction: input.conflictAction }),
          }),
        };
      },
      undefined,
      requiresCrossOriginDownloadHeaderApproval,
    )
    .register(
      defineTool(
        "console_logs",
        "读取或清空当前页面最近的结构化控制台日志（clear=true 会清空日志缓存，只读模式下不可用且不会自动重放）",
        objectParameters({
          level: {
            type: "string",
            enum: ["log", "info", "warn", "error", "debug"],
          },
          limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
          clear: { type: "boolean", default: false },
        }),
        consoleRead,
      ),
      async (call, context) => {
        if (!context.target) throw domainError("STALE_TARGET", "The target page is not bound");
        const input = ConsoleLogsSchema.parse(call.arguments);
        if (input.clear) {
          await dependencies.clearConsoleLogs(context.target.tabId);
          return { observation: JSON.stringify({ ok: true, cleared: true }) };
        }
        await dependencies.flushConsoleLogs(context.target.tabId);
        const lease = await dependencies.cdp.acquire(context.target.tabId);
        try {
          await lease.send("Console.enable");
          const logs = dependencies.cdp.consoleLogs(context.target.tabId, {
            ...(input.level === undefined ? {} : { level: input.level }),
            limit: input.limit,
            clear: false,
          });
          return { observation: JSON.stringify({ count: logs.length, logs }) };
        } finally {
          lease.release();
        }
      },
      (call) =>
        call.arguments.clear === true
          ? {
              scope: "page",
              effect: "reversible-write",
              risk: "low",
              executor: "cdp",
              replay: "never",
              permissions: ["debugger"],
            }
          : {
              scope: "page",
              effect: "read",
              risk: "medium",
              executor: "cdp",
              replay: "safe",
              permissions: ["debugger"],
            },
      undefined,
      (call) => {
        ConsoleLogsSchema.parse(call.arguments);
      },
    );
}
