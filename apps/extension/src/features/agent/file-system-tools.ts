import { domainError, type ToolCapability } from "@web-assist/contracts";
import { z } from "zod";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { FileAction, FileRange, FileSystemService } from "./file-system";
import { GlobalJsonActionSchema, type GlobalJsonFileSystem } from "./global-json";
import { verifyResearchArtifacts } from "./research-verification";
import { defineTool, objectParameters } from "./tool-definition";

const fileRangeSchema = z
  .object({
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().optional(),
    startLine: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
  })
  .strict();
const MAX_FILE_BYTES = 30 * 1024 * 1024;

const fileSourceRefSchema = z
  .object({
    kind: z.enum([
      "local",
      "local_file",
      "file",
      "file_version",
      "page_text",
      "model_result",
      "upload",
      "upload_attachment",
      "attachment",
      "text",
      "result",
      "capture",
    ]),
    fileRef: z.string().min(1).max(4_096).optional(),
    ref: z.string().min(1).max(4_096).optional(),
    id: z.string().min(1).max(4_096).optional(),
    path: z.string().min(1).max(1_024).optional(),
    range: fileRangeSchema.optional(),
  })
  .strict();

const fileSystemInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("workspaces"),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().max(65_536).optional(),
    })
    .strict(),
  z.object({ action: z.literal("verify_research") }).strict(),
  z.object({ action: z.literal("info") }).strict(),
  z
    .object({
      action: z.literal("list"),
      path: z.string().max(1_024).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().max(65_536).optional(),
      recursive: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("stat"),
      path: z.string().max(1_024).optional(),
      fileRef: z.string().min(1).max(4_096).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("read"),
      path: z.string().max(1_024).optional(),
      fileRef: z.string().min(1).max(4_096).optional(),
      range: fileRangeSchema.optional(),
      cursor: z.string().max(65_536).optional(),
      maxChars: z.number().int().min(1).max(64_000).optional(),
      maxBytes: z
        .number()
        .int()
        .min(1)
        .max(8 * 1024 * 1024)
        .optional(),
      maxMs: z.number().int().min(1).max(1_000).optional(),
      maxOutputTokens: z.number().int().min(1).max(8_000).optional(),
      encoding: z.enum(["utf-8", "utf8"]).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("search"),
      path: z.string().max(1_024).optional(),
      query: z.string().min(1).max(8_192),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().max(65_536).optional(),
      caseSensitive: z.boolean().optional(),
      maxBytes: z
        .number()
        .int()
        .min(1)
        .max(8 * 1024 * 1024)
        .optional(),
      maxMs: z.number().int().min(1).max(1_000).optional(),
      maxOutputTokens: z.number().int().min(1).max(8_000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("write"),
      path: z.string().min(1).max(1_024),
      content: z
        .string()
        .max(30 * 1024 * 1024)
        .optional(),
      contentBase64: z
        .string()
        .max(40 * 1024 * 1024)
        .optional(),
      contentBytes: z
        .instanceof(Uint8Array)
        .refine((bytes) => bytes.byteLength <= MAX_FILE_BYTES)
        .optional(),
      contentType: z.string().max(256).optional(),
      mode: z.enum(["create", "replace"]).optional(),
      expectedRevision: z.string().min(1).max(1_024).optional(),
      operationId: z.string().trim().min(1).max(256).optional(),
      encoding: z.enum(["utf-8", "utf8"]).optional(),
      sourceRef: fileSourceRefSchema.optional(),
    })
    .strict()
    .refine(
      (value) =>
        [value.content, value.contentBase64, value.contentBytes, value.sourceRef].filter(
          (entry) => entry !== undefined,
        ).length === 1,
      {
        message: "write 必须且只能提供一种正文或 sourceRef",
      },
    ),
  z
    .object({
      action: z.literal("append"),
      path: z.string().min(1).max(1_024),
      content: z
        .string()
        .max(30 * 1024 * 1024)
        .optional(),
      expectedRevision: z.string().min(1).max(1_024),
      sourceRef: fileSourceRefSchema.optional(),
    })
    .strict()
    .refine((value) => (value.content === undefined) !== (value.sourceRef === undefined), {
      message: "append 必须提供 content 或 sourceRef，且只能提供一个",
    }),
  z
    .object({
      action: z.literal("edit"),
      path: z.string().min(1).max(1_024),
      edits: z
        .array(
          z
            .object({
              find: z.string().min(1).max(100_000).optional(),
              oldText: z.string().min(1).max(100_000).optional(),
              replacement: z.string().max(100_000).optional(),
              newText: z.string().max(100_000).optional(),
              text: z.string().max(100_000).optional(),
            })
            .strict(),
        )
        .min(1)
        .max(100)
        .refine(
          (items) => items.every((item) => item.find !== undefined || item.oldText !== undefined),
          { message: "edit 至少需要 find/oldText 或替换字段" },
        ),
      expectedRevision: z.string().min(1).max(1_024),
    })
    .strict(),
  z
    .object({
      action: z.literal("remove"),
      path: z.string().min(1).max(1_024),
      expectedRevision: z.string().min(1).max(1_024),
    })
    .strict(),
]);

type FileSystemToolInput = z.output<typeof fileSystemInputSchema>;
type FileSystemActionInput =
  | Omit<Extract<FileSystemToolInput, { action: "write" }>, "operationId">
  | Exclude<FileSystemToolInput, { action: "write" | "verify_research" | "workspaces" }>;

const fileSystemRead = {
  scope: "local",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: [],
  runtime: { outputTrust: "generated-data", timeoutMs: 60_000, surfaces: ["agent", "page-ui"] },
} as const;

const fileSystemWrite = {
  ...fileSystemRead,
  effect: "reversible-write",
  risk: "medium",
  replay: "reconcile",
} as const;

const fileSystemParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: [
        "info",
        "workspaces",
        "list",
        "stat",
        "read",
        "search",
        "write",
        "append",
        "edit",
        "remove",
        "verify_research",
        "link_task",
        "legacy_status",
        "resolve_legacy",
        "finalize_legacy",
      ],
    },
    scope: { type: "string", enum: ["conversation", "global"] },
    workspaceId: {
      type: "string",
      minLength: 1,
      maxLength: 512,
      description: "conversation 只读操作可指定 workspaces 返回的同源工作区",
    },
    namespace: { type: "string", minLength: 1, maxLength: 256 },
    key: { type: "string", minLength: 1, maxLength: 120 },
    source: { type: "string", enum: ["current", "legacy"] },
    confirmed: { type: "boolean" },
    value: { type: "string", maxLength: 131_072 },
    description: { type: "string", maxLength: 160 },
    offset: { type: "integer", minimum: 0 },
    path: { type: "string", maxLength: 1_024 },
    fileRef: { type: "string", minLength: 1, maxLength: 4_096 },
    range: {
      type: "object",
      properties: {
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1 },
        startLine: { type: "integer", minimum: 1 },
        endLine: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    cursor: { type: "string", maxLength: 65_536 },
    recursive: { type: "boolean" },
    maxBytes: { type: "integer", minimum: 1, maximum: 8 * 1024 * 1024 },
    maxMs: { type: "integer", minimum: 1, maximum: 1_000 },
    maxOutputTokens: { type: "integer", minimum: 1, maximum: 8_000 },
    encoding: { type: "string", enum: ["utf-8", "utf8"] },
    maxChars: { type: "integer", minimum: 1, maximum: 64_000 },
    query: { type: "string", minLength: 1, maxLength: 8_192 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
    caseSensitive: { type: "boolean" },
    content: { type: "string", maxLength: 30 * 1024 * 1024 },
    contentType: { type: "string", maxLength: 256 },
    mode: { type: "string", enum: ["create", "replace"] },
    expectedRevision: { type: "string", minLength: 1, maxLength: 1_024 },
    sourceRef: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: [
            "local",
            "local_file",
            "file",
            "file_version",
            "page_text",
            "model_result",
            "upload",
            "upload_attachment",
            "attachment",
            "text",
            "result",
            "capture",
          ],
        },
        fileRef: { type: "string", minLength: 1, maxLength: 4_096 },
        ref: { type: "string", minLength: 1, maxLength: 4_096 },
        id: { type: "string", minLength: 1, maxLength: 4_096 },
        path: { type: "string", minLength: 1, maxLength: 1_024 },
        range: { type: "object", additionalProperties: false },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    edits: {
      type: "array",
      maxItems: 100,
      items: {
        type: "object",
        properties: {
          find: { type: "string", minLength: 1, maxLength: 100_000 },
          oldText: { type: "string", minLength: 1, maxLength: 100_000 },
          replacement: { type: "string", maxLength: 100_000 },
          newText: { type: "string", maxLength: 100_000 },
          text: { type: "string", maxLength: 100_000 },
        },
        additionalProperties: false,
      },
    },
  },
  ["action"],
);

function workspaceId(context: ToolExecutionContext): string {
  const conversationId = context.conversationId?.trim();
  if (!conversationId) throw domainError("PERMISSION_DENIED", "FileSystem 必须绑定当前会话");
  const origin = siteOrigin(context);
  return `origin:${origin}:conversation:${conversationId}`;
}

function siteOrigin(context: ToolExecutionContext): string {
  try {
    const url = new URL(context.site);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("invalid origin");
    }
    return url.origin;
  } catch {
    throw domainError("PERMISSION_DENIED", "FileSystem 必须绑定 HTTP(S) 站点");
  }
}

function selectedWorkspaceId(value: unknown, context: ToolExecutionContext): string {
  if (typeof value !== "string" || value.length > 512) {
    throw domainError("PERMISSION_DENIED", "workspaceId 无效");
  }
  const candidate = value.trim();
  const prefix = `origin:${siteOrigin(context)}:conversation:`;
  if (!candidate.startsWith(prefix) || !candidate.slice(prefix.length)) {
    throw domainError("PERMISSION_DENIED", "工作区不存在或不在当前站点目录中");
  }
  return candidate;
}

function operationId(callId: string): string {
  return `tool:${callId}`;
}

function fileContext(context: ToolExecutionContext, callId: string, operationIdOverride?: string) {
  return {
    workspaceId: workspaceId(context),
    ...(context.conversationId === undefined ? {} : { ownerConvId: context.conversationId }),
    operationId: operationId(operationIdOverride ? `hook:${operationIdOverride}` : callId),
    ...(context.signal === undefined ? {} : { signal: context.signal }),
    ...(context.target === undefined ? {} : { target: context.target }),
    ...(context.subagentFileRefs === undefined
      ? {}
      : { allowedFileRefs: context.subagentFileRefs }),
  };
}

function isWrite(action: FileSystemToolInput["action"]): boolean {
  return ["write", "append", "edit", "remove"].includes(action);
}

function withoutOperationId(input: FileSystemToolInput): FileSystemActionInput {
  if (input.action === "verify_research" || input.action === "workspaces") {
    throw new Error("verify_research must be handled before FileSystem execution");
  }
  if (input.action !== "write") return input;
  const { operationId: _ignored, ...write } = input;
  return write;
}

export function registerFileSystemTool(
  registry: ToolRegistry,
  service: FileSystemService | undefined,
  globalJson?: GlobalJsonFileSystem,
): ToolRegistry {
  registry.register(
    defineTool(
      "file_system",
      "管理当前会话的版本化文件工作区；workspaces 可列出同源其他会话工作区，指定 workspaceId 后仅可读取。global JSON 跨站共享，先 list/search 再按需 read，写入要求 expectedRevision。Tampermonkey GM legacy 操作在 Chrome 扩展中不可访问。",
      fileSystemParameters,
      fileSystemRead,
    ),
    async (call, context) => {
      const rawInput = call.arguments as Record<string, unknown>;
      if (rawInput.scope === "global") {
        if (
          rawInput.path !== undefined ||
          rawInput.fileRef !== undefined ||
          rawInput.workspaceId !== undefined
        ) {
          throw domainError(
            "INVALID_MESSAGE",
            "全局 JSON 使用 namespace/key，不接受 workspaceId/path/fileRef",
          );
        }
        if (!globalJson)
          throw domainError("INVALID_CONFIGURATION", "当前扩展未初始化全局 JSON 工作区");
        const action = String(rawInput.action ?? "");
        if (["legacy_status", "resolve_legacy", "finalize_legacy"].includes(action)) {
          return {
            observation: JSON.stringify({
              ok: false,
              code: "platform_limited",
              error: "Chrome 扩展运行时无法访问 Tampermonkey GM 存储。",
            }),
          };
        }
        if (rawInput.source !== undefined) {
          if (action !== "read" || !["current", "legacy"].includes(String(rawInput.source))) {
            throw domainError("INVALID_MESSAGE", "source 仅支持 global read 的 current 或 legacy");
          }
          if (rawInput.source === "legacy") {
            return {
              observation: JSON.stringify({
                ok: false,
                code: "platform_limited",
                error: "Chrome 扩展运行时无法访问 Tampermonkey GM 存储。",
              }),
            };
          }
        }
        const { scope: _scope, source: _source, ...globalArguments } = rawInput;
        const input = GlobalJsonActionSchema.parse(globalArguments);
        return { observation: JSON.stringify(await globalJson.execute(input, context)) };
      }
      if (!service) throw domainError("INVALID_CONFIGURATION", "当前扩展未初始化本地 FileSystem");
      if (rawInput.action === "verify_research" && rawInput.workspaceId !== undefined) {
        throw domainError("INVALID_MESSAGE", "verify_research 只能核验当前会话文件");
      }
      const localArguments = Object.fromEntries(
        Object.entries(rawInput).filter(([key]) => key !== "scope" && key !== "workspaceId"),
      );
      const parsedInput = fileSystemInputSchema.parse(localArguments);
      if (parsedInput.action === "workspaces") {
        if (context.surface === "subagent") {
          return {
            observation: JSON.stringify({
              ok: false,
              code: "policy_denied",
              error: "子代理只能读取主 Agent 授权的 fileRef",
            }),
          };
        }
        return {
          observation: JSON.stringify(
            await service.listWorkspacesForOrigin(siteOrigin(context), {
              ...(parsedInput.limit === undefined ? {} : { limit: parsedInput.limit }),
              ...(parsedInput.cursor === undefined ? {} : { cursor: parsedInput.cursor }),
            }),
          ),
        };
      }
      if (parsedInput.action === "verify_research") {
        if (context.surface === "subagent" || context.researchMode !== true) {
          return {
            observation: JSON.stringify({
              ok: false,
              code: "research_scope_denied",
              error: "仅当前深度调研任务可核验研究产物",
            }),
          };
        }
        if (!context.taskCycleId) {
          return {
            observation: JSON.stringify({
              ok: false,
              code: "research_task_missing",
              error: "缺少当前研究任务周期标识",
            }),
          };
        }
        const file = fileContext(context, call.id);
        const result = await verifyResearchArtifacts(service, {
          workspaceId: file.workspaceId,
          taskCycleId: context.taskCycleId,
          ...(file.signal === undefined ? {} : { signal: file.signal }),
        });
        return { observation: JSON.stringify(result) };
      }
      const explicitOperationId =
        parsedInput.action === "write" ? parsedInput.operationId : undefined;
      const currentWorkspaceId = workspaceId(context);
      const selectedId =
        rawInput.workspaceId === undefined
          ? currentWorkspaceId
          : selectedWorkspaceId(rawInput.workspaceId, context);
      if (selectedId !== currentWorkspaceId) {
        if (context.surface === "subagent") {
          throw domainError("PERMISSION_DENIED", "子代理不能选择其他 FileSystem 工作区");
        }
        if (
          !(
            "read" === parsedInput.action ||
            ["info", "list", "stat", "search"].includes(parsedInput.action)
          )
        ) {
          throw domainError("PERMISSION_DENIED", "其他会话工作区为只读");
        }
        const available = await service.listWorkspacesForOrigin(siteOrigin(context), {
          workspaceId: selectedId,
          limit: 1,
        });
        if (!available.workspaces.some((entry) => entry.workspaceId === selectedId)) {
          throw domainError("PERMISSION_DENIED", "工作区不存在或不在当前站点目录中");
        }
      }
      let input: FileAction;
      if (parsedInput.action === "write" && parsedInput.contentBytes !== undefined) {
        const { contentBytes, ...rest } = parsedInput;
        const action = { ...rest };
        delete action.operationId;
        input = { ...action, content: contentBytes } as FileAction;
      } else if (parsedInput.action === "write" && parsedInput.contentBase64 !== undefined) {
        const { contentBase64, ...rest } = parsedInput;
        let binary: string;
        try {
          binary = atob(contentBase64);
        } catch {
          throw domainError("INVALID_MESSAGE", "contentBase64 不是有效 Base64");
        }
        const content = Uint8Array.from(binary, (character) => character.charCodeAt(0));
        if (content.byteLength > 30 * 1024 * 1024) {
          throw domainError("INVALID_MESSAGE", "文件超过单文件上限");
        }
        const action = { ...rest };
        delete action.operationId;
        input = { ...action, content } as FileAction;
      } else {
        input = withoutOperationId(parsedInput) as FileAction;
      }
      if (context.surface === "subagent") {
        if (!isWrite(input.action)) {
          if (input.action !== "stat" && input.action !== "read")
            throw domainError("PERMISSION_DENIED", "子代理只能使用 FileSystem stat/read");
          if (!input.fileRef || !context.subagentFileRefs?.includes(input.fileRef))
            throw domainError("PERMISSION_DENIED", "子代理只能读取主 Agent 明确授权的 fileRef");
        } else {
          throw domainError("PERMISSION_DENIED", "子代理不能修改 FileSystem");
        }
      }
      return {
        observation: JSON.stringify(
          await service.execute(input, {
            ...fileContext(context, call.id, explicitOperationId),
            workspaceId: selectedId,
          }),
        ),
      };
    },
    (call) => {
      const raw = call.arguments as Record<string, unknown>;
      if (raw.scope === "global") {
        const { scope: _scope, ...globalArguments } = raw;
        const parsedGlobal = GlobalJsonActionSchema.safeParse(globalArguments);
        return (parsedGlobal.success &&
        ["write", "remove", "link_task", "resolve_legacy", "finalize_legacy"].includes(
          parsedGlobal.data.action,
        )
          ? fileSystemWrite
          : fileSystemRead) as unknown as ToolCapability;
      }
      const localArguments = Object.fromEntries(
        Object.entries(raw).filter(([key]) => key !== "scope" && key !== "workspaceId"),
      );
      const parsed = fileSystemInputSchema.safeParse(localArguments);
      return (parsed.success && isWrite(parsed.data.action)
        ? fileSystemWrite
        : fileSystemRead) as unknown as ToolCapability;
    },
  );
  return registry;
}

export type { FileRange };
