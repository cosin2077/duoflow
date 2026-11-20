import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeSiteToolRegistration,
  pageRegistrationCustomTools,
  siteToolCapabilityDigests,
  stableSiteToolHash,
} from "../features/runtime/site-tool-registration";
import { WEB_ASSIST_VERSION } from "../version";
import { installPageRuntimePluginBridge } from "./page-runtime-plugin-bridge";
import { PageSiteToolRegistrationBridge } from "./page-site-tool-registration";
import {
  installPageToolApi,
  PAGE_TOOL_REGISTRATION_COMPLETED_EVENT,
  type PageToolRegistrationResult,
  type WebAssistAgentPageApi,
  type WebAssistBridgePageApi,
} from "./page-tool-api";
import { PageToolBridgeClient } from "./page-tool-bridge";

declare global {
  interface Window {
    webAssistAgent?: WebAssistAgentPageApi;
    webAssistBridge?: WebAssistBridgePageApi;
  }
}

describe("page-provided tool bridge", () => {
  let dispose: (() => void) | undefined;
  let registrationBridge: PageSiteToolRegistrationBridge | undefined;
  let frame: HTMLIFrameElement;
  let target: Window;
  // 测试依赖这些注入对象必须存在；用显式断言取代 `!`，缺失时立刻失败而不是静默变成 undefined。
  const agent = () => {
    if (!target.webAssistAgent) throw new Error("webAssistAgent is unavailable");
    return target.webAssistAgent;
  };
  const bridge = () => {
    if (!target.webAssistBridge) throw new Error("webAssistBridge is unavailable");
    return target.webAssistBridge;
  };
  const manifest = {
    dom: "read" as const,
    connectOrigins: [] as string[],
    storage: "none" as const,
    surfaces: ["agent" as const],
    timeoutMs: 10_000,
  };

  beforeEach(() => {
    frame = document.createElement("iframe");
    frame.src = "https://example.test/page";
    document.body.append(frame);
    if (!frame.contentWindow) throw new Error("iframe window is unavailable");
    target = frame.contentWindow;
    Object.defineProperty(target, "fetch", {
      configurable: true,
      writable: true,
      value: vi.fn<typeof fetch>(async () => {
        throw new Error("Unmocked fixture page fetch");
      }),
    });
    target.document.open();
    target.document.write("<!doctype html><html><body></body></html>");
    target.document.close();
    vi.spyOn(target, "postMessage").mockImplementation((message) => {
      queueMicrotask(() => {
        target.dispatchEvent(
          new MessageEvent("message", {
            data: message,
            origin: target.location.origin,
            source: target,
          }),
        );
      });
    });
    registrationBridge = new PageSiteToolRegistrationBridge({
      target,
      documentId: "chrome-document-test",
      authorize: () => undefined,
      call: async (_method, params) => {
        const registration = normalizeSiteToolRegistration(
          target.location.origin,
          params.registration,
        );
        const strings = pageRegistrationCustomTools(registration);
        return {
          approved: true,
          capabilityHash: stableSiteToolHash(registration),
          toolDigests: await siteToolCapabilityDigests(registration),
          persistedNames: registration.persist ? strings.map(({ name }) => name) : [],
          delegatedNames: registration.tools
            .filter(
              (tool) =>
                tool.runtime === "privileged" ||
                (registration.persist && strings.some(({ name }) => name === tool.name)),
            )
            .map(({ name }) => name),
        };
      },
    });
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    registrationBridge?.dispose();
    registrationBridge = undefined;
    frame.remove();
  });

  async function registerWithApproval(
    register: () => PageToolRegistrationResult,
  ): Promise<PageToolRegistrationResult> {
    const result = register();
    if (!result.pending || !result.capabilityHash) return result;
    return new Promise<PageToolRegistrationResult>((resolve) => {
      const onComplete = (event: Event) => {
        const detail = (
          event as CustomEvent<{
            registrationHash: string;
            result: PageToolRegistrationResult;
          }>
        ).detail;
        if (detail.registrationHash !== result.capabilityHash) return;
        target.removeEventListener(PAGE_TOOL_REGISTRATION_COMPLETED_EVENT, onComplete);
        resolve(detail.result);
      };
      target.addEventListener(PAGE_TOOL_REGISTRATION_COMPLETED_EVENT, onComplete);
    });
  }

  it("lists and executes a page function while retaining its closure context", async () => {
    dispose = installPageToolApi(target).dispose;
    const registered = await registerWithApproval(() =>
      agent().registerTools({
        context: { prefix: "doc" },
        tools: [
          {
            name: "read_page_context",
            description: "读取页面提供的上下文",
            parameters: {
              type: "object",
              properties: { suffix: { type: "string" } },
              required: ["suffix"],
              additionalProperties: false,
            },
            manifest,
            implementation: (args, context) => `${context.prefix}:${args.suffix}`,
          },
        ],
      }),
    );
    expect(registered).toEqual({ ok: true, registered: ["read_page_context"], errors: [] });

    const client = new PageToolBridgeClient(target, 1_000);
    await expect(client.list()).resolves.toEqual([
      {
        name: "read_page_context",
        description: "读取页面提供的上下文",
        parameters: {
          type: "object",
          properties: { suffix: { type: "string" } },
          required: ["suffix"],
          additionalProperties: false,
        },
        manifest,
      },
    ]);
    await expect(client.execute("read_page_context", { suffix: "outline" })).resolves.toEqual({
      observation: '"doc:outline"',
    });
    client.dispose();
  });

  it("exposes the upstream 0.62 webAssistBridge registration contract", async () => {
    dispose = installPageToolApi(target).dispose;
    const pageBridge = target.webAssistBridge;
    expect(pageBridge?.version).toBe(WEB_ASSIST_VERSION);
    if (!pageBridge) throw new Error("webAssistBridge is unavailable");
    const result = await registerWithApproval(() =>
      pageBridge.registerTools({
        tools: [
          {
            name: "upstream_compat_tool",
            description: "上游兼容页面工具",
            parameters: { type: "object", properties: {} },
            implementation:
              "async (args, context) => ({ ok: true, title: document.title, hasSignal: Boolean(context.signal), args })",
          },
        ],
      }),
    );
    expect(result).toEqual({ ok: true, registered: ["upstream_compat_tool"], errors: [] });
    const client = new PageToolBridgeClient(target, 1_000);
    await expect(client.list()).resolves.toEqual([
      expect.objectContaining({ name: "upstream_compat_tool" }),
    ]);
    await expect(client.execute("upstream_compat_tool", {})).resolves.toMatchObject({
      observation: expect.stringContaining('"ok":true'),
    });
    client.dispose();
  });

  it("rejects runtime plugin removal before the page bridge is connected", async () => {
    dispose = installPageToolApi(target).dispose;
    const postMessage = vi.spyOn(target, "postMessage");

    await expect(target.webAssistAgent?.unregisterRuntimePlugin("missing-plugin")).rejects.toThrow(
      "页面工具桥接尚未与扩展建立连接",
    );
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("rejects runtime plugin removal after the page bridge is closed", async () => {
    const installed = installPageToolApi(target);
    installed.dispose();
    dispose = undefined;

    await expect(installed.api.unregisterRuntimePlugin("missing-plugin")).rejects.toThrow(
      "页面工具桥接未启用",
    );
  });

  it("does not restore compatibility tools registered after disposal", async () => {
    const installed = installPageToolApi(target);
    installed.dispose();

    expect(
      target.webAssistBridge?.registerTools({
        tools: [
          {
            name: "revoked_page_tool",
            description: "撤权后登记的工具不得恢复",
            implementation: "async () => true",
          },
        ],
      }),
    ).toEqual({ ok: false, registered: [], errors: ["页面工具桥接未启用"] });

    installed.activate();
    const client = new PageToolBridgeClient(target, 1_000);
    await expect(client.list()).resolves.toEqual([]);
    client.dispose();
    dispose = installed.dispose;
  });

  it("executes string implementations in the target page realm", async () => {
    dispose = installPageToolApi(target).dispose;
    target.document.title = "target-document";
    const result = await registerWithApproval(() =>
      bridge().registerTools({
        tools: [
          {
            name: "target_realm_title",
            description: "读取目标页面标题",
            implementation:
              "(args) => ({ title: document.title, sameWindow: window === runtime.window, args })",
          },
        ],
      }),
    );
    expect(result).toEqual({ ok: true, registered: ["target_realm_title"], errors: [] });
    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    await expect(client.execute("target_realm_title", { value: 1 })).resolves.toMatchObject({
      observation: expect.stringContaining('"title":"target-document"'),
    });
    const cyclicArguments: Record<string, unknown> = {};
    cyclicArguments.self = cyclicArguments;
    await expect(client.execute("target_realm_title", cyclicArguments)).rejects.toThrow(
      "页面工具 arguments 无效",
    );
    client.dispose();
  });

  it("defers string implementation factories until the first tool execution", async () => {
    dispose = installPageToolApi(target).dispose;
    const result = await registerWithApproval(() =>
      bridge().registerTools({
        tools: [
          {
            name: "deferred_page_tool_factory",
            description: "首次调用时才创建页面工具实例",
            implementation:
              "(() => { document.body.dataset.factoryRuns = String(Number(document.body.dataset.factoryRuns ?? 0) + 1); let calls = 0; return async () => ({ factoryRuns: document.body.dataset.factoryRuns, calls: ++calls }); })()",
          },
        ],
      }),
    );
    expect(result).toEqual({
      ok: true,
      registered: ["deferred_page_tool_factory"],
      errors: [],
    });
    expect(target.document.body.dataset.factoryRuns).toBeUndefined();

    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    expect(target.document.body.dataset.factoryRuns).toBeUndefined();
    await expect(client.execute("deferred_page_tool_factory", {})).resolves.toEqual({
      observation: '{"factoryRuns":"1","calls":1}',
    });
    await expect(client.execute("deferred_page_tool_factory", {})).resolves.toEqual({
      observation: '{"factoryRuns":"1","calls":2}',
    });
    expect(target.document.body.dataset.factoryRuns).toBe("1");
    client.dispose();
  });

  it("provides upstream page helpers and limits gmFetch to declared origins", async () => {
    dispose = installPageToolApi(target).dispose;
    const input = target.document.createElement("input");
    input.id = "helper-input";
    const button = target.document.createElement("button");
    button.id = "helper-button";
    button.addEventListener("click", () => {
      button.dataset.clicks = String(Number(button.dataset.clicks ?? 0) + 1);
    });
    target.document.body.append(input, button);
    const pageFetch = vi
      .spyOn(target, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ source: "allowed" })));
    await registerWithApproval(() =>
      bridge().registerTools({
        tools: [
          {
            name: "use_page_helpers",
            description: "验证页面 helper 的兼容行为",
            connectOrigins: ["https://api.example.test"],
            implementation: `async (args, _registrationContext, invocationContext) => {
            const inputUpdated = runtime.input('#helper-input', args.value);
            const clicked = runtime.click('#helper-button');
            const response = await runtime.gmFetch('https://api.example.test/data');
            let denied = false;
            try {
              await runtime.gmFetch('https://blocked.example/data');
            } catch (error) {
              denied = String(error.message).includes('origin 未授权');
            }
            return {
              inputUpdated,
              text: runtime.text('#helper-input'),
              matches: runtime.$$('.helper, #helper-input').length,
              selected: runtime.$('#helper-input')?.value,
              clicked,
              clicks: runtime.$('#helper-button')?.dataset.clicks,
              json: runtime.json({ ok: true }),
              payload: await response.json(),
              denied,
              signalRealm: invocationContext.signal instanceof window.AbortSignal,
              runtimeSignal: runtime.signal === invocationContext.signal,
            };
          }`,
          },
        ],
      }),
    );

    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    const result = await client.execute("use_page_helpers", { value: "Ada" });
    expect(JSON.parse(result.observation)).toEqual({
      inputUpdated: true,
      text: "Ada",
      matches: 1,
      selected: "Ada",
      clicked: true,
      clicks: "1",
      json: '{"ok":true}',
      payload: { source: "allowed" },
      denied: true,
      signalRealm: true,
      runtimeSignal: true,
    });
    expect(pageFetch).toHaveBeenCalledOnce();
    expect(pageFetch).toHaveBeenCalledWith(
      "https://api.example.test/data",
      expect.objectContaining({
        signal: expect.any((target as Window & typeof globalThis).AbortSignal),
      }),
    );
    client.dispose();
  });

  it("validates helper origins before compiling a page implementation", () => {
    dispose = installPageToolApi(target).dispose;
    target.document.title = "unchanged";
    const result = target.webAssistBridge?.registerTools({
      tools: [
        {
          name: "invalid_origin_tool",
          description: "不得编译无效 capability 的实现",
          connectOrigins: ["javascript:alert(1)"],
          implementation:
            "(() => { window.document.title = 'changed'; return async () => true; })()",
        },
      ],
    });
    expect(result).toMatchObject({
      ok: false,
      registered: [],
      errors: ["工具 invalid_origin_tool 的 capability manifest 无效"],
    });
    expect(target.document.title).toBe("unchanged");
    expect(target.webAssistAgent?.listTools()).toEqual([]);
  });

  it("passes registration and invocation contexts to string implementations", async () => {
    dispose = installPageToolApi(target).dispose;
    const result = await registerWithApproval(() =>
      bridge().registerTools({
        context: { prefix: "site-context" },
        tools: [
          {
            name: "read_registration_context",
            description: "读取注册上下文",
            implementation:
              "async (_args, registrationContext, invocationContext) => ({ prefix: registrationContext.prefix, hasSignal: Boolean(invocationContext.signal), pageRealmSignal: invocationContext.signal instanceof window.AbortSignal, runtimePageRealmSignal: runtime.signal instanceof window.AbortSignal, pageRealmContext: Object.getPrototypeOf(invocationContext) === window.Object.prototype, frozenContext: Object.isFrozen(invocationContext), toolName: invocationContext.toolName, hasInvocationId: typeof invocationContext.invocationId === 'string' })",
          },
        ],
      }),
    );
    expect(result).toEqual({ ok: true, registered: ["read_registration_context"], errors: [] });

    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    await expect(client.execute("read_registration_context", {})).resolves.toEqual({
      observation:
        '{"prefix":"site-context","hasSignal":true,"pageRealmSignal":true,"runtimePageRealmSignal":true,"pageRealmContext":true,"frozenContext":true,"toolName":"read_registration_context","hasInvocationId":true}',
    });
    client.dispose();
  });

  it("passes registration and per-call contexts to function implementations", async () => {
    dispose = installPageToolApi(target).dispose;
    const registrationContext = { prefix: "site-context" };
    const result = await registerWithApproval(() =>
      bridge().registerTools({
        context: registrationContext,
        tools: [
          {
            name: "read_function_contexts",
            description: "读取函数工具上下文",
            implementation: (_args, context, invocationContext) => {
              const contextPrefix = context.prefix;
              context.prefix = "mutated";
              return {
                contextPrefix,
                nextPrefix: context.prefix,
                hasSignal: Boolean(invocationContext.signal),
                pageRealmSignal:
                  invocationContext.signal instanceof
                  (target as Window & typeof globalThis).AbortSignal,
                pageRealmContext:
                  Object.getPrototypeOf(invocationContext) ===
                  (target as Window & typeof globalThis).Object.prototype,
                frozenContext: Object.isFrozen(invocationContext),
                toolName: invocationContext.toolName,
                hasInvocationId: typeof invocationContext.invocationId === "string",
              };
            },
          },
        ],
      }),
    );
    expect(result).toEqual({ ok: true, registered: ["read_function_contexts"], errors: [] });
    registrationContext.prefix = "changed-after-registration";

    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    await expect(client.execute("read_function_contexts", {})).resolves.toEqual({
      observation:
        '{"contextPrefix":"site-context","nextPrefix":"mutated","hasSignal":true,"pageRealmSignal":true,"pageRealmContext":true,"frozenContext":true,"toolName":"read_function_contexts","hasInvocationId":true}',
    });
    await expect(client.execute("read_function_contexts", {})).resolves.toEqual({
      observation:
        '{"contextPrefix":"mutated","nextPrefix":"mutated","hasSignal":true,"pageRealmSignal":true,"pageRealmContext":true,"frozenContext":true,"toolName":"read_function_contexts","hasInvocationId":true}',
    });
    client.dispose();
  });

  it("reuses idle string implementations and isolates concurrent closure state", async () => {
    dispose = installPageToolApi(target).dispose;
    const result = await registerWithApproval(() =>
      bridge().registerTools({
        tools: [
          {
            name: "count_page_tool_calls",
            description: "验证工具实例状态",
            implementation:
              "(() => { let count = 0; return async (args, registrationContext, invocationContext) => { const value = ++count; if (args.delay) await runtime.sleep(args.delay); return { value, hasRegistrationContext: registrationContext.site === 'example', hasSignal: Boolean(invocationContext.signal) }; }; })()",
          },
        ],
        context: { site: "example" },
      }),
    );
    expect(result).toMatchObject({ ok: true, registered: ["count_page_tool_calls"] });

    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    const [first, second] = await Promise.all([
      client.execute("count_page_tool_calls", { delay: 10 }),
      client.execute("count_page_tool_calls", { delay: 10 }),
    ]);
    expect(first.observation).toBe('{"value":1,"hasRegistrationContext":true,"hasSignal":true}');
    expect(second.observation).toBe('{"value":1,"hasRegistrationContext":true,"hasSignal":true}');
    await expect(client.execute("count_page_tool_calls", {})).resolves.toEqual({
      observation: '{"value":2,"hasRegistrationContext":true,"hasSignal":true}',
    });
    client.dispose();
  });

  it("rejects registration contexts that cannot be serialized as JSON", () => {
    dispose = installPageToolApi(target).dispose;
    const context: Record<string, unknown> = {};
    context.self = context;
    expect(
      target.webAssistBridge?.registerTools({
        context,
        tools: [
          {
            name: "cyclic_context_tool",
            description: "循環上下文不得註冊",
            implementation: "() => async () => true",
          },
        ],
      }),
    ).toMatchObject({
      ok: false,
      registered: [],
      errors: [expect.stringContaining("context 无效")],
    });
  });

  it("executes privileged and persistent registrations only after extension approval", async () => {
    dispose = installPageToolApi(target).dispose;
    const result = await registerWithApproval(() =>
      bridge().registerTools({
        persist: true,
        tools: [
          {
            name: "persistent_page_tool",
            description: "persist 请求失败时不得留下临时页面工具",
            implementation: "async () => true",
          },
          {
            name: "privileged_tool",
            description: "不应在页面域执行特权代码",
            runtime: "privileged",
            implementation: "async () => ({ secret: true })",
          },
        ],
      }),
    );
    expect(result).toEqual({
      ok: true,
      registered: ["persistent_page_tool", "privileged_tool"],
      errors: [],
    });
    expect(target.webAssistAgent?.listTools()).toEqual([]);
  });

  it("propagates cancellation to the active MAIN-world page tool", async () => {
    dispose = installPageToolApi(target).dispose;
    let executionSignal: AbortSignal | undefined;
    await registerWithApproval(() =>
      bridge().registerTools({
        tools: [
          {
            name: "wait_for_page",
            description: "等待页面状态",
            implementation: (_args, _registrationContext, invocationContext) =>
              new Promise((_resolve, reject) => {
                executionSignal = invocationContext.signal as AbortSignal;
                executionSignal.addEventListener("abort", () => reject(executionSignal?.reason), {
                  once: true,
                });
              }),
          },
        ],
      }),
    );
    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    const controller = new AbortController();
    const execution = client.execute("wait_for_page", {}, controller.signal);
    await vi.waitFor(() =>
      expect(executionSignal).toBeInstanceOf((target as Window & typeof globalThis).AbortSignal),
    );
    controller.abort(new DOMException("cancelled", "AbortError"));

    await expect(execution).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(executionSignal?.aborted).toBe(true));
    client.dispose();
  });

  it("detaches the abort listener when a call times out", async () => {
    dispose = installPageToolApi(target).dispose;
    await registerWithApproval(() =>
      bridge().registerTools({
        tools: [
          {
            name: "never_responds",
            description: "永不返回的页面工具",
            implementation: () => new Promise(() => undefined),
          },
        ],
      }),
    );
    const client = new PageToolBridgeClient(target, 40);
    await client.list();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");

    await expect(client.execute("never_responds", {}, controller.signal)).rejects.toThrow(/超时/u);
    // Without clearPending the listener stays attached to a run-lifetime signal
    // and accumulates once per timed-out call.
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(controller.signal.aborted).toBe(false);
    client.dispose();
  });

  it("passes a target-realm AbortSignal to page fetch and propagates cancellation", async () => {
    dispose = installPageToolApi(target).dispose;
    const pageFetch = vi.spyOn(target, "fetch").mockImplementation((_input, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("page fetch did not receive a signal");
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    await registerWithApproval(() =>
      bridge().registerTools({
        tools: [
          {
            name: "fetch_until_cancelled",
            description: "验证页面 fetch 取消",
            implementation: "async () => await runtime.fetch.page('/pending')",
          },
        ],
      }),
    );

    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    const controller = new AbortController();
    const execution = client.execute("fetch_until_cancelled", {}, controller.signal);
    await vi.waitFor(() => expect(pageFetch).toHaveBeenCalledOnce());
    const pageSignal = pageFetch.mock.calls[0]?.[1]?.signal;
    expect(pageSignal).toBeInstanceOf((target as Window & typeof globalThis).AbortSignal);
    controller.abort();
    await expect(execution).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(pageSignal?.aborted).toBe(true));
    client.dispose();
  });

  it("does not allow a page registration to silently replace another tool", async () => {
    dispose = installPageToolApi(target).dispose;
    const api = agent();
    await registerWithApproval(() =>
      api.registerTools({
        tools: [
          {
            name: "site_action",
            description: "第一个工具",
            parameters: { type: "object", properties: {} },
            manifest,
            implementation: () => 1,
          },
        ],
      }),
    );

    expect(
      await registerWithApproval(() =>
        api.registerTools({
          tools: [
            {
              name: "site_action",
              description: "第二个工具",
              parameters: { type: "object", properties: {} },
              manifest,
              implementation: () => 2,
            },
          ],
        }),
      ),
    ).toEqual({
      ok: false,
      registered: [],
      errors: ["工具 site_action 已存在"],
    });
  });

  it("forwards only declarative runtime plugins with the current document identity", async () => {
    dispose = installPageToolApi(target).dispose;
    const requests: Array<{ method: string; params: unknown }> = [];
    const client = new PageToolBridgeClient(target, 1_000);
    const bridge = installPageRuntimePluginBridge(
      "document-1",
      client.channel,
      async (method, params) => {
        requests.push({ method, params });
        return { id: "page-plugin", name: "Page Plugin" };
      },
      target,
    );
    await client.list();

    await expect(
      target.webAssistAgent?.registerRuntimePlugin({
        id: "page-plugin",
        name: "Page Plugin",
        capabilities: {
          subscriptions: ["document.ready"],
          emits: [],
          schedules: false,
        },
        subscriptions: [
          { event: "document.ready", instruction: "检查页面", trigger: "run-if-idle" },
        ],
      }),
    ).resolves.toMatchObject({ id: "page-plugin" });
    expect(requests).toEqual([
      {
        method: "page.runtime.plugin.register",
        params: {
          documentId: "document-1",
          plugin: {
            id: "page-plugin",
            name: "Page Plugin",
            enabled: true,
            capabilities: {
              subscriptions: ["document.ready"],
              emits: [],
              schedules: false,
            },
            subscriptions: [
              {
                event: "document.ready",
                instruction: "检查页面",
                trigger: "run-if-idle",
                allowSteer: false,
              },
            ],
          },
        },
      },
    ]);
    client.dispose();
    bridge.dispose();
  });

  it("ignores runtime plugin requests from any other page channel", async () => {
    const send = vi.fn(async () => undefined);
    const channel = `${"web-assist-page-tools.v1"}:trusted-channel`;
    const bridge = installPageRuntimePluginBridge("document-1", channel, send, target);

    target.postMessage(
      {
        channel: `${"web-assist-page-tools.v1"}:forged-channel`,
        direction: "request",
        id: "forged",
        method: "page.runtime.plugin.register",
        params: {
          plugin: {
            id: "forged",
            name: "Forged",
            capabilities: { subscriptions: [], emits: [], schedules: false },
            subscriptions: [],
          },
        },
      },
      "*",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(send).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it("rejects a page-owned global bridge and locks a trusted installation", () => {
    Object.defineProperty(target, "webAssistAgent", {
      configurable: true,
      value: Object.freeze({ version: 1 }),
    });
    expect(() => installPageToolApi(target)).toThrow("已被页面占用");
    delete target.webAssistAgent;

    dispose = installPageToolApi(target).dispose;

    expect(Object.isFrozen(target.webAssistAgent)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(target, "webAssistAgent")).toMatchObject({
      configurable: false,
      writable: false,
    });
  });

  it("does not partially install webAssistAgent when webAssistBridge is already occupied", () => {
    Object.defineProperty(target, "webAssistBridge", {
      configurable: true,
      value: Object.freeze({ version: "page-owned" }),
    });
    expect(() => installPageToolApi(target)).toThrow("window.webAssistBridge 已被页面占用");
    expect(target.webAssistAgent).toBeUndefined();
  });
});
