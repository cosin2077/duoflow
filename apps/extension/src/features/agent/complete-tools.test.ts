import "fake-indexeddb/auto";

import { Blob as NodeBlob } from "node:buffer";
import { createId, ToolCallSchema } from "@web-assist/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ArtifactService } from "../artifacts/service";
import type { ToolRegistry } from "../tools/registry";
import { createBrowserToolRegistry } from "./tools";

const databases: WebAssistDatabase[] = [];

beforeAll(() => vi.stubGlobal("Blob", NodeBlob));
afterAll(() => vi.unstubAllGlobals());

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function createRegistry(database: WebAssistDatabase, overrides: { fetch?: typeof fetch } = {}) {
  const artifacts = new ArtifactService(database, () => 10);
  return createBrowserToolRegistry(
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
        search: vi.fn(async () => ({
          provider: "fixture",
          tool: "search" as const,
          text: "搜索结果",
        })),
        batchSearch: vi.fn(),
        getSubDomains: vi.fn(),
        extract: vi.fn(async () => ({
          provider: "fixture",
          tool: "extract" as const,
          text: "提取结果",
        })),
      },
      fetch: overrides.fetch ?? vi.fn(),
      cdp: { acquire: vi.fn() },
      artifacts,
      runSubAgent: vi.fn(async () => "子任务结果"),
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
  it("persists run variables, global values, cross-page messages, and skills", async () => {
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
      { name: "summarize", description: "摘要", instructions: "提炼要点" },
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
  });

  it("persists annotations and site memory through tool operations", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);
    await execute(registry, "annotate", {
      anchor: { exact: "Example", prefix: "", suffix: " text", start: 0, end: 7 },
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
    expect(annotations.observation).toContain('"note":"重点"');
    expect(memories.observation).toContain('"site":"example.test"');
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

  it("runs search and sub-agent reads while refusing private fetch targets", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await expect(execute(registry, "web_search", { query: "Chrome MV3" })).resolves.toEqual({
      observation: "搜索结果",
    });
    await expect(execute(registry, "spawn_sub_agent", { prompt: "总结" })).resolves.toEqual({
      observation: "子任务结果",
    });
    await expect(
      execute(registry, "fetch_url", { url: "http://127.0.0.1/private" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});
