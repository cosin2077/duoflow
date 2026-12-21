import {
  estimateModelRequestTokens,
  isNormalModelCompletion,
  type ModelMessage,
  type ModelProvider,
  type ModelRequest,
  stringifyUntrustedEnvelope,
} from "@duoflow/agent-core";
import type { PageTarget, ProviderProfile } from "@duoflow/contracts";
import {
  canonicalSha256Digest,
  type ModelItem,
  type ModelOutputSchema,
  ModelOutputSchemaSchema,
  type ModelProcessingInput,
  ModelProcessingInputSchema,
  mergeLlmHeaders,
  ProviderProfileSchema,
  ReadModelResultInputSchema,
} from "@duoflow/contracts";
import { awaitSignal } from "../../platform/async/await-signal";
import { pdfSummary, pdfText } from "../pdf/attachment";
import type { ReadUserPdf } from "./pdf-tool";

export type ProcessingContext = {
  ownerConvId?: string;
  sessionId?: string;
  documentId?: string | undefined;
  pageKey?: string | undefined;
  site?: string;
  workspaceOrigin?: string;
  signal?: AbortSignal;
  target?: PageTarget;
  operationId?: string;
  allowedFileRefs?: readonly string[];
  readOnly?: boolean;
  verifyLease?: () => Promise<boolean>;
  verifyWriteLease?: () => Promise<boolean>;
  runId?: string;
  callId?: string;
  taskCycleId?: string;
};

type Usage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimated: boolean;
};

type ItemResult = {
  id: string;
  status: "pending" | "completed" | "failed" | "cancelled";
  attempts: number;
  value?: unknown;
  error?: { code: string; message: string } | undefined;
  inputRefs: string[];
  binding?: ModelItem["binding"];
};

export type StoredModelResult = {
  resultRef: string;
  ownerConvId: string;
  documentId?: string | undefined;
  pageKey?: string | undefined;
  expiresAt: number;
  items: ItemResult[];
  status: "completed" | "partial" | "failed" | "cancelled";
  counts: { requested: number; completed: number; failed: number; cancelled: number };
  usage: Usage;
  output?: unknown;
};

export interface ModelResultStorage {
  get(resultRef: string): Promise<StoredModelResult | undefined>;
  put(result: StoredModelResult): Promise<void>;
}

export interface ModelProcessingDependencies {
  resultStorage?: ModelResultStorage;
  loadProfile(model: "default" | "helper", site?: string): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
  readUserPdf?: ReadUserPdf;
  readResource?(ref: string, context: ProcessingContext): Promise<string>;
  readFileSource?(
    fileRef: string,
    range: { offset?: number; limit?: number; startLine?: number; endLine?: number } | undefined,
    context: ProcessingContext,
  ): Promise<{ text: string; complete?: boolean }>;
  writeFileOutput?(
    path: string,
    content: string,
    mode: "create" | "replace",
    expectedRevision: string | undefined,
    context: ProcessingContext,
  ): Promise<unknown>;
  retainResource?(
    ref: string,
    context: ProcessingContext,
  ): (() => void) | undefined | Promise<(() => void) | undefined>;
  now?(): number;
  makeId?(prefix: string): string;
  onProgress?(event: {
    requested: number;
    completed: number;
    failed: number;
    cancelled: number;
  }): void;
}

export type ModelProcessingResponse =
  | {
      ok: true;
      resultRef: string;
      status: StoredModelResult["status"];
      counts: StoredModelResult["counts"];
      usage: Usage;
      items: ItemResult[];
      output?: unknown;
      resultStorageError?: boolean;
    }
  | {
      ok: false;
      error: {
        code: string;
        message: string;
        retryable?: boolean;
        estimate?: number;
        limit?: number;
      };
      items?: ItemResult[];
      counts?: StoredModelResult["counts"];
      resultRef?: string;
      output?: unknown;
      status?: StoredModelResult["status"];
      usage?: Usage;
    };

const RESULT_TTL_MS = 30 * 60 * 1000;
const MAX_SCHEMA_CHARS = 16 * 1024;
const MAX_SCHEMA_DEPTH = 8;
const MAX_SCHEMA_FIELDS = 100;
const MAX_ATTEMPTS = 3;
const MAX_CONCURRENCY = 2;

class ModelProcessingError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ModelProcessingError";
  }
}

function processingError(code: string, message = code): ModelProcessingError {
  return new ModelProcessingError(code, message);
}

function processingCode(error: unknown): string | undefined {
  return error instanceof ModelProcessingError ? error.code : undefined;
}

let activeModelRequests = 0;
type ModelRequestWaiter = {
  resolve: () => void;
  reject: (reason: unknown) => void;
  cleanup: () => void;
  settled: boolean;
};
const modelRequestWaiters: ModelRequestWaiter[] = [];

function clone<T>(value: T): T {
  return structuredClone(value);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`).join(",")}}`;
}

function error(code: string, message: string, retryable = false) {
  return { code, message, ...(retryable ? { retryable: true } : {}) };
}

function countResults(items: ItemResult[], requested: number): StoredModelResult["counts"] {
  return {
    requested,
    completed: items.filter((item) => item.status === "completed").length,
    failed: items.filter((item) => item.status === "failed").length,
    cancelled: items.filter((item) => item.status === "cancelled").length,
  };
}

function parseJson(content: unknown): unknown {
  if (content !== null && typeof content === "object") return clone(content);
  if (typeof content !== "string") throw processingError("invalid_json", "模型没有返回 JSON 内容");
  const text = content
    .trim()
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "");
  return JSON.parse(text);
}

function validateSchema(value: unknown): ModelOutputSchema {
  const parsed = ModelOutputSchemaSchema.safeParse(value);
  if (!parsed.success || JSON.stringify(value).length > MAX_SCHEMA_CHARS) {
    throw processingError("invalid_output_schema", "outputSchema 不符合有限 JSON Schema 合同");
  }
  const fields = { count: 0 };
  const normalize = (raw: unknown, depth: number): Record<string, unknown> => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || depth > MAX_SCHEMA_DEPTH)
      throw processingError("invalid_output_schema", "outputSchema 过深或格式无效");
    const node = raw as Record<string, unknown>;
    const allowed = new Set([
      "type",
      "properties",
      "required",
      "additionalProperties",
      "items",
      "enum",
      "minLength",
      "maxLength",
      "minimum",
      "maximum",
      "exclusiveMinimum",
      "exclusiveMaximum",
      "minItems",
      "maxItems",
    ]);
    if (Object.keys(node).some((key) => !allowed.has(key)) || typeof node.type !== "string")
      throw processingError("invalid_output_schema", "outputSchema 含有不支持字段");
    const output: Record<string, unknown> = { type: node.type };
    if (Array.isArray(node.enum)) output.enum = structuredClone(node.enum);
    const type = node.type;
    if (type === "object") {
      if (
        !node.properties ||
        typeof node.properties !== "object" ||
        Array.isArray(node.properties) ||
        node.additionalProperties !== false
      )
        throw processingError(
          "invalid_output_schema",
          "object schema 必须声明 additionalProperties=false",
        );
      const properties: Record<string, unknown> = Object.create(null);
      for (const [name, child] of Object.entries(node.properties as Record<string, unknown>)) {
        if (!name || name.length > 128)
          throw processingError("invalid_output_schema", "outputSchema 字段名无效");
        fields.count += 1;
        if (fields.count > MAX_SCHEMA_FIELDS)
          throw processingError("invalid_output_schema", "schema 字段数超过 100");
        properties[name] = normalize(child, depth + 1);
      }
      const required = node.required === undefined ? [] : node.required;
      if (
        !Array.isArray(required) ||
        new Set(required).size !== required.length ||
        required.some((name) => typeof name !== "string" || !Object.hasOwn(properties, name))
      )
        throw processingError("invalid_output_schema", "required 必须引用 properties 中的字段");
      output.properties = properties;
      output.required = required;
      output.additionalProperties = false;
    } else if (type === "array") {
      if (!node.items)
        throw processingError("invalid_output_schema", "array schema 必须声明 items");
      const minItems = Number(node.minItems ?? 0);
      const maxItems = Number(node.maxItems ?? 100);
      if (
        !Number.isInteger(minItems) ||
        !Number.isInteger(maxItems) ||
        minItems < 0 ||
        maxItems < minItems ||
        maxItems > 100
      )
        throw processingError("invalid_output_schema", "数组长度范围无效");
      output.items = normalize(node.items, depth + 1);
      output.minItems = minItems;
      output.maxItems = maxItems;
    } else if (type === "string") {
      const minLength = Number(node.minLength ?? 0);
      const maxLength = Number(node.maxLength ?? 16_000);
      if (
        !Number.isInteger(minLength) ||
        !Number.isInteger(maxLength) ||
        minLength < 0 ||
        maxLength < minLength ||
        maxLength > 16_000
      )
        throw processingError("invalid_output_schema", "字符串长度范围无效");
      output.minLength = minLength;
      output.maxLength = maxLength;
    } else if (type === "number" || type === "integer") {
      for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"] as const) {
        if (
          node[key] !== undefined &&
          (typeof node[key] !== "number" || !Number.isFinite(node[key]))
        )
          throw processingError("invalid_output_schema", "数字范围无效");
        if (node[key] !== undefined) output[key] = node[key];
      }
      if (
        typeof output.minimum === "number" &&
        typeof output.maximum === "number" &&
        output.minimum > output.maximum
      )
        throw processingError("invalid_output_schema", "数字范围无效");
    } else if (!["boolean", "null"].includes(type)) {
      throw processingError("invalid_output_schema", "outputSchema 类型无效");
    } else if (
      [
        "properties",
        "required",
        "additionalProperties",
        "items",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
      ].some((key) => key in node)
    ) {
      throw processingError("invalid_output_schema", "scalar schema 含有不适用字段");
    }
    return output;
  };
  const normalized = normalize(parsed.data, 0);
  if (JSON.stringify(normalized).length > MAX_SCHEMA_CHARS)
    throw processingError("invalid_output_schema", "outputSchema 超过 16 KiB");
  return normalized as ModelOutputSchema;
}

async function withModelRequestSlot<T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  while (activeModelRequests >= MAX_CONCURRENCY) {
    await new Promise<void>((resolve, reject) => {
      const waiter: ModelRequestWaiter = {
        resolve,
        reject,
        cleanup: () => undefined,
        settled: false,
      };
      const onAbort = () => {
        const index = modelRequestWaiters.indexOf(waiter);
        if (index >= 0) modelRequestWaiters.splice(index, 1);
        if (waiter.settled) return;
        waiter.settled = true;
        waiter.cleanup();
        reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
      };
      waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      modelRequestWaiters.push(waiter);
    });
  }
  signal.throwIfAborted();
  activeModelRequests += 1;
  try {
    return await operation();
  } finally {
    activeModelRequests -= 1;
    while (activeModelRequests < MAX_CONCURRENCY && modelRequestWaiters.length > 0) {
      const waiter = modelRequestWaiters.shift();
      if (!waiter) break;
      if (waiter.settled) continue;
      waiter.settled = true;
      waiter.cleanup();
      waiter.resolve();
      break;
    }
  }
}

function matchesSchema(value: unknown, schema: ModelOutputSchema): boolean {
  const node = schema as Record<string, unknown>;
  if (
    Array.isArray(node.enum) &&
    !node.enum.some((entry) => stableStringify(entry) === stableStringify(value))
  )
    return false;
  if (node.type === "null") return value === null;
  if (node.type === "string") {
    if (typeof value !== "string") return false;
    const length = Array.from(value).length;
    if (typeof node.minLength === "number" && length < node.minLength) return false;
    if (typeof node.maxLength === "number" && length > node.maxLength) return false;
    return true;
  }
  if (node.type === "boolean") return typeof value === "boolean";
  if (node.type === "number" || node.type === "integer") {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (node.type === "integer" && !Number.isInteger(value))
    )
      return false;
    if (typeof node.minimum === "number" && value < node.minimum) return false;
    if (typeof node.maximum === "number" && value > node.maximum) return false;
    if (typeof node.exclusiveMinimum === "number" && value <= node.exclusiveMinimum) return false;
    if (typeof node.exclusiveMaximum === "number" && value >= node.exclusiveMaximum) return false;
    return true;
  }
  if (node.type === "array") {
    if (!Array.isArray(value)) return false;
    if (typeof node.minItems === "number" && value.length < node.minItems) return false;
    if (typeof node.maxItems === "number" && value.length > node.maxItems) return false;
    return (
      node.items === undefined ||
      value.every((entry) => matchesSchema(entry, node.items as ModelOutputSchema))
    );
  }
  if (node.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    const required = Array.isArray(node.required) ? node.required : [];
    if (required.some((key) => !Object.hasOwn(record, key))) return false;
    const properties = (node.properties ?? {}) as Record<string, ModelOutputSchema>;
    if (
      node.additionalProperties === false &&
      Object.keys(record).some((key) => !Object.hasOwn(properties, key))
    )
      return false;
    return Object.entries(record).every(
      ([key, child]) => properties[key] === undefined || matchesSchema(child, properties[key]),
    );
  }
  return true;
}

function untrustedPrompt(source: unknown): string {
  return stringifyUntrustedEnvelope("model-process-input", source);
}

async function readStream(
  provider: ModelProvider,
  request: ModelRequest,
  signal: AbortSignal,
): Promise<{ content: string; usage: Usage }> {
  let content = "";
  let usage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: true };
  let finished = false;
  for await (const event of provider.stream(request, signal)) {
    if (event.type === "text") content += event.delta;
    if (event.type === "usage")
      usage = {
        promptTokens: event.inputTokens ?? 0,
        completionTokens: event.outputTokens ?? 0,
        totalTokens: event.totalTokens ?? 0,
        estimated: false,
      };
    if (event.type === "finish") finished = isNormalModelCompletion(event.reason);
    signal.throwIfAborted();
  }
  if (!finished) throw new Error("Model processing received an incomplete response");
  return { content, usage };
}

export class ModelProcessingService {
  private readonly results = new Map<string, StoredModelResult>();
  private readonly requests = new Map<
    string,
    { identity: string; resultRef: string; expiresAt: number }
  >();
  private readonly cursors = new Map<
    string,
    {
      resultRef: string;
      index: number;
      offset: number;
      maxChars: number;
      ownerConvId: string;
      expiresAt: number;
      itemIds?: string[];
      fields?: string[];
    }
  >();
  private readonly deps: ModelProcessingDependencies;

  constructor(deps: ModelProcessingDependencies) {
    this.deps = deps;
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  private makeId(prefix: string) {
    return this.deps.makeId?.(prefix) ?? `${prefix}_${crypto.randomUUID()}`;
  }
  private prune() {
    const now = this.now();
    for (const [ref, value] of this.results) if (value.expiresAt <= now) this.results.delete(ref);
    for (const [key, value] of this.requests) if (value.expiresAt <= now) this.requests.delete(key);
    for (const [key, value] of this.cursors) if (value.expiresAt <= now) this.cursors.delete(key);
    for (const cache of [this.requests, this.cursors])
      while (cache.size > 1000) {
        const key = cache.keys().next().value;
        if (key === undefined) break;
        cache.delete(key);
      }
    let resultBytes = [...this.results.values()].reduce(
      (total, result) => total + new TextEncoder().encode(JSON.stringify(result)).byteLength,
      0,
    );
    while (this.results.size > 200 || resultBytes > 32 * 1024 * 1024) {
      const ref = this.results.keys().next().value;
      if (ref === undefined) break;
      const result = this.results.get(ref);
      resultBytes -= new TextEncoder().encode(JSON.stringify(result)).byteLength;
      this.results.delete(ref);
    }
  }
  private async loadResult(ref: string): Promise<StoredModelResult | undefined> {
    this.prune();
    const result = this.deps.resultStorage
      ? await this.deps.resultStorage.get(ref)
      : this.results.get(ref);
    if (!result || result.expiresAt <= this.now()) {
      this.results.delete(ref);
      return undefined;
    }
    this.results.set(ref, result);
    return result;
  }
  private publicResponse(result: StoredModelResult): ModelProcessingResponse {
    const common = {
      resultRef: result.resultRef,
      status: result.status,
      counts: clone(result.counts),
      usage: clone(result.usage),
      items: result.items.map(({ value: _value, ...item }) => clone(item)),
      ...(result.output === undefined ? {} : { output: clone(result.output) }),
    };
    if (result.counts.completed > 0) return { ...common, ok: true };
    return {
      ...common,
      ok: false,
      error:
        result.items.find((item) => item.error)?.error ??
        error(
          result.status === "cancelled" ? "model_cancelled" : "provider_error",
          "没有已完成的模型结果",
        ),
    };
  }
  private checkOwner(result: StoredModelResult, context: ProcessingContext) {
    if (result.ownerConvId !== (context.ownerConvId ?? ""))
      throw processingError("target_outside_context");
    if (result.documentId && result.documentId !== context.documentId)
      throw processingError("stale_ref");
    if (result.pageKey && result.pageKey !== context.pageKey) throw processingError("stale_ref");
  }
  private async resolveInput(
    input: {
      ref?: string | undefined;
      text?: string | undefined;
      fileRef?: string | undefined;
      range?: Record<string, unknown> | undefined;
    },
    context: ProcessingContext,
    releases?: Array<() => void>,
    canRetain?: () => boolean,
  ): Promise<{ text: string; ref?: string }> {
    context.signal?.throwIfAborted();
    if (input.text !== undefined) return { text: input.text };
    const ref = (input.fileRef ?? input.ref)?.replace(/^artifact:/u, "");
    if (ref?.startsWith("artifact_") && this.deps.readUserPdf) {
      if (context.allowedFileRefs !== undefined || input.range)
        throw processingError("pdf_input", "请由主 Agent 使用 read_pdf_attachment 按页读取");
      const pdf = await this.deps
        .readUserPdf(ref, context.ownerConvId, context.signal)
        .catch(() => undefined);
      if (!pdf?.document || pdf.status.state !== "ready")
        throw processingError("pdf_input", pdf ? pdfSummary(pdf) : "当前会话 PDF 附件不可用");
      if (pdf.document.totalChars > 100000)
        throw processingError("pdf_input", "PDF 过长，请用 read_pdf_attachment 按页读取");
      return { text: pdfText(pdf.document), ref };
    }
    if (input.fileRef !== undefined) {
      if (!this.deps.readFileSource) throw processingError("file_scope_denied");
      const file = await this.deps.readFileSource(
        input.fileRef,
        input.range as
          | {
              offset?: number;
              limit?: number;
              startLine?: number;
              endLine?: number;
            }
          | undefined,
        context,
      );
      if (file.complete === false)
        throw processingError("file_scope_denied", "模型输入文件未读完整");
      return { text: file.text, ref: input.fileRef };
    }
    if (!input.ref || !this.deps.readResource) throw processingError("stale_ref");
    const release = await this.deps.retainResource?.(input.ref, context);
    if (canRetain && !canRetain()) {
      release?.();
      throw processingError("model_cancelled", "输入准备已结束");
    }
    if (release) releases?.push(release);
    try {
      return { text: await this.deps.readResource(input.ref, context), ref: input.ref };
    } catch (cause) {
      if (release) {
        const index = releases?.indexOf(release) ?? -1;
        if (index >= 0) {
          releases?.splice(index, 1);
          release();
        }
      }
      throw cause;
    }
  }

  async process(raw: unknown, context: ProcessingContext = {}): Promise<ModelProcessingResponse> {
    this.prune();
    let input: ModelProcessingInput;
    const parsedInput = ModelProcessingInputSchema.safeParse(raw);
    if (!parsedInput.success)
      return {
        ok: false,
        error: error(
          parsedInput.error.issues.some((issue) => issue.path[0] === "outputSchema")
            ? "invalid_output_schema"
            : "invalid_arguments",
          "模型处理参数无效",
        ),
      };
    try {
      input = parsedInput.data;
      input = { ...input, outputSchema: validateSchema(input.outputSchema) };
    } catch (cause) {
      return {
        ok: false,
        error: error("invalid_output_schema", cause instanceof Error ? cause.message : "参数无效"),
      };
    }
    if (input.output !== undefined && context.readOnly)
      return { ok: false, error: error("file_scope_denied", "只读执行不能保存指定输出") };
    if (input.output !== undefined && !this.deps.writeFileOutput) {
      return {
        ok: false,
        error: error("file_scope_denied", "当前扩展尚未启用本地 FileSystem 输出"),
      };
    }
    const processingSignal =
      context.signal === undefined
        ? AbortSignal.timeout(Math.ceil(input.timeoutSec * 1_000))
        : AbortSignal.any([
            context.signal,
            AbortSignal.timeout(Math.ceil(input.timeoutSec * 1_000)),
          ]);
    const cancelledCode = () =>
      processingSignal.reason &&
      typeof processingSignal.reason === "object" &&
      "name" in processingSignal.reason &&
      processingSignal.reason.name === "TimeoutError"
        ? "model_timeout"
        : "model_cancelled";
    context = { ...context, signal: processingSignal };
    let resolvedContext: Array<{ text: string; ref?: string }>;
    let resolvedItems: Array<ModelItem & { inputs: Array<{ text: string; ref?: string }> }>;
    const resourceReleases: Array<() => void> = [];
    let resourcesReleased = false;
    const releaseResources = () => {
      resourcesReleased = true;
      while (resourceReleases.length) {
        try {
          resourceReleases.pop()?.();
        } catch {
          /* Release the remaining owned leases. */
        }
      }
    };
    try {
      resolvedContext = await awaitSignal(
        Promise.all(
          input.context.map((entry) =>
            this.resolveInput(entry, context, resourceReleases, () => !resourcesReleased),
          ),
        ),
        processingSignal,
      );
      resolvedItems = await awaitSignal(
        Promise.all(
          input.items.map(async (item) => ({
            ...item,
            inputs: await Promise.all(
              item.input.map((entry) =>
                this.resolveInput(entry, context, resourceReleases, () => !resourcesReleased),
              ),
            ),
          })),
        ),
        processingSignal,
      );
    } catch (cause) {
      releaseResources();
      if (processingSignal.aborted)
        return {
          ok: false,
          status: "cancelled",
          error: error(cancelledCode(), "模型输入准备已停止"),
        };
      if (cause instanceof ModelProcessingError && cause.code === "pdf_input")
        return { ok: false, error: error("invalid_arguments", cause.message) };
      return {
        ok: false,
        error: error(
          processingCode(cause) === "target_outside_context"
            ? "target_outside_context"
            : processingCode(cause) === "file_scope_denied"
              ? "file_scope_denied"
              : "stale_ref",
          "输入资源不可用",
          true,
        ),
      };
    }
    for (const item of resolvedItems) {
      if (!item.binding) continue;
      const targetRef =
        item.binding.target.kind === "text"
          ? item.binding.target.textRef
          : item.binding.target.elementRef;
      const refs = [...resolvedContext, ...item.inputs]
        .map((entry) => entry.ref)
        .filter((ref): ref is string => Boolean(ref));
      if (!targetRef || !refs.includes(targetRef)) {
        releaseResources();
        return {
          ok: false,
          error: error("invalid_arguments", `item ${item.id} 的 binding 不在显式输入中`),
        };
      }
    }
    let profile: ProviderProfile;
    try {
      profile = await awaitSignal(
        this.deps.loadProfile(input.model, context.site),
        processingSignal,
      );
    } catch (cause) {
      releaseResources();
      if (processingSignal.aborted)
        return {
          ok: false,
          status: "cancelled",
          error: error(cancelledCode(), "模型配置准备已停止"),
        };
      return {
        ok: false,
        error: error(
          "invalid_configuration",
          cause instanceof Error ? cause.message : "模型配置不可用",
        ),
      };
    }
    const profileIdentity = stableStringify({
      id: profile.id,
      kind: profile.kind,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      model: profile.model,
      contextWindow: profile.contextWindow,
      translationModel: profile.translationModel,
      customHeaders: profile.customHeaders ?? {},
    });
    const requestProfile = ProviderProfileSchema.parse({
      ...profile,
      customHeaders: mergeLlmHeaders(profile.customHeaders, input.headers),
    });
    const configurationChanged = async (): Promise<boolean> => {
      try {
        const current = await this.deps.loadProfile(input.model, context.site);
        return (
          stableStringify({
            id: current.id,
            kind: current.kind,
            baseUrl: current.baseUrl,
            apiKey: current.apiKey,
            model: current.model,
            contextWindow: current.contextWindow,
            translationModel: current.translationModel,
            customHeaders: current.customHeaders ?? {},
          }) !== profileIdentity
        );
      } catch {
        return true;
      }
    };
    const inputTokens = estimateModelRequestTokens({
      messages: [
        {
          role: "user",
          content: JSON.stringify({
            instruction: input.instruction,
            context: resolvedContext,
            items: resolvedItems,
            schema: input.outputSchema,
          }),
        },
      ],
      tools: [],
    });
    const outputReserve =
      input.maxOutputTokens * (input.execution === "joint" ? resolvedItems.length : 1);
    const estimate = inputTokens + outputReserve;
    const limit = Math.max(1, profile.contextWindow || 8192);
    if (estimate > limit) {
      releaseResources();
      return {
        ok: false,
        error: { ...error("input_too_large", "模型请求预算超限"), estimate, limit },
      };
    }
    const ownerConvId = context.ownerConvId ?? "";
    const identity = await canonicalSha256Digest({
      input,
      resolvedContext,
      resolvedItems,
      model: profile.model,
      profile: {
        id: profile.id,
        model: profile.model,
        baseUrl: profile.baseUrl,
        contextWindow: profile.contextWindow,
      },
      profileIdentity,
      documentId: context.documentId ?? null,
      pageKey: context.pageKey ?? null,
    });
    if (input.requestKey) {
      const key = JSON.stringify([ownerConvId, input.requestKey]);
      const previous = this.requests.get(key);
      if (previous && previous.expiresAt > this.now()) {
        if (previous.identity !== identity) {
          releaseResources();
          return { ok: false, error: error("idempotency_conflict", "requestKey 已绑定其他输入") };
        }
        const stored = await this.loadResult(previous.resultRef);
        if (stored) {
          releaseResources();
          this.checkOwner(stored, context);
          return this.publicResponse(stored);
        }
      }
    }
    const records: ItemResult[] = resolvedItems.map((item) => ({
      id: item.id,
      status: "pending",
      attempts: 0,
      inputRefs: item.inputs.flatMap((entry) => (entry.ref ? [entry.ref] : [])),
      ...(item.binding ? { binding: clone(item.binding) } : {}),
    }));
    const usage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: true };
    const startedAt = this.now();
    const runOne = async (index: number) => {
      const item = resolvedItems[index];
      const record = records[index];
      if (!item || !record) return;
      const messages: ModelMessage[] = [
        {
          role: "user",
          content: `${input.instruction}\n${untrustedPrompt({ context: resolvedContext, item: { id: item.id, input: item.inputs } })}`,
        },
      ];
      for (; record.attempts < MAX_ATTEMPTS; record.attempts += 1) {
        if (processingSignal.aborted || this.now() - startedAt > input.timeoutSec * 1000) {
          record.status = "cancelled";
          record.error = error(cancelledCode(), "模型处理已停止");
          return;
        }
        try {
          const provider = this.deps.createProvider(requestProfile);
          const request: ModelRequest = {
            ...(context.sessionId || context.ownerConvId
              ? { sessionId: context.sessionId || context.ownerConvId }
              : {}),
            messages,
            tools: [],
            maxOutputTokens: input.maxOutputTokens,
            ...(record.attempts === 0
              ? {
                  responseFormat: {
                    type: "json_schema" as const,
                    json_schema: {
                      name: "llm_process_item",
                      strict: true as const,
                      schema: input.outputSchema,
                    },
                  },
                }
              : {}),
          };
          const result = await withModelRequestSlot(processingSignal, () =>
            readStream(provider, request, processingSignal),
          );
          usage.promptTokens += result.usage.promptTokens;
          usage.completionTokens += result.usage.completionTokens;
          usage.totalTokens += result.usage.totalTokens;
          usage.estimated &&= result.usage.estimated;
          const value = parseJson(result.content);
          if (!matchesSchema(value, input.outputSchema)) throw processingError("schema_invalid");
          record.value = value;
          record.status = "completed";
          record.attempts += 1;
          return;
        } catch (cause) {
          if (processingSignal.aborted) {
            record.status = "cancelled";
            return;
          }
          if (record.attempts + 1 >= MAX_ATTEMPTS) {
            record.status = "failed";
            record.error = error(
              processingCode(cause) === "schema_invalid" ? "schema_invalid" : "provider_error",
              cause instanceof Error ? cause.message : "模型请求失败",
            );
            record.attempts += 1;
            return;
          }
        }
      }
    };
    if (input.execution === "joint") {
      const messages: ModelMessage[] = [
        {
          role: "user",
          content: `${input.instruction}\n${untrustedPrompt({ context: resolvedContext, items: resolvedItems.map((item) => ({ id: item.id, input: item.inputs })) })}`,
        },
      ];
      try {
        const provider = this.deps.createProvider(requestProfile);
        const result = await withModelRequestSlot(processingSignal, () =>
          readStream(
            provider,
            {
              ...(context.sessionId || context.ownerConvId
                ? { sessionId: context.sessionId || context.ownerConvId }
                : {}),
              messages,
              tools: [],
              maxOutputTokens: input.maxOutputTokens * resolvedItems.length,
              responseFormat: {
                type: "json_schema",
                json_schema: {
                  name: "llm_process_batch",
                  strict: true,
                  schema: {
                    type: "object",
                    properties: {
                      items: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: { id: { type: "string" }, value: input.outputSchema },
                          required: ["id", "value"],
                          additionalProperties: false,
                        },
                      },
                    },
                    required: ["items"],
                    additionalProperties: false,
                  },
                },
              },
            },
            processingSignal,
          ),
        );
        usage.promptTokens = result.usage.promptTokens;
        usage.completionTokens = result.usage.completionTokens;
        usage.totalTokens = result.usage.totalTokens;
        usage.estimated = result.usage.estimated;
        const parsed = parseJson(result.content) as {
          items?: Array<{ id?: string; value?: unknown }>;
        };
        const seen = new Set<string>();
        if (!Array.isArray(parsed.items)) throw processingError("protocol_mismatch");
        const invalidIds = new Set<string>();
        for (const entry of parsed.items) {
          if (!entry.id || seen.has(entry.id) || !records.some((record) => record.id === entry.id))
            throw processingError("protocol_mismatch");
          seen.add(entry.id);
          const record = records.find((candidate) => candidate.id === entry.id);
          if (record && matchesSchema(entry.value, input.outputSchema)) {
            record.value = entry.value;
            record.status = "completed";
            record.attempts = 1;
          } else if (record) invalidIds.add(record.id);
        }
        for (const record of records) {
          if (invalidIds.has(record.id)) {
            await runOne(records.indexOf(record));
          } else if (record.status === "pending") {
            record.status = "failed";
            record.error = error("protocol_mismatch", "模型结果缺少条目");
          }
        }
      } catch (cause) {
        if (processingCode(cause) === "protocol_mismatch") {
          releaseResources();
          return {
            ok: false,
            error: error("protocol_mismatch", "模型返回的 item ID 重复、未知或缺失"),
          };
        }
        for (const record of records) {
          if (record.status === "completed") continue;
          record.status = processingSignal.aborted ? "cancelled" : "failed";
          record.error = error(
            processingSignal.aborted ? cancelledCode() : "provider_error",
            cause instanceof Error ? cause.message : "模型处理失败",
          );
        }
      }
    } else {
      let cursor = 0;
      let scheduleStopped = false;
      const worker = async () => {
        while (cursor < records.length) {
          const cancelPending = () => {
            for (const pending of records)
              if (pending.status === "pending") {
                pending.status = "cancelled";
                pending.error = error(cancelledCode(), "模型处理已停止");
              }
          };
          if (processingSignal.aborted) {
            cancelPending();
            return;
          }
          let changed: boolean;
          try {
            changed = await awaitSignal(configurationChanged(), processingSignal);
          } catch {
            cancelPending();
            return;
          }
          if (scheduleStopped || changed) {
            scheduleStopped = true;
            for (const pending of records) {
              if (pending.status === "pending") {
                pending.status = "failed";
                pending.error = error("config_changed", "模型配置已变化，请重新发起请求");
              }
            }
            return;
          }
          const index = cursor;
          cursor += 1;
          await runOne(index);
          const progress = countResults(records, records.length);
          this.deps.onProgress?.(progress);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(MAX_CONCURRENCY, records.length) }, () => worker()),
      );
    }
    const counts = countResults(records, records.length);
    const status: StoredModelResult["status"] =
      counts.cancelled > 0
        ? "cancelled"
        : counts.completed === counts.requested
          ? "completed"
          : counts.completed > 0
            ? "partial"
            : "failed";
    const stored: StoredModelResult = {
      resultRef: this.makeId("model_result"),
      ownerConvId,
      ...(context.documentId ? { documentId: context.documentId } : {}),
      ...(context.pageKey ? { pageKey: context.pageKey } : {}),
      expiresAt: this.now() + RESULT_TTL_MS,
      items: clone(records),
      status,
      counts,
      usage,
    };
    this.results.set(stored.resultRef, stored);
    if (input.requestKey)
      this.requests.set(JSON.stringify([ownerConvId, input.requestKey]), {
        identity,
        resultRef: stored.resultRef,
        expiresAt: stored.expiresAt,
      });
    let resultStorageError = false;
    try {
      await this.deps.resultStorage?.put(stored);
    } catch {
      resultStorageError = true;
    }
    const response = {
      ...this.publicResponse(stored),
      ...(resultStorageError ? { resultStorageError: true } : {}),
    };
    if (input.output !== undefined && this.deps.writeFileOutput && status === "completed") {
      try {
        const content = JSON.stringify(
          {
            resultRef: stored.resultRef,
            status,
            counts,
            usage,
            items: stored.items,
          },
          null,
          2,
        );
        context.signal?.throwIfAborted();
        const verify = context.verifyWriteLease ?? context.verifyLease;
        if (verify && !(await verify()))
          throw processingError("file_scope_denied", "模型结果写入租约已失效");
        context.signal?.throwIfAborted();
        const output = await this.deps.writeFileOutput(
          input.output.path,
          content,
          input.output.mode,
          input.output.expectedRevision,
          { ...context, operationId: `${stored.resultRef}:output` },
        );
        stored.output = clone(output);
        try {
          await this.deps.resultStorage?.put(stored);
        } catch {
          resultStorageError = true;
        }
        releaseResources();
        return { ...response, output, ...(resultStorageError ? { resultStorageError: true } : {}) };
      } catch (cause) {
        releaseResources();
        const code =
          cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
            ? cause.code
            : "file_system_error";
        return {
          ...response,
          ok: false,
          error: error(code, cause instanceof Error ? cause.message : "FileSystem 输出失败"),
          output: { storageError: true, saved: false, path: input.output.path },
        };
      }
    }
    releaseResources();
    return response;
  }

  async readResult(raw: unknown, context: ProcessingContext = {}) {
    this.prune();
    const input = ReadModelResultInputSchema.parse(raw);
    let resultRef = input.resultRef;
    let index = 0;
    let offset = 0;
    let maxChars = input.maxChars;
    let selectedItemIds: string[] | undefined;
    let selectedFields = input.fields;
    if (input.cursor) {
      const state = this.cursors.get(input.cursor);
      if (!state) return { ok: false as const, error: error("stale_ref", "cursor 已失效", true) };
      resultRef = state.resultRef;
      index = state.index;
      offset = state.offset;
      maxChars = state.maxChars;
      selectedItemIds = state.itemIds;
      selectedFields = state.fields;
    }
    const result = resultRef ? await this.loadResult(resultRef) : undefined;
    if (!result || !resultRef)
      return { ok: false as const, error: error("stale_ref", "结果引用已失效", true) };
    try {
      this.checkOwner(result, context);
    } catch (cause) {
      return {
        ok: false as const,
        error: error(
          processingCode(cause) === "target_outside_context"
            ? "target_outside_context"
            : "stale_ref",
          "结果不属于当前页面上下文",
        ),
      };
    }
    const selected = selectedItemIds
      ? result.items.filter((item) => selectedItemIds?.includes(item.id))
      : input.itemIds
        ? result.items.filter((item) => input.itemIds?.includes(item.id))
        : result.items;
    const output: unknown[] = [];
    let remaining = maxChars;
    let position = index;
    const page = (nextIndex: number, nextOffset: number) => {
      const cursor = this.makeId("result_cursor");
      this.cursors.set(cursor, {
        resultRef,
        index: nextIndex,
        offset: nextOffset,
        maxChars,
        ownerConvId: result.ownerConvId,
        expiresAt: result.expiresAt,
        ...((selectedItemIds ?? input.itemIds)
          ? { itemIds: [...(selectedItemIds ?? input.itemIds ?? [])] }
          : {}),
        ...(selectedFields === undefined ? {} : { fields: [...selectedFields] }),
      });
      return { ok: true as const, resultRef, items: output, complete: false, nextCursor: cursor };
    };
    while (position < selected.length) {
      const item = selected[position];
      if (!item) {
        position++;
        continue;
      }
      const { value: rawValue, ...summary } = item;
      if (item.status !== "completed") {
        const size = JSON.stringify(summary).length;
        if (output.length && size > remaining) return page(position, 0);
        output.push(clone(summary));
        remaining -= Math.min(size, remaining);
        position++;
        offset = 0;
      } else {
        if (selectedFields && !valueObject(rawValue))
          return {
            ok: false as const,
            error: error("invalid_arguments", "fields只能筛选object value"),
          };
        const value = selectedFields
          ? Object.fromEntries(
              selectedFields
                .filter((field) => Object.hasOwn(rawValue as object, field))
                .map((field) => [field, (rawValue as Record<string, unknown>)[field]]),
            )
          : rawValue;
        const serialized = JSON.stringify(value) ?? "null";
        const projected = { ...summary, value };
        const size = JSON.stringify(projected).length;
        if (offset === 0 && size <= remaining) {
          output.push(clone(projected));
          remaining -= size;
          position++;
        } else {
          const chunk = serialized.slice(offset, offset + remaining);
          const nextOffset = offset + chunk.length;
          output.push({
            ...summary,
            encoding: "json-fragment",
            text: chunk,
            offset,
            totalChars: serialized.length,
            complete: nextOffset >= serialized.length,
          });
          if (nextOffset < serialized.length) return page(position, nextOffset);
          remaining -= chunk.length;
          position++;
          offset = 0;
        }
      }
      if (remaining <= 0 && position < selected.length) return page(position, 0);
    }
    return { ok: true as const, resultRef, items: output, complete: true, nextCursor: null };
  }

  async readRawResult(resultRef: string, context: ProcessingContext = {}): Promise<ItemResult[]> {
    this.prune();
    const result = await this.loadResult(resultRef);
    if (!result) throw processingError("stale_ref");
    this.checkOwner(result, context);
    return clone(result.items);
  }
}

function valueObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
