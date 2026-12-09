import { estimateTextTokens } from "@duoflow/agent-core";
import {
  domainError,
  type ToolCall,
  type ToolCapability,
  ToolCapabilitySchema,
} from "@duoflow/contracts";
import { z } from "zod";
import type {
  ToolExecutionContext,
  ToolFileReadBudgetState,
  ToolRegistry,
} from "../tools/registry";
import {
  parseDiscriminatedActionInput,
  schemaPropertyKeySet,
  stripInactiveActionKeys,
} from "./action-schema";
import type { FileAction, FileContext, FileRange, FileSystemService } from "./file-system";
import { verifyResearchArtifacts } from "./research-verification";
import { defineTool, objectParameters } from "./tool-definition";

const fileRangeSchema = z
  .object({
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().optional(),
    startLine: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
    tailLines: z.number().int().positive().optional(),
  })
  .strict();
const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MODEL_READ_MIN_TOKENS = 64;
const MODEL_READ_DEFAULT_TOKENS = 6_000;
const MODEL_READ_MAX_TOKENS = 16_000;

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
      maxOutputTokens: z.number().int().min(1).max(16_000).optional(),
      encoding: z.enum(["utf-8", "utf8"]).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("search"),
      path: z.string().max(1_024).optional(),
      fileRef: z.string().min(1).max(4_096).optional(),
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
      maxOutputTokens: z.number().int().min(1).max(16_000).optional(),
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
              replaceAll: z.boolean().optional(),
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
      path: z.string().min(1).max(1_024).optional(),
      paths: z.array(z.string().min(1).max(1_024)).min(1).max(50).optional(),
      expectedRevision: z.string().min(1).max(1_024).optional(),
    })
    .strict()
    .refine(
      (value) =>
        (value.path !== undefined &&
          value.expectedRevision !== undefined &&
          value.paths === undefined) ||
        (value.paths !== undefined && value.path === undefined),
      {
        message: "remove 单文件删除须同时提供 path 与 expectedRevision；批量清理请提供 paths 数组",
      },
    ),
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

// remove 丢弃工作区文件且不保留可回滚版本，不能与 write/append/edit 共用
// replay:"reconcile" 的可逆写能力，否则恢复路径会把删除当成可协调重放的动作。
const fileSystemRemove = {
  ...fileSystemRead,
  effect: "external-write",
  risk: "high",
  replay: "never",
} as const;

const fileSystemWriteActions = new Set<string>(["write", "append", "edit"]);

/** 能力对象必须交给契约层校验；policy 里的 runtime 属于 ToolRuntimePolicy，不属于 capability。 */
function fileSystemCapabilityFor(action: string): ToolCapability {
  const policy =
    action === "remove"
      ? fileSystemRemove
      : fileSystemWriteActions.has(action)
        ? fileSystemWrite
        : fileSystemRead;
  const { runtime: _runtime, ...capability } = policy;
  return ToolCapabilitySchema.parse(capability);
}

const fileRangeParameterSchema = {
  type: "object",
  properties: {
    offset: { type: "integer", minimum: 0, description: "UTF-16 字符偏移量（非行号）" },
    limit: {
      type: "integer",
      minimum: 1,
      description: "UTF-16 字符数上限（不是行数）；按行读取请使用 startLine/endLine",
    },
    startLine: { type: "integer", minimum: 1, description: "起始行号（从 1 开始）" },
    endLine: { type: "integer", minimum: 1, description: "结束行号（含）" },
    tailLines: {
      type: "integer",
      minimum: 1,
      description: "读取文件末尾 N 行（适合 JSONL/日志断点续传核对最新记录）",
    },
  },
  additionalProperties: false,
} as const;

const fileSystemParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: [
        "info",
        "workspaces",
        "verify_research",
        "list",
        "stat",
        "read",
        "search",
        "write",
        "append",
        "edit",
        "remove",
      ],
    },
    scope: { type: "string", enum: ["conversation"] },
    workspaceId: {
      type: "string",
      minLength: 1,
      maxLength: 512,
      description: "conversation 只读操作可指定 workspaces 返回的同源工作区，跨站共享可传 shared",
    },
    path: { type: "string", maxLength: 1_024, description: "相对路径（不含前导 / 或 ..）" },
    paths: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: { type: "string", minLength: 1, maxLength: 1_024 },
      description: "仅 action=remove 批量删除临时文件时使用，无需逐一提供 expectedRevision",
    },
    fileRef: { type: "string", minLength: 1, maxLength: 4_096 },
    range: fileRangeParameterSchema,
    cursor: { type: "string", maxLength: 65_536 },
    recursive: { type: "boolean", description: "仅 action=list 时生效，递归列出子目录" },
    maxBytes: { type: "integer", minimum: 1, maximum: 8 * 1024 * 1024 },
    maxMs: { type: "integer", minimum: 1, maximum: 1_000 },
    maxOutputTokens: { type: "integer", minimum: 1, maximum: 16_000 },
    encoding: { type: "string", enum: ["utf-8", "utf8"] },
    maxChars: {
      type: "integer",
      minimum: 1,
      maximum: 64_000,
      description: "仅 action=read 时生效，单次读取最大字符数",
    },
    query: {
      type: "string",
      minLength: 1,
      maxLength: 8_192,
      description: "仅 action=search 必填，搜索关键词",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "仅 list/search/workspaces 返回条数上限（1-100）；read 字符上限请传 maxChars 或 range.limit",
    },
    caseSensitive: { type: "boolean", description: "仅 action=search 时生效" },
    content: { type: "string", maxLength: 30 * 1024 * 1024 },
    contentType: { type: "string", maxLength: 256 },
    mode: {
      type: "string",
      enum: ["create", "replace"],
      description: "write 写入模式：默认 create；覆盖已有文件须传 replace 并提供 expectedRevision",
    },
    expectedRevision: {
      type: "string",
      minLength: 1,
      maxLength: 1_024,
      description:
        "乐观锁版本号（来自 list/stat/write 返回的 file.revision）；write(replace)、append、edit、单文件 remove 必填",
    },
    sourceRef: {
      type: "object",
      description:
        "从已有文件或工具产物直接复制/追加正文：kind=local_file/file 时提供 path 或 fileRef（可选 range 截取片段）；kind=page_text/model_result/attachment 时提供 ref 或 id",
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
        range: fileRangeParameterSchema,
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
          find: { type: "string", minLength: 1, maxLength: 100_000, description: "要匹配的原文" },
          replacement: { type: "string", maxLength: 100_000, description: "替换后的新文本" },
          replaceAll: { type: "boolean", description: "设为 true 时替换所有非重叠匹配项" },
        },
        required: ["find", "replacement"],
        additionalProperties: false,
      },
    },
  },
  ["action"],
);
const fileSystemDeclaredKeys = schemaPropertyKeySet(fileSystemParameters);

function workspaceId(context: ToolExecutionContext): string {
  const conversationId = context.conversationId?.trim();
  if (!conversationId) throw domainError("PERMISSION_DENIED", "FileSystem 必须绑定当前会话");
  const origin = siteOrigin(context);
  return `origin:${origin}:conversation:${conversationId}`;
}

function siteOrigin(context: ToolExecutionContext): string {
  const raw = (context.workspaceOrigin ?? context.site ?? "").trim();
  if (!raw || raw === "about:blank") return "about:blank";
  try {
    const url = new URL(raw);
    if (url.username || url.password) {
      throw new Error("invalid origin");
    }
    if (["http:", "https:", "chrome-extension:"].includes(url.protocol)) {
      return url.origin;
    }
    if (url.protocol === "file:") return "file:";
    if (url.protocol === "about:") return "about:blank";
    throw new Error("unsupported protocol");
  } catch {
    throw domainError("PERMISSION_DENIED", "FileSystem 站点标识无效");
  }
}

const SHARED_WORKSPACE_ID = "shared:global";

function selectedWorkspaceId(value: unknown, _context: ToolExecutionContext): string {
  if (typeof value !== "string" || value.length > 512) {
    throw domainError("PERMISSION_DENIED", "workspaceId 无效");
  }
  const candidate = value.trim();
  if (candidate === "shared" || candidate === SHARED_WORKSPACE_ID) {
    return SHARED_WORKSPACE_ID;
  }
  if (
    /^origin:(?:https?:\/\/[^\s/]+|chrome-extension:\/\/[^\s/]+|about:blank|file:):conversation:[^\s]+$/u.test(
      candidate,
    )
  ) {
    return candidate;
  }
  throw domainError("PERMISSION_DENIED", "workspaceId 格式无效（请使用已有工作区 ID 或 shared）");
}

function operationId(callId: string): string {
  return `tool:${callId}`;
}

function fileContext(
  context: ToolExecutionContext,
  call: Pick<ToolCall, "id" | "runId">,
  operationIdOverride?: string,
) {
  return {
    workspaceId: workspaceId(context),
    ...(context.conversationId === undefined ? {} : { ownerConvId: context.conversationId }),
    operationId: operationId(operationIdOverride ? `hook:${operationIdOverride}` : call.id),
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

function fileAction(input: FileSystemToolInput): FileAction {
  if (input.action === "write" && input.contentBytes !== undefined) {
    const { contentBytes, operationId: _id, ...rest } = input;
    return { ...rest, content: contentBytes } as FileAction;
  }
  if (input.action === "write" && input.contentBase64 !== undefined) {
    const { contentBase64, operationId: _id, ...rest } = input;
    let binary: string;
    try {
      binary = atob(contentBase64);
    } catch {
      throw domainError("INVALID_MESSAGE", "contentBase64 不是有效 Base64");
    }
    const content = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    if (content.byteLength > MAX_FILE_BYTES)
      throw domainError("INVALID_MESSAGE", "文件超过单文件上限");
    return { ...rest, content } as FileAction;
  }
  return withoutOperationId(input) as FileAction;
}

function fileReadBudgetError(availableTokens: number, requiredTokens?: number) {
  return {
    ok: false,
    code: "file_read_budget_exceeded",
    error: `FileSystem read 超出本轮模型预算（可用 ${Math.max(0, Math.floor(availableTokens))} token）`,
    availableTokens: Math.max(0, Math.floor(availableTokens)),
    ...(requiredTokens === undefined
      ? {}
      : { requiredTokens: Math.max(0, Math.ceil(requiredTokens)) }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** FileContext without the idempotency key; strict optional types reject `operationId: undefined`. */
function contextWithoutOperationId(context: FileContext): FileContext {
  const { operationId: _operationId, ...rest } = context;
  return rest;
}

async function executeBudgetedFileRead(
  service: FileSystemService,
  input: Extract<FileAction, { action: "read" }>,
  context: FileContext,
  budget: ToolFileReadBudgetState,
): Promise<unknown> {
  const available = Math.max(0, Math.floor(budget.remaining));
  if (!available) return fileReadBudgetError(available);
  if (available < MODEL_READ_MIN_TOKENS)
    return fileReadBudgetError(available, MODEL_READ_MIN_TOKENS);
  const requested = Number(input.maxOutputTokens);
  const requestedChars = Math.max(Number(input.maxChars) || 0, Number(input.range?.limit) || 0);
  const requestedTokens =
    Number.isFinite(requested) && requested > 0
      ? Math.min(MODEL_READ_MAX_TOKENS, Math.floor(requested))
      : requestedChars > MODEL_READ_DEFAULT_TOKENS
        ? Math.min(MODEL_READ_MAX_TOKENS, Math.ceil(requestedChars))
        : MODEL_READ_DEFAULT_TOKENS;
  const allocation = Math.min(available, requestedTokens);
  budget.remaining = Math.max(0, available - allocation);
  let maxOutputTokens = Math.max(1, allocation - 128);
  // Each retry narrows `maxOutputTokens`, which is itself part of the action
  // fingerprint FileSystemService compares against the `operationId` record. A
  // retry reusing the call's operationId would therefore trip
  // "operationId 已用于另一份输入" and the model would only see a generic tool
  // failure. Reads have no side effects and never take part in reconciliation
  // (`reconcileFileSystemCall` skips non-write actions), so the retries simply
  // drop the operationId: they neither read nor write an idempotency record, and
  // nothing accumulates in `fileSystemOperations`. The first attempt keeps the
  // call's own id so a repeated dispatch of the same call still hits that cache.
  const baseOperationId = context.operationId;
  try {
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const result = await service.execute(
        { ...input, maxOutputTokens },
        attempt === 0 || baseOperationId === undefined
          ? context
          : contextWithoutOperationId(context),
      );
      if (isRecord(result) && result.ok === false) {
        budget.remaining += allocation;
        return result;
      }
      const serialized = JSON.stringify(result) ?? "null";
      const tokens = Math.ceil(estimateTextTokens(serialized));
      if (tokens <= allocation) {
        budget.consumed += tokens;
        budget.remaining += allocation - tokens;
        return result;
      }
      const bodyTokens =
        isRecord(result) && typeof result.content === "string"
          ? estimateTextTokens(result.content)
          : 0;
      const metadataTokens = Math.max(0, tokens - bodyTokens);
      if (!bodyTokens || metadataTokens >= allocation || maxOutputTokens <= 1) break;
      const bodyBudget = Math.max(1, allocation - metadataTokens);
      const nextMax = Math.min(
        maxOutputTokens - 1,
        Math.floor((maxOutputTokens * bodyBudget) / bodyTokens),
      );
      if (nextMax < 1 || nextMax >= maxOutputTokens) break;
      maxOutputTokens = nextMax;
    }
    budget.remaining += allocation;
    return fileReadBudgetError(available, allocation + 1);
  } catch (error) {
    budget.remaining += allocation;
    throw error;
  }
}

const fileSystemActionStripKeys = new Set(
  [...fileSystemDeclaredKeys].filter((key) => key !== "scope" && key !== "workspaceId"),
);

function normalizeFileSystemArguments(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  const action = next.action;
  if (next.max_chars !== undefined) {
    if (next.maxChars === undefined) next.maxChars = next.max_chars;
    delete next.max_chars;
  }
  if (action === "read") {
    const existingRange =
      next.range && typeof next.range === "object" && !Array.isArray(next.range)
        ? { ...(next.range as Record<string, unknown>) }
        : {};
    let touchedRange = false;
    for (const key of ["maxChars", "max_chars"] as const) {
      if (existingRange[key] !== undefined) {
        if (next.maxChars === undefined) next.maxChars = existingRange[key];
        delete existingRange[key];
        touchedRange = true;
      }
    }
    for (const key of ["offset", "limit", "startLine", "endLine", "tailLines"] as const) {
      if (next[key] !== undefined) {
        if (existingRange[key] === undefined) existingRange[key] = next[key];
        delete next[key];
        touchedRange = true;
      }
    }
    if (touchedRange) {
      if (Object.keys(existingRange).length > 0) next.range = existingRange;
      else delete next.range;
    }
    if (typeof next.maxChars === "number" && next.maxChars > 64_000) {
      next.maxChars = 64_000;
    }
    if (typeof next.maxOutputTokens === "number" && next.maxOutputTokens > 16_000) {
      next.maxOutputTokens = 16_000;
    }
    if (typeof next.maxBytes === "number" && next.maxBytes > 8 * 1024 * 1024) {
      next.maxBytes = 8 * 1024 * 1024;
    }
    if (typeof next.maxMs === "number" && next.maxMs > 1_000) {
      next.maxMs = 1_000;
    }
  } else {
    delete next.maxChars;
    if (action === "list" || action === "search" || action === "workspaces") {
      if (typeof next.limit === "number" && next.limit > 100) {
        next.limit = 100;
      }
    }
    if (action === "search") {
      if (typeof next.maxOutputTokens === "number" && next.maxOutputTokens > 16_000) {
        next.maxOutputTokens = 16_000;
      }
      if (typeof next.maxBytes === "number" && next.maxBytes > 8 * 1024 * 1024) {
        next.maxBytes = 8 * 1024 * 1024;
      }
      if (typeof next.maxMs === "number" && next.maxMs > 1_000) {
        next.maxMs = 1_000;
      }
    }
    if (action === "edit" && Array.isArray(next.edits)) {
      next.edits = next.edits.map((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return item;
        const entry = { ...(item as Record<string, unknown>) };
        if (entry.oldText !== undefined) {
          if (entry.find === undefined) entry.find = entry.oldText;
          delete entry.oldText;
        }
        if (entry.newText !== undefined) {
          if (entry.replacement === undefined) entry.replacement = entry.newText;
          delete entry.newText;
        }
        if (entry.text !== undefined) {
          if (entry.replacement === undefined) entry.replacement = entry.text;
          delete entry.text;
        }
        return entry;
      });
    }
  }
  return stripInactiveActionKeys(
    next,
    fileSystemInputSchema,
    fileSystemActionStripKeys,
  ) as Record<string, unknown>;
}

export async function reconcileFileSystemCall(
  service: FileSystemService,
  call: ToolCall,
  context: ToolExecutionContext,
) {
  if (call.name !== "file_system" || !context.conversationId) return undefined;
  const { scope: _scope, workspaceId: requestedWorkspace, ...raw } = call.arguments;
  const currentWorkspaceId = workspaceId(context);
  let targetWorkspaceId = currentWorkspaceId;
  if (requestedWorkspace !== undefined) {
    try {
      targetWorkspaceId = selectedWorkspaceId(requestedWorkspace, context);
    } catch {
      return undefined;
    }
    if (targetWorkspaceId !== currentWorkspaceId && targetWorkspaceId !== SHARED_WORKSPACE_ID) {
      return undefined;
    }
  }
  const input = parseDiscriminatedActionInput(
    fileSystemInputSchema,
    normalizeFileSystemArguments(raw),
    fileSystemDeclaredKeys,
  );
  if (!isWrite(input.action)) return undefined;
  return service.reconcileOperation(fileAction(input), {
    ...fileContext(context, call, input.action === "write" ? input.operationId : undefined),
    workspaceId: targetWorkspaceId,
  });
}

export function registerFileSystemTool(
  registry: ToolRegistry,
  service: FileSystemService | undefined,
): ToolRegistry {
  registry.register(
    defineTool(
      "file_system",
      "管理会话文件工作区（单文件上限 30 MiB，工作区上限 64 MiB，同一会话跨站导航保持连续）。仅在用户要求保存/导出/整理文件或读写已有工作区文件时使用；普通问答直接回答。stat 返回文件元信息与文本 lineCount；read 支持 range.startLine/endLine 或 range.tailLines 读末尾行；write 默认 mode=create，覆盖已有文件须传 mode=replace 与 expectedRevision；append/edit/单文件 remove 须传 expectedRevision（批量清理临时文件可用 remove + paths 数组）；.jsonl 自动按行校验 JSON 且 append 自动补齐换行。跨站共享 JSON 用 global_store，待办交接用 memo。",
      fileSystemParameters,
      fileSystemRead,
    ),
    async (call, context) => {
      const rawInput = call.arguments as Record<string, unknown>;
      if (rawInput.scope !== undefined && rawInput.scope !== "conversation") {
        throw domainError(
          "INVALID_MESSAGE",
          "file_system 仅管理 conversation 工作区；共享资料请使用 global_store 或 memo",
        );
      }
      if (["namespace", "key", "value", "source"].some((key) => Object.hasOwn(rawInput, key))) {
        throw domainError("INVALID_MESSAGE", "共享资料请使用 global_store / memo");
      }
      if (!service) throw domainError("INVALID_CONFIGURATION", "当前扩展未初始化本地 FileSystem");
      if (rawInput.action === "verify_research" && rawInput.workspaceId !== undefined) {
        throw domainError("INVALID_MESSAGE", "verify_research 只能核验当前会话文件");
      }
      const localArguments = normalizeFileSystemArguments(
        Object.fromEntries(
          Object.entries(rawInput).filter(([key]) => key !== "scope" && key !== "workspaceId"),
        ),
      );
      const parsedInput = parseDiscriminatedActionInput(
        fileSystemInputSchema,
        {
          ...localArguments,
          ...(context.source === "runtime" && rawInput.action === "write"
            ? context.lifecycleFileWrite
            : {}),
        },
        fileSystemDeclaredKeys,
      );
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
        const file = fileContext(context, call);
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
      if (selectedId !== currentWorkspaceId && selectedId !== SHARED_WORKSPACE_ID) {
        if (context.surface === "subagent") {
          throw domainError(
            "PERMISSION_DENIED",
            "子代理不能选择其他会话工作区（可使用当前工作区或 shared）",
          );
        }
        if (
          !(
            "read" === parsedInput.action ||
            ["info", "list", "stat", "search"].includes(parsedInput.action)
          )
        ) {
          throw domainError(
            "PERMISSION_DENIED",
            "其他会话工作区为只读（跨站点写入请使用 workspaceId: 'shared'）",
          );
        }
      }
      const input = fileAction(parsedInput);
      if (
        context.surface === "subagent" &&
        !isWrite(input.action) &&
        context.subagentFileRefs &&
        context.subagentFileRefs.length > 0 &&
        (input.action === "stat" || input.action === "read") &&
        input.fileRef !== undefined &&
        !context.subagentFileRefs.includes(input.fileRef)
      ) {
        throw domainError("PERMISSION_DENIED", "子代理只能读取主 Agent 明确授权的 fileRef");
      }
      const filesystemContext = {
        ...fileContext(context, call, explicitOperationId),
        workspaceId: selectedId,
      };
      try {
        const result =
          input.action === "read" && context.fileReadBudgetState
            ? await executeBudgetedFileRead(
                service,
                input,
                filesystemContext,
                context.fileReadBudgetState,
              )
            : await service.execute(input, filesystemContext);
        return { observation: JSON.stringify(result) };
      } catch (error) {
        if (error instanceof Error && "code" in error && typeof error.code === "string") {
          const domainCode =
            error.code === "file_conflict"
              ? "REVISION_CONFLICT"
              : error.code === "file_scope_denied" || error.code === "file_source_denied"
                ? "PERMISSION_DENIED"
                : error.code === "storage_quota_exceeded" || error.code === "file_too_large"
                  ? "QUOTA_EXCEEDED"
                  : "INVALID_MESSAGE";
          throw domainError(
            domainCode,
            `file_system 失败（${error.code}）：${error.message}`,
            false,
          );
        }
        throw error;
      }
    },
    (call) => {
      const raw = call.arguments as Record<string, unknown>;
      return fileSystemCapabilityFor(String(raw.action));
    },
    undefined,
    undefined,
    undefined,
    normalizeFileSystemArguments,
  );
  registry.register(
    defineTool(
      "verify_research",
      "核验当前深度研究任务的本地来源、引文与报告引用结构；仅检查引用完整性，不证明来源真实性。",
      objectParameters({}, []),
      fileSystemRead,
    ),
    async (call, context) => {
      if (!service) throw domainError("INVALID_CONFIGURATION", "当前扩展未初始化本地 FileSystem");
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
      const file = fileContext(context, call);
      const result = await verifyResearchArtifacts(service, {
        workspaceId: file.workspaceId,
        taskCycleId: context.taskCycleId,
        ...(file.signal === undefined ? {} : { signal: file.signal }),
      });
      return { observation: JSON.stringify(result) };
    },
  );
  return registry;
}

export type { FileRange };
