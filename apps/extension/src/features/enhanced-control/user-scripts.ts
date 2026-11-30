import {
  domainError,
  isImageToolObservation,
  type PermissionDomain,
  type RunId,
} from "@duoflow/contracts";
import { parse as parseScript } from "acorn";

import {
  EnhancedControlPolicy,
  type EnhancedExecutionContext,
  type EnhancedExecutionWorld,
} from "./policy";

interface UserScriptInjectionResult {
  documentId: string;
  error?: string;
  frameId: number;
  result: unknown;
}

export interface UserScriptsApi {
  configureWorld?(properties: chrome.userScripts.WorldProperties): Promise<void>;
  getScripts(
    filter?: chrome.userScripts.UserScriptFilter,
  ): Promise<chrome.userScripts.RegisteredUserScript[]>;
  execute(injection: chrome.userScripts.UserScriptInjection): Promise<UserScriptInjectionResult[]>;
  register(scripts: chrome.userScripts.RegisteredUserScript[]): Promise<void>;
  resetWorldConfiguration?(worldId?: string): Promise<void>;
  unregister(filter: chrome.userScripts.UserScriptFilter): Promise<void>;
}

export interface UserScriptRequest {
  world: EnhancedExecutionWorld;
  code: string;
  abortCode?: string;
  messaging?: boolean;
  worldId?: string;
  rawOutput?: boolean;
  captureRejection?: boolean;
}

export interface UserScriptObservation {
  observation: string;
}

function runPrefix(runId: RunId): string {
  return `web-assist-${runId}-`;
}

const RUN_SCRIPT_PREFIX = "web-assist-run_";
const SCRIPT_RESULT_SENTINEL = "__duoflowScriptResult__";
const MAX_SCRIPT_RESULT_CHARS = 200_000;
const MAX_SCRIPT_FILE_OUTPUT_CHARS = 8_000_000;
const ABORT_CONFIRMATION_TIMEOUT_MS = 2_000;
// eval 语义高频误用（顶层 return/await）直接给出改法，避免模型盲试重试。
const EVAL_SEMANTICS_HINT =
  "（code 按浏览器 console 语义执行：不支持顶层 return/await，用最后一个表达式作为返回值，或用 IIFE 包装，如 (async()=>{...})()）";
const EVAL_SEMANTICS_PATTERN = /illegal return statement|await is only valid/iu;

function wrapFinalExpressionForRejectionCapture(code: string): string {
  try {
    const ast = parseScript(code, { ecmaVersion: "latest", sourceType: "script" });
    const last = ast.body.at(-1);
    if (!last || last.type !== "ExpressionStatement") return code;
    const expr = last.expression;
    return `${code.slice(0, expr.start)}Promise.resolve((${code.slice(expr.start, expr.end)})).then((__v)=>({${SCRIPT_RESULT_SENTINEL}:"ok",value:__v}),(__e)=>({${SCRIPT_RESULT_SENTINEL}:"error",error:__e instanceof Error?(__e.stack||__e.message||String(__e)):String(__e)}))${code.slice(expr.end)}`;
  } catch {
    return code;
  }
}

function unwrapScriptResultEnvelope(
  value: unknown,
):
  | { matched: true; ok: true; value: unknown }
  | { matched: true; ok: false; error: string }
  | { matched: false } {
  if (typeof value !== "object" || value === null || !(SCRIPT_RESULT_SENTINEL in value)) {
    return { matched: false };
  }
  const record = value as Record<string, unknown>;
  if (record[SCRIPT_RESULT_SENTINEL] === "ok") {
    return { matched: true, ok: true, value: record.value };
  }
  if (record[SCRIPT_RESULT_SENTINEL] === "error") {
    return {
      matched: true,
      ok: false,
      error: typeof record.error === "string" ? record.error : String(record.error),
    };
  }
  return { matched: false };
}

function evalSemanticsHint(message: string): string {
  return EVAL_SEMANTICS_PATTERN.test(message) ? EVAL_SEMANTICS_HINT : "";
}

/** 浏览器在注入阶段抛出 SyntaxError 时也走同一条自愈提示路径。 */
function thrownExecutionFailure(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  if (error.name === "AbortError" || "code" in error) return error;
  const hint = evalSemanticsHint(error.message);
  if (!hint) return error;
  return domainError("INTERNAL", `User script execution failed: ${error.message}${hint}`, false, {
    error: error.message,
    evalSemanticsHint: EVAL_SEMANTICS_HINT,
  });
}

function uncertainPageScriptCancellation(): ReturnType<typeof domainError> {
  return domainError(
    "UNCERTAIN_SIDE_EFFECT",
    "页面自定义工具取消未确认，结果可能仍在执行；请检查页面状态后再继续，不要自动重试",
    false,
  );
}

function confirmPageScriptCancellation(
  inject: () => Promise<UserScriptInjectionResult[]>,
): Promise<ReturnType<typeof domainError> | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => resolve(uncertainPageScriptCancellation()),
      ABORT_CONFIRMATION_TIMEOUT_MS,
    );
    let injection: Promise<UserScriptInjectionResult[]>;
    try {
      injection = inject();
    } catch {
      clearTimeout(timer);
      resolve(uncertainPageScriptCancellation());
      return;
    }
    void injection.then(
      (results) => {
        clearTimeout(timer);
        const confirmed = results.some((result) => {
          const value = result.result;
          return (
            result.error === undefined &&
            typeof value === "object" &&
            value !== null &&
            "cancelled" in value &&
            value.cancelled === true
          );
        });
        resolve(confirmed ? undefined : uncertainPageScriptCancellation());
      },
      () => {
        clearTimeout(timer);
        resolve(uncertainPageScriptCancellation());
      },
    );
  });
}

function assertBoundedResult(result: string): string {
  if (result.length > MAX_SCRIPT_RESULT_CHARS && !isImageToolObservation(result)) {
    throw domainError(
      "QUOTA_EXCEEDED",
      "页面脚本结果超过200000字符；请写入文件并返回fileRef，或缩小结果",
    );
  }
  return result;
}

function serializeResult(value: unknown, rawOutput = false): string {
  if (rawOutput) {
    const raw =
      typeof value === "string" ? value : value === undefined ? "" : (JSON.stringify(value) ?? "");
    if (raw.length > MAX_SCRIPT_FILE_OUTPUT_CHARS) {
      throw domainError(
        "QUOTA_EXCEEDED",
        `页面脚本直写文件结果超过 ${MAX_SCRIPT_FILE_OUTPUT_CHARS} 字符；请分批追加（output.mode="append"）`,
      );
    }
    return raw;
  }
  return assertBoundedResult(JSON.stringify(value) ?? "null");
}

export class UserScriptExecutor {
  private generation = 0;

  constructor(
    private readonly api: UserScriptsApi,
    private readonly loadSettings: () => Promise<PermissionDomain>,
    private readonly policy = new EnhancedControlPolicy(),
  ) {}

  async execute(
    request: UserScriptRequest,
    context: EnhancedExecutionContext,
    brokerResult?: Promise<UserScriptObservation>,
  ): Promise<UserScriptObservation> {
    const generation = this.generation;
    context.signal?.throwIfAborted();
    await this.assertAvailable(request.world, context);
    context.signal?.throwIfAborted();
    const worldId = request.worldId;
    if (request.messaging === true) {
      if (request.world !== "USER_SCRIPT" || !worldId || this.api.configureWorld === undefined) {
        throw domainError(
          "INVALID_CONFIGURATION",
          "User-script messaging requires an isolated world",
        );
      }
      await this.api.configureWorld({ worldId, messaging: true });
      if (context.signal?.aborted) {
        await this.api.resetWorldConfiguration?.(worldId).catch(() => undefined);
        context.signal.throwIfAborted();
      }
    }
    try {
      await context.beforeInject?.();
      context.signal?.throwIfAborted();
      if (generation !== this.generation)
        throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission was revoked");
      const target =
        context.target.chromeDocumentId === undefined
          ? { tabId: context.target.tabId, frameIds: [context.target.frameId] }
          : { tabId: context.target.tabId, documentIds: [context.target.chromeDocumentId] };
      const injectedCode =
        request.captureRejection === true && brokerResult === undefined
          ? wrapFinalExpressionForRejectionCapture(request.code)
          : request.code;
      const execution = this.api.execute({
        injectImmediately: true,
        js: [{ code: injectedCode }],
        target,
        world: request.world,
        ...(request.worldId === undefined ? {} : { worldId: request.worldId }),
      });
      // 注入阶段的 SyntaxError（顶层 return/await）也要带上自愈提示，而不是原样抛给模型。
      const settle = <T>(promise: Promise<T>): Promise<T> =>
        promise.catch((error: unknown) => {
          throw thrownExecutionFailure(error);
        });
      let results: UserScriptInjectionResult[];
      if (context.signal !== undefined && request.abortCode !== undefined) {
        let abortConfirmation: Promise<ReturnType<typeof domainError> | undefined> | undefined;
        let removeAbortListener: () => void = () => {};
        const cancelled = new Promise<never>((_resolve, reject) => {
          let abortStarted = false;
          const abort = () => {
            if (abortStarted) return;
            abortStarted = true;
            abortConfirmation = confirmPageScriptCancellation(() =>
              this.api.execute({
                injectImmediately: true,
                js: [{ code: request.abortCode as string }],
                target,
                world: request.world,
                ...(request.worldId === undefined ? {} : { worldId: request.worldId }),
              }),
            );
            context.registerAbortConfirmation?.(abortConfirmation);
            void abortConfirmation.then((failure) => {
              reject(
                failure ?? context.signal?.reason ?? new DOMException("Aborted", "AbortError"),
              );
            });
          };
          context.signal?.addEventListener("abort", abort, { once: true });
          removeAbortListener = () => context.signal?.removeEventListener("abort", abort);
          if (context.signal?.aborted) abort();
        });
        void execution.catch(() => undefined);
        const guardedExecution = (async () => {
          try {
            const value = await execution;
            if (context.signal?.aborted) {
              const failure = await abortConfirmation;
              if (failure) throw failure;
              context.signal.throwIfAborted();
            }
            return value;
          } catch (error) {
            if (context.signal?.aborted) {
              const failure = await abortConfirmation;
              if (failure) throw failure;
              context.signal.throwIfAborted();
            }
            throw error;
          }
        })();
        try {
          results = await settle(Promise.race([guardedExecution, cancelled]));
        } finally {
          removeAbortListener();
        }
      } else {
        results = await settle(execution);
      }
      context.signal?.throwIfAborted();
      const failure = results.find((result) => result.error !== undefined);
      if (failure?.error !== undefined) {
        const raw = typeof failure.error === "string" ? failure.error : String(failure.error);
        throw domainError(
          "INTERNAL",
          `User script execution failed: ${raw}${evalSemanticsHint(raw)}`,
          false,
          {
            error: raw,
            frameId: failure.frameId,
            ...(evalSemanticsHint(raw) ? { evalSemanticsHint: EVAL_SEMANTICS_HINT } : {}),
          },
        );
      }
      if (brokerResult !== undefined) {
        const result = await brokerResult;
        return { ...result, observation: assertBoundedResult(result.observation) };
      }
      let value =
        results.length === 1 ? results[0]?.result : results.map((result) => result.result);
      if (results.length === 1) {
        const unwrapped = unwrapScriptResultEnvelope(value);
        if (unwrapped.matched) {
          if (!unwrapped.ok) {
            throw domainError(
              "INTERNAL",
              `User script execution failed: ${unwrapped.error}`,
              false,
              {
                error: unwrapped.error,
                frameId: results[0]?.frameId,
              },
            );
          }
          value = unwrapped.value;
        }
      }
      return { observation: serializeResult(value, request.rawOutput === true) };
    } finally {
      if (request.messaging === true && worldId !== undefined) {
        await this.api.resetWorldConfiguration?.(worldId).catch(() => undefined);
      }
    }
  }

  async registerForRun(
    request: UserScriptRequest,
    context: EnhancedExecutionContext,
  ): Promise<{ id: string }> {
    const generation = this.generation;
    context.signal?.throwIfAborted();
    await this.assertAvailable(request.world, context);
    context.signal?.throwIfAborted();
    this.policy.assertEnabled(await this.loadSettings());
    await context.beforeInject?.();
    context.signal?.throwIfAborted();
    if (generation !== this.generation)
      throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission was revoked");
    const id = `${runPrefix(context.runId)}${crypto.randomUUID()}`;
    try {
      await this.api.register([
        {
          id,
          js: [{ code: request.code }],
          matches: [this.policy.sitePattern(context.site)],
          runAt: "document_start",
          world: request.world,
        },
      ]);
      context.signal?.throwIfAborted();
      this.policy.assertEnabled(await this.loadSettings());
      await context.beforeInject?.();
      context.signal?.throwIfAborted();
      if (generation !== this.generation)
        throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission was revoked");
    } catch (error) {
      await this.api.unregister({ ids: [id] }).catch(() => undefined);
      throw error;
    }
    return { id };
  }

  async cleanupRun(runId: RunId): Promise<void> {
    const scripts = await this.api.getScripts();
    const ids = scripts.map((script) => script.id).filter((id) => id.startsWith(runPrefix(runId)));
    if (ids.length > 0) await this.api.unregister({ ids });
  }

  async cleanupAll(): Promise<void> {
    this.generation += 1;
    const scripts = await this.api.getScripts();
    const ids = scripts.map((script) => script.id).filter((id) => id.startsWith(RUN_SCRIPT_PREFIX));
    if (ids.length > 0) await this.api.unregister({ ids });
  }

  private async assertAvailable(
    world: EnhancedExecutionWorld,
    context: EnhancedExecutionContext,
  ): Promise<void> {
    this.policy.assertEnabled(await this.loadSettings());
    this.policy.assertWorldAllowed(world, context);
    try {
      await this.api.getScripts();
    } catch {
      throw domainError(
        "INVALID_CONFIGURATION",
        "请在 Chrome 扩展详情中开启“允许用户脚本”，然后重试。",
      );
    }
  }
}

export function getChromeUserScriptsApi(): UserScriptsApi {
  // Chrome can grant/revoke this API while the MV3 worker remains alive.
  // Resolve it for each operation rather than capturing an unavailable API at startup.
  const current = () => {
    if (!chrome.userScripts) {
      throw domainError(
        "INVALID_CONFIGURATION",
        "请在 Chrome 扩展详情中开启“允许用户脚本”，然后重试。",
      );
    }
    return chrome.userScripts;
  };
  return {
    configureWorld: async (properties) => {
      const api = current();
      if (typeof api.configureWorld !== "function")
        throw domainError("INVALID_CONFIGURATION", "当前浏览器不支持用户脚本消息通道");
      return api.configureWorld(properties);
    },
    getScripts: async (filter) => current().getScripts(filter),
    execute: async (injection) => current().execute(injection),
    register: async (scripts) => current().register(scripts),
    resetWorldConfiguration: async (worldId) => current().resetWorldConfiguration?.(worldId),
    unregister: async (filter) => current().unregister(filter),
  };
}
