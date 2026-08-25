export const PAGE_TOOL_CHANNEL = "web-assist-page-tools.v1";

import {
  type RuntimePluginRegistrationInput,
  RuntimePluginRegistrationSchema,
} from "@web-assist/contracts";
import { installPageNetworkObserver } from "./network-observer";

export interface PageToolRegistration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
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

export interface PageToolRegistrationResult {
  ok: boolean;
  registered: string[];
  errors: string[];
}

export interface WebAssistAgentPageApi {
  readonly version: 1;
  registerTools(input: RegisterPageToolsInput): PageToolRegistrationResult;
  unregisterTools(names?: string[]): string[];
  listTools(): Array<Omit<PageToolRegistration, "implementation">>;
  registerRuntimePlugin(plugin: RuntimePluginRegistrationInput): Promise<unknown>;
  unregisterRuntimePlugin(id: string): Promise<unknown>;
}

interface InstalledPageTool {
  definition: Omit<PageToolRegistration, "implementation">;
  implementation: PageToolRegistration["implementation"];
  context: Record<string, unknown>;
}

interface PageApiWindow extends Window {
  webAssistAgent?: WebAssistAgentPageApi;
}

type PendingPluginRequest = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

function isRequest(value: unknown): value is {
  channel: typeof PAGE_TOOL_CHANNEL;
  direction: "request";
  id: string;
  method: "list" | "execute";
  params: Record<string, unknown>;
} {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.channel === PAGE_TOOL_CHANNEL &&
    record.direction === "request" &&
    typeof record.id === "string" &&
    (record.method === "list" || record.method === "execute") &&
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

export function installPageToolApi(target: PageApiWindow = window): {
  api: WebAssistAgentPageApi;
  dispose(): void;
} {
  if (target.webAssistAgent?.version === 1) {
    return { api: target.webAssistAgent, dispose() {} };
  }
  const pageObserver = installPageNetworkObserver(target);
  const tools = new Map<string, InstalledPageTool>();
  const pendingPlugins = new Map<string, PendingPluginRequest>();
  const api: WebAssistAgentPageApi = Object.freeze<WebAssistAgentPageApi>({
    version: 1 as const,
    registerTools(input: RegisterPageToolsInput) {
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
        if (tools.has(tool.name) && input.replace !== true) {
          errors.push(`工具 ${tool.name} 已存在`);
          continue;
        }
        tools.set(tool.name, {
          definition: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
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
      return [...tools.values()].map(({ definition }) => structuredClone(definition));
    },
    registerRuntimePlugin(plugin) {
      const parsed = RuntimePluginRegistrationSchema.parse(plugin);
      return requestPlugin("page.runtime.plugin.register", { plugin: parsed });
    },
    unregisterRuntimePlugin(id) {
      return requestPlugin("page.runtime.plugin.unregister", { id });
    },
  });
  Object.defineProperty(target, "webAssistAgent", {
    configurable: true,
    enumerable: false,
    value: api,
  });

  const respond = (id: string, value: unknown, error?: string) => {
    target.postMessage(
      error === undefined
        ? { channel: PAGE_TOOL_CHANNEL, direction: "response", id, ok: true, value }
        : { channel: PAGE_TOOL_CHANNEL, direction: "response", id, ok: false, error },
      "*",
    );
  };
  const onMessage = (event: MessageEvent<unknown>) => {
    const message = event.data;
    if (typeof message === "object" && message !== null) {
      const response = message as Record<string, unknown>;
      if (
        response.channel === PAGE_TOOL_CHANNEL &&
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
      respond(message.id, api.listTools());
      return;
    }
    const name = message.params.name;
    const args = message.params.arguments;
    if (typeof name !== "string" || typeof args !== "object" || args === null) {
      respond(message.id, undefined, "页面工具调用参数无效");
      return;
    }
    const tool = tools.get(name);
    if (!tool) {
      respond(message.id, undefined, `页面工具不存在：${name}`);
      return;
    }
    void Promise.resolve(tool.implementation(args as Record<string, unknown>, tool.context))
      .then((value) => respond(message.id, { observation: serialize(value) }))
      .catch((error: unknown) =>
        respond(message.id, undefined, error instanceof Error ? error.message : "页面工具执行失败"),
      );
  };
  target.addEventListener("message", onMessage);
  target.dispatchEvent(new Event("web-assist-agent-ready"));
  return {
    api,
    dispose() {
      target.removeEventListener("message", onMessage);
      if (target.webAssistAgent === api) delete target.webAssistAgent;
      tools.clear();
      for (const pending of pendingPlugins.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("页面插件桥接已关闭"));
      }
      pendingPlugins.clear();
      pageObserver.dispose();
    },
  };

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
      target.postMessage(
        { channel: PAGE_TOOL_CHANNEL, direction: "request", id, method, params },
        "*",
      );
    });
  }
}
