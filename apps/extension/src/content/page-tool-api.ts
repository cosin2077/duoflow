export const PAGE_TOOL_CHANNEL = "web-assist-page-tools.v1";

import {
  PageToolCapabilityManifestSchema,
  type RuntimePluginRegistrationInput,
  RuntimePluginRegistrationSchema,
} from "@web-assist/contracts";
import { WEB_ASSIST_VERSION } from "../version";
import { installPageNetworkObserver } from "./network-observer";

export interface PageToolRegistration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  manifest: {
    dom: "none" | "read" | "write";
    connectOrigins: string[];
    storage: "none" | "read" | "write";
    surfaces: Array<"agent" | "page-ui">;
    timeoutMs: number;
  };
  implementation(
    args: Record<string, unknown>,
    context: Record<string, unknown>,
  ): unknown | Promise<unknown>;
}

export interface RegisterPageToolsInput {
  tools: PageToolRegistration[];
  context?: Record<string, unknown>;
  replace?: boolean;
}

/**
 * Compatibility shape used by the upstream userscript's public page bridge.
 * The extension keeps its stricter manifest based API (`webAssistAgent`) and
 * adapts this shape to the same permissioned page-tool registry.
 */
export interface WebAssistBridgeRegistration {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  implementation: WebAssistBridgeToolImplementation | string;
  runtime?: "page" | "privileged";
  connectOrigins?: string[];
  manifest?: PageToolRegistration["manifest"];
}

export type WebAssistBridgeToolImplementation = (
  args: Record<string, unknown>,
  registrationContext: Record<string, unknown>,
  invocationContext: Record<string, unknown>,
) => unknown | Promise<unknown>;

export interface WebAssistBridgeRegistrationInput {
  tools: WebAssistBridgeRegistration[];
  context?: Record<string, unknown>;
  replace?: boolean;
  /** Kept for upstream source compatibility; page registrations are document scoped. */
  persist?: boolean;
}

export interface PageToolRegistrationResult {
  ok: boolean;
  registered: string[];
  errors: string[];
  approvalRequired?: boolean;
  pending?: boolean;
  capabilityHash?: string;
}

export interface WebAssistAgentPageApi {
  readonly version: 1;
  registerTools(input: RegisterPageToolsInput): PageToolRegistrationResult;
  unregisterTools(names?: string[]): string[];
  listTools(): Array<Omit<PageToolRegistration, "implementation">>;
  registerRuntimePlugin(plugin: RuntimePluginRegistrationInput): Promise<unknown>;
  unregisterRuntimePlugin(id: string): Promise<unknown>;
}

export interface WebAssistBridgePageApi {
  readonly version: string;
  registerTools(input: WebAssistBridgeRegistrationInput): PageToolRegistrationResult;
}

interface InstalledPageTool {
  definition: Omit<PageToolRegistration, "implementation">;
  implementation: PageToolRegistration["implementation"];
  context: Record<string, unknown>;
}

interface PageApiWindow extends Window {
  webAssistAgent?: WebAssistAgentPageApi;
  webAssistBridge?: WebAssistBridgePageApi;
}

type PendingPluginRequest = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

function isRequest(value: unknown): value is {
  channel: string;
  direction: "request";
  id: string;
  method: "list" | "execute" | "cancel";
  params: Record<string, unknown>;
} {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.channel === "string" &&
    record.channel.startsWith(`${PAGE_TOOL_CHANNEL}:`) &&
    record.direction === "request" &&
    typeof record.id === "string" &&
    (record.method === "list" || record.method === "execute" || record.method === "cancel") &&
    typeof record.params === "object" &&
    record.params !== null
  );
}

function serialize(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    throw new Error("页面工具返回了不可序列化的结果");
  }
}

function bridgeRuntime(
  target: Window,
  connectOrigins: string[],
): {
  runtime: Record<string, unknown>;
  bindSignal(signal?: AbortSignal): void;
} {
  let currentSignal: AbortSignal | undefined;
  const allowedOrigins = new Set(connectOrigins);
  const unavailable = (name: string) => () => {
    throw new Error(`runtime.${name} 在 Chrome 页面工具桥中不可用`);
  };
  const sleep = (milliseconds: number) =>
    new Promise<void>((resolve, reject) => {
      const signal = currentSignal;
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = target.setTimeout(
        () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        Math.max(0, Number(milliseconds) || 0),
      );
      const onAbort = () => {
        target.clearTimeout(timer);
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  const pageFetch = (input: RequestInfo | URL, init: RequestInit = {}) =>
    target.fetch(input, {
      ...init,
      ...(currentSignal === undefined ? {} : { signal: currentSignal }),
    });
  const gmFetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    let url: URL;
    try {
      url = new URL(String(input), target.location.href);
    } catch {
      throw new Error("runtime.gmFetch URL 无效");
    }
    if (!allowedOrigins.has(url.origin)) {
      throw new Error(`runtime.gmFetch origin 未授权：${url.origin}`);
    }
    return await pageFetch(url.href, init);
  };
  const query = (selector: string) => target.document.querySelector(selector);
  const queryAll = (selector: string) => Array.from(target.document.querySelectorAll(selector));
  const page = Object.freeze({
    document: target.document,
    window: target,
    pageWindow: target,
    location: target.location,
    get url() {
      return target.location.href;
    },
    get origin() {
      return target.location.origin;
    },
  });
  const helpers = Object.freeze({
    $: query,
    $$: queryAll,
    click(selector: string) {
      const element = query(selector);
      if (!element) return false;
      (element as HTMLElement).click();
      return true;
    },
    text(selector: string) {
      const element = query(selector);
      if (!element) return "";
      const value = "value" in element ? element.value : "";
      return String((element as HTMLElement).innerText || value || "").trim();
    },
    input(selector: string, value: unknown) {
      const element = query(selector);
      if (!element) return false;
      if (
        element instanceof (target as Window & typeof globalThis).HTMLInputElement ||
        element instanceof (target as Window & typeof globalThis).HTMLTextAreaElement
      ) {
        const realm = target as Window & typeof globalThis;
        const prototype =
          element instanceof realm.HTMLInputElement
            ? realm.HTMLInputElement.prototype
            : realm.HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, String(value));
      } else {
        element.textContent = String(value);
      }
      element.dispatchEvent(
        new (target as Window & typeof globalThis).Event("input", { bubbles: true }),
      );
      element.dispatchEvent(
        new (target as Window & typeof globalThis).Event("change", { bubbles: true }),
      );
      return true;
    },
    json(value: unknown) {
      return JSON.stringify(value);
    },
    gmFetch,
  });
  const runtime = Object.freeze({
    ...helpers,
    page,
    document: target.document,
    window: target,
    pageWindow: target,
    location: target.location,
    get url() {
      return target.location.href;
    },
    get origin() {
      return target.location.origin;
    },
    get signal() {
      return currentSignal;
    },
    get abortSignal() {
      return currentSignal;
    },
    sleep,
    gmFetch,
    fetch: Object.freeze({ page: pageFetch, gm: gmFetch }),
    state: Object.freeze({
      save: unavailable("state.save"),
      get: unavailable("state.get"),
      load: unavailable("state.load"),
      keys: unavailable("state.keys"),
      clear: unavailable("state.clear"),
    }),
    files: Object.freeze({
      save: unavailable("files.save"),
      writeStream: unavailable("files.writeStream"),
      stat: unavailable("files.stat"),
      read: unavailable("files.read"),
    }),
  });
  return {
    runtime,
    bindSignal(signal) {
      currentSignal = signal;
    },
  };
}

function compilePageImplementation(
  target: Window,
  source: string,
): (runtime: Record<string, unknown>, pageWindow: Window) => unknown {
  const FunctionCtor = (target as Window & { Function?: FunctionConstructor }).Function;
  if (typeof FunctionCtor !== "function") {
    throw new Error("当前页面不支持 page 运行域编译");
  }
  const factory = new FunctionCtor(
    "runtime",
    "window",
    `"use strict"; return (${source});`,
  ) as unknown as (runtime: Record<string, unknown>, pageWindow: Window) => unknown;
  return factory;
}

function createPageToolInvocation(
  target: Window,
  signal: AbortSignal | undefined,
  toolName: string,
  invocationId: string,
  baseContext: Record<string, unknown>,
) {
  const AbortControllerCtor = (target as Window & typeof globalThis).AbortController;
  const FunctionCtor = (target as Window & { Function?: FunctionConstructor }).Function;
  if (typeof AbortControllerCtor !== "function" || typeof FunctionCtor !== "function") {
    throw new Error("页面不支持隔离的工具调用上下文");
  }
  const controller = new AbortControllerCtor();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const createContext = new FunctionCtor(
    "signal",
    "toolName",
    "invocationId",
    "baseContext",
    '"use strict"; return Object.freeze({ ...baseContext, signal, toolName, invocationId });',
  ) as (
    signal: AbortSignal,
    toolName: string,
    invocationId: string,
    baseContext: Record<string, unknown>,
  ) => Record<string, unknown>;
  return {
    context: createContext(controller.signal, toolName, invocationId, baseContext),
    signal: controller.signal,
    dispose() {
      signal?.removeEventListener("abort", abort);
    },
  };
}

function clonePageJson<T>(
  target: Window,
  value: T,
  label = "context",
  fallback: Record<string, unknown> = {},
) {
  try {
    const json = JSON.stringify(value == null ? fallback : value);
    const FunctionCtor = (target as Window & { Function?: FunctionConstructor }).Function;
    if (typeof FunctionCtor !== "function") throw new Error("页面不支持 JSON 隔离");
    const parse = new FunctionCtor("json", '"use strict"; return JSON.parse(json);') as (
      json: string,
    ) => unknown;
    return parse(json ?? JSON.stringify(fallback)) as T;
  } catch (error) {
    throw new Error(
      `页面工具 ${label} 无效：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function installPageToolApi(target: PageApiWindow = window): {
  api: WebAssistAgentPageApi;
  activate(): void;
  dispose(): void;
} {
  if (target.webAssistAgent !== undefined) {
    throw new Error("window.webAssistAgent 已被页面占用，拒绝安装不可信桥接");
  }
  if (target.webAssistBridge !== undefined) {
    throw new Error("window.webAssistBridge 已被页面占用，拒绝安装不可信桥接");
  }
  let pageObserver: ReturnType<typeof installPageNetworkObserver> | undefined;
  let active = false;
  const tools = new Map<string, InstalledPageTool>();
  const activeExecutions = new Map<string, AbortController>();
  const pendingPlugins = new Map<string, PendingPluginRequest>();
  let bridgeChannel: string | undefined;
  const api: WebAssistAgentPageApi = Object.freeze<WebAssistAgentPageApi>({
    version: 1 as const,
    registerTools(input: RegisterPageToolsInput) {
      if (!active) return { ok: false, registered: [], errors: ["页面工具桥接未启用"] };
      if (!input || !Array.isArray(input.tools)) {
        return { ok: false, registered: [], errors: ["tools 必须是数组"] };
      }
      const registered: string[] = [];
      const errors: string[] = [];
      for (const tool of input.tools) {
        if (!/^[a-z][a-z0-9_]*$/u.test(tool.name)) {
          errors.push(`工具 name 非法：${String(tool.name)}`);
          continue;
        }
        if (!tool.description.trim()) {
          errors.push(`工具 ${tool.name} 缺少 description`);
          continue;
        }
        if (typeof tool.implementation !== "function") {
          errors.push(`工具 ${tool.name} 的 implementation 必须是函数`);
          continue;
        }
        const manifest = PageToolCapabilityManifestSchema.safeParse(tool.manifest);
        if (!manifest.success) {
          errors.push(`工具 ${tool.name} 的 capability manifest 无效`);
          continue;
        }
        if (tools.has(tool.name) && input.replace !== true) {
          errors.push(`工具 ${tool.name} 已存在`);
          continue;
        }
        tools.set(tool.name, {
          definition: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            manifest: manifest.data,
          },
          implementation: tool.implementation,
          context: input.context ?? {},
        });
        registered.push(tool.name);
      }
      return { ok: errors.length === 0, registered, errors };
    },
    unregisterTools(names?: string[]) {
      const removed = names ?? [...tools.keys()];
      return removed.filter((name) => tools.delete(name));
    },
    listTools() {
      if (!active) return [];
      return [...tools.values()].map(({ definition }) => structuredClone(definition));
    },
    registerRuntimePlugin(plugin) {
      if (!active) return Promise.reject(new Error("页面工具桥接未启用"));
      if (bridgeChannel === undefined) {
        return Promise.reject(new Error("页面工具桥接尚未与扩展建立连接"));
      }
      const parsed = RuntimePluginRegistrationSchema.parse(plugin);
      return requestPlugin("page.runtime.plugin.register", { plugin: parsed });
    },
    unregisterRuntimePlugin(id) {
      return requestPlugin("page.runtime.plugin.unregister", { id });
    },
  });
  Object.defineProperty(target, "webAssistAgent", {
    configurable: false,
    enumerable: false,
    value: api,
    writable: false,
  });

  // Upstream 0.62.0 renamed the public userscript bridge to
  // `webAssistBridge.registerTools`. Keep the extension's richer
  // `webAssistAgent` contract while accepting the upstream registration shape
  // and compiling string implementations in the page world.
  {
    const bridge: WebAssistBridgePageApi = Object.freeze({
      version: WEB_ASSIST_VERSION,
      registerTools(input: WebAssistBridgeRegistrationInput) {
        if (!input || !Array.isArray(input.tools)) {
          return { ok: false, registered: [], errors: ["tools 必须是数组"] };
        }
        if (input.persist === true) {
          const privilegedErrors = input.tools.flatMap((item) =>
            item && typeof item === "object" && (item.runtime ?? "page") === "privileged"
              ? [
                  `工具 ${String(item.name)} 的 privileged 运行域不能通过页面桥接注册，请改用扩展设置中的自定义工具`,
                ]
              : [],
          );
          return {
            ok: false,
            registered: [],
            errors: [...privilegedErrors, "扩展页面桥接只支持当前文档注册，不支持 persist:true"],
          };
        }
        const tools: PageToolRegistration[] = [];
        const errors: string[] = [];
        let registrationContext: Record<string, unknown>;
        try {
          const rawContext =
            input.context !== null && typeof input.context === "object" ? input.context : {};
          registrationContext = clonePageJson(target, rawContext);
        } catch (error) {
          return {
            ok: false,
            registered: [],
            errors: [error instanceof Error ? error.message : String(error)],
          };
        }
        for (const item of input.tools) {
          if (!item || typeof item !== "object") {
            errors.push("工具条目需为对象");
            continue;
          }
          const runtime = item.runtime ?? "page";
          if (runtime === "privileged") {
            errors.push(
              `工具 ${String(item.name)} 的 privileged 运行域不能通过页面桥接注册，请改用扩展设置中的自定义工具`,
            );
            continue;
          }
          const rawManifest =
            item.manifest ??
            ({
              dom: "read",
              connectOrigins: item.connectOrigins ?? [],
              storage: "none",
              surfaces: ["agent"],
              timeoutMs: 30_000,
            } as const);
          const manifest = PageToolCapabilityManifestSchema.safeParse(rawManifest);
          if (!manifest.success) {
            errors.push(`工具 ${String(item.name)} 的 capability manifest 无效`);
            continue;
          }
          const pageImplementation = item.implementation;
          let implementation: PageToolRegistration["implementation"];
          if (typeof pageImplementation === "function") {
            implementation = (args, invocationContext) =>
              pageImplementation(args, registrationContext, invocationContext);
          } else if (typeof pageImplementation === "string") {
            const source = pageImplementation;
            let factory: (runtime: Record<string, unknown>, pageWindow: Window) => unknown;
            let idle: Array<{
              runtimeBinding: ReturnType<typeof bridgeRuntime>;
              implementation: (
                args: Record<string, unknown>,
                runtimeContext: Record<string, unknown>,
                registrationContext: Record<string, unknown>,
              ) => unknown | Promise<unknown>;
            }>;
            let createInstance: () => (typeof idle)[number];
            try {
              factory = compilePageImplementation(target, source);
              createInstance = () => {
                const runtimeBinding = bridgeRuntime(target, manifest.data.connectOrigins);
                const value = factory(runtimeBinding.runtime, target);
                if (typeof value !== "function") {
                  throw new Error("工具 implementation 必须返回函数");
                }
                return {
                  runtimeBinding,
                  implementation: value as (
                    args: Record<string, unknown>,
                    runtimeContext: Record<string, unknown>,
                    registrationContext: Record<string, unknown>,
                  ) => unknown | Promise<unknown>,
                };
              };
              idle = [];
            } catch (error) {
              errors.push(
                `工具 ${String(item.name)} 编译失败：${
                  error instanceof Error ? error.message : "implementation 无效"
                }`,
              );
              continue;
            }
            implementation = async (args, runtimeContext) => {
              const instance = idle.pop() ?? createInstance();
              instance.runtimeBinding.bindSignal(runtimeContext.signal as AbortSignal | undefined);
              try {
                return await instance.implementation(
                  args,
                  clonePageJson(target, registrationContext),
                  runtimeContext,
                );
              } finally {
                instance.runtimeBinding.bindSignal(undefined);
                idle.push(instance);
              }
            };
          } else {
            errors.push(`工具 ${String(item.name)} 缺少 implementation（函数或函数体字符串）`);
            continue;
          }
          tools.push({
            name: item.name,
            description: item.description,
            parameters: item.parameters ?? { type: "object", properties: {} },
            manifest: manifest.data,
            implementation,
          });
        }
        const result = api.registerTools({
          tools,
          ...(input.replace === undefined ? {} : { replace: input.replace }),
        });
        return {
          ok: result.ok && errors.length === 0,
          registered: result.registered,
          errors: [...errors, ...result.errors],
        };
      },
    });
    Object.defineProperty(target, "webAssistBridge", {
      configurable: false,
      enumerable: false,
      value: bridge,
      writable: false,
    });
  }

  const respond = (channel: string, id: string, value: unknown, error?: string) => {
    target.postMessage(
      error === undefined
        ? { channel, direction: "response", id, ok: true, value }
        : { channel, direction: "response", id, ok: false, error },
      "*",
    );
  };
  const onMessage = (event: MessageEvent<unknown>) => {
    const message = event.data;
    if (typeof message === "object" && message !== null) {
      const response = message as Record<string, unknown>;
      if (
        response.channel === bridgeChannel &&
        response.direction === "response" &&
        typeof response.id === "string"
      ) {
        const pending = pendingPlugins.get(response.id);
        if (!pending) return;
        pendingPlugins.delete(response.id);
        clearTimeout(pending.timer);
        if (response.ok === true) pending.resolve(response.value);
        else
          pending.reject(
            new Error(typeof response.error === "string" ? response.error : "页面插件注册失败"),
          );
        return;
      }
    }
    if ((event.source !== null && event.source !== target) || !isRequest(message)) return;
    if (message.method === "list") {
      bridgeChannel = message.channel;
      respond(message.channel, message.id, api.listTools());
      return;
    }
    if (message.channel !== bridgeChannel) return;
    if (message.method === "cancel") {
      const executionId = message.params.executionId;
      if (typeof executionId === "string") {
        activeExecutions
          .get(executionId)
          ?.abort(new DOMException("Page tool cancelled", "AbortError"));
      }
      respond(message.channel, message.id, { cancelled: typeof executionId === "string" });
      return;
    }
    const name = message.params.name;
    const args = message.params.arguments;
    if (typeof name !== "string" || typeof args !== "object" || args === null) {
      respond(message.channel, message.id, undefined, "页面工具调用参数无效");
      return;
    }
    const tool = tools.get(name);
    if (!tool) {
      respond(message.channel, message.id, undefined, `页面工具不存在：${name}`);
      return;
    }
    let pageArguments: Record<string, unknown>;
    try {
      pageArguments = clonePageJson(target, args as Record<string, unknown>, "arguments");
    } catch (error) {
      respond(
        message.channel,
        message.id,
        undefined,
        error instanceof Error ? error.message : "页面工具 arguments 无效",
      );
      return;
    }
    const controller = new AbortController();
    activeExecutions.set(message.id, controller);
    let invocation: ReturnType<typeof createPageToolInvocation> | undefined;
    void Promise.resolve()
      .then(() => {
        const baseContext = clonePageJson(target, tool.context);
        invocation = createPageToolInvocation(
          target,
          controller.signal,
          name,
          message.id,
          baseContext,
        );
        return tool.implementation(pageArguments, invocation.context);
      })
      .then((value) => respond(message.channel, message.id, { observation: serialize(value) }))
      .catch((error: unknown) =>
        respond(
          message.channel,
          message.id,
          undefined,
          error instanceof Error ? error.message : "页面工具执行失败",
        ),
      )
      .finally(() => {
        invocation?.dispose();
        if (activeExecutions.get(message.id) === controller) activeExecutions.delete(message.id);
      });
  };
  const activate = () => {
    if (active) return;
    active = true;
    pageObserver = installPageNetworkObserver(target);
    target.addEventListener("message", onMessage);
    target.dispatchEvent(new Event("web-assist-agent-ready"));
  };
  const dispose = () => {
    if (!active) return;
    active = false;
    target.removeEventListener("message", onMessage);
    tools.clear();
    for (const controller of activeExecutions.values()) {
      controller.abort(new DOMException("Page tool bridge disposed", "AbortError"));
    }
    activeExecutions.clear();
    for (const pending of pendingPlugins.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("页面插件桥接已关闭"));
    }
    pendingPlugins.clear();
    pageObserver?.dispose();
    pageObserver = undefined;
  };
  activate();
  return { api, activate, dispose };

  function requestPlugin(
    method: "page.runtime.plugin.register" | "page.runtime.plugin.unregister",
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingPlugins.delete(id);
        reject(new Error("页面插件桥接响应超时"));
      }, 5_000);
      pendingPlugins.set(id, { resolve, reject, timer });
      target.postMessage({ channel: bridgeChannel, direction: "request", id, method, params }, "*");
    });
  }
}
