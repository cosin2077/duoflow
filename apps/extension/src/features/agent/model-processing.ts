import {
  isNormalModelCompletion,
  type ModelMessage,
  type ModelProvider,
  type ModelRequest,
} from "@web-assist/agent-core";
import type { PageTarget, ProviderProfile } from "@web-assist/contracts";
import {
  type ModelItem,
  type ModelOutputSchema,
  ModelOutputSchemaSchema,
  type ModelProcessingInput,
  ModelProcessingInputSchema,
  mergeLlmHeaders,
  ProviderProfileSchema,
  ReadModelResultInputSchema,
} from "@web-assist/contracts";

type ProcessingContext = {
  ownerConvId?: string;
  sessionId?: string;
  documentId?: string;
  pageKey?: string;
  site?: string;
  signal?: AbortSignal;
  target?: PageTarget;
  operationId?: string;
  allowedFileRefs?: readonly string[];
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
  error?: { code: string; message: string };
  inputRefs: string[];
  binding?: ModelItem["binding"];
};

type StoredResult = {
  resultRef: string;
  ownerConvId: string;
  documentId?: string;
  pageKey?: string;
  expiresAt: number;
  items: ItemResult[];
  status: "completed" | "partial" | "failed" | "cancelled";
  counts: { requested: number; completed: number; failed: number; cancelled: number };
  usage: Usage;
};

export interface ModelProcessingDependencies {
  loadProfile(model: "default" | "helper", site?: string): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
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
      status: StoredResult["status"];
      counts: StoredResult["counts"];
      usage: Usage;
      items: ItemResult[];
      output?: unknown;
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
      counts?: StoredResult["counts"];
      resultRef?: string;
      output?: unknown;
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

function hash(value: string): string {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return (result >>> 0).toString(16).padStart(8, "0");
}

function error(code: string, message: string, retryable = false) {
  return { code, message, ...(retryable ? { retryable: true } : {}) };
}

function countResults(items: ItemResult[], requested: number): StoredResult["counts"] {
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
      const properties: Record<string, unknown> = {};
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
  return JSON.stringify({
    __wa_message: { version: 1, kind: "data", source: "model-process-input", trust: "untrusted" },
    payload: source,
  });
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
  private readonly results = new Map<string, StoredResult>();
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
    for (const [key, value] of this.cursors)
      if (!this.results.has(value.resultRef)) this.cursors.delete(key);
  }
  private checkOwner(result: StoredResult, context: ProcessingContext) {
    if (result.ownerConvId !== (context.ownerConvId ?? ""))
      throw processingError("target_outside_context");
    if (result.documentId && context.documentId && result.documentId !== context.documentId)
      throw processingError("stale_ref");
    if (result.pageKey && context.pageKey && result.pageKey !== context.pageKey)
      throw processingError("stale_ref");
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
  ): Promise<{ text: string; ref?: string }> {
    if (input.text !== undefined) return { text: input.text };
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
      return { text: file.text, ref: input.fileRef };
    }
    if (!input.ref || !this.deps.readResource) throw processingError("stale_ref");
    const release = await this.deps.retainResource?.(input.ref, context);
    if (release) releases?.push(release);
    try {
      return { text: await this.deps.readResource(input.ref, context), ref: input.ref };
    } catch (cause) {
      if (release) {
        releases?.splice(releases.indexOf(release), 1);
        release();
      }
      throw cause;
    }
  }

  async process(raw: unknown, context: ProcessingContext = {}): Promise<ModelProcessingResponse> {
    this.prune();
    let input: ModelProcessingInput;
    try {
      input = ModelProcessingInputSchema.parse(raw);
      input = { ...input, outputSchema: validateSchema(input.outputSchema) };
    } catch (cause) {
      return {
        ok: false,
        error: error("invalid_output_schema", cause instanceof Error ? cause.message : "参数无效"),
      };
    }
    if (input.output !== undefined && !this.deps.writeFileOutput) {
      return {
        ok: false,
        error: error("file_scope_denied", "当前扩展尚未启用本地 FileSystem 输出"),
      };
    }
    let resolvedContext: Array<{ text: string; ref?: string }>;
    let resolvedItems: Array<ModelItem & { inputs: Array<{ text: string; ref?: string }> }>;
    const resourceReleases: Array<() => void> = [];
    const releaseResources = () => {
      while (resourceReleases.length) resourceReleases.pop()?.();
    };
    try {
      resolvedContext = await Promise.all(
        input.context.map((entry) => this.resolveInput(entry, context, resourceReleases)),
      );
      resolvedItems = await Promise.all(
        input.items.map(async (item) => ({
          ...item,
          inputs: await Promise.all(
            item.input.map((entry) => this.resolveInput(entry, context, resourceReleases)),
          ),
        })),
      );
    } catch (cause) {
      releaseResources();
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
      profile = await this.deps.loadProfile(input.model, context.site);
    } catch (cause) {
      releaseResources();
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
    const inputTokens = Math.ceil(
      JSON.stringify({
        instruction: input.instruction,
        context: resolvedContext,
        items: resolvedItems,
        schema: input.outputSchema,
      }).length / 4,
    );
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
    const identity = hash(
      stableStringify({
        input,
        resolvedContext,
        resolvedItems,
        model: profile.model,
        profile: { id: profile.id, contextWindow: profile.contextWindow },
      }),
    );
    if (input.requestKey) {
      const key = `${ownerConvId}:${input.requestKey}`;
      const previous = this.requests.get(key);
      if (previous && previous.expiresAt > this.now()) {
        if (previous.identity !== identity) {
          releaseResources();
          return { ok: false, error: error("idempotency_conflict", "requestKey 已绑定其他输入") };
        }
        const stored = this.results.get(previous.resultRef);
        if (stored) {
          releaseResources();
          return {
            ok: true,
            resultRef: stored.resultRef,
            status: stored.status,
            counts: clone(stored.counts),
            usage: clone(stored.usage),
            items: clone(stored.items),
          };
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
    const processingSignal =
      context.signal === undefined
        ? AbortSignal.timeout(input.timeoutSec * 1_000)
        : AbortSignal.any([context.signal, AbortSignal.timeout(input.timeoutSec * 1_000)]);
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
          record.status = context.signal?.aborted ? "cancelled" : "failed";
          record.error = error(
            "schema_invalid",
            cause instanceof Error ? cause.message : "模型处理失败",
          );
        }
      }
    } else {
      let cursor = 0;
      let scheduleStopped = false;
      const worker = async () => {
        while (cursor < records.length) {
          if (scheduleStopped || (await configurationChanged())) {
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
    const status: StoredResult["status"] =
      counts.cancelled > 0
        ? "cancelled"
        : counts.completed === counts.requested
          ? "completed"
          : counts.completed > 0
            ? "partial"
            : "failed";
    const stored: StoredResult = {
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
      this.requests.set(`${ownerConvId}:${input.requestKey}`, {
        identity,
        resultRef: stored.resultRef,
        expiresAt: stored.expiresAt,
      });
    const response: Extract<ModelProcessingResponse, { ok: true }> = {
      ok: true,
      resultRef: stored.resultRef,
      status,
      counts,
      usage,
      items: clone(records),
    };
    if (input.output !== undefined && this.deps.writeFileOutput) {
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
        const output = await this.deps.writeFileOutput(
          input.output.path,
          content,
          input.output.mode,
          input.output.expectedRevision,
          { ...context, operationId: `${stored.resultRef}:output` },
        );
        releaseResources();
        return { ...response, output };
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
    const result = resultRef ? this.results.get(resultRef) : undefined;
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
    let used = 0;
    for (let position = index; position < selected.length; position += 1) {
      const item = selected[position];
      if (!item) continue;
      const value =
        selectedFields && valueObject(item.value)
          ? Object.fromEntries(
              selectedFields
                .filter((field) => Object.hasOwn(item.value as object, field))
                .map((field) => [field, (item.value as Record<string, unknown>)[field]]),
            )
          : item.value;
      const serialized = JSON.stringify(value);
      if (used + serialized.length > maxChars && output.length > 0) {
        const cursor = this.makeId("result_cursor");
        this.cursors.set(cursor, {
          resultRef,
          index: position,
          offset: 0,
          maxChars,
          ownerConvId: result.ownerConvId,
          ...(input.itemIds === undefined ? {} : { itemIds: [...input.itemIds] }),
          ...(input.fields === undefined ? {} : { fields: [...input.fields] }),
        });
        return { ok: true as const, resultRef, items: output, complete: false, nextCursor: cursor };
      }
      if (serialized.length > maxChars) {
        const chunk = serialized.slice(offset, offset + maxChars);
        const nextOffset = offset + chunk.length;
        const complete = nextOffset >= serialized.length;
        if (!complete) {
          const cursor = this.makeId("result_cursor");
          this.cursors.set(cursor, {
            resultRef,
            index: position,
            offset: nextOffset,
            maxChars,
            ownerConvId: result.ownerConvId,
            ...(input.itemIds === undefined ? {} : { itemIds: [...input.itemIds] }),
            ...(input.fields === undefined ? {} : { fields: [...input.fields] }),
          });
          return {
            ok: true as const,
            resultRef,
            items: [
              { id: item.id, encoding: "json-fragment" as const, text: chunk, complete: false },
            ],
            complete: false,
            nextCursor: cursor,
          };
        }
        output.push({
          id: item.id,
          encoding: "json-fragment" as const,
          text: chunk,
          complete: true,
        });
        used += chunk.length;
        continue;
      }
      output.push({
        id: item.id,
        status: item.status,
        ...(item.error ? { error: item.error } : {}),
        value,
      });
      used += serialized.length;
    }
    return { ok: true as const, resultRef, items: output, complete: true };
  }

  readRawResult(resultRef: string, context: ProcessingContext = {}): ItemResult[] {
    const result = this.results.get(resultRef);
    if (!result) throw processingError("stale_ref");
    this.checkOwner(result, context);
    return clone(result.items);
  }
}

function valueObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
