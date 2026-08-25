import { afterEach, describe, expect, it } from "vitest";
import { installPageRuntimePluginBridge } from "./page-runtime-plugin-bridge";
import { installPageToolApi, type WebAssistAgentPageApi } from "./page-tool-api";
import { PageToolBridgeClient } from "./page-tool-bridge";

declare global {
  interface Window {
    webAssistAgent?: WebAssistAgentPageApi;
  }
}

describe("page-provided tool bridge", () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    delete window.webAssistAgent;
  });

  it("lists and executes a page function while retaining its closure context", async () => {
    dispose = installPageToolApi(window).dispose;
    const registered = window.webAssistAgent?.registerTools({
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
          implementation: (args, context) => `${context.prefix}:${args.suffix}`,
        },
      ],
    });
    expect(registered).toEqual({ ok: true, registered: ["read_page_context"], errors: [] });

    const client = new PageToolBridgeClient(window, 1_000);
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
      },
    ]);
    await expect(client.execute("read_page_context", { suffix: "outline" })).resolves.toEqual({
      observation: '"doc:outline"',
    });
    client.dispose();
  });

  it("does not allow a page registration to silently replace another tool", () => {
    dispose = installPageToolApi(window).dispose;
    const api = window.webAssistAgent;
    api?.registerTools({
      tools: [
        {
          name: "site_action",
          description: "第一个工具",
          parameters: { type: "object", properties: {} },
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
    dispose = installPageToolApi(window).dispose;
    const requests: Array<{ method: string; params: unknown }> = [];
    const bridge = installPageRuntimePluginBridge(
      "document-1",
      async (method, params) => {
        requests.push({ method, params });
        return { id: "page-plugin", name: "Page Plugin" };
      },
      window,
    );

    await expect(
      window.webAssistAgent?.registerRuntimePlugin({
        id: "page-plugin",
        name: "Page Plugin",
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
    bridge.dispose();
  });
});
