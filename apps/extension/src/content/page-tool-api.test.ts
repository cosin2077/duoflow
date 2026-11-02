import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeSiteToolRegistration,
  siteToolCapabilityDigests,
  stableSiteToolHash,
} from "../features/runtime/site-tool-registration";
import { PageSiteToolRegistrationBridge } from "./page-site-tool-registration";
import {
  installPageToolApi,
  PAGE_TOOL_CHANNEL,
  PAGE_TOOL_REGISTRATION_COMPLETED_EVENT,
  type PageToolRegistration,
  type PageToolRegistrationResult,
  type WebAssistBridgeRegistration,
} from "./page-tool-api";

const manifest: PageToolRegistration["manifest"] = {
  dom: "read",
  connectOrigins: [],
  storage: "none",
  surfaces: ["agent"],
  timeoutMs: 10_000,
};

interface Approval {
  approved: boolean;
  capabilityHash: string;
  toolDigests: Record<string, string>;
  persistedNames: string[];
  delegatedNames: string[];
  error?: string;
}

type ApprovalResolver = (params: Record<string, unknown>) => Approval | Promise<Approval>;

interface SendOptions {
  source?: MessageEventSource | null;
  origin?: string;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function setup() {
  const frame = document.createElement("iframe");
  frame.src = "https://example.test/page";
  document.body.append(frame);
  const target = frame.contentWindow;
  if (!target) throw new Error("iframe window is unavailable");
  Object.defineProperty(target, "fetch", {
    configurable: true,
    writable: true,
    value: vi.fn<typeof fetch>(async () => new Response("{}")),
  });
  target.document.open();
  target.document.write("<!doctype html><html><body></body></html>");
  target.document.close();

  const posted: Array<Record<string, unknown>> = [];
  vi.spyOn(target, "postMessage").mockImplementation((message) => {
    posted.push(message as Record<string, unknown>);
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

  const approvalFor = async (
    params: Record<string, unknown>,
    overrides: Partial<Approval> = {},
  ): Promise<Approval> => {
    const registration = normalizeSiteToolRegistration(target.location.origin, params.registration);
    return {
      approved: true,
      capabilityHash: stableSiteToolHash(registration),
      toolDigests: await siteToolCapabilityDigests(registration),
      persistedNames: [],
      delegatedNames: [],
      ...overrides,
    };
  };

  let resolveApproval: ApprovalResolver = (params) => approvalFor(params);
  const authorize = vi.fn((_name: string, _digest: string) => undefined);
  const registrationBridge = new PageSiteToolRegistrationBridge({
    target,
    documentId: "chrome-document-test",
    authorize,
    call: async (_method, params) => await resolveApproval(params),
  });
  const installed = installPageToolApi(target);
  const api = installed.api;
  const bridgeApi = target.webAssistBridge;
  if (!bridgeApi) throw new Error("webAssistBridge 未安装");
  const channel = `${PAGE_TOOL_CHANNEL}:${crypto.randomUUID()}`;

  const send = (payload: Record<string, unknown>, options: SendOptions = {}) => {
    target.dispatchEvent(
      new MessageEvent("message", {
        data: payload,
        origin: options.origin ?? target.location.origin,
        source: options.source === undefined ? target : options.source,
      }),
    );
    return String(payload.id);
  };
  const response = (id: string) =>
    posted.find((entry) => entry.direction === "response" && entry.id === id);
  const waitForResponse = async (id: string) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const entry = response(id);
      if (entry !== undefined) return entry;
      await settle();
    }
    throw new Error(`未收到响应：${id}`);
  };
  const request = (
    channelValue: string,
    method: "list" | "execute",
    params: Record<string, unknown>,
    options: SendOptions = {},
  ) =>
    send(
      {
        channel: channelValue,
        direction: "request",
        id: crypto.randomUUID(),
        method,
        params,
      },
      options,
    );
  const list = async (channelValue = channel) =>
    await waitForResponse(request(channelValue, "list", {}));
  const digests = (envelope: Record<string, unknown>) => {
    const value = envelope.value;
    if (typeof value !== "object" || value === null) throw new Error("列表响应缺少 value");
    const entries = (value as Record<string, unknown>).toolDigests;
    if (!Array.isArray(entries)) throw new Error("列表响应缺少 toolDigests");
    const collected: Record<string, string> = {};
    for (const entry of entries) {
      const record = entry as Record<string, unknown>;
      if (typeof record.name !== "string" || typeof record.digest !== "string") {
        throw new Error("列表摘要无效");
      }
      collected[record.name] = record.digest;
    }
    return collected;
  };
  const approvedDigest = async (name: string) => {
    const collected = digests(await list());
    const digest = collected[name];
    if (digest === undefined) throw new Error(`列表未返回 ${name} 的授权摘要`);
    return digest;
  };
  const execute = (
    params: Record<string, unknown>,
    options: SendOptions & { channel?: string } = {},
  ) => request(options.channel ?? channel, "execute", params, options);
  const register = (run: () => PageToolRegistrationResult) => {
    const result = run();
    if (!result.pending || result.capabilityHash === undefined) return Promise.resolve(result);
    return new Promise<PageToolRegistrationResult>((resolve) => {
      const onComplete = (event: Event) => {
        const detail = (
          event as CustomEvent<{ registrationHash: string; result: PageToolRegistrationResult }>
        ).detail;
        if (detail.registrationHash !== result.capabilityHash) return;
        target.removeEventListener(PAGE_TOOL_REGISTRATION_COMPLETED_EVENT, onComplete);
        resolve(detail.result);
      };
      target.addEventListener(PAGE_TOOL_REGISTRATION_COMPLETED_EVENT, onComplete);
    });
  };
  const registerTool = (
    name: string,
    implementation: PageToolRegistration["implementation"],
    replace = false,
  ) =>
    register(() =>
      api.registerTools({
        replace,
        tools: [
          {
            name,
            description: `页面工具 ${name}`,
            parameters: { type: "object", properties: {} },
            manifest,
            implementation,
          },
        ],
      }),
    );
  const registerBridgeTool = (tool: WebAssistBridgeRegistration) =>
    register(() => bridgeApi.registerTools({ tools: [tool] }));
  const registrationRequest = () => posted.find((entry) => entry.direction === "registration");
  const dispose = () => {
    installed.dispose();
    registrationBridge.dispose();
    frame.remove();
  };

  return {
    target,
    api,
    bridgeApi,
    authorize,
    posted,
    channel,
    approvalFor,
    setApproval(resolve: ApprovalResolver) {
      resolveApproval = resolve;
    },
    register,
    registerTool,
    registerBridgeTool,
    registrationRequest,
    list,
    digests,
    approvedDigest,
    send,
    execute,
    response,
    waitForResponse,
    dispose,
  };
}

describe("page tool api approval gate", () => {
  let harness: ReturnType<typeof setup>;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.dispose();
  });

  it("takes the normal authorized path end to end", async () => {
    const calls: string[] = [];
    const result = await harness.registerTool("echo_value", (args) => {
      calls.push("called");
      return { echoed: args.value };
    });
    expect(result).toEqual({ ok: true, registered: ["echo_value"], errors: [] });
    expect(harness.api.listTools()).toEqual([
      {
        name: "echo_value",
        description: "页面工具 echo_value",
        parameters: { type: "object", properties: {} },
        manifest,
      },
    ]);

    const digest = await harness.approvedDigest("echo_value");
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    const id = harness.execute({
      name: "echo_value",
      arguments: { value: 1 },
      authorizationDigest: digest,
    });
    const response = await harness.waitForResponse(id);
    expect(response.ok).toBe(true);
    expect(response.value).toEqual({ observation: JSON.stringify({ echoed: 1 }) });
    expect(calls).toEqual(["called"]);
  });

  it("refuses to install a tool when the extension denies the registration", async () => {
    harness.setApproval(async (params) => ({
      ...(await harness.approvalFor(params)),
      approved: false,
      toolDigests: {},
    }));
    const result = await harness.registerTool("denied_tool", () => true);
    expect(result).toEqual({
      ok: false,
      registered: [],
      errors: [],
      approvalRequired: true,
      pending: false,
    });
    expect(harness.api.listTools()).toEqual([]);

    const envelope = await harness.list();
    expect(envelope.value).toEqual({ tools: [], toolDigests: [] });
    const id = harness.execute({
      name: "denied_tool",
      arguments: {},
      authorizationDigest: "a".repeat(64),
    });
    const response = await harness.waitForResponse(id);
    expect(response.ok).toBe(false);
    expect(response.error).toBe("页面工具不存在：denied_tool");
  });

  it("refuses an approval response whose capability digest does not match the registration", async () => {
    harness.setApproval(() => new Promise<never>(() => undefined));
    const pending = harness.registerTool("hash_swap_tool", () => "compiled");

    await settle();
    const approvalRequest = harness.registrationRequest();
    expect(approvalRequest).toBeDefined();
    const registrationId = String(approvalRequest?.id);
    const forgedHash = "cap:0000000000000000";
    expect(String(approvalRequest?.capabilityHash)).not.toBe(forgedHash);

    harness.send({
      channel: PAGE_TOOL_CHANNEL,
      direction: "registration-response",
      id: registrationId,
      approved: true,
      capabilityHash: forgedHash,
      toolDigests: { hash_swap_tool: "b".repeat(64) },
      persistedNames: [],
      delegatedNames: [],
    });

    await expect(pending).resolves.toEqual({
      ok: false,
      registered: [],
      errors: ["页面工具审批摘要不匹配"],
      approvalRequired: true,
      pending: false,
    });
    expect(harness.api.listTools()).toEqual([]);
  });

  it("refuses an approved tool that has no per-tool approval digest", async () => {
    harness.setApproval(async (params) => ({
      ...(await harness.approvalFor(params)),
      toolDigests: {},
    }));
    const result = await harness.registerTool("undigested_tool", () => true);
    expect(result).toEqual({
      ok: false,
      registered: [],
      errors: ["工具 undigested_tool 缺少扩展审批摘要"],
    });
    expect(harness.api.listTools()).toEqual([]);
  });

  it("refuses to execute a tool whose authorization digest does not match", async () => {
    const calls: string[] = [];
    await harness.registerTool("digest_guard_tool", () => {
      calls.push("called");
      return "reached";
    });
    const digest = await harness.approvedDigest("digest_guard_tool");

    const stale = "c".repeat(64);
    expect(stale).not.toBe(digest);
    const rejected = harness.execute({
      name: "digest_guard_tool",
      arguments: {},
      authorizationDigest: stale,
    });
    const rejectedResponse = await harness.waitForResponse(rejected);
    expect(rejectedResponse.ok).toBe(false);
    expect(rejectedResponse.error).toBe("页面工具授权摘要已变化：digest_guard_tool");
    expect(calls).toEqual([]);

    const accepted = harness.execute({
      name: "digest_guard_tool",
      arguments: {},
      authorizationDigest: digest,
    });
    expect(await harness.waitForResponse(accepted)).toEqual({
      channel: harness.channel,
      direction: "response",
      id: accepted,
      ok: true,
      value: { observation: JSON.stringify("reached") },
    });
    expect(calls).toEqual(["called"]);
  });

  it("binds the authorization digest to the implementation source", async () => {
    await harness.registerTool("rotating_tool", () => "first");
    const firstDigest = await harness.approvedDigest("rotating_tool");

    await harness.registerTool("rotating_tool", () => "second", true);
    expect(harness.api.listTools().map((tool) => tool.name)).toEqual(["rotating_tool"]);
    const secondDigest = await harness.approvedDigest("rotating_tool");
    expect(secondDigest).not.toBe(firstDigest);

    const stale = harness.execute({
      name: "rotating_tool",
      arguments: {},
      authorizationDigest: firstDigest,
    });
    expect((await harness.waitForResponse(stale)).error).toBe(
      "页面工具授权摘要已变化：rotating_tool",
    );
    const fresh = harness.execute({
      name: "rotating_tool",
      arguments: {},
      authorizationDigest: secondDigest,
    });
    expect((await harness.waitForResponse(fresh)).value).toEqual({
      observation: JSON.stringify("second"),
    });
  });

  it("decides a repeated identical registration from the cached approval without a new round trip", async () => {
    const implementation = () => "cached";
    await expect(harness.registerTool("cached_tool", implementation)).resolves.toEqual({
      ok: true,
      registered: ["cached_tool"],
      errors: [],
    });
    // The second call is byte-identical, so it is answered from the approval
    // cache; only the duplicate-name guard rejects it, not a fresh approval.
    await expect(harness.registerTool("cached_tool", implementation)).resolves.toEqual({
      ok: false,
      registered: [],
      errors: ["工具 cached_tool 已存在"],
    });

    const approvalRequests = harness.posted.filter((entry) => entry.direction === "registration");
    expect(approvalRequests).toHaveLength(1);
    expect(harness.authorize).toHaveBeenCalledTimes(1);
    expect(await harness.approvedDigest("cached_tool")).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("does not install a delegated name into the page world", async () => {
    harness.setApproval(async (params) => ({
      ...(await harness.approvalFor(params)),
      delegatedNames: ["delegated_tool"],
    }));
    const result = await harness.registerTool("delegated_tool", () => "page code");
    expect(result).toEqual({ ok: true, registered: ["delegated_tool"], errors: [] });
    expect(harness.api.listTools()).toEqual([]);

    // "list" is also the handshake that binds the execution channel.
    expect((await harness.list()).value).toEqual({ tools: [], toolDigests: [] });
    const id = harness.execute({
      name: "delegated_tool",
      arguments: {},
      authorizationDigest: "d".repeat(64),
    });
    expect((await harness.waitForResponse(id)).error).toBe("页面工具不存在：delegated_tool");
  });

  it("ignores execute requests from a foreign source, origin, or channel", async () => {
    const calls: string[] = [];
    await harness.registerTool("source_guard_tool", () => {
      calls.push("called");
      return "ran";
    });
    const digest = await harness.approvedDigest("source_guard_tool");
    const params = { name: "source_guard_tool", arguments: {}, authorizationDigest: digest };

    const nullSource = harness.execute(params, { source: null });
    const foreignOrigin = harness.execute(params, { origin: "https://evil.test" });
    const unknownChannel = harness.execute(params, {
      channel: `${PAGE_TOOL_CHANNEL}:forged`,
    });
    await settle();

    expect(harness.response(nullSource)).toBeUndefined();
    expect(harness.response(foreignOrigin)).toBeUndefined();
    expect(harness.response(unknownChannel)).toBeUndefined();
    expect(calls).toEqual([]);

    const accepted = harness.execute(params);
    expect((await harness.waitForResponse(accepted)).ok).toBe(true);
    expect(calls).toEqual(["called"]);
  });

  it("ignores a forged approval response from a foreign source or origin", async () => {
    harness.setApproval(() => new Promise<never>(() => undefined));
    const pending = harness.registerTool("foreign_approval_tool", () => true);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await settle();
    const approvalRequest = harness.registrationRequest();
    const forged = {
      channel: PAGE_TOOL_CHANNEL,
      direction: "registration-response",
      id: String(approvalRequest?.id),
      approved: true,
      capabilityHash: String(approvalRequest?.capabilityHash),
      toolDigests: { foreign_approval_tool: "e".repeat(64) },
      persistedNames: [],
      delegatedNames: [],
    };

    harness.send(forged, { source: null });
    await settle();
    harness.send(forged, { origin: "https://evil.test" });
    await settle();

    expect(harness.api.listTools()).toEqual([]);
    expect(settled).toBe(false);
    expect(harness.response("unrelated")).toBeUndefined();
  });

  it("refuses arguments that cannot be cloned into the page realm", async () => {
    const calls: string[] = [];
    await harness.registerTool("args_guard_tool", () => {
      calls.push("called");
      return "ran";
    });
    const digest = await harness.approvedDigest("args_guard_tool");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    const id = harness.execute({
      name: "args_guard_tool",
      arguments: cyclic,
      authorizationDigest: digest,
    });
    const response = await harness.waitForResponse(id);
    expect(response.ok).toBe(false);
    expect(String(response.error)).toContain("页面工具 arguments 无效");
    expect(calls).toEqual([]);
  });

  it("rejects malformed or oversized tool definitions before compiling them", () => {
    harness.target.document.title = "unchanged";
    const compiling = '(() => { document.title = "compiled"; return async () => true; })()';
    const cases: Array<{ tool: WebAssistBridgeRegistration; error: RegExp }> = [
      {
        tool: { name: "Bad-Name", description: "非法名称", implementation: compiling },
        error: /name/u,
      },
      {
        tool: { name: "a".repeat(65), description: "名称过长", implementation: compiling },
        error: /name/u,
      },
      {
        tool: { name: "blank_description", description: "   ", implementation: compiling },
        error: /description/u,
      },
      {
        tool: {
          name: "oversized_source",
          description: "源码超长",
          implementation: `() => "${"x".repeat(200_001)}"`,
        },
        error: /implementation/u,
      },
      {
        tool: {
          name: "bad_manifest_tool",
          description: "非法 manifest",
          connectOrigins: ["javascript:alert(1)"],
          implementation: compiling,
        },
        error: /capability manifest/u,
      },
    ];

    for (const { tool, error } of cases) {
      const result = harness.bridgeApi.registerTools({ tools: [tool] });
      expect(result.ok).toBe(false);
      expect(result.registered).toEqual([]);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toMatch(error);
      expect(result.pending).toBeUndefined();
    }
    expect(harness.target.document.title).toBe("unchanged");
    expect(harness.api.listTools()).toEqual([]);
  });

  it("refuses a registration with more tools than the capability manifest allows", () => {
    const tools: WebAssistBridgeRegistration[] = Array.from({ length: 65 }, (_unused, index) => ({
      name: `bulk_tool_${String(index)}`,
      description: "批量注册工具",
      implementation: "async () => true",
    }));
    const result = harness.bridgeApi.registerTools({ tools });
    expect(result.ok).toBe(false);
    expect(result.registered).toEqual([]);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(harness.api.listTools()).toEqual([]);
  });
});

describe("page tool api compilation isolation", () => {
  let harness: ReturnType<typeof setup>;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.dispose();
  });

  it("does not let compiled page code poison the context of a later call", async () => {
    const registered = await harness.register(() =>
      harness.bridgeApi.registerTools({
        context: { prefix: "site-context" },
        tools: [
          {
            name: "context_poison_tool",
            description: "尝试污染注册上下文",
            implementation: [
              "async (args, registrationContext) => {",
              "  const seen = registrationContext.prefix;",
              "  registrationContext.prefix = \"poisoned\";",
              "  return { seen, after: registrationContext.prefix };",
              "}",
            ].join("\n"),
          },
        ],
      }),
    );
    expect(registered).toEqual({ ok: true, registered: ["context_poison_tool"], errors: [] });
    const digest = await harness.approvedDigest("context_poison_tool");
    const run = async () => {
      const id = harness.execute({
        name: "context_poison_tool",
        arguments: {},
        authorizationDigest: digest,
      });
      const response = await harness.waitForResponse(id);
      expect(response.ok).toBe(true);
      return JSON.parse((response.value as { observation: string }).observation) as {
        seen: string;
        after: string;
      };
    };
    const first = await run();
    expect(first).toEqual({ seen: "site-context", after: "poisoned" });
    await expect(run()).resolves.toEqual({ seen: "site-context", after: "poisoned" });
  });

  it("compiles page implementations inside the page realm without extension capabilities", async () => {
    const source = [
      "async () => {",
      '  const attempt = (run) => { try { run(); return "allowed"; } catch (error) { return String(error.message); } };',
      "  return {",
      "    hasChrome: typeof chrome,",
      "    hasBrowser: typeof browser,",
      "    hasRequire: typeof require,",
      '    extensionMembers: ["chrome", "browser", "tabs", "extension"].filter((key) => key in runtime),',
      "    chromeOnPageWindow: typeof window.chrome,",
      "    frozenRuntime: Object.isFrozen(runtime),",
      "    pageWindowIsTarget: window === runtime.pageWindow,",
      "    documentIsTarget: document === runtime.document,",
      '    stateSave: attempt(() => runtime.state.save("key")),',
      '    stateGet: attempt(() => runtime.state.get("key")),',
      '    filesRead: attempt(() => runtime.files.read("path")),',
      "    fetchKeys: Object.keys(runtime.fetch),",
      "  };",
      "}",
    ].join("\n");
    const registered = await harness.registerBridgeTool({
      name: "realm_probe_tool",
      description: "探测编译运行域",
      implementation: source,
    });
    expect(registered).toEqual({ ok: true, registered: ["realm_probe_tool"], errors: [] });

    const digest = await harness.approvedDigest("realm_probe_tool");
    const id = harness.execute({
      name: "realm_probe_tool",
      arguments: {},
      authorizationDigest: digest,
    });
    const response = await harness.waitForResponse(id);
    expect(response.ok).toBe(true);
    const observation = (response.value as { observation: string }).observation;
    expect(JSON.parse(observation)).toEqual({
      hasChrome: "undefined",
      hasBrowser: "undefined",
      hasRequire: "undefined",
      extensionMembers: [],
      chromeOnPageWindow: "undefined",
      frozenRuntime: true,
      pageWindowIsTarget: true,
      documentIsTarget: true,
      stateSave: "runtime.state.save 在 Chrome 页面工具桥中不可用",
      stateGet: "runtime.state.get 在 Chrome 页面工具桥中不可用",
      filesRead: "runtime.files.read 在 Chrome 页面工具桥中不可用",
      fetchKeys: ["page", "gm"],
    });
    expect(harness.api.listTools()).toEqual([
      expect.objectContaining({
        name: "realm_probe_tool",
        description: "探测编译运行域",
        manifest: { ...manifest, timeoutMs: 30_000 },
      }),
    ]);
  });

  it("defers compilation until the first execution and rejects a factory that yields no function", async () => {
    const deferred = await harness.registerBridgeTool({
      name: "deferred_compile_tool",
      description: "首次执行时才编译",
      implementation:
        '(() => { document.title = "compiled-lazily"; return async () => ({ ok: true }); })()',
    });
    expect(deferred).toEqual({ ok: true, registered: ["deferred_compile_tool"], errors: [] });
    expect(harness.target.document.title).toBe("");

    const invalid = await harness.registerBridgeTool({
      name: "non_callable_tool",
      description: "工厂返回的不是函数",
      implementation: "42",
    });
    expect(invalid).toEqual({ ok: true, registered: ["non_callable_tool"], errors: [] });

    const deferredId = harness.execute({
      name: "deferred_compile_tool",
      arguments: {},
      authorizationDigest: await harness.approvedDigest("deferred_compile_tool"),
    });
    expect((await harness.waitForResponse(deferredId)).value).toEqual({
      observation: JSON.stringify({ ok: true }),
    });
    expect(harness.target.document.title).toBe("compiled-lazily");

    const invalidId = harness.execute({
      name: "non_callable_tool",
      arguments: {},
      authorizationDigest: await harness.approvedDigest("non_callable_tool"),
    });
    const invalidResponse = await harness.waitForResponse(invalidId);
    expect(invalidResponse.ok).toBe(false);
    expect(invalidResponse.error).toBe("工具 implementation 必须返回函数");
  });
});
