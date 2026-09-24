import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WEB_ASSIST_VERSION } from "../version";
import { installPageRuntimePluginBridge } from "./page-runtime-plugin-bridge";
import {
  installPageToolApi,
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
  let frame: HTMLIFrameElement;
  let target: Window;
  const manifest = {
    dom: "read" as const,
    connectOrigins: [] as string[],
    storage: "none" as const,
    surfaces: ["agent" as const],
    timeoutMs: 10_000,
  };

  beforeEach(() => {
    frame = document.createElement("iframe");
    document.body.append(frame);
    if (!frame.contentWindow) throw new Error("iframe window is unavailable");
    target = frame.contentWindow;
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    frame.remove();
  });

  it("lists and executes a page function while retaining its closure context", async () => {
    dispose = installPageToolApi(target).dispose;
    const registered = target.webAssistAgent?.registerTools({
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
    });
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
    const bridge = target.webAssistBridge;
    expect(bridge?.version).toBe(WEB_ASSIST_VERSION);
    const result = bridge?.registerTools({
      tools: [
        {
          name: "upstream_compat_tool",
          description: "上游兼容页面工具",
          parameters: { type: "object", properties: {} },
          implementation:
            "async (args, context) => ({ ok: true, title: document.title, hasSignal: Boolean(context.signal), args })",
        },
      ],
    });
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

  it("executes string implementations in the target page realm", async () => {
    dispose = installPageToolApi(target).dispose;
    target.document.title = "target-document";
    const result = target.webAssistBridge?.registerTools({
      tools: [
        {
          name: "target_realm_title",
          description: "读取目标页面标题",
          implementation:
            "(args) => ({ title: document.title, sameWindow: window === runtime.window, args })",
        },
      ],
    });
    expect(result).toEqual({ ok: true, registered: ["target_realm_title"], errors: [] });
    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    await expect(client.execute("target_realm_title", { value: 1 })).resolves.toMatchObject({
      observation: expect.stringContaining('"title":"target-document"'),
    });
    client.dispose();
  });

  it("rejects privileged and persistent registrations instead of silently weakening them", () => {
    dispose = installPageToolApi(target).dispose;
    expect(
      target.webAssistBridge?.registerTools({
        persist: true,
        tools: [
          {
            name: "privileged_tool",
            description: "不应在页面域执行特权代码",
            runtime: "privileged",
            implementation: "async () => ({ secret: true })",
          },
        ],
      }),
    ).toMatchObject({
      ok: false,
      registered: [],
      errors: [
        "工具 privileged_tool 的 privileged 运行域不能通过页面桥接注册，请改用扩展设置中的自定义工具",
        "扩展页面桥接只支持当前文档注册，不支持 persist:true",
      ],
    });
  });

  it("propagates cancellation to the active MAIN-world page tool", async () => {
    dispose = installPageToolApi(target).dispose;
    let executionSignal: AbortSignal | undefined;
    target.webAssistAgent?.registerTools({
      tools: [
        {
          name: "wait_for_page",
          description: "等待页面状态",
          parameters: { type: "object", properties: {} },
          manifest,
          implementation: (_args, context) =>
            new Promise((_resolve, reject) => {
              executionSignal = context.signal as AbortSignal;
              executionSignal.addEventListener("abort", () => reject(executionSignal?.reason), {
                once: true,
              });
            }),
        },
      ],
    });
    const client = new PageToolBridgeClient(target, 1_000);
    await client.list();
    const controller = new AbortController();
    const execution = client.execute("wait_for_page", {}, controller.signal);
    await vi.waitFor(() => expect(executionSignal).toBeInstanceOf(AbortSignal));
    controller.abort(new DOMException("cancelled", "AbortError"));

    await expect(execution).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(executionSignal?.aborted).toBe(true));
    client.dispose();
  });

  it("does not allow a page registration to silently replace another tool", () => {
    dispose = installPageToolApi(target).dispose;
    const api = target.webAssistAgent;
    api?.registerTools({
      tools: [
        {
          name: "site_action",
          description: "第一个工具",
          parameters: { type: "object", properties: {} },
          manifest,
          implementation: () => 1,
        },
      ],
    });

    expect(
      api?.registerTools({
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
