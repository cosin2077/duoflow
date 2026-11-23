import { ToolValidationError } from "@web-assist/contracts";
import {
  LIFECYCLE_HOOK_TRIGGERS,
  type LifecycleHookCommand,
  type LifecycleHookExecutionWorld,
  LifecycleHookInputSchema,
  type LifecycleHookTrigger,
} from "./lifecycle-hooks-schema";
import { validateFunctionSource } from "./tool-validation";

export type {
  LifecycleHookCommand,
  LifecycleHookExecutionWorld,
  LifecycleHookTrigger,
} from "./lifecycle-hooks-schema";
export {
  LIFECYCLE_HOOK_JSON_SCHEMA,
  LIFECYCLE_HOOK_TRIGGERS,
  LifecycleHookCommandSchema,
  LifecycleHookExecutionWorldSchema,
  LifecycleHookInputSchema,
  ManageLifecycleHooksCommandSchema,
} from "./lifecycle-hooks-schema";

export const LIFECYCLE_HOOK_STORAGE_KEY = "lifecycle-hooks.v1";
const MAX_HOOKS = 50;
const MAX_TOTAL_BYTES = 256 * 1024;

export interface LifecycleHookScope {
  type: "global" | "origin";
  origin?: string;
}

export interface LifecycleHook {
  schemaVersion: 1;
  id: string;
  name: string;
  type?: "lifecycle" | "callable";
  description?: string;
  parameters?: Record<string, unknown>;
  scope: LifecycleHookScope;
  triggers: LifecycleHookTrigger[];
  source: string;
  executionWorld: LifecycleHookExecutionWorld;
  connectOrigins: string[];
  allowedToolNames: string[];
  options: { debounceMs: number; timeoutMs: number; maxRunsPerDocument: number };
  enabled: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface LifecycleHookEvent {
  type: LifecycleHookTrigger | "run_now";
  documentId?: string;
  navigationId?: number;
  url?: string;
  addedRoots?: Element[];
  persisted?: boolean;
}

export interface LifecycleHookResult {
  ok: boolean;
  hookId?: string;
  status?: "fulfilled" | "rejected";
  code?: string;
  error?: string;
  result?: unknown;
  logs?: string[];
  runs?: number;
  skipped?: "run_limit";
  compiled?: boolean;
  review?: { warnings: string[]; sourceLength: number; summary: string };
  durationMs?: number;
}

export interface LifecycleHookStorage {
  load(): Promise<unknown> | unknown;
  save(value: LifecycleHook[], options?: { deletedIds?: string[] }): Promise<unknown> | unknown;
}

export interface LifecycleHookRuntimeApis {
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  notify?: (details: Record<string, unknown>) => Promise<unknown> | unknown;
  storage?: {
    get(...args: unknown[]): Promise<unknown> | unknown;
    set(...args: unknown[]): Promise<unknown> | unknown;
    delete?(...args: unknown[]): Promise<unknown> | unknown;
    list?(...args: unknown[]): Promise<unknown> | unknown;
  };
  openInTab?: (...args: unknown[]) => Promise<unknown> | unknown;
  download?: (...args: unknown[]) => Promise<unknown> | unknown;
  setClipboard?: (...args: unknown[]) => Promise<unknown> | unknown;
}

export interface LifecycleHookManagerOptions {
  document: Document;
  window: Window;
  storage: LifecycleHookStorage;
  documentId?: string;
  now?: () => number;
  randomString?: () => string;
  observeMutations?: boolean;
  observeLifecycle?: boolean;
  runtimeApis?: LifecycleHookRuntimeApis;
  tools?: Record<string, (args?: Record<string, unknown>) => unknown>;
  executeHook?: (request: {
    hook: LifecycleHook;
    event: LifecycleHookEvent;
    document: Document;
    window: Window;
    signal: AbortSignal;
    context: Record<string, unknown>;
    executionId: string;
  }) => Promise<unknown>;
  logger?: (event: string, details?: unknown) => void;
}

export interface LifecycleHookManager {
  start(): Promise<
    | { ok: true; count: number; initialExecution?: LifecycleHookResult[] }
    | { ok: false; code: string; error: string }
  >;
  reload(): Promise<{ ok: true; count: number } | { ok: false; code: string; error: string }>;
  manage(
    command: LifecycleHookCommand,
    context?: { confirmed?: boolean; signal?: AbortSignal },
  ): Promise<unknown>;
  handleLifecycle(event: LifecycleHookEvent): Promise<LifecycleHookResult[]>;
  dispose(reason?: string): void;
  list(): LifecycleHook[];
  identity(): { documentId: string; navigationId: number };
}

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // fall through for values containing DOM nodes/functions
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? "null").byteLength;
}

function exactOrigin(value: unknown): string | undefined {
  try {
    const url = new URL(String(value ?? ""));
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.origin !== String(value)
    ) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

function scopeMatches(hook: LifecycleHook, url: URL): boolean {
  return hook.scope.type === "global" || hook.scope.origin === url.origin;
}

function errorWithCode(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function isExecutionEnvelope(value: unknown): value is {
  __webAssistLifecycleHookExecution: 1;
  executionId?: string;
  ok: boolean;
  value?: unknown;
  error?: { name?: string; message?: string; code?: string };
  logs: string[];
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "__webAssistLifecycleHookExecution" in value &&
    value.__webAssistLifecycleHookExecution === 1 &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    "logs" in value &&
    Array.isArray(value.logs) &&
    value.logs.every((entry) => typeof entry === "string")
  );
}

/**
 * 关键词启发式，不是代码安全审查：它只做正则匹配，无法判定赋值目标、被调函数或真实数据流，
 * 字符串/注释里的关键词会误报，insertAdjacentHTML、document.write、eval、el["innerHTML"]=、
 * setAttribute("onclick", ...) 等真实风险会被漏报。因此这里的输出只用于给审批界面提供
 * “值得多看一眼”的提示，不参与风险分级，也不代表已通过审查。
 */
function reviewSource(source: string): NonNullable<LifecycleHookResult["review"]> {
  const warnings: string[] = [];
  const checks: Array<[RegExp, string]> = [
    [
      /\bwhile\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\)/iu,
      "可能包含无法自然结束的死循环，请确认不会阻塞页面",
    ],
    [
      /\b(?:fetch|gmFetch|XMLHttpRequest|WebSocket|EventSource)\b/iu,
      "包含网络访问能力，页面加载时可能发起外部请求",
    ],
    [
      /\b(?:document\.cookie|localStorage|sessionStorage)\b/iu,
      "包含页面凭据或本地存储读取/写入能力",
    ],
    [/\b(?:pageWindow|unsafeWindow)\b/iu, "包含页面真实 JavaScript 全局对象访问"],
    [/\b(?:location\.(?:assign|replace|href)|window\.open)\b/iu, "可能触发页面导航或打开新窗口"],
    [/\b(?:remove|delete|innerHTML\s*=|outerHTML\s*=)\b/iu, "包含页面内容删除或替换操作"],
  ];
  for (const [pattern, message] of checks) if (pattern.test(source)) warnings.push(message);
  const unique = [...new Set(warnings)];
  return {
    warnings: unique,
    sourceLength: source.length,
    summary: unique.length
      ? `命中 ${unique.length} 条关键词提示（仅供参考，不构成安全审查；仍需人工确认源码意图）`
      : "未命中关键词提示（这不是安全审查结论，源码风险仍需人工确认）",
  };
}

function normalize(
  raw: unknown,
  document: Document | undefined,
  now: () => number,
  randomString: () => string,
  metadata: { preserveTimestamps?: boolean; preserveCreatedAt?: boolean } = {},
): LifecycleHook {
  const parsed = LifecycleHookInputSchema.safeParse(raw);
  if (!parsed.success)
    throw new ToolValidationError(
      parsed.error.issues.some((issue) => issue.path[0] === "parameters")
        ? "invalid_parameters"
        : "invalid_hook",
      parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "hook"}: ${issue.message}`)
        .join("；"),
    );
  const input = parsed.data;
  const scopeValue = input.scope;
  let scope: LifecycleHookScope;
  if (scopeValue === "global" || (typeof scopeValue === "object" && scopeValue.type === "global")) {
    scope = { type: "global" };
  } else {
    const origin = exactOrigin(typeof scopeValue === "string" ? scopeValue : scopeValue.origin);
    if (!origin) throw errorWithCode("invalid_hook", "Hook scope 必须是精确 http/https origin");
    scope = { type: "origin", origin };
  }
  const source = input.source.trim();
  if (source.length > 64 * 1024) throw errorWithCode("invalid_hook", "Hook source 不能超过 64 KiB");
  validateFunctionSource(source);
  const timestamp = Number.isFinite(now()) && now() > 0 ? now() : Date.now();
  const storedCreatedAt = input.createdAt;
  const storedUpdatedAt = input.updatedAt;
  const createdAt =
    metadata.preserveCreatedAt || metadata.preserveTimestamps
      ? storedCreatedAt !== undefined && storedCreatedAt > 0 && storedCreatedAt <= timestamp
        ? storedCreatedAt
        : timestamp
      : timestamp;
  const updatedAt = metadata.preserveTimestamps
    ? storedUpdatedAt !== undefined && storedUpdatedAt > 0 && storedUpdatedAt <= timestamp
      ? storedUpdatedAt
      : timestamp
    : timestamp;
  const normalized: LifecycleHook = {
    schemaVersion: 1,
    id: input.id ?? `hook_${randomString()}`,
    name: input.name.trim(),
    ...(input.type === undefined ? {} : { type: input.type }),
    ...(input.type === "callable"
      ? {
          description: input.description ?? "",
          parameters: input.parameters ?? {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        }
      : {}),
    scope,
    triggers: [...new Set(input.triggers)].sort() as LifecycleHookTrigger[],
    source,
    executionWorld: input.executionWorld,
    connectOrigins: [...input.connectOrigins].sort(),
    allowedToolNames: [...input.allowedToolNames].sort(),
    options: input.options,
    enabled: input.enabled,
    revision: input.revision ?? 1,
    createdAt,
    updatedAt,
  };
  if (!/^[a-z][a-z0-9_-]{1,63}$/u.test(normalized.id))
    throw errorWithCode("invalid_hook", "Hook id 格式非法");
  if (byteLength(normalized) > MAX_TOTAL_BYTES)
    throw errorWithCode("invalid_hook", "Hook 源码和配置超过存储限制");
  void document;
  return normalized;
}

export interface LifecycleHookNormalizationOptions {
  now?: () => number;
  randomString?: () => string;
  preserveTimestamps?: boolean;
  preserveCreatedAt?: boolean;
}

/** Normalize persisted hooks without requiring a page document. */
export function normalizeLifecycleHook(
  raw: unknown,
  options: LifecycleHookNormalizationOptions = {},
): LifecycleHook {
  return normalize(
    raw,
    undefined,
    options.now ?? Date.now,
    options.randomString ?? (() => Math.random().toString(36).slice(2, 10)),
    options,
  );
}

export function createLifecycleHookManager(
  options: LifecycleHookManagerOptions,
): LifecycleHookManager {
  const { document, window, storage } = options;
  const now = options.now ?? Date.now;
  const randomString = options.randomString ?? (() => Math.random().toString(36).slice(2, 10));
  const logger = options.logger ?? (() => undefined);
  const observeMutations = options.observeMutations === true;
  const observeLifecycle = options.observeLifecycle === true;
  const runtimeApis = options.runtimeApis ?? {};
  const tools = options.tools ?? {};
  const documentId = options.documentId ?? `doc_${randomString()}_${now().toString(36)}`;
  let navigationId = 0;
  let lastUrl = window.location.href;
  let hooks: LifecycleHook[] = [];
  let ready = false;
  let disposed = false;
  let observer: MutationObserver | undefined;
  const observerTimers = new Map<string, number>();
  const pendingRoots = new Map<string, Set<Element>>();
  const runCounts = new Map<string, number>();
  const active = new Map<string, Set<AbortController>>();
  const listeners: Array<() => void> = [];

  const currentUrl = () => {
    try {
      return new URL(window.location.href || lastUrl);
    } catch {
      return new URL("https://invalid.local/");
    }
  };
  const eventFor = (
    type: LifecycleHookEvent["type"],
    extra: Partial<LifecycleHookEvent> = {},
  ): LifecycleHookEvent => ({
    type,
    documentId,
    navigationId,
    url: currentUrl().href,
    ...extra,
  });
  const report = (
    event: string,
    hook: LifecycleHook | null,
    lifecycleEvent: LifecycleHookEvent,
    details: Record<string, unknown> = {},
  ) => {
    try {
      logger(event, {
        hookId: hook?.id ?? "",
        hookName: hook?.name ?? "",
        trigger: lifecycleEvent.type,
        url: lifecycleEvent.url ?? currentUrl().href,
        documentId,
        navigationId: lifecycleEvent.navigationId ?? navigationId,
        ...details,
      });
    } catch {
      // 观测旁路失败不能改变 Hook 执行结果。
    }
  };
  const clearQueue = (id?: string) => {
    if (id !== undefined) {
      const timer = observerTimers.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      observerTimers.delete(id);
      pendingRoots.delete(id);
      return;
    }
    for (const timer of observerTimers.values()) window.clearTimeout(timer);
    observerTimers.clear();
    pendingRoots.clear();
  };
  const abort = (id: string, reason = "生命周期 Hook 已停用") => {
    for (const controller of active.get(id) ?? []) controller.abort(new Error(reason));
  };
  const abortAll = (reason: string) => {
    for (const id of active.keys()) abort(id, reason);
  };
  const sleep = (signal: AbortSignal, milliseconds: number) =>
    new Promise<void>((resolve, reject) => {
      const delay = Math.max(0, Number(milliseconds) || 0);
      if (signal.aborted) {
        reject(signal.reason ?? new Error("生命周期 Hook 已中止"));
        return;
      }
      const timer = window.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, delay);
      const onAbort = () => {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(signal.reason ?? new Error("生命周期 Hook 已中止"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  const execute = async (
    hook: LifecycleHook,
    event: LifecycleHookEvent,
    dryRun = false,
    externalSignal?: AbortSignal,
  ): Promise<LifecycleHookResult> => {
    const startedAt = Date.now();
    const durationMs = () => Math.max(0, Date.now() - startedAt);
    if (hook.type === "callable")
      return {
        ok: false,
        code: "script_not_lifecycle",
        error: "可调用函数必须通过call_script执行",
      };
    const current = hooks.find((item) => item.id === hook.id);
    if (!dryRun && (!current || current.revision !== hook.revision))
      return { ok: false, code: "stale_hook", hookId: hook.id, durationMs: durationMs() };
    let url: URL;
    try {
      url = new URL(event.url ?? currentUrl().href);
    } catch {
      return {
        ok: false,
        code: "invalid_event",
        hookId: hook.id,
        error: "生命周期 URL 无效",
        durationMs: durationMs(),
      };
    }
    if (!scopeMatches(hook, url))
      return { ok: false, code: "scope_mismatch", hookId: hook.id, durationMs: durationMs() };
    const runs = runCounts.get(hook.id) ?? 0;
    if (!dryRun && runs >= hook.options.maxRunsPerDocument) {
      report("hook_skipped", hook, event, {
        reason: "run_limit",
        runs,
        maxRunsPerDocument: hook.options.maxRunsPerDocument,
      });
      return { ok: true, hookId: hook.id, skipped: "run_limit", runs, durationMs: durationMs() };
    }
    if (dryRun)
      return {
        ok: true,
        compiled: true,
        hookId: hook.id,
        review: reviewSource(hook.source),
        durationMs: durationMs(),
      };
    try {
      validateFunctionSource(hook.source);
    } catch (error) {
      return {
        ok: false,
        code: "invalid_hook",
        hookId: hook.id,
        error: String(error),
        durationMs: durationMs(),
      };
    }
    runCounts.set(hook.id, runs + 1);
    const executionNavigationId = Number.isFinite(Number(event.navigationId))
      ? Number(event.navigationId)
      : navigationId;
    const executionId = `lifecycle_${documentId}_${randomString()}_${Date.now().toString(36)}`;
    const controller = new AbortController();
    const signal = controller.signal;
    const onExternalAbort = () =>
      controller.abort(externalSignal?.reason ?? new Error("生命周期 Hook 已中止"));
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const executions = active.get(hook.id) ?? new Set<AbortController>();
    executions.add(controller);
    active.set(hook.id, executions);
    const logs: string[] = [];
    report("hook_started", hook, event, {
      run: runs + 1,
      maxRunsPerDocument: hook.options.maxRunsPerDocument,
      timeoutMs: hook.options.timeoutMs,
    });
    const log = (...args: unknown[]) => {
      const message = args
        .map((value) => String(value))
        .join(" ")
        .slice(0, 1000);
      if (logs.length < 20) logs.push(message);
      report("hook_log", hook, event, { message });
    };
    const notify = async (details: Record<string, unknown>) => {
      if (signal.aborted) throw signal.reason ?? new Error("生命周期 Hook 已中止");
      if (!runtimeApis.notify) throw new Error("Hook runtime.notify 不可用");
      return runtimeApis.notify(details);
    };
    const fetcher = runtimeApis.fetch;
    const gmFetch = fetcher
      ? (input: RequestInfo | URL, init: RequestInit = {}) => fetcher(input, { ...init, signal })
      : undefined;
    const storageApi = runtimeApis.storage;
    const gm = {
      notification: notify,
      fetch: gmFetch,
      storage: storageApi,
      getValue: (...args: unknown[]) => storageApi?.get(...args),
      setValue: (...args: unknown[]) => storageApi?.set(...args),
      deleteValue: (...args: unknown[]) => storageApi?.delete?.(...args),
      listValues: (...args: unknown[]) => storageApi?.list?.(...args),
      openInTab: (...args: unknown[]) => runtimeApis.openInTab?.(...args),
      download: (...args: unknown[]) => runtimeApis.download?.(...args),
      setClipboard: (...args: unknown[]) => runtimeApis.setClipboard?.(...args),
    };
    const eventContext = Object.freeze({ ...event, addedRoots: event.addedRoots?.slice() });
    const hookMetadata = Object.freeze({
      id: hook.id,
      name: hook.name,
      scope: clone(hook.scope),
      triggers: hook.triggers.slice(),
      enabled: hook.enabled,
      revision: hook.revision,
    });
    const lifecycle = Object.freeze({
      event: eventContext,
      trigger: eventContext.type,
      documentId,
      navigationId,
      signal,
      isAborted: () => signal.aborted,
      isCurrent: () => !disposed && !signal.aborted && navigationId === executionNavigationId,
    });
    const availableTools: Record<string, (args?: Record<string, unknown>) => unknown> = {
      notify_user: (args = {}) => notify(args),
      ...tools,
    };
    const callTool = (name: string, args: Record<string, unknown> = {}) => {
      const tool = availableTools[name];
      if (!tool) throw new Error(`Hook runtime.tools 中不存在工具：${name}`);
      return tool(args);
    };
    const runtime = Object.freeze({
      version: 1,
      kind: "web-assist-lifecycle-hook",
      capabilities: [
        "page",
        "lifecycle",
        "log",
        "sleep",
        "fetch",
        "gm",
        "notify",
        "storage",
        "tools",
      ],
      hook: hookMetadata,
      page: Object.freeze({ document, window, pageWindow: window, location: window.location }),
      lifecycle,
      event: eventContext,
      signal,
      log,
      sleep: (milliseconds: number) => sleep(signal, milliseconds),
      fetch: Object.freeze({ page: window.fetch?.bind(window), gm: gmFetch }),
      gm,
      notify,
      storage: storageApi,
      tools: Object.freeze(
        Object.fromEntries(
          Object.keys(availableTools).map((name) => [
            name,
            (args: Record<string, unknown> = {}) => callTool(name, args),
          ]),
        ),
      ),
      callTool,
    });
    const context = Object.freeze({
      document,
      window,
      pageWindow: window,
      location: window.location,
      url: eventContext.url,
      origin: url.origin,
      hook: hookMetadata,
      lifecycle,
      event: eventContext,
      signal,
      abortSignal: signal,
      log,
      sleep: (milliseconds: number) => sleep(signal, milliseconds),
      fetch: window.fetch?.bind(window),
      pageFetch: window.fetch?.bind(window),
      gmFetch,
      notify,
      systemNotify: notify,
      gm,
      runtime,
      tools: runtime.tools,
      callTool,
    });
    let timeoutTimer: number | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timeoutTimer = window.setTimeout(() => {
          controller.abort(new Error("生命周期 Hook 执行超时"));
          reject(new Error("生命周期 Hook 执行超时"));
        }, hook.options.timeoutMs);
      });
      if (!options.executeHook) {
        throw errorWithCode(
          "execution_unavailable",
          "生命周期 Hook 需要通过 Chrome userScripts MAIN world 执行器运行",
        );
      }
      const execution = Promise.resolve(
        options.executeHook({ hook, event, document, window, signal, context, executionId }),
      );
      void execution.catch(() => undefined);
      let onSignalAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_, reject) => {
        onSignalAbort = () =>
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : errorWithCode("aborted", "生命周期 Hook 执行已中止"),
          );
        if (signal.aborted) {
          onSignalAbort();
        } else {
          signal.addEventListener("abort", onSignalAbort, { once: true });
        }
      });
      let executionValue: unknown;
      try {
        executionValue = await Promise.race([execution, timeout, aborted]);
      } finally {
        if (onSignalAbort) signal.removeEventListener("abort", onSignalAbort);
      }
      let value = executionValue;
      if (isExecutionEnvelope(executionValue)) {
        for (const message of executionValue.logs) log(message);
        if (!executionValue.ok) {
          const failure = executionValue.error;
          const error = Object.assign(new Error(failure?.message ?? "生命周期 Hook 执行失败"), {
            name: failure?.name ?? "Error",
            code: failure?.code ?? (signal.aborted ? "aborted" : "execution_failed"),
          });
          throw error;
        }
        value = executionValue.value;
      }
      const result: LifecycleHookResult = {
        ok: true,
        status: "fulfilled",
        hookId: hook.id,
        runs: runs + 1,
        durationMs: durationMs(),
        logs,
        result: value,
      };
      report("hook_completed", hook, event, {
        status: "fulfilled",
        runs: runs + 1,
        logCount: logs.length,
        durationMs: durationMs(),
      });
      return result;
    } catch (error) {
      const code = signal.aborted ? "aborted" : "execution_failed";
      const errorName = error instanceof Error ? error.name : "Error";
      const message = String(error instanceof Error ? error.message : error).slice(0, 1000);
      const result: LifecycleHookResult = {
        ok: false,
        status: "rejected",
        code,
        hookId: hook.id,
        runs: runs + 1,
        durationMs: durationMs(),
        logs,
        error: message,
      };
      report("hook_failed", hook, event, {
        code,
        errorName,
        error: message,
        runs: runs + 1,
        logCount: logs.length,
        durationMs: durationMs(),
      });
      return result;
    } finally {
      if (timeoutTimer !== undefined) window.clearTimeout(timeoutTimer);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
      executions.delete(controller);
      if (executions.size === 0) active.delete(hook.id);
    }
  };
  const schedule = (hook: LifecycleHook) => {
    clearQueue(hook.id);
    observerTimers.set(
      hook.id,
      window.setTimeout(() => {
        observerTimers.delete(hook.id);
        const roots = [...(pendingRoots.get(hook.id) ?? [])];
        pendingRoots.delete(hook.id);
        const current = hooks.find((item) => item.id === hook.id);
        if (!current?.enabled || !current.triggers.includes("elements_available")) return;
        const lifecycleEvent = eventFor("elements_available", { addedRoots: roots });
        void execute(current, lifecycleEvent).catch((error) =>
          report("hook_failed", current, lifecycleEvent, {
            code: "dispatch_failed",
            errorName: error instanceof Error ? error.name : "Error",
            error: String(error instanceof Error ? error.message : error).slice(0, 1000),
          }),
        );
      }, hook.options.debounceMs),
    );
  };
  const installObserver = () => {
    if (
      !observeMutations ||
      observer ||
      typeof MutationObserver !== "function" ||
      !document.documentElement
    )
      return;
    observer = new MutationObserver((records) => {
      if (
        !hooks.some((hook) => hook.enabled && hook.triggers.includes("elements_available"))
      ) {
        return;
      }
      const roots = records.flatMap(
        (record) =>
          [...record.addedNodes].filter(
            (node) =>
              node.nodeType === Node.ELEMENT_NODE && (node as Element).ownerDocument === document,
          ) as Element[],
      );
      if (roots.length === 0) return;
      const url = currentUrl();
      for (const hook of hooks) {
        if (
          !hook.enabled ||
          !hook.triggers.includes("elements_available") ||
          !scopeMatches(hook, url)
        )
          continue;
        const pending = pendingRoots.get(hook.id) ?? new Set<Element>();
        for (const root of roots) {
          if (pending.size >= 200) break;
          pending.add(root);
        }
        pendingRoots.set(hook.id, pending);
        schedule(hook);
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  };
  const persist = async (next: LifecycleHook[], deletedIds: string[] = []) => {
    if (next.length > MAX_HOOKS || byteLength(next) > MAX_TOTAL_BYTES)
      throw errorWithCode("storage_unavailable", "生命周期 Hook 超过存储限制");
    if ((await storage.save(clone(next), { deletedIds })) === false)
      throw errorWithCode("storage_unavailable", "生命周期 Hook 保存失败，请重试");
  };
  const handleLifecycle = async (event: LifecycleHookEvent): Promise<LifecycleHookResult[]> => {
    if (!ready || disposed)
      return [{ ok: false, code: "storage_unavailable", error: "生命周期 Hook 存储尚未可靠加载" }];
    if (
      ![...LIFECYCLE_HOOK_TRIGGERS, "run_now"].includes(
        event.type as LifecycleHookTrigger | "run_now",
      )
    )
      return [{ ok: false, code: "invalid_event", error: `未知生命周期事件：${event.type}` }];
    if (event.documentId !== undefined && event.documentId !== documentId)
      return [{ ok: false, code: "document_stale", hookId: event.documentId }];
    if (event.type === "spa_navigation") {
      let nextUrl: string;
      try {
        nextUrl = new URL(event.url ?? currentUrl().href).href;
      } catch {
        return [{ ok: false, code: "invalid_event", error: "生命周期 URL 无效" }];
      }
      if (nextUrl === lastUrl) return [];
      lastUrl = nextUrl;
      navigationId += 1;
      abortAll("SPA 页面已导航");
      clearQueue();
    }
    let url: URL;
    try {
      url = new URL(event.url ?? currentUrl().href);
    } catch {
      return [{ ok: false, code: "invalid_event", error: "生命周期 URL 无效" }];
    }
    const activeHooks = hooks.filter(
      (hook) =>
        hook.type !== "callable" &&
        hook.enabled &&
        (event.type === "run_now" || hook.triggers.includes(event.type as LifecycleHookTrigger)) &&
        scopeMatches(hook, url),
    );
    const results: LifecycleHookResult[] = [];
    for (const hook of activeHooks)
      results.push(await execute(hook, { ...event, documentId, navigationId }));
    return results;
  };
  const start = async () => {
    if (ready) return { ok: true as const, count: hooks.length };
    try {
      const source = await storage.load();
      if (!Array.isArray(source))
        throw errorWithCode("storage_unavailable", "生命周期 Hook 存储格式无效");
      const loaded: LifecycleHook[] = [];
      for (const raw of source) {
        try {
          const hook = normalize(raw, document, now, randomString, { preserveTimestamps: true });
          if (loaded.some((item) => item.id === hook.id))
            throw errorWithCode("storage_unavailable", `Hook ID 重复：${hook.id}`);
          loaded.push(hook);
        } catch (error) {
          if ((error as { code?: string }).code === "storage_unavailable") throw error;
          logger("invalid_hook_skipped", error);
        }
      }
      if (loaded.length > MAX_HOOKS || byteLength(loaded) > MAX_TOTAL_BYTES)
        throw errorWithCode("storage_unavailable", "生命周期 Hook 存储超过限制");
      hooks = loaded;
      ready = true;
      installObserver();
      if (observeLifecycle) {
        const onShow = (event: Event) => {
          installObserver();
          const lifecycleEvent = eventFor("pageshow", {
            persisted: "persisted" in event && event.persisted === true,
          });
          void handleLifecycle(lifecycleEvent).catch((error) =>
            report("lifecycle_failed", null, lifecycleEvent, {
              code: "dispatch_failed",
              errorName: error instanceof Error ? error.name : "Error",
              error: String(error instanceof Error ? error.message : error).slice(0, 1000),
            }),
          );
        };
        const onHide = (event: Event) => {
          if ("persisted" in event && event.persisted === true) {
            abortAll("页面进入 BFCache");
            clearQueue();
            observer?.disconnect();
            observer = undefined;
          } else {
            dispose("unload");
          }
        };
        window.addEventListener("pageshow", onShow);
        window.addEventListener("pagehide", onHide);
        listeners.push(() => window.removeEventListener("pageshow", onShow));
        listeners.push(() => window.removeEventListener("pagehide", onHide));
      }
      const initialExecution = await handleLifecycle(eventFor("document_start"));
      return { ok: true as const, count: hooks.length, initialExecution };
    } catch (error) {
      return {
        ok: false as const,
        code: (error as { code?: string }).code ?? "storage_unavailable",
        error: String(error instanceof Error ? error.message : error),
      };
    }
  };
  const manage = async (
    command: LifecycleHookCommand,
    context: { confirmed?: boolean; signal?: AbortSignal } = {},
  ) => {
    if (!ready)
      return { ok: false, code: "storage_unavailable", error: "生命周期 Hook 存储不可用" };
    const currentUrlValue = currentUrl();
    if (command.action === "list")
      return {
        ok: true,
        hooks: clone(hooks.filter((hook) => scopeMatches(hook, currentUrlValue))),
      };
    const target =
      command.action === "create" ? undefined : hooks.find((hook) => hook.id === command.id);
    if (command.action === "test") {
      let candidate: LifecycleHook | undefined;
      if (command.hook) {
        try {
          candidate = normalize(command.hook, document, now, randomString);
        } catch (error) {
          return {
            ok: false,
            code: (error as { code?: string }).code ?? "invalid_hook",
            error: String(error instanceof Error ? error.message : error),
          };
        }
      } else {
        candidate = target;
      }
      if (!candidate)
        return { ok: false, code: "hook_not_found", error: "测试需要提供 hook 或已保存的 id" };
      return {
        ok: true,
        hook: clone(candidate),
        compiled: true,
        review: reviewSource(candidate.source),
        scopeMatchesCurrent: scopeMatches(candidate, currentUrlValue),
      };
    }
    if (["update", "delete", "enable", "disable", "run_now"].includes(command.action) && !target)
      return { ok: false, code: "hook_not_found", error: "生命周期 Hook 不存在" };
    if (
      ["create", "update", "delete", "enable", "disable", "run_now"].includes(command.action) &&
      context.confirmed !== true
    )
      return { ok: false, code: "confirmation_required", need_confirmation: true };
    if (
      target &&
      command.expectedRevision !== undefined &&
      target.revision !== command.expectedRevision
    )
      return { ok: false, code: "revision_conflict", error: "Hook 已被其他页面更新，请重新读取" };
    if (command.action === "run_now") {
      if (!target) return { ok: false, code: "hook_not_found", error: "生命周期 Hook 不存在" };
      const result = await execute(target, eventFor("run_now"), false, context.signal);
      return { ...result, hookId: target.id, result };
    }
    if (command.action === "create") {
      let normalized: LifecycleHook;
      try {
        normalized = normalize(command.hook, document, now, randomString);
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code ?? "invalid_hook",
          error: String(error instanceof Error ? error.message : error),
        };
      }
      if (hooks.some((hook) => hook.id === normalized.id))
        return {
          ok: false,
          code: "hook_conflict",
          error: `生命周期 Hook ID 已存在：${normalized.id}`,
        };
      const next = [...hooks, normalized];
      try {
        await persist(next);
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code ?? "storage_unavailable",
          error: String(error instanceof Error ? error.message : error),
        };
      }
      hooks = next;
      return { ok: true, hook: clone(normalized), review: reviewSource(normalized.source) };
    }
    if (!target) return { ok: false, code: "hook_not_found", error: "生命周期 Hook 不存在" };
    const current = target;
    let replacement = current;
    if (command.action === "update") {
      try {
        replacement = normalize(
          {
            ...current,
            ...(command.hook ?? {}),
            id: current.id,
            revision: current.revision + 1,
            createdAt: current.createdAt,
          },
          document,
          now,
          randomString,
          { preserveCreatedAt: true },
        );
      } catch (error) {
        return {
          ok: false,
          code: (error as { code?: string }).code ?? "invalid_hook",
          error: String(error instanceof Error ? error.message : error),
        };
      }
    } else if (command.action === "enable" || command.action === "disable") {
      replacement = {
        ...current,
        enabled: command.action === "enable",
        revision: current.revision + 1,
        updatedAt: now(),
      };
    }
    clearQueue(current.id);
    const next =
      command.action === "delete"
        ? hooks.filter((hook) => hook.id !== current.id)
        : hooks.map((hook) => (hook.id === current.id ? replacement : hook));
    try {
      await persist(next, command.action === "delete" ? [current.id] : []);
    } catch (error) {
      return {
        ok: false,
        code: (error as { code?: string }).code ?? "storage_unavailable",
        error: String(error instanceof Error ? error.message : error),
      };
    }
    hooks = next;
    if (["update", "disable", "delete"].includes(command.action)) abort(current.id);
    return {
      ok: true,
      action: command.action,
      hook: command.action === "delete" ? { id: current.id } : clone(replacement),
    };
  };
  const reload = async () => {
    if (disposed) return { ok: false as const, code: "disposed", error: "生命周期 Hook 已释放" };
    try {
      const source = await storage.load();
      if (!Array.isArray(source)) throw new Error("生命周期 Hook 存储格式无效");
      const loaded: LifecycleHook[] = [];
      for (const raw of source) {
        try {
          const hook = normalize(raw, document, now, randomString, { preserveTimestamps: true });
          if (!loaded.some((item) => item.id === hook.id)) loaded.push(hook);
        } catch (error) {
          logger("invalid_hook_skipped", error);
        }
      }
      for (const previous of hooks) {
        const unchanged = loaded.some(
          (next) => next.id === previous.id && next.revision === previous.revision && next.enabled,
        );
        if (unchanged) continue;
        abort(previous.id, "生命周期 Hook 配置已更新");
        clearQueue(previous.id);
      }
      hooks = loaded;
      return { ok: true as const, count: hooks.length };
    } catch (error) {
      return {
        ok: false as const,
        code: "storage_unavailable",
        error: String(error instanceof Error ? error.message : error),
      };
    }
  };
  const dispose = (reason = "shutdown") => {
    if (disposed) return;
    disposed = true;
    abortAll(reason === "unload" ? "页面已卸载" : "生命周期 Hook Runtime 已释放");
    clearQueue();
    observer?.disconnect();
    observer = undefined;
    while (listeners.length) listeners.pop()?.();
  };
  return {
    start,
    reload,
    manage,
    handleLifecycle,
    dispose,
    list: () => clone(hooks),
    identity: () => ({ documentId, navigationId }),
  };
}
