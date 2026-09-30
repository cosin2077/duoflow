import "fake-indexeddb/auto";

import { ConversationIdSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { MemoryService } from "./memory";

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
});
