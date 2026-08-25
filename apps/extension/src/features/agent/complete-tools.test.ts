import "fake-indexeddb/auto";

import { Blob as NodeBlob } from "node:buffer";
import {
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ArtifactService } from "../artifacts/service";
import type { SearchProvider } from "../search/provider";
import type { ToolRegistry } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import type { BrowserToolDependencies } from "./tools";
import { createBrowserToolRegistry } from "./tools";

const databases: WebAssistDatabase[] = [];
const originalFetch = globalThis.fetch;

beforeAll(() => vi.stubGlobal("Blob", NodeBlob));
afterAll(() => vi.unstubAllGlobals());

afterEach(async () => {
  vi.stubGlobal("fetch", originalFetch);
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function createRegistry(
  database: WebAssistDatabase,
  overrides: {
    fetch?: typeof fetch;
    send?: PageCommandSender;
    download?: (options: {
      url: string;
      filename?: string;
      conflictAction: "uniquify";
      saveAs: false;
    }) => Promise<number>;
    search?: SearchProvider;
    cdp?: BrowserToolDependencies["cdp"];
    interpretScreenshot?: BrowserToolDependencies["interpretScreenshot"];
    openBackgroundTask?: BrowserToolDependencies["openBackgroundTask"];
  } = {},
) {
  const artifacts = new ArtifactService(database, () => 10);
  return createBrowserToolRegistry(
    overrides.send ?? vi.fn(async () => ({})),
    {
      navigateRun: vi.fn(async () => undefined),
      openRunTab: vi.fn(async () => undefined),
      goBack: vi.fn(async () => undefined),
      waitForDocument: vi.fn(async () => undefined),
    },
    {
      database,
      search: overrides.search ?? {
        search: vi.fn(async () => ({
          provider: "fixture",
          tool: "search" as const,
          text: "搜索结果",
        })),
        batchSearch: vi.fn(async () => ({
          provider: "fixture",
          tool: "batch_search" as const,
          text: "批量搜索结果",
        })),
        getSubDomains: vi.fn(async () => ({
          provider: "fixture",
          tool: "get_sub_domains" as const,
          text: "垂直领域列表",
        })),
        extract: vi.fn(async () => ({
          provider: "fixture",
          tool: "extract" as const,
          text: "提取结果",
        })),
      },
      fetch: overrides.fetch ?? vi.fn(),
      cdp: overrides.cdp ?? { acquire: vi.fn(), consoleLogs: vi.fn(() => []) },
      downloads: { download: overrides.download ?? vi.fn(async () => 1) },
      artifacts,
      runSubAgent: vi.fn(async () => "子任务结果"),
      ...(overrides.interpretScreenshot === undefined
        ? {}
        : { interpretScreenshot: overrides.interpretScreenshot }),
      requestCompaction: vi.fn(async () => ({ throughMessageId: createId("message") })),
      ...(overrides.openBackgroundTask === undefined
        ? {}
        : { openBackgroundTask: overrides.openBackgroundTask }),
      isPageModificationEnabled: vi.fn(async () => true),
    },
  );
}

async function execute(
  registry: ToolRegistry,
  name: string,
  args: Record<string, unknown>,
  runId = createId("run"),
) {
  const registered = registry.get(name);
  if (!registered) throw new Error(`missing tool ${name}`);
  const call = ToolCallSchema.parse({
    id: createId("tool"),
    runId,
    name,
    arguments: args,
    capability: registered.definition.capability,
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
  return registered.execute(call, {
    site: "https://example.test/article",
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/article",
    },
  });
}

describe("complete browser Agent tools", () => {
  it("searches a selected magnet index and returns bounded magnet candidates", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const controlledFetch = vi.fn(async () =>
      Promise.resolve(
        new Response(
          '<table class="torrent-table"><tr><td class="col-name"><a>SAMPLE-049 -UC</a></td><td class="col-size">1.5 GiB</td><td class="col-date">2026-08-23</td><td><a href="magnet:?xt=urn:btih:ABC123">Magnet</a></td></tr></table>',
          { status: 200, headers: { "content-type": "text/html" } },
        ),
      ),
    );
    const registry = createRegistry(database, { fetch: controlledFetch });

    const result = await execute(registry, "search_magnet", {
      keyword: "SAMPLE-049",
      sites: ["sukebei"],
      limit: 5,
    });

    expect(JSON.parse(result.observation)).toEqual({
      ok: true,
      keyword: "SAMPLE-049",
      found: [
        {
          site: "sukebei",
          label: "example.test",
          ok: true,
          count: 1,
          items: [
            {
              title: "SAMPLE-049 -UC",
              sizeMB: 1536,
              date: "2026-08-23",
              magnet: "magnet:?xt=urn:btih:ABC123",
            },
          ],
        },
      ],
    });
  });

  it("registers compact_history as a deferred workflow request", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await expect(execute(registry, "compact_history", {})).resolves.toMatchObject({
      observation: expect.stringContaining("scheduled"),
    });
  });

  it("downloads a public file and reads filtered CDP console logs", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 42);
    const send = vi.fn(async () => ({}));
    const release = vi.fn();
    const consoleLogs = vi.fn(() => [
      { level: "error", text: "Fixture error", source: "javascript", timestamp: 10 },
    ]);
    const controlledFetch = vi.fn(
      async () =>
        new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { "content-type": "application/pdf", "content-length": "4" },
        }),
    );
    vi.stubGlobal("fetch", controlledFetch);
    const artifacts = new ArtifactService(database, () => 10);
    const registry = createBrowserToolRegistry(
      vi.fn(async () => ({})),
      {
        navigateRun: vi.fn(async () => undefined),
        openRunTab: vi.fn(async () => undefined),
        goBack: vi.fn(async () => undefined),
        waitForDocument: vi.fn(async () => undefined),
      },
      {
        database,
        search: {
          search: vi.fn(),
          batchSearch: vi.fn(),
          getSubDomains: vi.fn(),
          extract: vi.fn(),
        },
        fetch: controlledFetch,
        cdp: {
          acquire: vi.fn(async () => ({ send, release })),
          consoleLogs,
        },
        downloads: { download },
        artifacts,
        runSubAgent: vi.fn(),
        requestCompaction: vi.fn(async () => ({ throughMessageId: createId("message") })),
        isPageModificationEnabled: vi.fn(async () => true),
      },
    );

    await expect(
      execute(registry, "download_file", {
        url: "https://files.example.test/report.pdf",
        filename: "reports/report.pdf",
      }),
    ).resolves.toEqual({
      observation:
        '{"downloadId":42,"url":"https://files.example.test/report.pdf","filename":"reports/report.pdf"}',
    });
    await expect(execute(registry, "console_logs", { level: "error", limit: 20 })).resolves.toEqual(
      {
        observation:
          '{"count":1,"logs":[{"level":"error","text":"Fixture error","source":"javascript","timestamp":10}]}',
      },
    );
    expect(download).toHaveBeenCalledWith({
      url: "data:application/pdf;base64,JVBERg==",
      filename: "reports/report.pdf",
      conflictAction: "uniquify",
      saveAs: false,
    });
    expect(controlledFetch).toHaveBeenCalledWith(
      new URL("https://files.example.test/report.pdf"),
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );
    expect(send).toHaveBeenCalledWith("Console.enable");
    expect(consoleLogs).toHaveBeenCalledWith(1, { level: "error", limit: 20, clear: false });
    expect(release).toHaveBeenCalledOnce();
  });

  it("waits for page state and accesses page storage through content commands", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => ({ type: command.type }));
    const registry = createRegistry(database, { send });

    await execute(registry, "wait_for", {
      selector: "[data-ready]",
      state: "clickable",
      timeout: 2_000,
      poll: 100,
    });
    await execute(registry, "storage", {
      area: "sessionStorage",
      action: "set",
      key: "step",
      value: "ready",
    });

    expect(send).toHaveBeenNthCalledWith(1, expect.objectContaining({ documentId: "document-1" }), {
      type: "waitFor",
      selector: "[data-ready]",
      state: "clickable",
      timeout: 2_000,
      poll: 100,
    });
    expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({ documentId: "document-1" }), {
      type: "storage",
      area: "sessionStorage",
      action: "set",
      key: "step",
      value: "ready",
    });
  });

  it("persists run variables, global values, cross-page messages, and executable skills", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const runId = createId("run");
    const first = createRegistry(database);

    await execute(first, "var_save", { key: "result", value: { ok: true } }, runId);
    await execute(first, "global_store", { action: "set", key: "theme", value: "dark" }, runId);
    await execute(
      first,
      "cross_page",
      { action: "send", channel: "research", payload: [1, 2] },
      runId,
    );
    await execute(
      first,
      "save_skill",
      {
        name: "summarize",
        description: "摘要",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
          additionalProperties: false,
        },
        implementation: "async ({ text }) => text.slice(0, 20)",
        scope: "site",
        confirmed: true,
      },
      runId,
    );

    const restored = createRegistry(database);
    await expect(execute(restored, "var_load", { key: "result" }, runId)).resolves.toEqual({
      observation: '{"ok":true}',
    });
    await expect(
      execute(restored, "global_store", { action: "get", key: "theme" }, runId),
    ).resolves.toEqual({ observation: '"dark"' });
    const received = await execute(
      restored,
      "cross_page",
      { action: "receive", channel: "research" },
      runId,
    );
    expect(received.observation).toContain('"payload":[1,2]');
    const skills = await execute(restored, "manage_skills", { action: "list" }, runId);
    expect(skills.observation).toContain('"name":"summarize"');
    expect(skills.observation).toContain('"scope":"site"');
    expect(skills.observation).toContain(
      '"implementation":"async ({ text }) => text.slice(0, 20)"',
    );
  });

  it("persists annotations and site memory through tool operations", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => {
      if (command.type === "resolveTextQuote") {
        return { exact: "Example", prefix: "", suffix: " text", start: 0, end: 7 };
      }
      return {};
    });
    const registry = createRegistry(database, { send });
    await execute(registry, "annotate", {
      text: "Example",
      color: "yellow",
      note: "重点",
    });
    await execute(registry, "memorize", {
      scope: "site",
      content: "该页面用于测试",
      provenance: "用户要求",
    });

    const annotations = await execute(registry, "manage_annotations", { action: "list" });
    const memories = await execute(registry, "manage_memory", { action: "list" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ documentId: "document-1" }), {
      type: "resolveTextQuote",
      text: "Example",
    });
    expect(annotations.observation).toContain('"note":"重点"');
    expect(memories.observation).toContain('"site":"example.test"');
  });

  it("persists titled cross-site memos separately from injected long-term memory", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await execute(registry, "memo", {
      action: "save",
      title: "站点交接",
      description: "下一页继续",
      content: "已经完成登录前检查，接下来核对订单。",
    });
    const listed = await execute(registry, "memo", { action: "list" });
    const loaded = await execute(registry, "memo", { action: "get", title: "站点交接" });
    const confirmation = await execute(registry, "memo", {
      action: "delete",
      title: "站点交接",
    });

    expect(listed.observation).toContain('"title":"站点交接"');
    expect(listed.observation).not.toContain("已经完成登录前检查");
    expect(loaded.observation).toContain("已经完成登录前检查");
    expect(confirmation.observation).toContain('"requiresConfirmation":true');

    await execute(registry, "memo", { action: "delete", title: "站点交接", confirmed: true });
    await expect(execute(registry, "memo", { action: "get", title: "站点交接" })).resolves.toEqual({
      observation: '{"found":false,"title":"站点交接"}',
    });
  });

  it("creates artifacts and parses HTML and JavaScript without executing them", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);
    const html = await execute(registry, "create_file", {
      name: "unsafe.html",
      mimeType: "text/html",
      content: '<a href="javascript:alert(1)">link</a>',
    });
    const script = await execute(registry, "create_file", {
      name: "broken.js",
      mimeType: "text/javascript",
      content: "const = ;",
    });
    const htmlId = html.artifactIds?.[0];
    const scriptId = script.artifactIds?.[0];
    if (!htmlId || !scriptId) throw new Error("artifact fixture is missing");

    const htmlResult = await execute(registry, "verify_html", { artifactId: htmlId });
    const scriptResult = await execute(registry, "verify_js", { artifactId: scriptId });
    expect(htmlResult.observation).toContain('"valid":false');
    expect(scriptResult.observation).toContain('"valid":false');
  });

  it("runs syntactically valid artifacts in an isolated page sandbox", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({
      errors: [{ type: "js-error", severity: "error", message: "runtime boom" }],
      timedOut: false,
    }));
    const registry = createRegistry(database, { send });
    const created = await execute(registry, "create_file", {
      name: "runtime-error.js",
      mimeType: "text/javascript",
      content: 'throw new Error("runtime boom")',
    });
    const artifactId = created.artifactIds?.[0];
    if (!artifactId) throw new Error("script artifact fixture is missing");

    const result = await execute(registry, "verify_js", { artifactId, timeout: 2_000 });

    expect(JSON.parse(result.observation)).toEqual({
      valid: false,
      errors: ["runtime boom"],
      runtime: {
        errors: [{ type: "js-error", severity: "error", message: "runtime boom" }],
        timedOut: false,
      },
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ documentId: "document-1" }), {
      type: "verifyCode",
      kind: "javascript",
      source: 'throw new Error("runtime boom")',
      timeout: 2_000,
      visual: false,
    });
  });

  it("captures and interprets an isolated HTML render when visual verification is requested", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => {
      if (command.type === "verifyCode") {
        return {
          errors: [],
          timedOut: false,
          preview: {
            id: "verification-1",
            rect: { x: 12, y: 18, width: 480, height: 640 },
          },
        };
      }
      return { closed: true };
    });
    const cdpSend = vi.fn(async () => ({ data: "cG5n" }));
    const release = vi.fn();
    const interpretScreenshot = vi.fn(async () => "布局正常，主要区块完整");
    const registry = createRegistry(database, {
      send,
      cdp: {
        acquire: vi.fn(async () => ({ send: cdpSend, release })),
        consoleLogs: vi.fn(() => []),
      },
      interpretScreenshot,
    });
    const created = await execute(registry, "create_file", {
      name: "report.html",
      mimeType: "text/html",
      content: "<main><h1>Report</h1></main>",
    });
    const artifactId = created.artifactIds?.[0];
    if (!artifactId) throw new Error("HTML artifact fixture is missing");

    const result = await execute(registry, "verify_html", {
      artifactId,
      visual: true,
      timeout: 2_000,
    });

    expect(result.artifactIds).toHaveLength(1);
    expect(result.observation).toContain("布局正常，主要区块完整");
    expect(cdpSend).toHaveBeenCalledWith("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
      clip: { x: 12, y: 18, width: 480, height: 640, scale: 1 },
    });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: "document-1" }), {
      type: "closeVerification",
      id: "verification-1",
    });
    expect(interpretScreenshot).toHaveBeenCalledWith(
      expect.objectContaining({ question: expect.stringContaining("HTML") }),
    );
    expect(release).toHaveBeenCalledOnce();
  });

  it("runs search and sub-agent reads while refusing private fetch targets", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await expect(execute(registry, "web_search", { query: "Chrome MV3" })).resolves.toEqual({
      observation: "搜索结果",
    });
    await expect(execute(registry, "spawn_sub_agent", { task: "总结" })).resolves.toEqual({
      observation: "子任务结果",
    });
    await expect(
      execute(registry, "fetch_url", { url: "http://127.0.0.1/private" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("dispatches open_tab through the background task service with validated options", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const openBackgroundTask = vi.fn(async () => ({
      status: "dispatched",
      runId: createId("run"),
      tabId: 9,
    }));
    const registry = createRegistry(database, { openBackgroundTask });
    const sourceRunId = createId("run");

    await expect(
      execute(
        registry,
        "open_tab",
        {
          url: "https://child.example/task",
          instruction: "完成签到",
          wait: true,
          close_on_done: false,
        },
        sourceRunId,
      ),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"status":"dispatched"') });
    expect(openBackgroundTask).toHaveBeenCalledWith(sourceRunId, {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: true,
      closeOnDone: false,
    });
  });

  it("exposes AnySearch batch queries and vertical-domain discovery to the Agent", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const batchSearch = vi.fn<SearchProvider["batchSearch"]>(async () => ({
      provider: "fixture",
      tool: "batch_search",
      text: "批量结果",
    }));
    const getSubDomains = vi.fn<SearchProvider["getSubDomains"]>(async () => ({
      provider: "fixture",
      tool: "get_sub_domains",
      text: "领域结果",
    }));
    const registry = createRegistry(database, {
      search: {
        search: vi.fn(),
        batchSearch,
        getSubDomains,
        extract: vi.fn(),
      },
    });

    await expect(
      execute(registry, "web_search_batch", {
        queries: [
          { query: "MV3" },
          { query: "CVE", domain: "security", subDomain: "security.cve" },
        ],
      }),
    ).resolves.toEqual({ observation: "批量结果" });
    await expect(
      execute(registry, "web_search_domains", { domains: ["code", "security"] }),
    ).resolves.toEqual({ observation: "领域结果" });
    expect(batchSearch).toHaveBeenCalledWith(
      {
        queries: [
          { query: "MV3" },
          { query: "CVE", domain: "security", subDomain: "security.cve" },
        ],
      },
      expect.any(AbortSignal),
    );
    expect(getSubDomains).toHaveBeenCalledWith(
      { domains: ["code", "security"] },
      expect.any(AbortSignal),
    );
  });

  it("searches local conversation text and retrieves a bounded recent history", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const conversationId = createId("conversation");
    const firstMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Plan the Chrome extension migration",
      createdAt: 10,
      updatedAt: 10,
    });
    const secondMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "assistant",
      content: "Use a persistent MV3 service worker checkpoint.",
      createdAt: 20,
      updatedAt: 20,
    });
    await database.conversations.put(
      ConversationSchema.parse({
        id: conversationId,
        title: "浏览器重构",
        messageIds: [firstMessage.id, secondMessage.id],
        createdAt: 10,
        updatedAt: 20,
        revision: 2,
      }),
    );
    await database.messages.bulkPut([firstMessage, secondMessage]);
    const registry = createRegistry(database);

    const search = await execute(registry, "conversation_search", {
      query: "chrome extension",
      maxResults: 5,
    });
    expect(JSON.parse(search.observation)).toEqual({
      query: "chrome extension",
      count: 1,
      results: [
        {
          conversationId,
          title: "浏览器重构",
          updatedAt: 20,
          match: "message",
          snippet: "Plan the Chrome extension migration",
        },
      ],
    });

    const history = await execute(registry, "conversation_get", {
      conversationId,
      maxMessages: 1,
      maxChars: 2_000,
    });
    expect(JSON.parse(history.observation)).toEqual({
      conversation: {
        id: conversationId,
        title: "浏览器重构",
        createdAt: 10,
        updatedAt: 20,
        revision: 2,
      },
      messageCount: 2,
      returnedMessageCount: 1,
      truncated: true,
      messages: [
        {
          id: secondMessage.id,
          role: "assistant",
          content: "Use a persistent MV3 service worker checkpoint.",
          status: "complete",
          createdAt: 20,
        },
      ],
    });
  });

  it("rejects a fetch redirect before the browser follows it", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fetchStub = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      if (init?.redirect === "error") throw new TypeError("redirect rejected by browser");
      return new Response("private response that must never be reached");
    });
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    await expect(
      execute(registry, "fetch_url", { url: "http://93.184.216.34/start" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(fetchStub).toHaveBeenCalledOnce();
  });

  it("fetches a public response with browser-enforced redirect rejection", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fetchStub = vi.fn(
      async () =>
        new Response("public body", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    await expect(
      execute(registry, "fetch_url", { url: "http://93.184.216.34/start" }),
    ).resolves.toMatchObject({ observation: expect.stringContaining("public body") });
    expect(fetchStub).toHaveBeenCalledWith(
      new URL("http://93.184.216.34/start"),
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );
  });

  it("extracts HTML body text before applying the fetch_url character limit", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fetchStub = vi.fn(
      async () =>
        new Response(
          `<script>${"ignored".repeat(1_000)}</script><style>body{display:block}</style><body><main>Useful body text</main><iframe>ignored frame</iframe></body>`,
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    );
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    const result = await execute(registry, "fetch_url", {
      url: "http://93.184.216.34/article",
      maxChars: 16,
    });

    expect(JSON.parse(result.observation)).toMatchObject({ text: "Useful body text" });
  });

  it("rejects download redirects before invoking Chrome downloads", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 7);
    const fetchStub = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      if (init?.redirect === "error") throw new TypeError("redirect rejected by browser");
      return new Response("private response that must never be reached");
    });
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });

    await expect(
      execute(registry, "download_file", { url: "https://files.example.test/report.pdf" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(download).not.toHaveBeenCalled();
  });

  it("rejects oversized downloads before reading the response body", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 7);
    const fetchStub = vi.fn(
      async () =>
        new Response("not read", {
          status: 200,
          headers: { "content-length": String(20 * 1024 * 1024 + 1) },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });

    await expect(
      execute(registry, "download_file", { url: "https://files.example.test/large.bin" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(download).not.toHaveBeenCalled();
  });

  it("stops a download stream that exceeds the size limit without a length header", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 7);
    const fetchStub = vi.fn(
      async () =>
        new Response(new Uint8Array(20 * 1024 * 1024 + 1), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });

    await expect(
      execute(registry, "download_file", { url: "https://files.example.test/stream.bin" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(download).not.toHaveBeenCalled();
  });
});
