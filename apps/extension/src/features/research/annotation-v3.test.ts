import "fake-indexeddb/auto";

import {
  AnnotationRecordSchema,
  createId,
  PageAnnotationRecordSchema,
} from "@web-assist/contracts";
import Dexie from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { PageAnnotationRenderer } from "./annotation-renderer";
import { PageAnnotationRepository, PageAnnotationService } from "./annotation-v3";
import { appendSafeMarkdown } from "./safe-markdown";

const databases: WebAssistDatabase[] = [];

function createDatabase(name = `annotation-v3-${crypto.randomUUID()}`) {
  const database = new WebAssistDatabase(name);
  databases.push(database);
  return database;
}

const context = {
  pageUrl: "https://example.test/article#section",
  ownerConvId: "conversation-1",
  documentId: "document-1",
  source: "agent" as const,
};

function createChange(itemId = "create-1") {
  return {
    itemId,
    op: "create" as const,
    target: { kind: "text" as const, anchor: { exact: "Example" } },
    presentation: { style: "highlight" as const, color: "yellow" as const },
    purpose: "research",
  };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
  document.body.replaceChildren();
});

describe("PageAnnotationService", () => {
  it("previews, atomically applies, and idempotently replays a frozen plan", async () => {
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => 10),
      () => 10,
    );
    const preview = await service.previewBatch({
      changes: [createChange()],
      requestKey: "request-1",
      context,
    });

    const committed = await service.applyBatch({ planRef: preview.planRef, context });
    const replayed = await service.applyBatch({ planRef: preview.planRef, context });

    expect(committed).toMatchObject({
      ok: true,
      status: "committed",
      saved: true,
      storage: "committed",
      counts: { created: 1, updated: 0, deleted: 0, skipped: 0 },
    });
    expect(replayed).toMatchObject({ operationId: committed.operationId, replayed: true });
    expect(await database.pageAnnotations.count()).toBe(1);
    expect(await database.annotationOperations.count()).toBe(1);
  });

  it("verifies typed target references against stored annotation targets", async () => {
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => 10),
      () => 10,
    );
    const created = await service.applyBatch({
      changes: [createChange()],
      requestKey: "verify-request",
      context,
    });
    const id = created.items[0]?.id;
    if (id === undefined) throw new Error("create operation did not return an annotation id");
    await expect(
      service.verify({
        ids: [id],
        expectedTargetRefs: [{ textRef: "text-1" }],
        pageUrl: context.pageUrl,
      }),
    ).resolves.toMatchObject({ verified: true, items: [{ targetMatched: true }] });
    await expect(
      service.verify({
        ids: [id],
        expectedTargetRefs: [{ elementRef: "element-1" }],
        pageUrl: context.pageUrl,
      }),
    ).resolves.toMatchObject({ verified: false, items: [{ targetMatched: false }] });
  });

  it("rejects requestKey reuse and stale revisions without changing stored records", async () => {
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => 20),
      () => 20,
    );
    const created = await service.applyBatch({
      changes: [createChange()],
      requestKey: "request-1",
      context,
    });
    const id = created.items[0]?.id;
    if (id === undefined) throw new Error("create operation did not return an annotation id");

    await expect(
      service.applyBatch({
        changes: [createChange("different")],
        requestKey: "request-1",
        context,
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    await expect(
      service.applyBatch({
        changes: [
          {
            itemId: "stale-update",
            op: "update",
            id,
            expectedRevision: 2,
            patch: { purpose: "changed" },
          },
        ],
        requestKey: "request-2",
        context,
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect((await database.pageAnnotations.get(id))?.revision).toBe(1);
  });

  it("commits ready items only and reports skipped conflicts", async () => {
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => 30),
      () => 30,
    );
    const first = await service.applyBatch({
      changes: [createChange()],
      requestKey: "request-1",
      context,
    });
    const id = first.items[0]?.id;
    if (id === undefined) throw new Error("create operation did not return an annotation id");

    const result = await service.applyBatch({
      changes: [
        {
          itemId: "stale-update",
          op: "update",
          id,
          expectedRevision: 2,
          patch: { purpose: "changed" },
        },
        createChange("ready-create"),
      ],
      requestKey: "request-2",
      failureMode: "ready_only",
      context,
    });

    expect(result).toMatchObject({
      status: "partially_committed",
      counts: { created: 1, updated: 0, deleted: 0, skipped: 1 },
      skippedItems: [{ itemId: "stale-update", code: "revision_conflict" }],
    });
    expect(await database.pageAnnotations.count()).toBe(2);
  });

  it("undoes only unchanged operation revisions and rejects a later edit", async () => {
    let timestamp = 40;
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => timestamp),
      () => timestamp,
    );
    const created = await service.applyBatch({
      changes: [createChange()],
      requestKey: "request-create",
      context,
    });
    const id = created.items[0]?.id;
    if (id === undefined) throw new Error("create operation did not return an annotation id");
    timestamp = 41;
    await service.applyBatch({
      changes: [
        {
          itemId: "update-1",
          op: "update",
          id,
          expectedRevision: 1,
          patch: { purpose: "changed" },
        },
      ],
      requestKey: "request-update",
      context,
    });

    await expect(service.undo({ operationId: created.operationId, context })).rejects.toMatchObject(
      { code: "REVISION_CONFLICT" },
    );
    expect((await database.pageAnnotations.get(id))?.purpose).toBe("changed");
  });

  it("creates an idempotent inverse operation when undo succeeds", async () => {
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => 42),
      () => 42,
    );
    const created = await service.applyBatch({
      changes: [createChange()],
      requestKey: "request-create",
      context,
    });

    const undone = await service.undo({ operationId: created.operationId, context });
    const replayed = await service.undo({ operationId: created.operationId, context });
    const createdId = created.items[0]?.id;
    if (createdId === undefined)
      throw new Error("create operation did not return an annotation id");

    expect(undone).toMatchObject({ status: "undone", counts: { skipped: 0 } });
    expect(replayed).toMatchObject({
      status: "undone",
      operationId: undone.operationId,
      replayed: true,
    });
    expect((await database.pageAnnotations.get(createdId))?.tombstone).toBe(true);
  });

  it("imports legacy annotation rows once into the V3 authority table", async () => {
    const database = createDatabase();
    const legacy = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: "https://example.test/article",
      anchor: { exact: "Example", prefix: "", suffix: "", start: 0, end: 7 },
      color: "red",
      note: "legacy note",
      createdAt: 1,
      updatedAt: 2,
    });
    await database.annotations.put(legacy);
    const repository = new PageAnnotationRepository(database);

    const first = await repository.list({ pageUrl: context.pageUrl });
    const second = await repository.list({ pageUrl: context.pageUrl });

    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({
      schemaVersion: 3,
      id: legacy.id,
      presentation: { style: "note", color: "auto" },
      content: { sections: [{ markdown: "legacy note" }] },
      provenance: { source: "legacy", importedFrom: "annotations" },
    });
    expect(second.items).toHaveLength(1);
    expect(await database.pageAnnotations.count()).toBe(1);
  });

  it("migrates legacy rows while upgrading the shared database to version 20", async () => {
    const name = `annotation-v3-migration-${crypto.randomUUID()}`;
    const legacyDatabase = new Dexie(name);
    legacyDatabase.version(19).stores({ annotations: "id,pageKey,updatedAt" });
    const legacy = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: "https://example.test/article",
      anchor: { exact: "Example", prefix: "", suffix: "", start: 0, end: 7 },
      color: "green",
      createdAt: 1,
      updatedAt: 2,
    });
    await legacyDatabase.table("annotations").put(legacy);
    legacyDatabase.close();

    const database = createDatabase(name);
    await database.open();

    expect(await database.pageAnnotations.get(legacy.id)).toMatchObject({
      schemaVersion: 3,
      id: legacy.id,
      presentation: { style: "highlight", color: "green" },
      revision: 1,
      provenance: { source: "legacy", importedFrom: "annotations" },
    });
  });

  it("renders text and element targets in Light DOM and restores the host DOM", async () => {
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => 50),
      () => 50,
    );
    document.body.innerHTML =
      '<main><p>Example paragraph</p><aside id="target">Card</aside></main>';
    await service.applyBatch({
      changes: [
        createChange("text"),
        {
          itemId: "element",
          op: "create",
          target: { kind: "element", selectorHint: "#target", fingerprint: "card-v1" },
          presentation: { style: "outline", color: "blue" },
        },
      ],
      requestKey: "render-request",
      context,
    });
    const records = (await service.list({ pageUrl: context.pageUrl })).items;
    const renderer = new PageAnnotationRenderer();

    expect(renderer.render(records, document.body)).toEqual([
      expect.objectContaining({ status: "rendered" }),
      expect.objectContaining({ status: "rendered" }),
    ]);
    expect(document.querySelector("mark[data-web-assist-annotation-v3]")).not.toBeNull();
    expect(document.querySelector<HTMLElement>("#target")?.style.outline).toContain("2px");

    renderer.clear();
    expect(document.querySelector("mark[data-web-assist-annotation-v3]")).toBeNull();
    expect(document.querySelector<HTMLElement>("#target")?.style.outline).toBe("");
  });

  it("opens a grouped detail card and retries eligible records one at a time", async () => {
    document.body.innerHTML = "<article>First target and second target</article>";
    const first = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/article",
      target: { kind: "text", anchor: { exact: "First target" } },
      presentation: { style: "underline", color: "auto" },
      content: { title: "第一段", sections: [{ title: "译文", markdown: "旧译文一" }] },
      purpose: "translation",
      groupId: "selection-group",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "translation", sourceConvId: "page-ui" },
      tombstone: false,
    });
    const second = PageAnnotationRecordSchema.parse({
      ...first,
      id: createId("annotation"),
      target: { kind: "text", anchor: { exact: "second target" } },
      content: { title: "第二段", sections: [{ title: "译文", markdown: "旧译文二" }] },
    });
    const retry = vi
      .fn()
      .mockResolvedValueOnce({
        ...first,
        revision: 2,
        content: { sections: [{ title: "译文", markdown: "新译文一" }] },
      })
      .mockRejectedValueOnce(new Error("revision changed"));
    const renderer = new PageAnnotationRenderer(retry, document, false);

    renderer.render([first, second], document.body);
    document
      .querySelector<HTMLElement>(`mark[data-web-assist-annotation-v3="${first.id}"]`)
      ?.click();

    const host = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
    expect(host?.shadowRoot?.textContent).toContain("第一段");
    expect(host?.shadowRoot?.textContent).toContain("第二段");
    expect(host?.shadowRoot?.textContent).toContain("旧译文一");

    const retryGroup = [...(host?.shadowRoot?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "重试同组翻译",
    );
    retryGroup?.click();
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(2));

    expect(retry.mock.calls.map(([record]) => record.id)).toEqual([first.id, second.id]);
    expect(host?.shadowRoot?.textContent).toContain("新译文一");
    expect(host?.shadowRoot?.textContent).toContain("旧译文二");
    expect(host?.shadowRoot?.textContent).toContain("revision changed");

    renderer.clear();
    expect(document.querySelector("[data-web-assist-annotation-card]")).toBeNull();
    expect(document.body.textContent).toContain("First target and second target");
  });

  it("renders safe Markdown formatting and treats raw HTML and unsafe links as text", () => {
    const container = document.createElement("div");
    appendSafeMarkdown(
      container,
      "## **标题**\n\n- `code` and **strong**\n- [安全链接](https://example.test/path)\n\n[危险链接](javascript:alert(1))\n<img src=x onerror=alert(1)>",
    );

    expect(container.querySelector("h2 strong")?.textContent).toBe("标题");
    expect(container.querySelector("li code")?.textContent).toBe("code");
    expect(container.querySelector("li strong")?.textContent).toBe("strong");
    expect(
      container.querySelector<HTMLAnchorElement>('a[href="https://example.test/path"]')?.rel,
    ).toBe("noopener noreferrer");
    expect(container.querySelector("a[href^='javascript:']")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("危险链接");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});
