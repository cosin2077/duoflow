import { domainError, type PageTarget, ToolDefinitionSchema } from "@duoflow/contracts";
import { z } from "zod";

import { conversationFileSystemWorkspaceId, type FileSystemService } from "../agent/file-system";
import type { ToolRegistry } from "../tools/registry";
import type { UserScriptExecutor } from "./user-scripts";

const ScriptOutputSchema = z
  .object({
    path: z.string().min(1).max(1_024),
    mode: z.enum(["create", "replace", "append"]).default("create"),
    contentType: z.string().min(1).max(256).optional(),
  })
  .strict();

const ExecuteScriptArgumentsSchema = z
  .object({
    world: z.enum(["USER_SCRIPT", "MAIN"]).default("MAIN"),
    code: z.string().min(1).max(200_000),
    purpose: z.string().trim().min(1).max(40).optional(),
    persistAcrossNavigation: z.boolean().default(false),
    output: ScriptOutputSchema.optional(),
  })
  .strict();

export function inferScriptPurpose(code: string, explicitPurpose?: string): string {
  const custom = explicitPurpose?.trim();
  if (custom) return custom.slice(0, 40);
  if (/\.click\s*\(|dispatchEvent\s*\(\s*new\s+(?:Mouse|Pointer)Event/u.test(code)) {
    return "脚本操作页面元素";
  }
  if (/scrollTo\s*\(|scrollBy\s*\(|scrollIntoView\s*\(|\.scrollTop\s*[+-]?=/u.test(code)) {
    return "脚本滚动页面";
  }
  if (/\.value\s*=|execCommand\s*\(|insertText/u.test(code)) {
    return "脚本填写页面内容";
  }
  if (/querySelector|getElement|innerText|textContent|fetch\s*\(/u.test(code)) {
    return "扫描页面数据";
  }
  return "执行页面脚本";
}

const runJavaScript = ToolDefinitionSchema.parse({
  name: "run_js",
  description:
    "Execute explicitly approved JavaScript in the conversation's bound tab through Chrome User Scripts. Always runs in the bound tab (activating another tab with browser_tab_update does NOT retarget run_js) and is subject to that page's CORS/CSP—use fetch_url for cross-origin HTTP/API requests or open_tab to operate on another site. Code runs with eval/script expression semantics (returns the value of the last expression; top-level return/await is not supported—wrap in an IIFE like (async()=>{...})() when needed). Pass output: { path, mode: 'create' | 'replace' | 'append' } to write/append large string output (e.g., JSONL/CSV) verbatim to a workspace file without bloating model context.",
  parameters: {
    type: "object",
    properties: {
      world: { type: "string", enum: ["USER_SCRIPT", "MAIN"] },
      code: { type: "string", minLength: 1, maxLength: 200_000 },
      purpose: {
        type: "string",
        minLength: 1,
        maxLength: 40,
        description:
          "Optional short human-readable label for the on-page pointer status (e.g. '提取商品列表', '展开全部评论').",
      },
      persistAcrossNavigation: { type: "boolean", default: false },
      output: {
        type: "object",
        description:
          "Optional workspace file destination. String results are written/appended verbatim (preserving newlines without JSON string-escaping); only metadata and a short preview are returned to the model.",
        properties: {
          path: { type: "string", minLength: 1, maxLength: 1_024 },
          mode: { type: "string", enum: ["create", "replace", "append"], default: "create" },
          contentType: { type: "string", minLength: 1, maxLength: 256 },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
    required: ["code"],
    additionalProperties: false,
  },
  capability: {
    scope: "page",
    effect: "external-write",
    risk: "critical",
    executor: "user-script",
    replay: "never",
    permissions: ["userScripts"],
  },
  runtime: { outputTrust: "page", timeoutMs: 180_000, surfaces: ["agent"] },
});

function workspaceIdFor(site: string, conversationId: string | undefined): string {
  const convId = conversationId?.trim();
  if (!convId) throw domainError("PERMISSION_DENIED", "写入工作区文件必须绑定当前会话");
  try {
    const url = new URL(site);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("invalid origin");
    }
    return conversationFileSystemWorkspaceId(convId, url.origin, { strict: true });
  } catch {
    throw domainError("PERMISSION_DENIED", "写入工作区文件必须绑定 HTTP(S) 站点");
  }
}

export function registerEnhancedControlTool(
  registry: ToolRegistry,
  executor: UserScriptExecutor,
  fileSystem?: FileSystemService,
  options?: {
    onBeforeExecute?: (target: PageTarget, meta: { purpose: string }) => Promise<void> | void;
    onAfterExecute?: (target: PageTarget, meta: { purpose: string }) => Promise<void> | void;
  },
): ToolRegistry {
  return registry.register(runJavaScript, async (call, context) => {
    if (!context.target) throw domainError("STALE_TARGET", "The target page is not bound");
    const request = ExecuteScriptArgumentsSchema.parse(call.arguments);
    const executionContext = {
      runId: call.runId,
      site: context.site,
      target: {
        tabId: context.target.tabId,
        frameId: context.target.frameId,
        ...(context.target.documentId === undefined
          ? {}
          : { documentId: context.target.documentId }),
        ...(context.target.chromeDocumentId === undefined
          ? {}
          : { chromeDocumentId: context.target.chromeDocumentId }),
      },
      approvalGranted: context.approvalGranted === true,
      ...(context.signal ? { signal: context.signal } : {}),
      beforeInject: async () => {
        context.signal?.throwIfAborted();
        if (context.verifyLease && !(await context.verifyLease()))
          throw domainError("REVISION_CONFLICT", "脚本运行租约已失效，未派发执行");
        context.signal?.throwIfAborted();
      },
    };
    if (request.persistAcrossNavigation) {
      if (request.output !== undefined) {
        throw domainError("INVALID_MESSAGE", "persistAcrossNavigation 与 output 不能同时使用");
      }
      const registered = await executor.registerForRun(request, executionContext);
      return { observation: `Registered run-scoped user script: ${registered.id}` };
    }
    const purpose = inferScriptPurpose(request.code, request.purpose);
    if (options?.onBeforeExecute) {
      try {
        await options.onBeforeExecute(executionContext.target, { purpose });
      } catch {
        /* Visual pointer cue must never block script execution. */
      }
    }
    const notifyAfterExecute = async () => {
      if (!options?.onAfterExecute) return;
      try {
        await options.onAfterExecute(executionContext.target, { purpose });
      } catch {
        /* Visual pointer cue must never block script execution. */
      }
    };
    if (request.output === undefined) {
      try {
        return await executor.execute({ ...request, captureRejection: true }, executionContext);
      } finally {
        await notifyAfterExecute();
      }
    }
    if (!fileSystem) {
      await notifyAfterExecute();
      throw domainError("INVALID_CONFIGURATION", "当前扩展未初始化本地 FileSystem，无法直写文件");
    }
    const workspaceId = workspaceIdFor(
      context.workspaceOrigin ?? context.site,
      context.conversationId,
    );
    let result: Awaited<ReturnType<UserScriptExecutor["execute"]>>;
    try {
      result = await executor.execute(
        { ...request, rawOutput: true, captureRejection: true },
        executionContext,
      );
    } finally {
      await notifyAfterExecute();
    }
    const content = result.observation;
    const baseFileContext = {
      workspaceId,
      ...(context.conversationId === undefined ? {} : { ownerConvId: context.conversationId }),
      provenance: {
        runId: call.runId,
        callId: call.id,
        ...(context.taskCycleId === undefined ? {} : { taskCycleId: context.taskCycleId }),
      },
      ...(context.taskCycleId === undefined ? {} : { generation: context.taskCycleId }),
      ...(context.verifyLease === undefined ? {} : { verifyLease: context.verifyLease }),
      ...(context.verifyWriteLease === undefined
        ? {}
        : { verifyWriteLease: context.verifyWriteLease }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
      ...(context.target === undefined ? {} : { target: context.target }),
    };
    const writeContext = {
      ...baseFileContext,
      operationId: `tool:${call.id}:output`,
    };
    const { path, mode, contentType } = request.output;
    try {
      let existingRevision: string | undefined;
      if (mode === "append" || mode === "replace") {
        try {
          const stat = (await fileSystem.execute({ action: "stat", path }, baseFileContext)) as {
            file?: { revision?: string };
          };
          existingRevision = stat.file?.revision;
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code !== "file_not_found") throw error;
        }
      }
      const saved = (
        mode === "append" && existingRevision !== undefined
          ? await fileSystem.execute(
              { action: "append", path, content, expectedRevision: existingRevision },
              writeContext,
            )
          : await fileSystem.execute(
              {
                action: "write",
                path,
                content,
                mode: existingRevision !== undefined ? "replace" : "create",
                ...(existingRevision === undefined ? {} : { expectedRevision: existingRevision }),
                ...(contentType === undefined ? {} : { contentType }),
              },
              writeContext,
            )
      ) as { file?: Record<string, unknown> };
      const writtenBytes = new TextEncoder().encode(content).byteLength;
      const preview = content.length > 400 ? `${content.slice(0, 400)}…` : content;
      return {
        observation: JSON.stringify({
          ok: true,
          output: {
            mode: mode === "append" && existingRevision === undefined ? "create" : mode,
            writtenChars: content.length,
            writtenBytes,
            preview,
            ...(saved.file === undefined ? {} : { file: saved.file }),
          },
        }),
      };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error instanceof Error) {
        throw domainError(
          "INVALID_MESSAGE",
          `run_js 写入文件失败（${String(error.code)}）：${error.message}`,
          false,
        );
      }
      throw error;
    }
  });
}
