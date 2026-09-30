export const PAGE_TOOL_CHANNEL = "web-assist-page-tools.v1";
export const PAGE_TOOL_REGISTRATION_COMPLETED_EVENT = "web-assist-page-tools-registered";

import {
  PageToolCapabilityManifestSchema,
  type RuntimePluginRegistrationInput,
  RuntimePluginRegistrationSchema,
} from "@web-assist/contracts";
import {
  normalizeSiteToolRegistration,
  type SiteToolRegistrationInput,
  siteToolManifestText,
  stableSiteToolHash,
} from "../features/runtime/site-tool-registration";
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
  authorizationDigest: string;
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

interface PendingSiteToolRegistration {
  capabilityHash: string;
  manifestText: string;
  apply(result: SiteToolRegistrationAuthorization): PageToolRegistrationResult;
}

interface SiteToolRegistrationAuthorization {
  approved: boolean;
  capabilityHash: string;
  toolDigests: Record<string, string>;
  persistedNames: string[];
  delegatedNames: string[];
  error?: string;
}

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
  const pendingSiteRegistrations = new Map<string, PendingSiteToolRegistration>();
  const approvedSiteRegistrations = new Map<string, SiteToolRegistrationAuthorization>();
  let bridgeChannel: string | undefined;
  const installAuthorizedTools = (
    input: PageToolRegistration[],
    context: Record<string, unknown>,
    replace: boolean,
    authorization: SiteToolRegistrationAuthorization,
  ): PageToolRegistrationResult => {
    if (!authorization.approved) {
      return {
        ok: false,
        registered: [],
        errors: authorization.error ? [authorization.error] : [],
        approvalRequired: true,
        pending: false,
      };
    }
    const registered: string[] = [];
    const errors: string[] = [];
    const delegated = new Set(authorization.delegatedNames);
    for (const tool of input) {
      if (delegated.has(tool.name)) {
        registered.push(tool.name);
        continue;
      }
      const authorizationDigest = authorization.toolDigests[tool.name];
      if (!authorizationDigest) {
        errors.push(`工具 ${tool.name} 缺少扩展审批摘要`);
        continue;
      }
      if (tools.has(tool.name) && !replace) {
        errors.push(`工具 ${tool.name} 已存在`);
        continue;
      }
      const manifest = PageToolCapabilityManifestSchema.parse(tool.manifest);
      tools.set(tool.name, {
        definition: {
          name: tool.name,
          description: tool.description,
          parameters: structuredClone(tool.parameters),
          manifest,
        },
        implementation: tool.implementation,
        context: structuredClone(context),
        authorizationDigest,
      });
      registered.push(tool.name);
    }
    return {
      ok: errors.length === 0,
      registered,
      errors,
    };
  };
  const requestSiteToolRegistration = (
    registration: SiteToolRegistrationInput,
    apply: (authorization: SiteToolRegistrationAuthorization) => PageToolRegistrationResult,
  ): PageToolRegistrationResult => {
    let capabilityHash: string;
    let manifestText: string;
    try {
      const manifest = normalizeSiteToolRegistration(target.location.origin, registration);
      capabilityHash = stableSiteToolHash(manifest);
      manifestText = siteToolManifestText(manifest);
    } catch (error) {
      return {
        ok: false,
        registered: [],
        errors: [error instanceof Error ? error.message : "页面工具注册清单无效"],
      };
    }
    const approved = approvedSiteRegistrations.get(manifestText);
    if (approved !== undefined) return apply(approved);
    const id = crypto.randomUUID();
    pendingSiteRegistrations.set(id, { capabilityHash, manifestText, apply });
    target.postMessage(
      {
        channel: PAGE_TOOL_CHANNEL,
        direction: "registration",
        id,
        capabilityHash,
        registration,
      },
      target.location.origin,
    );
    return {
      ok: false,
      registered: [],
      errors: [],
      approvalRequired: true,
      pending: true,
      capabilityHash,
    };
  };
  const api: WebAssistAgentPageApi = Object.freeze<WebAssistAgentPageApi>({
    version: 1 as const,
    registerTools(input: RegisterPageToolsInput) {
      if (!active) return { ok: false, registered: [], errors: ["页面工具桥接未启用"] };
      if (!input || !Array.isArray(input.tools)) {
        return { ok: false, registered: [], errors: ["tools 必须是数组"] };
      }
      const errors: string[] = [];
      let registrationContext: Record<string, unknown>;
      try {
        registrationContext = clonePageJson(target, input.context ?? {});
      } catch (error) {
        return {
          ok: false,
          registered: [],
          errors: [error instanceof Error ? error.message : "工具 context 无效"],
        };
      }
      const prepared: PageToolRegistration[] = [];
      const sourceByName = new Map<string, string>();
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
        let source: string;
        try {
          source = Function.prototype.toString.call(tool.implementation);
          clonePageJson(target, tool.parameters, "parameters", { type: "object", properties: {} });
        } catch (error) {
          errors.push(
            `工具 ${tool.name} 无法生成授权摘要：${error instanceof Error ? error.message : ""}`,
          );
          continue;
        }
        sourceByName.set(tool.name, source);
        prepared.push({
          ...tool,
          parameters: clonePageJson(target, tool.parameters, "parameters", {
            type: "object",
            properties: {},
          }),
          manifest: manifest.data,
          implementation: (args, _invocationContext) =>
            tool.implementation(args, clonePageJson(target, registrationContext)),
        });
      }
      if (prepared.length === 0) return { ok: false, registered: [], errors };
      const registration: SiteToolRegistrationInput = {
        persist: false,
        replace: input.replace === true,
        context: registrationContext,
        tools: prepared.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          implementation: sourceByName.get(tool.name) ?? "",
          implementationKind: "function",
          runtime: "page",
          connectOrigins: tool.manifest.connectOrigins,
          manifest: tool.manifest,
        })),
      };
      return requestSiteToolRegistration(registration, (authorization) => {
        const result = installAuthorizedTools(
          prepared,
          registrationContext,
          input.replace === true,
          authorization,
        );
        return {
          ...result,
          ok: result.ok && errors.length === 0,
          errors: [...errors, ...result.errors],
        };
      });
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
      if (!active) return Promise.reject(new Error("页面工具桥接未启用"));
      if (bridgeChannel === undefined) {
        return Promise.reject(new Error("页面工具桥接尚未与扩展建立连接"));
      }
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
        if (!active) {
          return { ok: false, registered: [], errors: ["页面工具桥接未启用"] };
        }
        if (!input || !Array.isArray(input.tools)) {
          return { ok: false, registered: [], errors: ["tools 必须是数组"] };
        }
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
        const tools: PageToolRegistration[] = [];
        const registrationTools: SiteToolRegistrationInput["tools"] = [];
        for (const item of input.tools) {
          if (!item || typeof item !== "object") {
            errors.push("工具条目需为对象");
            continue;
          }
          const runtime = item.runtime ?? "page";
          if (runtime !== "page" && runtime !== "privileged") {
            errors.push(`工具 ${String(item.name)} 的 runtime 无效`);
            continue;
          }
          if (runtime === "privileged" && typeof item.implementation !== "string") {
            errors.push(
              `工具 ${String(item.name)} 的 privileged 运行域必须使用字符串 implementation`,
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
          if (typeof pageImplementation !== "function" && typeof pageImplementation !== "string") {
            errors.push(`工具 ${String(item.name)} 缺少 implementation（函数或函数体字符串）`);
            continue;
          }
          const source =
            typeof pageImplementation === "string"
              ? pageImplementation
              : Function.prototype.toString.call(pageImplementation);
          let parameters: Record<string, unknown>;
          try {
            parameters = clonePageJson(
              target,
              item.parameters ?? { type: "object", properties: {} },
              "parameters",
              { type: "object", properties: {} },
            );
          } catch (error) {
            errors.push(
              error instanceof Error ? error.message : `工具 ${String(item.name)} 参数无效`,
            );
            continue;
          }
          let implementation: PageToolRegistration["implementation"];
          if (typeof pageImplementation === "function") {
            implementation = (args, invocationContext) =>
              pageImplementation(args, registrationContext, invocationContext);
          } else if (runtime === "privileged") {
            implementation = () => {
              throw new Error("privileged 工具由扩展执行器运行，不能在页面世界直接调用");
            };
          } else {
            let factory:
              | ((runtime: Record<string, unknown>, pageWindow: Window) => unknown)
              | undefined;
            let idle: Array<{
              runtimeBinding: ReturnType<typeof bridgeRuntime>;
              implementation: (
                args: Record<string, unknown>,
                runtimeContext: Record<string, unknown>,
                registrationContext: Record<string, unknown>,
              ) => unknown | Promise<unknown>;
            }>;
            let createInstance: (() => (typeof idle)[number]) | undefined;
            idle = [];
            implementation = async (args, runtimeContext) => {
              if (createInstance === undefined) {
                factory = compilePageImplementation(target, source);
                createInstance = () => {
                  const runtimeBinding = bridgeRuntime(target, manifest.data.connectOrigins);
                  const value = factory?.(runtimeBinding.runtime, target);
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
              }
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
          }
          const pageTool: PageToolRegistration = {
            name: item.name,
            description: item.description,
            parameters,
            manifest: manifest.data,
            implementation,
          };
          tools.push(pageTool);
          registrationTools.push({
            name: item.name,
            description: item.description,
            parameters,
            implementation: source,
            implementationKind: typeof pageImplementation === "function" ? "function" : "string",
            runtime,
            connectOrigins: item.connectOrigins ?? manifest.data.connectOrigins,
            manifest: manifest.data,
          });
        }
        if (registrationTools.length === 0) return { ok: false, registered: [], errors };
        const registration: SiteToolRegistrationInput = {
          persist: input.persist === true,
          replace: input.replace === true,
          context: registrationContext,
          tools: registrationTools,
        };
        const result = requestSiteToolRegistration(registration, (authorization) =>
          installAuthorizedTools(tools, registrationContext, input.replace === true, authorization),
        );
        return {
          ...result,
          ok: result.ok && errors.length === 0,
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
      target.location.origin,
    );
  };
  const onMessage = (event: MessageEvent<unknown>) => {
    const message = event.data;
    if (
      event.source !== target ||
      event.origin !== target.location.origin ||
      typeof message !== "object" ||
      message === null
    ) {
      return;
    }
    const siteRegistrationResponse = message as Record<string, unknown>;
    if (
      siteRegistrationResponse.channel === PAGE_TOOL_CHANNEL &&
      siteRegistrationResponse.direction === "registration-response" &&
      typeof siteRegistrationResponse.id === "string"
    ) {
      const pending = pendingSiteRegistrations.get(siteRegistrationResponse.id);
      if (!pending) return;
      pendingSiteRegistrations.delete(siteRegistrationResponse.id);
      const authorization: SiteToolRegistrationAuthorization = {
        approved: siteRegistrationResponse.approved === true,
        capabilityHash:
          typeof siteRegistrationResponse.capabilityHash === "string"
            ? siteRegistrationResponse.capabilityHash
            : "",
        toolDigests:
          typeof siteRegistrationResponse.toolDigests === "object" &&
          siteRegistrationResponse.toolDigests !== null
            ? (siteRegistrationResponse.toolDigests as Record<string, string>)
            : {},
        persistedNames: Array.isArray(siteRegistrationResponse.persistedNames)
          ? siteRegistrationResponse.persistedNames.filter(
              (name): name is string => typeof name === "string",
            )
          : [],
        delegatedNames: Array.isArray(siteRegistrationResponse.delegatedNames)
          ? siteRegistrationResponse.delegatedNames.filter(
              (name): name is string => typeof name === "string",
            )
          : [],
        ...(typeof siteRegistrationResponse.error === "string"
          ? { error: siteRegistrationResponse.error }
          : {}),
      };
      if (authorization.capabilityHash !== pending.capabilityHash) {
        authorization.approved = false;
        authorization.error = "页面工具审批摘要不匹配";
      }
      if (authorization.approved) {
        approvedSiteRegistrations.set(pending.manifestText, authorization);
      }
      const result = pending.apply(authorization);
      target.dispatchEvent(
        new CustomEvent(PAGE_TOOL_REGISTRATION_COMPLETED_EVENT, {
          detail: { registrationHash: pending.capabilityHash, result },
        }),
      );
      return;
    }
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
    if (!isRequest(message)) return;
    if (message.method === "list") {
      bridgeChannel = message.channel;
      respond(message.channel, message.id, {
        tools: api.listTools(),
        toolDigests: [...tools.values()].map(({ definition, authorizationDigest }) => ({
          name: definition.name,
          digest: authorizationDigest,
        })),
      });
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
    const expectedDigest = message.params.authorizationDigest;
    if (
      typeof name !== "string" ||
      typeof args !== "object" ||
      args === null ||
      typeof expectedDigest !== "string"
    ) {
      respond(message.channel, message.id, undefined, "页面工具调用参数无效");
      return;
    }
    const tool = tools.get(name);
    if (!tool) {
      respond(message.channel, message.id, undefined, `页面工具不存在：${name}`);
      return;
    }
    if (tool.authorizationDigest !== expectedDigest) {
      respond(message.channel, message.id, undefined, `页面工具授权摘要已变化：${name}`);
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
    pendingSiteRegistrations.clear();
    approvedSiteRegistrations.clear();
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
