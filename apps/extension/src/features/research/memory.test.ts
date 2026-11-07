import "fake-indexeddb/auto";

import { ConversationIdSchema, createId, MemoryEntrySchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { MEMORY_SCOPE_MAX_CHARS, MemoryService } from "./memory";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function createService() {
  const database = new WebAssistDatabase(`memory-${crypto.randomUUID()}`);
  databases.push(database);
  return { database, service: new MemoryService(database, () => 10) };
}

describe("structured Agent memory", () => {
  it("searches metadata and content within the active global and current site scope", async () => {
    const { service } = createService();
    const sourceConversationId = ConversationIdSchema.parse(`conversation_${crypto.randomUUID()}`);
    const global = await service.remember({
      scope: "global",
      content: "跨站可靠流程：先检查用户要求",
      provenance: "user-request",
      sourceConversationId,
    });
    const site = await service.remember({
      scope: "site",
      site: "docs.example.test",
      content: "页面流程：先打开文档索引",
      provenance: "user-request",
    });

    expect(global).toMatchObject({
      title: "跨站可靠流程：先检查用户要求",
      active: true,
      revision: 1,
      sourceConversationId,
    });
    const matches = await service.search("https://docs.example.test/article", "可靠流程");
    expect(matches[0]).toMatchObject({
      id: global.id,
      title: global.title,
      preview: global.content,
      sourceConversationId,
    });
    await expect(service.get(site.id, "https://other.example.test/")).resolves.toBeUndefined();
    await expect(service.get(site.id, "https://docs.example.test/")).resolves.toMatchObject({
      id: site.id,
    });
  });

  it("updates metadata with revision checks and removes inactive entries from retrieval", async () => {
    const { service } = createService();
    const memory = await service.remember({
      scope: "site",
      site: "docs.example.test",
      content: "旧标题：应当可停用",
      provenance: "test",
    });
    await expect(
      service.updateMetadata(memory.id, "https://docs.example.test/", {
        title: "更新后的标题",
        expectedRevision: 1,
      }),
    ).resolves.toMatchObject({
      ok: true,
      record: { title: "更新后的标题", revision: 2 },
    });
    await expect(
      service.updateMetadata(memory.id, "https://docs.example.test/", {
        active: false,
        expectedRevision: 1,
      }),
    ).resolves.toEqual({ ok: false, code: "memory_conflict", revision: 2 });
    await expect(
      service.updateMetadata(memory.id, "https://docs.example.test/", {
        active: false,
        expectedRevision: 2,
      }),
    ).resolves.toMatchObject({ ok: true, record: { active: false, revision: 3 } });
    await expect(service.relevantTo("https://docs.example.test/")).resolves.toEqual([]);
    await expect(service.search("https://docs.example.test/", "更新后的标题")).resolves.toEqual([]);
    await expect(
      service.updateMetadata(memory.id, "https://docs.example.test/", {
        active: true,
        expectedRevision: 3,
      }),
    ).resolves.toMatchObject({ ok: true, record: { active: true, revision: 4 } });
    await expect(service.search("https://docs.example.test/", "更新后的标题")).resolves.toEqual([
      expect.objectContaining({ id: memory.id, title: "更新后的标题" }),
    ]);
  });

  it("recompacts concurrent cross-instance appends before committing the scope budget", async () => {
    const { database } = createService();
    const firstService = new MemoryService(database, () => 10);
    const secondService = new MemoryService(database, () => 10);
    const barrier = Promise.withResolvers<void>();
    let arrivals = 0;
    const beforeWrite = async () => {
      if (arrivals >= 2) return;
      arrivals += 1;
      if (arrivals === 2) barrier.resolve();
      await barrier.promise;
    };

    const writes = await Promise.allSettled([
      firstService.remember(
        { scope: "global", content: `old fact. ${"A".repeat(2_000)}`, provenance: "fixture" },
        { beforeWrite },
      ),
      secondService.remember(
        { scope: "global", content: `new fact. ${"B".repeat(2_000)}`, provenance: "fixture" },
        { beforeWrite },
      ),
    ]);

    expect(writes.every(({ status }) => status === "fulfilled")).toBe(true);
    const active = (await database.memories.toArray()).filter((entry) => entry.active !== false);
    expect(
      active.reduce((total, entry) => total + entry.content.length, Math.max(0, active.length - 1)),
    ).toBeLessThanOrEqual(MEMORY_SCOPE_MAX_CHARS);
    const activeText = active.map(({ content }) => content).join("\n");
    expect(activeText).toContain("old fact.");
    expect(activeText).toContain("new fact.");
  });

  it("uses a bounded fallback summary when the configured summarizer fails", async () => {
    const { database } = createService();
    const summarize = async () => {
      throw new Error("fixture summary failure");
    };
    const service = new MemoryService(database, () => 10, summarize);
    await service.remember({
      scope: "global",
      content: `old fact. ${"A".repeat(2_000)}`,
      provenance: "fixture",
    });
    await service.remember({
      scope: "global",
      content: `new fact. ${"B".repeat(2_000)}`,
      provenance: "fixture",
    });

    const active = await service.relevantTo("https://example.test/");
    const activeText = active.map(({ content }) => content).join("\n");
    expect(activeText).toContain("[旧记忆总结]");
    expect(activeText).toContain("old fact.");
    expect(activeText).toContain("new fact.");
    expect(
      active.reduce((total, entry) => total + entry.content.length, Math.max(0, active.length - 1)),
    ).toBeLessThanOrEqual(MEMORY_SCOPE_MAX_CHARS);
  });

  it("does not commit an append when compaction is aborted", async () => {
    const { database, service: existingService } = createService();
    await existingService.remember({
      scope: "global",
      content: `old fact. ${"A".repeat(2_000)}`,
      provenance: "fixture",
    });
    const started = Promise.withResolvers<void>();
    const service = new MemoryService(
      database,
      () => 10,
      async () => {
        started.resolve();
        return new Promise<string | null>(() => undefined);
      },
    );
    const controller = new AbortController();
    const pending = service.remember(
      { scope: "global", content: `new fact. ${"B".repeat(2_000)}`, provenance: "fixture" },
      { signal: controller.signal },
    );

    await started.promise;
    controller.abort(new Error("fixture memory append stopped"));
    await expect(pending).rejects.toThrow("fixture memory append stopped");
    await expect(database.memories.toArray()).resolves.toMatchObject([
      expect.objectContaining({ content: `old fact. ${"A".repeat(2_000)}` }),
    ]);
  });

  it("returns a revision conflict after three concurrent scope changes", async () => {
    const { database } = createService();
    const service = new MemoryService(database, () => 10);
    const competingService = new MemoryService(database, () => 10);
    let competitorCount = 0;

    await expect(
      service.remember(
        { scope: "global", content: "target fact", provenance: "fixture" },
        {
          beforeWrite: async () => {
            if (competitorCount < 3) {
              competitorCount += 1;
              await competingService.remember({
                scope: "global",
                content: `competing fact ${competitorCount}`,
                provenance: "fixture",
              });
            }
          },
        },
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(competitorCount).toBe(3);
    const contents = (await database.memories.toArray()).map(({ content }) => content);
    expect(contents).toContain("competing fact 1");
    expect(contents).toContain("competing fact 2");
    expect(contents).toContain("competing fact 3");
    expect(contents).not.toContain("target fact");
  });

  it("does not overwrite a newer scope snapshot after compaction", async () => {
    const { database } = createService();
    const original = MemoryEntrySchema.parse({
      id: createId("memory"),
      scope: "global",
      content: `original fact. ${"A".repeat(1_000)}`,
      provenance: "fixture",
      active: true,
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    const other = MemoryEntrySchema.parse({
      id: createId("memory"),
      scope: "global",
      content: `other fact. ${"C".repeat(2_000)}`,
      provenance: "fixture",
      active: true,
      revision: 1,
      createdAt: 2,
      updatedAt: 2,
    });
    await database.memories.bulkPut([original, other]);
    const summarizeStarted = Promise.withResolvers<void>();
    const finishSummary = Promise.withResolvers<string | null>();
    const updating = new MemoryService(
      database,
      () => 10,
      async () => {
        summarizeStarted.resolve();
        return finishSummary.promise;
      },
    );
    const competing = new MemoryService(database, () => 20);
    const updatedContent = `updated fact. ${"B".repeat(2_000)}`;
    const update = updating.update(original.id, updatedContent);

    await summarizeStarted.promise;
    await competing.remember({ scope: "global", content: "competing fact", provenance: "fixture" });
    finishSummary.resolve("summary");

    await expect(update).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    const contents = (await database.memories.toArray()).map(({ content }) => content);
    expect(contents).toContain(original.content);
    expect(contents).toContain(other.content);
    expect(contents).toContain("competing fact");
    expect(contents).not.toContain(updatedContent);
  });
});
