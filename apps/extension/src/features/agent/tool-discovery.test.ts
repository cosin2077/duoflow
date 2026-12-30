import "fake-indexeddb/auto";
import { createId, ToolDefinitionSchema } from "@duoflow/contracts";
import Dexie from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { ToolDiscoveryService } from "./tool-discovery";

const databases: DuoFlowDatabase[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});
const definition = ToolDefinitionSchema.parse({
  name: "write_report",
  description: "Write a report",
  parameters: {
    type: "object",
    properties: { content: { type: "string" } },
    required: ["content"],
  },
  capability: {
    scope: "local",
    effect: "external-write",
    risk: "critical",
    executor: "background",
    replay: "never",
    permissions: [],
  },
  runtime: { outputTrust: "generated-data", timeoutMs: 30000, surfaces: ["agent"] },
});
function fixture() {
  const database = new DuoFlowDatabase(`discovery-${crypto.randomUUID()}`);
  databases.push(database);
  const context = {
    parentRunId: createId("run"),
    site: "https://example.test",
    surface: "agent" as const,
    source: "user" as const,
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "doc-1",
      navigationEpoch: 1,
      url: "https://example.test",
    },
  };
  return { database, context };
}
describe("ToolDiscoveryService", () => {
  it("persists discovery across Worker service recreation without granting execution", async () => {
    const { database, context } = fixture();
    const first = new ToolDiscoveryService(database, async () => [definition]);
    await expect(
      first.resolve({ name: "write_report", arguments: {} }, context),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const searched = await first.search({ query: "write_report" }, context);
    expect(searched).toMatchObject({
      tools: [
        {
          name: definition.name,
          description: definition.description,
          parameters: definition.parameters,
        },
      ],
    });
    expect("capability" in ((searched.tools as Record<string, unknown>[])[0] ?? {})).toBe(false);
    expect("runtime" in ((searched.tools as Record<string, unknown>[])[0] ?? {})).toBe(false);
    const recreated = new ToolDiscoveryService(database, async () => [definition]);
    await expect(
      recreated.resolve({ name: "write_report", arguments: { content: "fixture" } }, context),
    ).resolves.toEqual({ name: "write_report", arguments: { content: "fixture" } });
  });

  it("does not persist an execution grant when discovery is canceled during its write", async () => {
    const { database, context } = fixture();
    const controller = new AbortController();
    let markWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    let unblockWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      unblockWrite = resolve;
    });
    const originalPut = database.globalState.put.bind(database.globalState);
    const put = vi.spyOn(database.globalState, "put").mockImplementation((value, key) => {
      if (value.key === `tool-discovery:${context.parentRunId}`) {
        markWriteStarted();
        return Dexie.Promise.resolve(writeGate).then(() => originalPut(value, key));
      }
      return originalPut(value, key);
    });

    try {
      const search = new ToolDiscoveryService(database, async () => [definition]).search(
        { query: "write_report" },
        { ...context, signal: controller.signal },
      );
      await writeStarted;
      controller.abort(new DOMException("Stopped by user", "AbortError"));
      unblockWrite();

      await expect(search).rejects.toMatchObject({ name: "AbortError" });
      await expect(database.globalState.get(`tool-discovery:${context.parentRunId}`)).resolves.toBe(
        undefined,
      );
    } finally {
      unblockWrite();
      put.mockRestore();
    }
  });

  it("keys discovery records per run so run terminal cleanup can drop exactly one run", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [definition]);
    await service.search({ query: "write_report" }, context);
    // The record carries no TTL of its own: the run id in the key is the only handle, so the
    // run terminal path must delete `tool-discovery:<runId>`. Pinned here because that delete
    // lives in entrypoints/background.ts and nothing else would notice if it were dropped.
    const keys = (await database.globalState.toArray()).map(({ key }) => key);
    expect(keys).toEqual([`tool-discovery:${context.parentRunId}`]);

    await database.globalState.delete(`tool-discovery:${context.parentRunId}`);
    expect(await database.globalState.count()).toBe(0);
    await expect(
      service.resolve({ name: "write_report", arguments: { content: "x" } }, context),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("rejects a different run, document or current definition", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [definition]);
    await service.search({ query: "write_report" }, context);
    const input = { name: "write_report", arguments: {} };
    await expect(
      service.resolve(input, { ...context, parentRunId: createId("run") }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      service.resolve(input, { ...context, target: { ...context.target, documentId: "doc-2" } }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const changed = new ToolDiscoveryService(database, async () => [
      { ...definition, description: "changed" },
    ]);
    await expect(changed.resolve(input, context)).rejects.toMatchObject({
      code: "STALE_TOOL_DEFINITION",
    });
  });

  it("reuses discovery across runs in the same conversation and document while rejecting other conversations or documents", async () => {
    const { database, context } = fixture();
    const conversationId = createId("conversation");
    const firstRunContext = { ...context, conversationId };
    const nextRunContext = { ...context, conversationId, parentRunId: createId("run") };
    const otherConversationContext = {
      ...context,
      conversationId: createId("conversation"),
      parentRunId: createId("run"),
    };
    const service = new ToolDiscoveryService(database, async () => [definition]);

    await service.search({ query: "write_report" }, firstRunContext);
    expect((await database.globalState.toArray()).map(({ key }) => key)).toEqual([
      `tool-discovery:${conversationId}`,
    ]);

    // Subsequent user turn in the same conversation on the same document does not need re-search.
    await expect(
      service.resolve({ name: "write_report", arguments: { content: "turn-2" } }, nextRunContext),
    ).resolves.toEqual({ name: "write_report", arguments: { content: "turn-2" } });

    // A different conversation or navigated document must still be rejected.
    await expect(
      service.resolve({ name: "write_report", arguments: {} }, otherConversationContext),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      service.resolve(
        { name: "write_report", arguments: {} },
        { ...nextRunContext, target: { ...nextRunContext.target, documentId: "doc-2" } },
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // Definition drift still invalidates the cached grant.
    const changed = new ToolDiscoveryService(database, async () => [
      { ...definition, description: "changed" },
    ]);
    await expect(
      changed.resolve({ name: "write_report", arguments: {} }, nextRunContext),
    ).rejects.toMatchObject({ code: "STALE_TOOL_DEFINITION" });
  });
  it("blocks non-main callers and recursive proxy discovery", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [
      { ...definition, name: "call_tool" },
    ]);
    await expect(
      service.search({ query: "call_tool" }, { ...context, source: "runtime" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await service.search({ query: "call_tool" }, context)).toMatchObject({ count: 0 });
  });
});

function toolNames(result: Record<string, unknown>): string[] {
  const tools = result.tools;
  if (!Array.isArray(tools)) throw new Error("search must return a tool array");
  return tools.map((tool: unknown) => {
    if (typeof tool !== "object" || tool === null || !("name" in tool))
      throw new Error("every discovered tool must carry a name");
    return String(tool.name);
  });
}

describe("ToolDiscoveryService query matching", () => {
  const cjkDefinition = ToolDefinitionSchema.parse({
    ...definition,
    name: "manage_reading_aids",
    description:
      "预检、批量应用和管理当前页面的持久化翻译/解释卡片。理解全文时必须先 preview_batch，再 apply_batch。",
  });
  const unrelatedDefinition = ToolDefinitionSchema.parse({
    ...definition,
    name: "run_js",
    description: "在已经授权的用户脚本容器里执行一段 JavaScript。",
  });
  const writeReport = ToolDefinitionSchema.parse({
    ...definition,
    name: "write_report",
    description: "Write a report to the workspace",
  });
  const writeOnlyDefinition = ToolDefinitionSchema.parse({
    ...definition,
    name: "save_document",
    description: "Write a document to disk",
  });

  it("matches a Chinese natural-language query against Chinese tool descriptions", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [
      unrelatedDefinition,
      cjkDefinition,
    ]);
    const result = await service.search({ query: "翻译网页" }, context);
    expect(result).toMatchObject({ matched: true });
    expect(toolNames(result)).toContain("manage_reading_aids");
  });

  it("lists unmatched Chinese candidates without granting them until an exact search", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [
      cjkDefinition,
      unrelatedDefinition,
    ]);
    const result = await service.search({ query: "量子纠缠实验" }, context);
    const tools = toolNames(result);
    expect(result).toMatchObject({ matched: false });
    expect(tools.length).toBeGreaterThan(0);
    // Unmatched relaxed candidate list should omit bulky parameters schemas until exact search.
    for (const entry of result.tools as Array<Record<string, unknown>>) {
      expect("parameters" in entry).toBe(false);
    }
    for (const tool of tools)
      await expect(service.resolve({ name: tool, arguments: {} }, context)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
    const selected = tools[0];
    await service.search({ query: selected }, context);
    await expect(service.resolve({ name: selected, arguments: {} }, context)).resolves.toEqual({
      name: selected,
      arguments: {},
    });
  });

  it("keeps an exact tool name ahead of a longer name that contains it", async () => {
    const { database, context } = fixture();
    const longer = ToolDefinitionSchema.parse({
      ...definition,
      name: "alpha_write_report",
      description: "Write a report then annotate it",
    });
    const service = new ToolDiscoveryService(database, async () => [longer, writeReport]);
    const result = await service.search({ query: "write_report" }, context);
    expect(toolNames(result)[0]).toBe("write_report");
  });

  it("keeps multi-word English queries conjunctive", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [
      writeReport,
      writeOnlyDefinition,
    ]);
    const result = await service.search({ query: "write report" }, context);
    expect(toolNames(result)).toEqual(["write_report"]);
  });

  it("matches exact tool names embedded in multi-word English queries and flags repeat searches", async () => {
    const { database, context } = fixture();
    const callScript = ToolDefinitionSchema.parse({
      ...definition,
      name: "call_script",
      description: "主Agent按需调用已保存的callable函数。",
    });
    const service = new ToolDiscoveryService(database, async () => [
      callScript,
      unrelatedDefinition,
      writeReport,
    ]);
    const first = await service.search(
      { query: "call_script execute javascript in page async" },
      context,
    );
    expect(first).toMatchObject({ matched: true });
    expect(toolNames(first)).toEqual(["call_script"]);

    const second = await service.search({ query: "call_script" }, context);
    expect(second).toMatchObject({
      matched: true,
      alreadyDiscovered: true,
      instruction: expect.stringContaining("无需重复 search_tools"),
    });

    const englishQuery = await service.search(
      { query: "execute javascript evaluate on page DOM" },
      context,
    );
    expect(englishQuery).toMatchObject({ matched: true });
    expect(toolNames(englishQuery)).toContain("run_js");
  });
  it("keeps two space-separated Chinese words conjunctive", async () => {
    const { database, context } = fixture();
    const translateOnly = ToolDefinitionSchema.parse({
      ...definition,
      name: "translate_page",
      description: "把当前页面正文翻译成中文",
    });
    const authorizeOnly = ToolDefinitionSchema.parse({
      ...definition,
      name: "manage_scripts",
      description: "管理用户脚本授权",
    });
    const both = ToolDefinitionSchema.parse({
      ...definition,
      name: "authorize_translation",
      description: "为当前页面授权后翻译正文",
    });
    const service = new ToolDiscoveryService(database, async () => [
      translateOnly,
      authorizeOnly,
      both,
    ]);
    const result = await service.search({ query: "翻译 授权" }, context);
    // 三个候选各自只命中一个片段、只有 both 两个都命中：组间必须 every。
    // 退化成「任一片段命中」会把三条一起返回，这条断言就会失败。
    expect(toolNames(result)).toEqual(["authorize_translation"]);
  });

  it("still answers an unmatched Latin query with an empty list", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [
      cjkDefinition,
      unrelatedDefinition,
    ]);
    // 纯拉丁词查询是工具名精确检索，兜底不该触发，否则模型会以为乱写的名字也存在。
    expect(await service.search({ query: "techb_echo" }, context)).toMatchObject({
      count: 0,
      matched: true,
    });
  });
});
