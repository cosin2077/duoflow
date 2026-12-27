import { PRODUCT_NAME } from "@duoflow/brand";
import {
  domainError,
  PageContentResolveQuerySchema,
  type PageTarget,
  type RunId,
} from "@duoflow/contracts";
import { z } from "zod";
import { abortableDelay } from "../../platform/async/abortable-delay";
import { RpcClientError } from "../../platform/messaging/client";
import {
  BatchActionStepSchema,
  GuideOverlayStepSchema,
  type PageCommand,
  UploadTargetSchema,
} from "../page-control/types";
import {
  base64ByteLength,
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_FILES,
  MAX_UPLOAD_TOTAL_BYTES,
  uploadFileSizeViolation,
} from "../page-control/upload-policy";
import { isSubagentContext, type ToolExecutionContext, type ToolRegistry } from "../tools/registry";
import { conversationFileSystemWorkspaceId, type FileSystemService } from "./file-system";
import {
  ManagePageAutomationsCommandSchema,
  PAGE_AUTOMATION_RULE_JSON_SCHEMA,
  PageAutomationCommandSchema,
} from "./page-automation-schema";
import { defineTool, emptyParameters, objectParameters } from "./tool-definition";

export type PageCommandSender = (
  target: PageTarget,
  command: PageCommand,
  signal?: AbortSignal,
) => Promise<unknown>;

export type UploadAttachmentResolver = (
  input: { fileRef: string; name?: string; maxBytes?: number },
  context: {
    conversationId?: string;
    site: string;
    workspaceOrigin?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  name: string;
  mimeType: string;
  base64: string;
  size: number;
  fileRef: string;
  revision: string;
}>;

export interface BrowserNavigationExecutor {
  navigateRun(runId: RunId, url: string): Promise<unknown>;
  openRunTab(runId: RunId, url: string): Promise<unknown>;
  goBack(runId: RunId): Promise<unknown>;
  waitForDocument(runId: RunId, signal?: AbortSignal): Promise<unknown>;
}

const contentRead = {
  scope: "page",
  effect: "read",
  risk: "low",
  executor: "content",
  replay: "safe",
  permissions: [],
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent", "page-ui"] },
} as const;
const contentWait = {
  ...contentRead,
  runtime: { outputTrust: "page", timeoutMs: 65_000, surfaces: ["agent", "page-ui"] },
} as const;
const contentWrite = {
  scope: "page",
  effect: "reversible-write",
  risk: "medium",
  executor: "content",
  replay: "reconcile",
  permissions: [],
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent", "page-ui"] },
} as const;
const contentBatchWrite = {
  ...contentWrite,
  runtime: { outputTrust: "page", timeoutMs: 65_000, surfaces: ["agent", "page-ui"] },
} as const;
const sensitivePageWrite = {
  scope: "page",
  effect: "external-write",
  risk: "high",
  executor: "content",
  replay: "never",
  permissions: [],
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent", "page-ui"] },
} as const;
const browserWrite = {
  scope: "browser",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: ["tabs"],
  runtime: { outputTrust: "trusted-status", timeoutMs: 60_000, surfaces: ["agent", "page-ui"] },
} as const;
const pageAutomationParameters = objectParameters(
  {
    action: {
      type: "string",
      enum: ["list", "create", "update", "delete", "enable", "disable", "test", "run_now"],
    },
    id: { type: "string", minLength: 1, maxLength: 64 },
    rule: PAGE_AUTOMATION_RULE_JSON_SCHEMA,
    expectedRevision: { type: "integer", minimum: 1 },
    confirmed: { type: "boolean" },
  },
  ["action"],
);

const IndexedSchema = z.object({
  idx: z.number().int().positive(),
  revision: z.number().int().positive().optional(),
});
const InputSchema = z.object({
  idx: z.number().int().positive().optional(),
  revision: z.number().int().positive().optional(),
  text: z.string().max(200_000),
  mode: z.enum(["replace", "append"]).optional(),
});
const ModifierSchema = z.enum(["shift", "ctrl", "alt", "meta"]);
const ClickSchema = IndexedSchema.extend({
  button: z.enum(["left", "right", "middle"]).default("left"),
  clickCount: z.number().int().min(1).max(3).default(1),
  modifiers: z.array(ModifierSchema).max(4).default([]),
  confirmed: z.boolean().optional(),
});
export const ClickAtArgumentsSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    space: z.enum(["viewport", "document", "element", "normalized"]).default("viewport"),
    origin_x: z.number().finite().optional(),
    origin_y: z.number().finite().optional(),
    button: z.enum(["left", "right", "middle"]).default("left"),
    clickCount: z.number().int().min(1).max(3).default(1),
    modifiers: z.array(ModifierSchema).max(4).default([]),
    confirmed: z.boolean().optional(),
  })
  .superRefine((input, context) => {
    if (input.space === "element" && input.origin_x === undefined) {
      context.addIssue({
        code: "custom",
        path: ["origin_x"],
        message: "Element origin is required",
      });
    }
    if (input.space === "element" && input.origin_y === undefined) {
      context.addIssue({
        code: "custom",
        path: ["origin_y"],
        message: "Element origin is required",
      });
    }
    if (
      input.space !== "element" &&
      (input.origin_x !== undefined || input.origin_y !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["origin_x"],
        message:
          "origin_x/origin_y 仅用于 space='element'；使用 space='normalized' 或 'viewport' 时请直接把目标坐标传入 x 和 y，不要传 origin_x/origin_y",
      });
    }
  });
export const HoverAtArgumentsSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    space: z.enum(["viewport", "document", "element", "normalized"]).default("normalized"),
    origin_x: z.number().finite().optional(),
    origin_y: z.number().finite().optional(),
  })
  .superRefine((input, context) => {
    if (input.space === "element" && input.origin_x === undefined) {
      context.addIssue({
        code: "custom",
        path: ["origin_x"],
        message: "Element origin is required",
      });
    }
    if (input.space === "element" && input.origin_y === undefined) {
      context.addIssue({
        code: "custom",
        path: ["origin_y"],
        message: "Element origin is required",
      });
    }
    if (
      input.space !== "element" &&
      (input.origin_x !== undefined || input.origin_y !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["origin_x"],
        message:
          "origin_x/origin_y 仅用于 space='element'；使用 space='normalized' 或 'viewport' 时请直接把目标坐标传入 x 和 y",
      });
    }
  });
const PressKeySchema = z.object({
  idx: z.number().int().positive().optional(),
  revision: z.number().int().positive().optional(),
  key: z.string().min(1).max(64),
  modifiers: z.array(ModifierSchema).max(4).default([]),
});
const SendKeysArgumentsSchema = z
  .object({
    keys: z
      .union([z.string().min(1).max(20_000), z.array(z.string().min(1).max(2_000)).min(1).max(64)])
      .optional(),
    text: z.string().min(1).max(20_000).optional(),
    clear_first: z.boolean().optional(),
  })
  .refine((input) => input.keys !== undefined || input.text !== undefined, {
    message: "send_keys requires keys or text",
  });
const SelectSchema = IndexedSchema.extend({
  value: z.string().max(50_000).optional(),
  values: z.array(z.string().max(50_000)).min(1).max(100).optional(),
}).refine(
  (input) => input.value !== undefined || (input.values !== undefined && input.values.length > 0),
  { message: "select_option requires value or values" },
);
const CheckSchema = IndexedSchema.extend({ checked: z.boolean().optional() });
const BatchStepInputSchema = z.preprocess((raw) => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (obj.action === "select" && typeof obj.value === "string" && obj.values === undefined) {
      const { value, ...rest } = obj;
      return { ...rest, values: [value] };
    }
  }
  return raw;
}, BatchActionStepSchema);
const BatchActionsArgumentsSchema = z
  .object({
    steps: z.array(BatchStepInputSchema).min(1).max(16),
    revision: z.number().int().positive().optional(),
    onError: z.enum(["abort", "skip"]).default("abort"),
    stopOnUrlChange: z.boolean().default(true),
    settleMs: z.number().int().min(0).max(2_000).default(320),
    includeSnapshot: z.boolean().default(false),
    confirmed: z.boolean().optional(),
  })
  .strict();
const GuideOverlayArgumentsSchema = z
  .object({
    action: z.enum(["show", "clear"]),
    title: z.string().trim().min(1).max(80).optional(),
    revision: z.number().int().positive().optional(),
    steps: z.array(GuideOverlayStepSchema).min(1).max(8).optional(),
  })
  .strict()
  .refine(
    (input) => input.action !== "show" || (input.steps !== undefined && input.steps.length > 0),
    "action='show' 需要至少 1 个步骤",
  );
const RequestPageControlArgumentsSchema = z
  .object({
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
const DragSchema = z
  .object({
    from_idx: z.number().int().positive(),
    to_idx: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    dx: z.number().finite().default(0),
    dy: z.number().finite().default(0),
    mode: z.enum(["html5", "mouse"]).default("html5"),
  })
  .refine(
    ({ to_idx, dx, dy }) => to_idx !== undefined || dx !== 0 || dy !== 0,
    "A drag target or non-zero offset is required",
  );
const TextUploadFileSchema = z
  .object({ name: z.string().min(1).max(255), content: z.string().max(5_000_000).default("") })
  .strict();
const BinaryUploadFileSchema = z
  .object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    base64: z.string().max(42_000_000),
  })
  .strict();
const AttachedUploadFileSchema = z
  .object({
    fileRef: z.string().trim().min(1).max(4_096),
    name: z.string().trim().min(1).max(255).optional(),
  })
  .strict();
const UploadSchema = z
  .object({
    idx: z.number().int().positive().optional(),
    revision: z.number().int().positive().optional(),
    target: UploadTargetSchema.optional(),
    files: z
      .array(z.union([TextUploadFileSchema, BinaryUploadFileSchema, AttachedUploadFileSchema]))
      .min(1)
      .max(MAX_UPLOAD_FILES),
  })
  .strict()
  .refine((input) => input.idx !== undefined || input.target !== undefined, {
    message: "A file upload target is required",
  });
const ManageSkillRecordingSchema = z
  .object({
    action: z.enum(["start", "pause", "resume", "status", "stop", "retry_save", "cancel"]),
    goal: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((input) => input.action !== "start" || input.goal !== undefined, {
    message: "start 需要 goal",
  });

function skillRecordingArtifactContent(state: Record<string, unknown>): string {
  return JSON.stringify({
    schemaVersion: 1,
    id: state.id,
    goal: state.goal,
    origin: state.origin,
    sourceUrl: state.pageUrl,
    startedAt: state.startedAt,
    stoppedAt: state.stoppedAt,
    steps: state.steps,
    incomplete: state.incomplete === true,
    droppedSteps: state.droppedSteps,
    warnings: state.warnings,
  });
}

let skillRecordingOperationSequence = 0;

function skillRecordingOperationId(action: string, recordingId: string): string {
  const nonce =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${++skillRecordingOperationSequence}`;
  return `skill-recording-${action}:${recordingId}:${nonce}`;
}

function sameSkillRecordingState(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): boolean {
  if (!left || !right) return left === right;
  const leftArtifact =
    left.artifact && typeof left.artifact === "object"
      ? (left.artifact as Record<string, unknown>)
      : undefined;
  const rightArtifact =
    right.artifact && typeof right.artifact === "object"
      ? (right.artifact as Record<string, unknown>)
      : undefined;
  return (
    left.id === right.id &&
    left.conversationId === right.conversationId &&
    left.status === right.status &&
    left.updatedAt === right.updatedAt &&
    skillRecordingArtifactContent(left) === skillRecordingArtifactContent(right) &&
    leftArtifact?.path === rightArtifact?.path &&
    leftArtifact?.fileRef === rightArtifact?.fileRef &&
    leftArtifact?.revision === rightArtifact?.revision
  );
}

const ScrollSchema = z.object({
  idx: z.number().int().positive().optional(),
  revision: z.number().int().positive().optional(),
  direction: z.enum(["up", "down", "left", "right", "top", "bottom"]),
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
});
const PageTextSchema = z
  .object({
    scope: z.enum(["main", "selection", "element", "page"]).optional(),
    segment: z.enum(["block", "paragraph", "sentence"]).default("paragraph"),
    idx: z.number().int().positive().optional(),
    selector: z.string().trim().min(1).max(4_000).optional(),
    snapshotRef: z.string().min(1).optional(),
    cursor: z.string().min(1).optional(),
    textRef: z.string().min(1).optional(),
    elementRef: z.string().min(1).optional(),
    maxChars: z.number().int().min(1).max(32_000).optional(),
    includeBlocks: z.boolean().default(false),
    output: z
      .object({
        path: z.string().trim().min(1).max(1_024),
        mode: z.enum(["create", "replace"]).default("create"),
        expectedRevision: z.string().trim().min(1).max(1_024).optional(),
      })
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.snapshotRef !== undefined) {
      if (
        value.cursor !== undefined ||
        (value.scope !== undefined && value.scope !== "main") ||
        value.idx !== undefined ||
        value.selector !== undefined ||
        value.textRef !== undefined ||
        value.elementRef !== undefined
      ) {
        context.addIssue({
          code: "custom",
          message: "snapshotRef 续读不能混用 scope/idx/selector/cursor/textRef/elementRef",
        });
      }
    }
    if (value.textRef !== undefined && value.elementRef !== undefined) {
      context.addIssue({ code: "custom", message: "textRef 与 elementRef 不能同时提供" });
    }
    if (
      (value.textRef !== undefined || value.elementRef !== undefined) &&
      (value.cursor !== undefined ||
        value.idx !== undefined ||
        value.selector !== undefined ||
        (value.scope !== undefined && value.scope !== "main"))
    ) {
      context.addIssue({
        code: "custom",
        message: "textRef/elementRef 不能与 scope/cursor/idx/selector 混用",
      });
    }
    const effectiveScope =
      value.scope ?? (value.idx !== undefined || value.selector !== undefined ? "element" : "main");
    if (
      effectiveScope === "element" &&
      (value.idx === undefined) === (value.selector === undefined)
    ) {
      context.addIssue({ code: "custom", message: "scope=element 时 idx 与 selector 必须二选一" });
    }
    if (effectiveScope !== "element" && (value.idx !== undefined || value.selector !== undefined)) {
      context.addIssue({
        code: "custom",
        message: `scope=${effectiveScope} 不能同时提供 idx 或 selector（局部元素读取请使用 scope=element 或省略 scope）`,
      });
    }
  })
  .transform((value) => ({
    ...value,
    scope:
      value.scope ??
      (value.idx !== undefined || value.selector !== undefined
        ? ("element" as const)
        : ("main" as const)),
  }));

function normalizePageTextArguments(raw: Record<string, unknown>): Record<string, unknown> {
  const next = { ...raw };
  if (
    next.scope === undefined &&
    (next.selector !== undefined || next.idx !== undefined) &&
    next.snapshotRef === undefined &&
    next.cursor === undefined &&
    next.textRef === undefined &&
    next.elementRef === undefined
  ) {
    next.scope = "element";
  }
  return next;
}

function joinArchivedPageText(
  pages: readonly Record<string, unknown>[],
  options: { isRawTextSlice: boolean },
): string {
  if (pages.length === 0) return "";
  if (options.isRawTextSlice) {
    return pages.map((page) => String(page.text ?? "")).join("");
  }
  const hasStructuredBlocks = pages.every((page) => Array.isArray(page.blocks));
  if (!hasStructuredBlocks) {
    return pages.map((page) => String(page.text ?? "")).join("");
  }
  const paragraphs: string[] = [];
  let activeContinuationParentId: string | undefined;
  for (const page of pages) {
    const blocks = page.blocks as Array<{
      id?: unknown;
      text?: unknown;
      continuation?: { parentBlockId?: unknown; part?: unknown } | undefined;
    }>;
    for (const block of blocks) {
      const piece = typeof block.text === "string" ? block.text : "";
      const continuation =
        block.continuation && typeof block.continuation === "object"
          ? block.continuation
          : undefined;
      const part = typeof continuation?.part === "number" ? continuation.part : undefined;
      const parentId =
        typeof continuation?.parentBlockId === "string" ? continuation.parentBlockId : undefined;
      if (
        part !== undefined &&
        part > 1 &&
        paragraphs.length > 0 &&
        parentId !== undefined &&
        activeContinuationParentId === parentId
      ) {
        paragraphs[paragraphs.length - 1] += piece;
      } else {
        paragraphs.push(piece);
        activeContinuationParentId = parentId;
      }
    }
  }
  return paragraphs.join("\n\n");
}
const ResolveTextSchema = z.object({
  snapshotRef: z.string().min(1),
  queries: z.array(PageContentResolveQuerySchema).min(1).max(100),
});
const PageHtmlSchema = z.object({
  selector: z.string().trim().min(1).max(4_000).optional(),
  maxLength: z.number().int().min(1).max(200_000).default(10_000),
  offset: z.number().int().min(0).max(50_000_000).default(0),
});
const MouseActivitySchema = z.object({
  limit: z.number().int().min(1).max(200).default(40),
});
const WaitSchema = z.object({ ms: z.number().int().min(0).max(60_000) });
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
    reveal: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (["get", "set", "remove"].includes(value.action) && !value.key) {
      context.addIssue({ code: "custom", path: ["key"], message: "A storage key is required" });
    }
  });
const UrlSchema = z
  .object({
    url: z.url().refine((value) => /^https?:\/\//i.test(value), "HTTP(S) required"),
    includeSnapshot: z.boolean().default(true),
  })
  .strict();
const GoBackSchema = z
  .object({
    includeSnapshot: z.boolean().default(true),
  })
  .strict();

const indexedParameters = objectParameters(
  { idx: { type: "integer", minimum: 1 }, revision: { type: "integer", minimum: 1 } },
  ["idx"],
);
const pageSnapshotParameters = objectParameters({
  snapshotRef: { type: "string", minLength: 1 },
  viewportOnly: {
    type: "boolean",
    default: false,
    description: "仅采集当前视口附近的可交互元素，长流/弹窗页面开启可大幅缩小快照体积",
  },
  selector: {
    type: "string",
    minLength: 1,
    maxLength: 4_000,
    description: "可选 CSS 容器选择器，仅采集该局部区域内的可交互元素",
  },
});
const PageSnapshotSchema = z.object({
  snapshotRef: z.string().min(1).optional(),
  viewportOnly: z.boolean().optional(),
  selector: z.string().trim().min(1).max(4_000).optional(),
});
const elementTextParameters = objectParameters({
  idx: { type: "integer", minimum: 1 },
  elementRef: { type: "string", minLength: 1 },
});

function delegatedRefs(context: ToolExecutionContext): readonly string[] {
  return isSubagentContext(context) ? (context.subagentResourceRefs ?? []) : [];
}

function requireDelegatedResource(
  context: ToolExecutionContext,
  ref: unknown,
  kind: "snapshot" | "text" | "element",
): string {
  const value = typeof ref === "string" ? ref.trim() : "";
  if (!isSubagentContext(context)) return value;
  const refs = delegatedRefs(context);
  const prefix = kind === "snapshot" ? "snapshot_" : kind === "text" ? "text_" : "element_";
  if (!refs.length || !value || !refs.includes(value) || !value.startsWith(prefix)) {
    throw domainError("PERMISSION_DENIED", "子代理只能读取主 Agent 明确授权的页面资源");
  }
  return value;
}

function assertSubagentPageRead(
  name: string,
  input: Record<string, unknown>,
  context: ToolExecutionContext,
): void {
  if (!isSubagentContext(context)) return;
  const refs = delegatedRefs(context);
  // Only enforce explicit resource ref scoping when the parent agent provided a whitelist.
  if (refs.length === 0) return;
  if (name === "page_snapshot" || name === "resolve_text") {
    requireDelegatedResource(context, input.snapshotRef, "snapshot");
    return;
  }
  if (name === "get_element_text") {
    requireDelegatedResource(context, input.elementRef, "element");
    return;
  }
  if (name === "get_page_text") {
    if (input.textRef !== undefined) requireDelegatedResource(context, input.textRef, "text");
    else if (input.snapshotRef !== undefined)
      requireDelegatedResource(context, input.snapshotRef, "snapshot");
    else if (input.cursor === undefined) {
      throw domainError("PERMISSION_DENIED", "子代理没有主 Agent 明确授权的页面资源范围");
    }
  }
}

function indexed(input: z.infer<typeof IndexedSchema>) {
  return {
    index: input.idx,
    ...(input.revision === undefined ? {} : { revision: input.revision }),
  };
}

function textMimeType(name: string): string {
  const extension = name.split(".").pop()?.toLowerCase();
  if (extension === "csv") return "text/csv;charset=utf-8";
  if (extension === "html" || extension === "htm") return "text/html;charset=utf-8";
  if (extension === "css") return "text/css;charset=utf-8";
  if (extension === "json") return "application/json;charset=utf-8";
  if (extension === "js" || extension === "mjs") return "text/javascript;charset=utf-8";
  return "text/plain;charset=utf-8";
}

function utf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function requireTarget(target: PageTarget | undefined): PageTarget & { documentId: string } {
  if (!target?.documentId) throw domainError("STALE_TARGET", "The target document is not bound");
  return { ...target, documentId: target.documentId };
}

function observation(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

function hideUndelegatedResourceRefs(value: unknown, context: ToolExecutionContext): unknown {
  if (!isSubagentContext(context) || !value || typeof value !== "object") return value;
  const refs = new Set(context.subagentResourceRefs ?? []);
  const result = { ...(value as Record<string, unknown>) };
  if (Array.isArray(result.blocks)) {
    result.blocks = result.blocks.map((block) => {
      if (
        !block ||
        typeof block !== "object" ||
        typeof (block as { textRef?: unknown }).textRef !== "string" ||
        refs.has((block as { textRef: string }).textRef)
      ) {
        return block;
      }
      const withoutRef = { ...(block as Record<string, unknown>) };
      delete withoutRef.textRef;
      return withoutRef;
    });
  }
  if (Array.isArray(result.items)) {
    result.items = result.items.map((item) => {
      if (!item || typeof item !== "object") return item;
      const visible = { ...(item as Record<string, unknown>) };
      for (const key of ["textRef", "elementRef"] as const) {
        const ref = visible[key];
        if (typeof ref === "string" && !refs.has(ref)) delete visible[key];
      }
      return visible;
    });
  }
  return result;
}

function pageFileSystemWorkspaceId(context: {
  site: string;
  workspaceOrigin?: string;
  conversationId?: string;
}): string {
  return conversationFileSystemWorkspaceId(
    context.conversationId,
    context.workspaceOrigin ?? context.site,
  );
}

function compactSnapshotObject(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const parsed = value as Record<string, unknown>;
  if (typeof parsed.outline === "string" && parsed.outline.length > 0) {
    const nodeCount = Array.isArray(parsed.nodes)
      ? parsed.nodes.length
      : typeof parsed.nodeCount === "number"
        ? parsed.nodeCount
        : 0;
    const { nodes: _omittedNodes, ...compact } = parsed;
    return { ...compact, nodeCount };
  }
  return value;
}

function isLivePageTarget(value: unknown): value is PageTarget & { documentId: string } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { tabId?: unknown }).tabId === "number" &&
    typeof (value as { documentId?: unknown }).documentId === "string" &&
    (value as { documentId: string }).documentId.length > 0
  );
}

export function registerPageTools(
  registry: ToolRegistry,
  send: PageCommandSender,
  navigation: BrowserNavigationExecutor,
  fileSystem?: FileSystemService,
  resolveUploadAttachment?: UploadAttachmentResolver,
): ToolRegistry {
  const execute = async (
    context: ToolExecutionContext,
    command: PageCommand,
  ): Promise<{ observation: string }> => {
    const value = await send(requireTarget(context.target), command, context.signal);
    return { observation: observation(hideUndelegatedResourceRefs(value, context)) };
  };
  const captureCompactSnapshot = async (
    target: PageTarget & { documentId: string },
    context: ToolExecutionContext,
  ): Promise<unknown | undefined> => {
    try {
      const value = await retryTransientPageRead(
        () => send(target, { type: "snapshot" }, context.signal),
        context.signal,
      );
      return compactSnapshotObject(hideUndelegatedResourceRefs(value, context));
    } catch {
      return undefined;
    }
  };
  let skillRecordingCancelPromise: Promise<{ observation: string }> | undefined;
  let skillRecordingCancelConversationId = "";

  registry
    .register(
      defineTool(
        "manage_skill_recording",
        "控制当前页面的演示录制：start 开始，pause/resume 暂停或继续，status 查看脱敏步骤，stop 结束并保存，retry_save 重试待保存记录，cancel 丢弃。只记录可信交互目标和参数占位，不保存输入值；页面刷新后自动暂停并标记不完整。",
        objectParameters(
          {
            action: {
              type: "string",
              enum: ["start", "pause", "resume", "status", "stop", "retry_save", "cancel"],
            },
            goal: { type: "string", maxLength: 500 },
          },
          ["action"],
        ),
        {
          scope: "page",
          effect: "external-write",
          risk: "high",
          executor: "content",
          replay: "never",
          permissions: [],
          runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
        },
      ),
      async (call, context) => {
        const input = ManageSkillRecordingSchema.parse(call.arguments);
        if (context.readOnly || context.surface === "subagent") {
          throw domainError("PERMISSION_DENIED", "只读子代理不能控制页面演示录制");
        }
        const conversationId = context.conversationId?.trim();
        if (!conversationId) throw domainError("PERMISSION_DENIED", "演示录制必须绑定当前会话");
        if (skillRecordingCancelPromise && input.action === "cancel") {
          if (skillRecordingCancelConversationId !== conversationId) {
            throw domainError("PERMISSION_DENIED", "另一个会话的演示录制正在取消");
          }
          return skillRecordingCancelPromise;
        }
        if (skillRecordingCancelPromise && input.action !== "status") {
          return {
            observation: observation({
              ok: false,
              code: "recording_cancel_pending",
              error: "演示录制正在取消，请稍后重试",
            }),
          };
        }
        if (["stop", "retry_save"].includes(input.action) && !fileSystem) {
          throw domainError(
            "PERMISSION_DENIED",
            "当前扩展未初始化本地 FileSystem，录制不能安全保存",
          );
        }
        if (input.action === "retry_save") {
          const status = await send(requireTarget(context.target), {
            type: "manageSkillRecording",
            action: "status",
            conversationId,
          });
          const state =
            status && typeof status === "object" && "state" in status
              ? (status as { state?: Record<string, unknown> }).state
              : undefined;
          if (state?.status !== "stopped") {
            return {
              observation: observation({
                ok: false,
                code: "recording_save_pending",
                error: "当前没有等待保存的演示记录",
              }),
            };
          }
          if (state.artifact && typeof state.artifact === "object") {
            return { observation: observation(status) };
          }
        }
        const command = {
          type: "manageSkillRecording" as const,
          action: input.action === "retry_save" ? ("stop" as const) : input.action,
          conversationId,
          ...(input.goal === undefined ? {} : { goal: input.goal }),
        };
        if (input.action === "cancel") {
          const cancellation = (async (): Promise<{ observation: string }> => {
            const pageTarget = requireTarget(context.target);
            const statusCommand = {
              type: "manageSkillRecording" as const,
              action: "status" as const,
              conversationId,
            };
            const readState = async () => {
              const status = await send(pageTarget, statusCommand);
              return status && typeof status === "object" && "state" in status
                ? (status as { state?: Record<string, unknown> }).state
                : undefined;
            };
            const state = await readState();
            const artifact =
              state?.artifact && typeof state.artifact === "object"
                ? (state.artifact as Record<string, unknown>)
                : undefined;
            let removed:
              | {
                  state: Record<string, unknown>;
                  path: string;
                  content: string;
                  fileContext: Record<string, unknown>;
                }
              | undefined;

            const restoreRemovedArtifact = async () => {
              if (!removed || !fileSystem) return undefined;
              const { signal: _signal, ...recoveryFileContext } = removed.fileContext;
              const restoreContext = {
                ...recoveryFileContext,
                operationId: skillRecordingOperationId("restore", String(removed.state.id)),
              };
              let saved: { file?: Record<string, unknown> };
              try {
                saved = (await fileSystem.execute(
                  {
                    action: "write",
                    path: removed.path,
                    content: removed.content,
                    contentType: "application/json",
                    mode: "create",
                  },
                  restoreContext,
                )) as { file?: Record<string, unknown> };
              } catch (writeError) {
                const existing = (await fileSystem.execute(
                  { action: "stat", path: removed.path },
                  removed.fileContext,
                )) as { file?: Record<string, unknown> };
                const existingContent = (await fileSystem.execute(
                  { action: "read", path: removed.path, maxBytes: 128 * 1024 },
                  removed.fileContext,
                )) as { content?: unknown };
                if (
                  existingContent.content !== removed.content ||
                  !existing.file ||
                  typeof existing.file.fileRef !== "string" ||
                  typeof existing.file.revision !== "string"
                ) {
                  throw writeError;
                }
                saved = existing;
              }
              const restoredFile = saved.file;
              if (
                !restoredFile ||
                typeof restoredFile.path !== "string" ||
                typeof restoredFile.fileRef !== "string" ||
                typeof restoredFile.revision !== "string"
              ) {
                throw domainError("INVALID_MESSAGE", "录制文件已恢复但缺少可追踪 revision");
              }
              let bound = false;
              try {
                const latest = await readState();
                if (sameSkillRecordingState(latest, removed.state)) {
                  const binding = await send(pageTarget, {
                    type: "manageSkillRecording",
                    action: "setArtifact",
                    conversationId,
                    artifact: {
                      path: restoredFile.path,
                      fileRef: restoredFile.fileRef,
                      revision: restoredFile.revision,
                    },
                  });
                  bound =
                    !!binding &&
                    typeof binding === "object" &&
                    !("ok" in binding && (binding as { ok?: unknown }).ok === false);
                }
              } catch {
                bound = false;
              }
              return { file: restoredFile, bound };
            };

            try {
              if (artifact || state?.status === "stopped") {
                if (!fileSystem) {
                  throw domainError(
                    "PERMISSION_DENIED",
                    "无法访问 FileSystem，不能清理演示录制文件",
                  );
                }
                const recordingId = typeof state?.id === "string" ? state.id : "";
                const expectedPath = `skills/recordings/${recordingId.replace(/[^A-Za-z0-9_-]/gu, "_")}.json`;
                if (
                  !recordingId ||
                  (artifact &&
                    (artifact.path !== expectedPath ||
                      typeof artifact.revision !== "string" ||
                      typeof artifact.fileRef !== "string"))
                ) {
                  throw domainError("PERMISSION_DENIED", "录制文件引用无效，已保留录制状态供检查");
                }
                const fileContext = {
                  workspaceId: pageFileSystemWorkspaceId(context),
                  ownerConvId: conversationId,
                  ...(context.signal === undefined ? {} : { signal: context.signal }),
                  ...(context.target === undefined ? {} : { target: context.target }),
                };
                let file: { fileRef: string; path: string; revision: string } | undefined;
                try {
                  const result = (await fileSystem.execute(
                    { action: "stat", path: expectedPath },
                    fileContext,
                  )) as { file?: { fileRef?: unknown; path?: unknown; revision?: unknown } };
                  if (
                    typeof result.file?.fileRef === "string" &&
                    typeof result.file.path === "string" &&
                    typeof result.file.revision === "string"
                  ) {
                    file = {
                      fileRef: result.file.fileRef,
                      path: result.file.path,
                      revision: result.file.revision,
                    };
                  }
                } catch (error) {
                  if (
                    artifact ||
                    !error ||
                    typeof error !== "object" ||
                    !("code" in error) ||
                    error.code !== "file_not_found"
                  ) {
                    throw error;
                  }
                }
                if (file) {
                  if (
                    file.path !== expectedPath ||
                    (artifact &&
                      (file.fileRef !== artifact.fileRef || file.revision !== artifact.revision))
                  ) {
                    throw domainError(
                      "PERMISSION_DENIED",
                      "录制文件引用已变化，已保留录制状态供检查",
                    );
                  }
                  const read = (await fileSystem.execute(
                    { action: "read", path: expectedPath, maxBytes: 128 * 1024 },
                    fileContext,
                  )) as { content?: unknown };
                  const content = skillRecordingArtifactContent(state ?? {});
                  if (typeof read.content !== "string" || read.content !== content) {
                    throw domainError(
                      "PERMISSION_DENIED",
                      "录制路径内容不匹配，已保留文件和录制状态",
                    );
                  }
                  removed = { state: state ?? {}, path: expectedPath, content, fileContext };
                  await fileSystem.execute(
                    {
                      action: "remove",
                      path: expectedPath,
                      expectedRevision: file.revision,
                    },
                    {
                      ...fileContext,
                      operationId: skillRecordingOperationId("cancel", recordingId),
                    },
                  );
                }
              }

              const latest = await readState();
              if (!sameSkillRecordingState(latest, state)) {
                const restored = await restoreRemovedArtifact();
                return {
                  observation: observation({
                    ok: false,
                    code: "recording_changed",
                    error: "演示录制状态在取消期间发生变化，已保留录制文件，请刷新状态后重试",
                    ...(restored ? { artifactRestored: true, artifactBound: restored.bound } : {}),
                  }),
                };
              }
              const result = await send(pageTarget, {
                type: "manageSkillRecording",
                action: "cancel",
                conversationId,
                expectedState: {
                  recordingId: typeof state?.id === "string" ? state.id : null,
                  updatedAt: typeof state?.updatedAt === "number" ? state.updatedAt : null,
                },
              });
              if (
                result &&
                typeof result === "object" &&
                "ok" in result &&
                (result as { ok?: unknown }).ok === false
              ) {
                const restored = await restoreRemovedArtifact();
                return {
                  observation: observation({
                    ...(result as Record<string, unknown>),
                    ...(restored
                      ? {
                          artifactRestored: true,
                          artifactBound: restored.bound,
                          ...(restored.bound
                            ? {}
                            : { recoveryNote: "录制文件已恢复；状态引用未能重绑，请重试取消" }),
                        }
                      : {}),
                  }),
                };
              }
              return { observation: observation(result) };
            } catch (error) {
              if (!removed) throw error;
              try {
                const restored = await restoreRemovedArtifact();
                return {
                  observation: observation({
                    ok: false,
                    code: "recording_cancel_failed",
                    error: error instanceof Error ? error.message : String(error),
                    artifactRestored: true,
                    artifactBound: restored?.bound ?? false,
                    ...(restored?.bound
                      ? {}
                      : { recoveryNote: "录制文件已恢复；状态引用未能重绑，请检查 FileSystem" }),
                  }),
                };
              } catch (restoreError) {
                return {
                  observation: observation({
                    ok: false,
                    code: "recording_cancel_recovery_failed",
                    error: error instanceof Error ? error.message : String(error),
                    recoveryError:
                      restoreError instanceof Error ? restoreError.message : String(restoreError),
                  }),
                };
              }
            }
          })();
          skillRecordingCancelPromise = cancellation;
          skillRecordingCancelConversationId = conversationId;
          try {
            return await cancellation;
          } finally {
            if (skillRecordingCancelPromise === cancellation) {
              skillRecordingCancelPromise = undefined;
              skillRecordingCancelConversationId = "";
            }
          }
        }
        let result = await send(requireTarget(context.target), command);
        if (input.action !== "stop" && input.action !== "retry_save") {
          return { observation: observation(result) };
        }
        if (!fileSystem) {
          throw domainError(
            "PERMISSION_DENIED",
            "当前扩展未初始化本地 FileSystem，录制不能安全保存",
          );
        }
        if (!result || typeof result !== "object" || !("state" in result)) {
          return { observation: observation(result) };
        }
        const state = (result as { state?: Record<string, unknown> }).state;
        if (state?.status !== "stopped" || typeof state.id !== "string") {
          return { observation: observation(result) };
        }
        if (state.artifact && typeof state.artifact === "object") {
          return { observation: observation(result) };
        }
        const saved = await fileSystem.execute(
          {
            action: "write",
            path: `skills/recordings/${state.id.replace(/[^A-Za-z0-9_-]/gu, "_")}.json`,
            content: skillRecordingArtifactContent(state),
            contentType: "application/json",
            mode: "create",
          },
          {
            workspaceId: pageFileSystemWorkspaceId(context),
            ownerConvId: conversationId,
            operationId: `skill-recording:${state.id}`,
            ...(context.signal === undefined ? {} : { signal: context.signal }),
            ...(context.target === undefined ? {} : { target: context.target }),
          },
        );
        const savedFile = (saved as { file?: Record<string, unknown> }).file;
        if (
          !savedFile ||
          typeof savedFile.path !== "string" ||
          typeof savedFile.fileRef !== "string" ||
          typeof savedFile.revision !== "string"
        ) {
          throw domainError("INVALID_MESSAGE", "FileSystem 未返回可追踪的录制文件 revision");
        }
        const artifact = {
          path: savedFile.path,
          fileRef: savedFile.fileRef,
          revision: savedFile.revision,
        };
        const binding = await send(requireTarget(context.target), {
          type: "manageSkillRecording",
          action: "setArtifact",
          conversationId,
          artifact,
        });
        if (
          !binding ||
          typeof binding !== "object" ||
          ("ok" in binding && (binding as { ok?: unknown }).ok === false)
        ) {
          throw domainError(
            "INVALID_MESSAGE",
            `录制文件已保存但无法关联 revision：${savedFile.path}`,
          );
        }
        const boundState =
          "state" in binding && binding.state && typeof binding.state === "object"
            ? (binding as { state: unknown }).state
            : state;
        result = { ...(result as Record<string, unknown>), state: boundState, artifact: savedFile };
        return { observation: observation(result) };
      },
    )
    .register(
      defineTool(
        "manage_page_automations",
        "管理当前网站的持久页面自动化规则；仅支持声明式 remove/hide，不执行任意 JavaScript",
        pageAutomationParameters,
        {
          scope: "page",
          effect: "reversible-write",
          risk: "medium",
          executor: "content",
          replay: "reconcile",
          permissions: [],
          runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
        },
      ),
      async (call, context) => {
        const input = PageAutomationCommandSchema.parse(call.arguments);
        const command = ManagePageAutomationsCommandSchema.parse({
          type: "managePageAutomations",
          command: input,
        });
        if (
          ["create", "update", "enable", "disable", "delete"].includes(input.action) &&
          input.confirmed !== true
        ) {
          const candidate =
            input.rule && typeof input.rule === "object"
              ? (input.rule as Record<string, unknown>)
              : {};
          const scope =
            candidate.scope && typeof candidate.scope === "object"
              ? (candidate.scope as Record<string, unknown>)
              : {};
          return {
            observation: JSON.stringify({
              ok: false,
              code: "confirmation_required",
              need_confirmation: true,
              summary: {
                action: input.action,
                name: String(candidate.name ?? input.id ?? "未命名"),
                origins: Array.isArray(scope.origins) ? scope.origins : [],
                paths: Array.isArray(scope.paths) && scope.paths.length ? scope.paths : ["/*"],
                triggers: Array.isArray(candidate.triggers) ? candidate.triggers : [],
                selectors:
                  candidate.match &&
                  typeof candidate.match === "object" &&
                  Array.isArray((candidate.match as Record<string, unknown>).selectors)
                    ? (candidate.match as Record<string, unknown>).selectors
                    : [],
                actionType:
                  candidate.action && typeof candidate.action === "object"
                    ? (candidate.action as Record<string, unknown>).type
                    : undefined,
              },
            }),
          };
        }
        return execute(context, command);
      },
    )
    .register(
      defineTool(
        "page_snapshot",
        "读取当前页面的阅读顺序语义大纲（含标题、可见正文/表格行、所有可交互控件 [idx] 及状态/下拉选项，新增控件前缀带 * 标记），最多索引 250 个控件；通常一次即可同时完成读页与定位，仅在 truncated=true 时按需用 selector 或 get_page_text 补读",
        pageSnapshotParameters,
        contentRead,
      ),
      async (call, context) => {
        const input = PageSnapshotSchema.parse(call.arguments);
        assertSubagentPageRead("page_snapshot", input, context);
        if (isSubagentContext(context)) {
          return execute(context, {
            type: "getPageText",
            snapshotRef: requireDelegatedResource(context, input.snapshotRef, "snapshot"),
            ownerConvId: context.conversationId ?? "",
            pageKey: context.target?.url ?? context.site,
            scope: "main",
            segment: "paragraph",
            maxChars: 32_000,
            ...(isSubagentContext(context)
              ? { authorizedResourceRefs: [...delegatedRefs(context)] }
              : {}),
          });
        }
        const effectiveViewportOnly =
          input.viewportOnly ??
          (typeof input.snapshotRef === "string" && /^fileRef_/u.test(input.snapshotRef)
            ? true
            : undefined);
        const raw = await execute(context, {
          type: "snapshot",
          ...(effectiveViewportOnly === undefined ? {} : { viewportOnly: effectiveViewportOnly }),
          ...(input.selector === undefined ? {} : { selector: input.selector }),
        });
        if (typeof raw.observation === "string" && raw.observation.startsWith("{")) {
          try {
            const parsed = JSON.parse(raw.observation) as Record<string, unknown>;
            if (typeof parsed.outline === "string" && parsed.outline.length > 0) {
              const nodeCount = Array.isArray(parsed.nodes) ? parsed.nodes.length : 0;
              const { nodes: _omittedNodes, ...compact } = parsed;
              return {
                ...raw,
                observation: observation({ ...compact, nodeCount }),
              };
            }
          } catch {
            // Keep raw observation if parsing fails.
          }
        }
        return raw;
      },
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
            confirmed: { type: "boolean" },
          },
          ["idx"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = ClickSchema.parse(call.arguments);
        return execute(context, {
          type: "click",
          ...indexed(input),
          commitApproved: context.approvalGranted === true,
          button: input.button,
          clickCount: input.clickCount,
          modifiers: input.modifiers,
        });
      },
    )
    .register(
      defineTool(
        "click_at",
        `按坐标点击，仅作为视觉定位兜底。优先调用 page_snapshot，并用 click_element(idx) 操作已有编号的 DOM 元素；只有 canvas、日历网格、地图等快照无法覆盖的视觉目标才使用 click_at。支持 space="normalized"（推荐：传 0..1 视口相对比例，无需手算缩放）或 space="viewport"/"document"/"element"（按截图返回的 coord_scale 与原点换算）；截图和坐标命中都会忽略 ${PRODUCT_NAME} 自身 UI，并返回实际命中元素与 DOM 变更结果。`,
        objectParameters(
          {
            x: { type: "number" },
            y: { type: "number" },
            space: {
              type: "string",
              enum: ["viewport", "document", "element", "normalized"],
              default: "viewport",
            },
            origin_x: {
              type: "number",
              description: "仅在 space='element' 时使用的元素左上角原点 X；其他 space 切勿填写",
            },
            origin_y: {
              type: "number",
              description: "仅在 space='element' 时使用的元素左上角原点 Y；其他 space 切勿填写",
            },
            button: { type: "string", enum: ["left", "right", "middle"], default: "left" },
            clickCount: { type: "integer", minimum: 1, maximum: 3, default: 1 },
            modifiers: {
              type: "array",
              items: { type: "string", enum: ["shift", "ctrl", "alt", "meta"] },
              maxItems: 4,
            },
            confirmed: { type: "boolean" },
          },
          ["x", "y"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = ClickAtArgumentsSchema.parse(call.arguments);
        const approvalContext =
          context.approvalContext?.kind === "click_at_target" ? context.approvalContext : undefined;
        const ignoreOrigin = input.space === "normalized";
        return execute(context, {
          type: "clickAt",
          x: input.x,
          y: input.y,
          space: input.space,
          ...(ignoreOrigin || input.origin_x === undefined ? {} : { originX: input.origin_x }),
          ...(ignoreOrigin || input.origin_y === undefined ? {} : { originY: input.origin_y }),
          button: input.button,
          clickCount: input.clickCount,
          modifiers: input.modifiers,
          ...(approvalContext === undefined
            ? {}
            : { expectedTargetToken: approvalContext.targetToken }),
        });
      },
    )
    .register(
      defineTool(
        "input_text",
        '向页面输入控件写入文本（支持常规输入框、CodeMirror/富文本与同源 iframe 编辑器、登录密码/验证码等表单输入）。传 idx 时默认 mode="replace"（点击并全选覆盖原有内容）；若要在现有文本末尾或当前光标处续写而不清空原文，请传 mode="append" 或省略 idx。同一静态表单的多个独立输入框可在同一轮连续发出多个 input_text 调用并依据返回 readback 确认，无需每填一格就重复 page_snapshot',
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            text: { type: "string" },
            mode: {
              type: "string",
              enum: ["replace", "append"],
              description:
                "写入模式：replace（传 idx 时默认，全选覆盖）或 append（保留原文并在当前光标/末尾追加，适合长编辑器续写）",
            },
          },
          ["text"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = InputSchema.parse(call.arguments);
        return execute(context, {
          type: "input",
          ...(input.idx === undefined ? {} : { index: input.idx }),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          value: input.text,
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          allowSensitive: true,
        });
      },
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
          ["key"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = PressKeySchema.parse(call.arguments);
        return execute(context, {
          type: "pressKey",
          commitApproved: context.approvalGranted === true,
          ...(input.idx === undefined ? {} : { index: input.idx }),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          key: input.key,
          modifiers: input.modifiers,
        });
      },
    )
    .register(
      defineTool(
        "send_keys",
        "通过真实 CDP 键盘事件向当前焦点（含 Canvas / OnlyOffice / 跨域编辑器）发送文本、换行/制表符或组合键序列。传 text 发送文本（自动将 \\n 转为 Enter、\\t 转为 Tab）；传 keys 数组按顺序发送组合键/特殊键/文本（如 ['Control+a', 'Backspace', '13', 'Enter']、['Control+g', 'DaySheet!C3', 'Enter']、['Control+s']）；传 clear_first=true 时先全选清空再输入。",
        objectParameters({
          keys: {
            type: "array",
            items: { type: "string", minLength: 1 },
            minItems: 1,
            maxItems: 64,
            description:
              "按顺序发送的按键或文本数组（支持 Control+a / Control+f / Control+g / Control+s / Shift+Tab / Enter / Tab / Backspace / PageDown / F2 以及普通文本）",
          },
          text: {
            type: "string",
            minLength: 1,
            description: "直接键入的文本（支持 \\n 自动回车、\\t 自动切格）",
          },
          clear_first: {
            type: "boolean",
            description: "是否先发送 Control+a + Backspace 清空当前焦点内容后再键入",
          },
        }),
        contentWrite,
      ),
      async (call, context) => {
        const input = SendKeysArgumentsSchema.parse(call.arguments);
        const combined: string | string[] =
          input.keys !== undefined && input.text !== undefined
            ? [...(Array.isArray(input.keys) ? input.keys : [input.keys]), input.text]
            : (input.keys ?? input.text!);
        return execute(context, {
          type: "sendKeys",
          keys: combined,
          ...(input.clear_first === undefined ? {} : { clearFirst: input.clear_first }),
        });
      },
    )
    .register(
      defineTool(
        "select_option",
        "按 value 或可见文本选择下拉控件中的一个或多个选项；单选传 value，多选（<select multiple>）传 values 字符串数组，返回实际选中项回执",
        objectParameters(
          {
            ...(indexedParameters.properties as Record<string, unknown>),
            value: { type: "string", description: "单个选项的 value 或可见文本" },
            values: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
              maxItems: 100,
              description: "多选下拉控件（multiple）时传入多个选项的 value 或可见文本",
            },
          },
          ["idx"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = SelectSchema.parse(call.arguments);
        const values = input.values ?? (input.value !== undefined ? [input.value] : []);
        return execute(context, {
          type: "selectOption",
          ...indexed(input),
          values,
        });
      },
    )
    .register(
      defineTool("hover_element", "悬停最新页面快照中的元素", indexedParameters, contentWrite),
      async (call, context) =>
        execute(context, { type: "hover", ...indexed(IndexedSchema.parse(call.arguments)) }),
    )
    .register(
      defineTool(
        "hover_at",
        "按坐标悬停页面上的目标位置（用于触发 hover 才显现的隐藏操作按钮或浮层菜单，而不会像 click_at 那样误触发点击跳转）。推荐传 space='normalized'（0..1 视口相对比例）。",
        objectParameters(
          {
            x: { type: "number" },
            y: { type: "number" },
            space: {
              type: "string",
              enum: ["viewport", "document", "element", "normalized"],
              default: "normalized",
            },
            origin_x: {
              type: "number",
              description: "仅在 space='element' 时使用",
            },
            origin_y: {
              type: "number",
              description: "仅在 space='element' 时使用",
            },
          },
          ["x", "y"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = HoverAtArgumentsSchema.parse(call.arguments);
        return execute(context, {
          type: "hoverAt",
          x: input.x,
          y: input.y,
          space: input.space,
          ...(input.origin_x === undefined ? {} : { originX: input.origin_x }),
          ...(input.origin_y === undefined ? {} : { originY: input.origin_y }),
        });
      },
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
          ["idx"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = CheckSchema.parse(call.arguments);
        return execute(context, {
          type: "check",
          ...indexed(input),
          ...(input.checked === undefined ? {} : { checked: input.checked }),
        });
      },
    )
    .register(
      defineTool(
        "page_batch_actions",
        "在当前页面一次顺序执行 1–16 步微事务操作（如批量填表、勾选筛选、点击并等待 DOM/网络请求/延时完成），并在结尾返回统一因果增量回执（DOM 新增、Toast 提示、表单校验报错、触发的 XHR/Fetch 响应与 URL/焦点变化）；传 includeSnapshot=true 时还会自动附带操作后的最新紧凑 page_snapshot，一步完成“执行→等待→再观察”。遇到错误或 URL 跳转时默认自动中止并返回已完成步骤与现场增量，显著减少多轮往返。",
        objectParameters(
          {
            steps: {
              type: "array",
              minItems: 1,
              maxItems: 16,
              items: {
                type: "object",
                properties: {
                  action: {
                    type: "string",
                    enum: [
                      "input",
                      "select",
                      "check",
                      "click",
                      "pressKey",
                      "hover",
                      "scroll",
                      "wait",
                      "waitFor",
                      "waitNetwork",
                    ],
                  },
                  idx: { type: "integer", minimum: 1 },
                  revision: { type: "integer", minimum: 1 },
                  text: { type: "string" },
                  mode: { type: "string", enum: ["replace", "append"] },
                  expectValue: { type: "string" },
                  value: { type: "string" },
                  values: { type: "array", items: { type: "string" }, minItems: 1 },
                  checked: { type: "boolean" },
                  button: { type: "string", enum: ["left", "right", "middle"] },
                  clickCount: { type: "integer", minimum: 1, maximum: 3 },
                  key: { type: "string" },
                  modifiers: {
                    type: "array",
                    items: { type: "string", enum: ["shift", "ctrl", "alt", "meta"] },
                    maxItems: 4,
                  },
                  direction: { type: "string", enum: ["up", "down", "top", "bottom"] },
                  x: { type: "number" },
                  y: { type: "number" },
                  ms: { type: "integer", minimum: 0, maximum: 5_000 },
                  selector: { type: "string" },
                  state: {
                    type: "string",
                    enum: ["present", "visible", "hidden", "gone", "clickable"],
                  },
                  urlIncludes: { type: "string" },
                  method: { type: "string" },
                  statusMin: { type: "integer", minimum: 100, maximum: 599 },
                  statusMax: { type: "integer", minimum: 100, maximum: 599 },
                  timeoutMs: { type: "integer", minimum: 0, maximum: 15_000 },
                },
                required: ["action"],
              },
            },
            revision: { type: "integer", minimum: 1 },
            onError: { type: "string", enum: ["abort", "skip"], default: "abort" },
            stopOnUrlChange: { type: "boolean", default: true },
            settleMs: { type: "integer", minimum: 0, maximum: 2_000, default: 320 },
            includeSnapshot: {
              type: "boolean",
              default: false,
              description:
                "为 true 时在批量操作完成后自动附带最新紧凑 page_snapshot（同页更新或局部刷新场景可省去紧接着再调一轮 page_snapshot）",
            },
            confirmed: { type: "boolean" },
          },
          ["steps"],
        ),
        contentBatchWrite,
      ),
      async (call, context) => {
        const input = BatchActionsArgumentsSchema.parse(call.arguments);
        const batchResult = await execute(context, {
          type: "batchActions",
          steps: input.steps,
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          onError: input.onError,
          stopOnUrlChange: input.stopOnUrlChange,
          settleMs: input.settleMs,
          commitApproved: context.approvalGranted === true,
        });
        if (!input.includeSnapshot || !isLivePageTarget(context.target)) {
          return batchResult;
        }
        try {
          const parsed = JSON.parse(batchResult.observation) as Record<string, unknown>;
          const snapshot = await captureCompactSnapshot(context.target, context);
          if (snapshot !== undefined) {
            return { observation: observation({ ...parsed, snapshot }) };
          }
          return {
            observation: observation({
              ...parsed,
              snapshotNote: "页面可能已发生整页跳转，如需新元素编号请调用 page_snapshot",
            }),
          };
        } catch {
          return batchResult;
        }
      },
    )
    .register(
      defineTool(
        "guide_overlay",
        "在当前页面叠层展示“画圈指路”教学指引（给目标元素标号 ①②③ 并展示说明卡片，支持用户点击“定位”或一键“帮我执行这一步”），不修改网页业务状态；当用户问“在哪里点/怎么设置/教我怎么做”时优先用此工具直接指路。",
        objectParameters(
          {
            action: { type: "string", enum: ["show", "clear"] },
            title: { type: "string", maxLength: 80 },
            revision: { type: "integer", minimum: 1 },
            steps: {
              type: "array",
              minItems: 1,
              maxItems: 8,
              items: {
                type: "object",
                properties: {
                  idx: { type: "integer", minimum: 1 },
                  revision: { type: "integer", minimum: 1 },
                  label: { type: "string", maxLength: 80 },
                  note: { type: "string", maxLength: 240 },
                  allowExecute: { type: "boolean", default: true },
                },
                required: ["idx", "label", "note"],
              },
            },
          },
          ["action"],
        ),
        contentRead,
      ),
      async (call, context) => {
        const input = GuideOverlayArgumentsSchema.parse(call.arguments);
        return execute(context, {
          type: "guideOverlay",
          action: input.action,
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          ...(input.steps === undefined ? {} : { steps: input.steps }),
        });
      },
    )
    .register(
      defineTool(
        "request_page_control",
        "当当前页面反复操作失败或察觉用户正在同时操作页面导致状态/焦点冲突时，弹出友好弹窗告知用户该页面需要暂时完全交给 Agent 操作，并等待用户确认；后台标签页会自动跳过弹窗。",
        objectParameters({
          reason: {
            type: "string",
            maxLength: 200,
            description: "简短说明需要独占当前页面的原因（可选）",
          },
        }),
        contentWait,
      ),
      async (call, context) => {
        const input = RequestPageControlArgumentsSchema.parse(call.arguments);
        return execute(context, {
          type: "exclusiveControl",
          action: "request",
          reason: "agent_requested",
          ...(input.reason === undefined ? {} : { detail: input.reason }),
        });
      },
    )
    .register(
      defineTool(
        "drag_element",
        "将快照元素拖到另一元素或相对偏移位置",
        objectParameters(
          {
            from_idx: { type: "integer", minimum: 1 },
            to_idx: { type: "integer", minimum: 1 },
            revision: { type: "integer", minimum: 1 },
            dx: { type: "number", default: 0 },
            dy: { type: "number", default: 0 },
            mode: { type: "string", enum: ["html5", "mouse"], default: "html5" },
          },
          ["from_idx"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = DragSchema.parse(call.arguments);
        return execute(context, {
          type: "drag",
          sourceIndex: input.from_idx,
          ...(input.to_idx === undefined ? {} : { targetIndex: input.to_idx }),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          deltaX: input.dx,
          deltaY: input.dy,
          mode: input.mode,
        });
      },
    )
    .register(
      defineTool(
        "drag_path",
        "沿多点路径执行连续鼠标/指针拖拽（适用于画布绘制、白板连线、滑块与自由拖拽）。支持 viewport 像素坐标或 normalized(0..1) 视口比例坐标。",
        objectParameters(
          {
            points: {
              type: "array",
              minItems: 2,
              maxItems: 24,
              items: {
                type: "object",
                properties: {
                  x: { type: "number" },
                  y: { type: "number" },
                },
                required: ["x", "y"],
              },
            },
            space: { type: "string", enum: ["viewport", "normalized"], default: "viewport" },
            steps_per_segment: { type: "integer", minimum: 1, maximum: 20, default: 4 },
          },
          ["points"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = z
          .object({
            points: z
              .array(z.object({ x: z.number().finite(), y: z.number().finite() }).strict())
              .min(2)
              .max(24),
            space: z.enum(["viewport", "normalized"]).default("viewport"),
            steps_per_segment: z.number().int().min(1).max(20).default(4),
          })
          .strict()
          .parse(call.arguments);
        return execute(context, {
          type: "dragPath",
          points: input.points,
          space: input.space,
          stepsPerSegment: input.steps_per_segment,
        });
      },
    )
    .register(
      defineTool(
        "upload_files",
        "最多 10 项、单文件 30 MiB、总量 64 MiB。将当前会话附件原件或文本文件填入页面文件控件；结果只确认控件已填入，不代表网站上传成功；状态不明确时不要自动重试。",
        objectParameters(
          {
            idx: {
              type: "integer",
              minimum: 1,
              description: "可选：快照中的文件控件或其 label 编号",
            },
            revision: { type: "integer", minimum: 1 },
            target: {
              type: "object",
              additionalProperties: false,
              properties: {
                label: { type: "string", maxLength: 240 },
                name: { type: "string", maxLength: 255 },
                accept: { type: "string", maxLength: 500 },
                selector: { type: "string", maxLength: 500 },
              },
            },
            files: {
              type: "array",
              minItems: 1,
              maxItems: MAX_UPLOAD_FILES,
              items: {
                oneOf: [
                  {
                    type: "object",
                    additionalProperties: false,
                    required: ["fileRef"],
                    properties: {
                      fileRef: { type: "string", minLength: 1 },
                      name: { type: "string" },
                    },
                  },
                  {
                    type: "object",
                    additionalProperties: false,
                    required: ["name"],
                    properties: { name: { type: "string" }, content: { type: "string" } },
                  },
                  {
                    type: "object",
                    additionalProperties: false,
                    required: ["name", "mimeType", "base64"],
                    properties: {
                      name: { type: "string" },
                      mimeType: { type: "string" },
                      base64: { type: "string" },
                    },
                  },
                ],
              },
            },
          },
          ["files"],
        ),
        {
          ...sensitivePageWrite,
          runtime: { ...sensitivePageWrite.runtime, outputTrust: "attachment" },
        },
      ),
      async (call, context) => {
        const rawFiles =
          call.arguments && typeof call.arguments === "object"
            ? (call.arguments as Record<string, unknown>).files
            : undefined;
        if (Array.isArray(rawFiles) && rawFiles.length > MAX_UPLOAD_FILES) {
          throw domainError("INVALID_MESSAGE", `最多上传 ${MAX_UPLOAD_FILES} 个文件`);
        }
        const input = UploadSchema.parse(call.arguments);
        const targetCommand = {
          type: "prepareUploadTarget" as const,
          ...(input.idx === undefined ? {} : { index: input.idx }),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          ...(input.target === undefined ? {} : { target: input.target }),
        };
        const prepared = await send(requireTarget(context.target), targetCommand);
        const uploadTargetToken =
          typeof prepared === "object" &&
          prepared !== null &&
          "uploadTargetToken" in prepared &&
          typeof prepared.uploadTargetToken === "string"
            ? prepared.uploadTargetToken
            : undefined;
        if (!uploadTargetToken) {
          throw domainError("INTERNAL", "页面未返回有效的上传控件租约");
        }
        const files: Array<{
          name: string;
          mimeType: string;
          base64: string;
          fileRef?: string;
          revision?: string;
        }> = [];
        const sizes: Array<{ name: string; bytes: number }> = [];
        let totalBytes = 0;
        try {
          for (const file of input.files) {
            let resolvedFile: (typeof files)[number];
            if ("fileRef" in file) {
              if (!resolveUploadAttachment) {
                throw domainError("PERMISSION_DENIED", "当前运行环境不能读取会话附件原件");
              }
              const resolved = await resolveUploadAttachment(
                {
                  fileRef: file.fileRef,
                  maxBytes: Math.min(MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_TOTAL_BYTES - totalBytes),
                  ...(file.name === undefined ? {} : { name: file.name }),
                },
                {
                  site: context.site,
                  ...(context.workspaceOrigin === undefined
                    ? {}
                    : { workspaceOrigin: context.workspaceOrigin }),
                  ...(context.conversationId === undefined
                    ? {}
                    : { conversationId: context.conversationId }),
                  ...(context.signal === undefined ? {} : { signal: context.signal }),
                },
              );
              resolvedFile = {
                name: resolved.name,
                mimeType: resolved.mimeType,
                base64: resolved.base64,
                fileRef: resolved.fileRef,
                revision: resolved.revision,
              };
            } else if ("base64" in file) {
              resolvedFile = file;
            } else {
              resolvedFile = {
                name: file.name,
                mimeType: textMimeType(file.name),
                base64: utf8Base64(file.content),
              };
            }
            const bytes = base64ByteLength(resolvedFile.base64);
            const violation = uploadFileSizeViolation([
              ...sizes,
              { name: resolvedFile.name, bytes },
            ]);
            if (violation) throw domainError("INVALID_MESSAGE", violation);
            sizes.push({ name: resolvedFile.name, bytes });
            totalBytes += bytes;
            files.push(resolvedFile);
          }
          return execute(context, {
            type: "uploadFiles",
            uploadTargetToken,
            files,
          });
        } catch (error) {
          await send(requireTarget(context.target), {
            type: "releaseUploadTarget",
            uploadTargetToken,
          }).catch(() => undefined);
          throw error;
        }
      },
    )
    .register(
      defineTool(
        "scroll",
        "滚动页面、Canvas 视图或内部可滚动容器（如自定义下拉菜单、电子表格、虚拟列表、弹窗）；direction 始终必填（支持 up/down/left/right/top/bottom）。传 idx 时滚入或滚动该容器；不传 idx 传 left/right 时通过真实 CDP 滚轮水平滚动；传视口坐标 x/y(>0) 时优先滚动 (x,y) 命中的容器。",
        objectParameters(
          {
            idx: { type: "integer", minimum: 1 },
            revision: { type: "integer", minimum: 1 },
            direction: { type: "string", enum: ["up", "down", "left", "right", "top", "bottom"] },
            x: { type: "number" },
            y: { type: "number" },
          },
          ["direction"],
        ),
        contentWrite,
      ),
      async (call, context) => {
        const input = ScrollSchema.parse(call.arguments);
        return execute(context, {
          type: "scroll",
          ...(input.idx === undefined ? {} : { index: input.idx }),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          ...(input.direction === undefined ? {} : { direction: input.direction }),
          x: input.x,
          y: input.y,
        });
      },
    )
    .register(
      defineTool("get_element_text", "读取快照元素的可见文本", elementTextParameters, contentRead),
      async (call, context) =>
        (() => {
          const input = z
            .object({
              idx: z.number().int().positive().optional(),
              elementRef: z.string().min(1).optional(),
            })
            .parse(call.arguments);
          if (isSubagentContext(context)) {
            assertSubagentPageRead("get_element_text", input, context);
            return execute(context, {
              type: "getPageText",
              elementRef: requireDelegatedResource(context, input.elementRef, "element"),
              ownerConvId: context.conversationId ?? "",
              pageKey: context.target?.url ?? context.site,
              scope: "main",
              segment: "paragraph",
              maxChars: 32_000,
              authorizedResourceRefs: [...delegatedRefs(context)],
            });
          }
          return execute(context, {
            type: "getElementText",
            ...indexed(IndexedSchema.parse(call.arguments)),
          });
        })(),
    )
    .register(
      defineTool(
        "get_page_text",
        `读取页面正文并排除敏感字段和 ${PRODUCT_NAME} 界面`,
        objectParameters({
          scope: {
            type: "string",
            enum: ["main", "selection", "element", "page"],
            default: "main",
            description: "读取范围；传入 selector 或 idx 且省略 scope 时自动推断为 element",
          },
          segment: {
            type: "string",
            enum: ["block", "paragraph", "sentence"],
            default: "paragraph",
          },
          idx: {
            type: "integer",
            minimum: 1,
            description:
              "来自 page_snapshot 的元素序号（与 selector 二选一，自动或显式对应 scope=element）",
          },
          selector: {
            type: "string",
            minLength: 1,
            maxLength: 4_000,
            description: "局部元素 CSS 选择器（与 idx 二选一，自动或显式对应 scope=element）",
          },
          snapshotRef: { type: "string", minLength: 1 },
          textRef: {
            type: "string",
            minLength: 1,
            description:
              "来自 get_page_text(includeBlocks=true) 或 resolve_text 返回的文本分块引用",
          },
          elementRef: {
            type: "string",
            minLength: 1,
            description: "来自 resolve_text 返回的已定位 DOM 元素引用（可直接重读该元素正文）",
          },
          cursor: { type: "string", minLength: 1 },
          maxChars: { type: "integer", minimum: 1, maximum: 32_000, default: 12_000 },
          includeBlocks: {
            type: "boolean",
            default: false,
            description: "默认仅返回紧凑正文 text；仅在需要逐块 textRef 做精确定位或标注时传 true",
          },
          output: {
            type: "object",
            properties: {
              path: { type: "string", minLength: 1, maxLength: 1_024 },
              mode: { type: "string", enum: ["create", "replace"] },
              expectedRevision: { type: "string", minLength: 1, maxLength: 1_024 },
            },
            required: ["path"],
            additionalProperties: false,
          },
        }),
        { ...contentRead, replay: "never" },
      ),
      async (call, context) =>
        (async () => {
          const input = PageTextSchema.parse(call.arguments);
          assertSubagentPageRead("get_page_text", input, context);
          if (input.output !== undefined && context.readOnly && !isSubagentContext(context)) {
            throw domainError("PERMISSION_DENIED", "只读模式不能把页面内容写入 FileSystem");
          }
          const { output, ...pageInput } = input;
          const command = {
            type: "getPageText",
            ...pageInput,
            ...(output === undefined ? {} : { includeBlocks: true }),
            ownerConvId: context.conversationId ?? "",
            pageKey: context.target?.url ?? context.site,
            ...(isSubagentContext(context)
              ? { authorizedResourceRefs: [...delegatedRefs(context)] }
              : {}),
          } as const;
          if (output === undefined) {
            const result = await retryTransientPageRead(
              () => execute(context, command),
              context.signal,
            );
            if (pageInput.includeBlocks && result.observation.length > 12_288) {
              try {
                const parsed = JSON.parse(result.observation) as Record<string, unknown>;
                if (
                  parsed.ok === true &&
                  Array.isArray(parsed.blocks) &&
                  parsed.blocks.length > 0 &&
                  typeof parsed.text === "string"
                ) {
                  const { text: _duplicatedText, ...compact } = parsed;
                  return {
                    ...result,
                    observation: JSON.stringify({ ...compact, textInBlocks: true }),
                  };
                }
              } catch {
                // Keep original observation when non-JSON.
              }
            }
            return result;
          }
          if (!fileSystem) {
            return {
              observation: JSON.stringify({
                ok: false,
                code: "file_scope_denied",
                error: "当前扩展未初始化本地 FileSystem",
              }),
            };
          }
          const pages: Array<Record<string, unknown>> = [];
          const seenCursors = new Set<string>();
          let paginationComplete = false;
          let reason = "pagination_guard_exhausted";
          let bytes = 0;
          let nextCommand: PageCommand = command;
          for (let page = 0; page < 2048; page += 1) {
            context.signal?.throwIfAborted();
            const value = await send(requireTarget(context.target), nextCommand, context.signal);
            context.signal?.throwIfAborted();
            if (!value || typeof value !== "object")
              throw domainError("INVALID_MESSAGE", "页面正文返回格式无效");
            const pageValue = value as Record<string, unknown>;
            if (pageValue.ok === false)
              return {
                observation: JSON.stringify({
                  ...pageValue,
                  output: { archiveError: true, saved: false },
                }),
              };
            if (typeof pageValue.text !== "string")
              throw domainError("INVALID_MESSAGE", "页面正文缺少文本");
            bytes += new TextEncoder().encode(pageValue.text).byteLength;
            if (bytes > 30 * 1024 * 1024)
              throw domainError("QUOTA_EXCEEDED", "页面正文超过FileSystem单文件上限");
            pages.push(pageValue);
            const cursor = pageValue.nextCursor;
            if (typeof cursor !== "string" || !cursor) {
              paginationComplete = pageValue.complete === true;
              reason = paginationComplete ? "" : "pagination_incomplete";
              break;
            }
            if (seenCursors.has(cursor)) {
              reason = "pagination_cursor_repeated";
              break;
            }
            seenCursors.add(cursor);
            nextCommand = {
              type: "getPageText",
              scope: "main",
              segment: "paragraph",
              includeBlocks: true,
              ownerConvId: context.conversationId ?? "",
              ...(isSubagentContext(context)
                ? { authorizedResourceRefs: [...delegatedRefs(context)] }
                : {}),
              cursor,
            };
          }
          const text = joinArchivedPageText(pages, {
            isRawTextSlice: pageInput.textRef !== undefined || pageInput.elementRef !== undefined,
          });
          if (new TextEncoder().encode(text).byteLength > 30 * 1024 * 1024) {
            throw domainError("QUOTA_EXCEEDED", "页面正文超过FileSystem单文件上限");
          }
          const rawFirst = pages[0] ?? {};
          const first =
            pageInput.includeBlocks === false && Object.hasOwn(rawFirst, "blocks")
              ? Object.fromEntries(Object.entries(rawFirst).filter(([key]) => key !== "blocks"))
              : rawFirst;
          const finalPage = pages.at(-1) ?? first;
          const coverage =
            finalPage.coverage && typeof finalPage.coverage === "object"
              ? (finalPage.coverage as Record<string, unknown>)
              : null;
          const coverageComplete = coverage !== null && coverage.complete !== false;
          const captureComplete = paginationComplete && coverageComplete;
          if (!reason && !coverageComplete) reason = "coverage_incomplete";
          const saved = await fileSystem.execute(
            {
              action: "write",
              path: output.path,
              content: text,
              contentType: "text/plain",
              mode: output.mode,
              ...(output.expectedRevision === undefined
                ? {}
                : { expectedRevision: output.expectedRevision }),
            },
            {
              workspaceId: pageFileSystemWorkspaceId(context),
              ...(context.conversationId === undefined
                ? {}
                : { ownerConvId: context.conversationId }),
              ...(context.signal === undefined ? {} : { signal: context.signal }),
              operationId: `tool:${call.id}`,
              provenance: {
                runId: call.runId,
                callId: call.id,
                ...(context.taskCycleId === undefined ? {} : { taskCycleId: context.taskCycleId }),
              },
              ...(context.verifyLease === undefined ? {} : { verifyLease: context.verifyLease }),
              ...(context.verifyWriteLease === undefined
                ? {}
                : { verifyWriteLease: context.verifyWriteLease }),
              ...(context.target === undefined ? {} : { target: context.target }),
            },
          );
          const visibleFirst = hideUndelegatedResourceRefs(first, context);
          return {
            observation: JSON.stringify({
              ...(visibleFirst && typeof visibleFirst === "object" ? visibleFirst : {}),
              output: {
                file: (saved as { file?: unknown }).file,
                complete: captureComplete,
                captureComplete,
                paginationComplete,
                coverageComplete,
                coverage,
                ...(reason ? { reason } : {}),
              },
            }),
          };
        })(),
      (call) =>
        call.arguments.output === undefined
          ? { ...contentRead, permissions: [] }
          : {
              ...contentRead,
              scope: "local",
              effect: "reversible-write",
              risk: "medium",
              replay: "never",
              permissions: [],
            },
      undefined,
      (call) => {
        PageTextSchema.parse(call.arguments);
      },
      undefined,
      normalizePageTextArguments,
    )
    .register(
      defineTool(
        "resolve_text",
        "在 get_page_text 返回的 snapshotRef 范围内精确解析文本引用；重复文本不会默认选择首项",
        objectParameters(
          {
            snapshotRef: { type: "string", minLength: 1 },
            queries: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: z.toJSONSchema(PageContentResolveQuerySchema, {
                target: "draft-7",
                unrepresentable: "any",
                io: "input",
              }),
            },
          },
          ["snapshotRef", "queries"],
        ),
        contentRead,
      ),
      async (call, context) =>
        (() => {
          const input = ResolveTextSchema.parse(call.arguments);
          assertSubagentPageRead("resolve_text", input, context);
          return execute(context, {
            type: "resolveText",
            ...input,
            ownerConvId: context.conversationId ?? "",
            pageKey: context.target?.url ?? context.site,
            ...(isSubagentContext(context)
              ? { authorizedResourceRefs: [...delegatedRefs(context)] }
              : {}),
          });
        })(),
    )
    .register(
      defineTool(
        "get_page_html",
        "获取当前页面 HTML 源码；selector 限定为匹配元素的 outerHTML 拼接，maxLength 控制返回上限",
        objectParameters({
          selector: {
            type: "string",
            description: "CSS 选择器，限定只返回匹配元素的 outerHTML（按文档序拼接）",
          },
          maxLength: {
            type: "integer",
            minimum: 1,
            maximum: 200_000,
            default: 10_000,
            description: "返回长度上限（字符），默认 10000，最大 200000",
          },
          offset: {
            type: "integer",
            minimum: 0,
            default: 0,
            description: "起始字符偏移量（分页续读截断 HTML 时使用，传入上次返回的 nextOffset）",
          },
        }),
        contentRead,
      ),
      async (call, context) =>
        (() => {
          const input = PageHtmlSchema.parse(call.arguments);
          assertSubagentPageRead("get_page_html", input, context);
          return execute(context, { type: "getPageHtml", ...input });
        })(),
    )
    .register(
      defineTool(
        "get_mouse_activity",
        "读取当前页面内存中的脱敏鼠标活动聚合；不读取表单值，也不跨刷新保留",
        objectParameters({
          limit: { type: "integer", minimum: 1, maximum: 200, default: 40 },
        }),
        contentRead,
      ),
      async (call, context) =>
        execute(context, {
          type: "getMouseActivity",
          ...MouseActivitySchema.parse(call.arguments),
        }),
    )
    .register(
      defineTool(
        "wait",
        "等待页面状态变化一段有限时间，最大 60 秒",
        objectParameters({ ms: { type: "integer", minimum: 0, maximum: 60_000 } }, ["ms"]),
        contentWait,
      ),
      async (call, context) => {
        const { ms } = WaitSchema.parse(call.arguments);
        await abortableDelay(ms, context.signal);
        return { observation: `已等待 ${ms} 毫秒` };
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
        contentWait,
      ),
      async (call, context) =>
        execute(context, { type: "waitFor", ...WaitForSchema.parse(call.arguments) }),
    )
    .register(
      defineTool(
        "storage",
        "读取或修改当前页面存储；默认对敏感 Storage 值脱敏，传入 reveal=true 可在审批/自主模式下读取明文值；cookie 读取如需完整值请用 manage_cookies(reveal=true)",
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
          reveal: {
            type: "boolean",
            description:
              "为 true 时返回 localStorage/sessionStorage 的原始明文值（需要审批或自主模式）",
          },
        }),
        sensitivePageWrite,
      ),
      async (call, context) => {
        const parsed = StorageSchema.parse(call.arguments);
        if (parsed.reveal === true && context.approvalGranted !== true) {
          throw domainError("APPROVAL_REQUIRED", "读取页面 Storage 明文值需要用户审批");
        }
        return execute(context, { type: "storage", ...parsed });
      },
      (call) =>
        ["list", "get"].includes(String(call.arguments.action ?? "list"))
          ? call.arguments.reveal === true
            ? { ...sensitivePageWrite, effect: "read" as const, permissions: [] }
            : { ...contentRead, permissions: [] }
          : { ...sensitivePageWrite, permissions: [] },
      (call, context) =>
        call.arguments.reveal === true &&
        context.mode !== "autonomous" &&
        (context as { fullAccessEnabled?: boolean }).fullAccessEnabled !== true,
      (call) => {
        StorageSchema.parse(call.arguments);
      },
    )
    .register(
      defineTool(
        "navigate",
        "在当前运行标签页导航到 HTTP(S) 地址并等待新文档；默认自动附带新页面紧凑 page_snapshot（可直接读页与定位，无需紧接着再调一轮 page_snapshot）",
        objectParameters(
          {
            url: { type: "string" },
            includeSnapshot: {
              type: "boolean",
              default: true,
              description: "导航完成后是否自动附带新页面紧凑 page_snapshot（默认 true）",
            },
          },
          ["url"],
        ),
        browserWrite,
      ),
      async (call, context) => {
        const { url, includeSnapshot } = UrlSchema.parse(call.arguments);
        await navigation.navigateRun(call.runId, url);
        const binding = await (context.signal
          ? navigation.waitForDocument(call.runId, context.signal)
          : navigation.waitForDocument(call.runId));
        if (includeSnapshot && isLivePageTarget(binding)) {
          const snapshot = await captureCompactSnapshot(binding, context);
          if (snapshot !== undefined) {
            return { observation: observation({ navigatedTo: url, snapshot }) };
          }
        }
        return { observation: `已导航到 ${url}` };
      },
    )
    .register(
      defineTool(
        "go_back",
        "返回当前运行标签页的上一页并等待文档；默认自动附带新页面紧凑 page_snapshot",
        objectParameters({
          includeSnapshot: {
            type: "boolean",
            default: true,
            description: "返回后是否自动附带页面紧凑 page_snapshot（默认 true）",
          },
        }),
        browserWrite,
      ),
      async (call, context) => {
        const { includeSnapshot } = GoBackSchema.parse(call.arguments ?? {});
        await navigation.goBack(call.runId);
        const binding = await (context.signal
          ? navigation.waitForDocument(call.runId, context.signal)
          : navigation.waitForDocument(call.runId));
        if (includeSnapshot && isLivePageTarget(binding)) {
          const snapshot = await captureCompactSnapshot(binding, context);
          if (snapshot !== undefined) {
            return { observation: observation({ navigatedBack: true, snapshot }) };
          }
        }
        return { observation: "已返回上一页" };
      },
    );
  return registry;
}

/** Read-only page RPCs can fail transiently while the page is navigating or the
 * content script is re-attaching; retry once silently before surfacing. */
export async function retryTransientPageRead<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
  delayMs = 600,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      !(error instanceof RpcClientError) ||
      error.code === "STALE_TARGET" ||
      error.code === "PERMISSION_DENIED" ||
      signal?.aborted
    )
      throw error;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    signal?.throwIfAborted();
    return run();
  }
}
