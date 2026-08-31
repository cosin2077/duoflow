import { domainError, type RunId } from "@web-assist/contracts";
import { z } from "zod";

import type { CdpLease, PageConsoleEntry } from "../page-control/cdp/controller";
import type { ToolRegistry } from "../tools/registry";
import { toolAbortSignal } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";
import { fetchBrowserPublicUrl } from "./url-policy";

interface DownloadsApi {
  download(options: {
    url: string;
    filename?: string;
    conflictAction: "uniquify";
    saveAs: false;
  }): Promise<number>;
}

export interface BrowserRuntimeToolDependencies {
  downloads: DownloadsApi;
  requestCompaction(runId: RunId): Promise<{ throughMessageId: string }>;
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
      closeOnDone: boolean;
    },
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
  })
  .strict();
const ConsoleLogsSchema = z
  .object({
    level: z.enum(["log", "info", "warn", "warning", "error", "debug"]).optional(),
    limit: z.number().int().min(1).max(500).default(50),
    clear: z.boolean().default(false),
  })
  .strict();
const OpenTabSchema = z
  .object({
    url: z.url().refine((value) => /^https?:\/\//iu.test(value), "HTTP(S) required"),
    instruction: z.string().trim().min(1).max(32_000),
    wait: z.boolean().default(false),
    close_on_done: z.boolean().default(true),
  })
  .strict();

const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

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
        "在后台新标签页启动独立 Agent 任务；默认立即返回，成功后自动关闭标签页，失败保留现场",
        objectParameters(
          {
            url: { type: "string", format: "uri" },
            instruction: { type: "string" },
            wait: { type: "boolean", default: false },
            close_on_done: { type: "boolean", default: true },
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
      async (call) => {
        if (!dependencies.openBackgroundTask) {
          throw domainError("INVALID_CONFIGURATION", "后台标签页任务能力不可用");
        }
        const input = OpenTabSchema.parse(call.arguments);
        return {
          observation: JSON.stringify(
            await dependencies.openBackgroundTask(call.runId, {
              url: input.url,
              instruction: input.instruction,
              wait: input.wait,
              closeOnDone: input.close_on_done,
            }),
          ),
        };
      },
    )
    .register(
      defineTool(
        "compact_history",
        "在当前 Agent 运行结束后把已完成历史压缩为持久摘要，完整记录仍保留",
        objectParameters({}),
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
        const request = await dependencies.requestCompaction(call.runId);
        return {
          observation: JSON.stringify({
            scheduled: true,
            throughMessageId: request.throughMessageId,
            message: "Context compaction is scheduled after the current run completes",
          }),
        };
      },
    )
    .register(
      defineTool(
        "download_file",
        "浏览器直抓不允许重定向且不超过 20 MiB 的公网 IP HTTP(S) 文件；域名请使用 Companion 或 Server",
        objectParameters(
          {
            url: { type: "string", format: "uri" },
            filename: { type: "string", maxLength: 240 },
            path: {
              type: "string",
              description:
                "保存文件夹：相对浏览器默认下载目录的子目录（如 reports/2026，自动创建）；仅相对路径",
            },
          },
          ["url"],
        ),
        downloadWrite,
      ),
      async (call, context) => {
        const input = DownloadSchema.parse(call.arguments);
        const signal = toolAbortSignal(context, 30_000);
        const { response, url: finalUrl } = await fetchBrowserPublicUrl(
          globalThis.fetch,
          input.url,
          {
            credentials: "omit",
            signal,
          },
        );
        if (!response.ok) {
          throw domainError("INTERNAL", `Download request failed with status ${response.status}`);
        }
        const bytes = await readBoundedBody(response, signal);
        const url = finalUrl.toString();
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
        const downloadId = await dependencies.downloads.download({
          url: `data:${responseMimeType(response)};base64,${encodeBase64(bytes)}`,
          filename: downloadPath ?? filename,
          conflictAction: "uniquify",
          saveAs: false,
        });
        if (!Number.isInteger(downloadId)) {
          throw domainError("INTERNAL", "Chrome did not return a download identifier");
        }
        return { observation: JSON.stringify({ downloadId, url, filename }) };
      },
    )
    .register(
      defineTool(
        "console_logs",
        "读取或清空当前页面最近的结构化控制台日志",
        objectParameters({
          level: {
            type: "string",
            enum: ["log", "info", "warn", "warning", "error", "debug"],
          },
          limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
          clear: { type: "boolean", default: false },
        }),
        consoleRead,
      ),
      async (call, context) => {
        if (!context.target) throw domainError("STALE_TARGET", "The target page is not bound");
        const input = ConsoleLogsSchema.parse(call.arguments);
        const lease = await dependencies.cdp.acquire(context.target.tabId);
        try {
          await lease.send("Console.enable");
          const level = input.level === "warn" ? "warning" : input.level;
          const logs = dependencies.cdp.consoleLogs(context.target.tabId, {
            ...(level === undefined ? {} : { level }),
            limit: input.limit,
            clear: input.clear,
          });
          return { observation: JSON.stringify({ count: logs.length, logs }) };
        } finally {
          lease.release();
        }
      },
    );
}
