import "fake-indexeddb/auto";

import {
  AnnotationIdSchema,
  AnnotationRecordSchema,
  createId,
  type PageAnnotationRecord,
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
  vi.useRealTimers();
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

  it("rolls back a cancelled transactional write and recovers with the same request key", async () => {
    const database = createDatabase();
    const committed = vi.fn(async () => undefined);
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database),
      Date.now,
      committed,
    );
    const controller = new AbortController();
    const reason = new DOMException("Cancelled during write", "AbortError");
    const abortOnCreate = () => {
      controller.abort(reason);
    };
    database.pageAnnotations.hook("creating").subscribe(abortOnCreate);

    try {
      await expect(
        service.applyBatch({
          changes: [createChange()],
          requestKey: "cancelled-write-recovery",
          context: { ...context, signal: controller.signal },
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      database.pageAnnotations.hook("creating").unsubscribe(abortOnCreate);
    }

    expect(await database.pageAnnotations.count()).toBe(0);
    expect(await database.annotationOperations.count()).toBe(0);
    expect(committed).not.toHaveBeenCalled();

    const recovered = await service.applyBatch({
      changes: [createChange()],
      requestKey: "cancelled-write-recovery",
      context,
    });
    expect(recovered).toMatchObject({ saved: true, status: "committed" });
    expect(recovered).not.toHaveProperty("replayed");
    expect(await database.pageAnnotations.count()).toBe(1);
    expect(await database.annotationOperations.count()).toBe(1);
    expect(committed).toHaveBeenCalledOnce();
  });

  it("rolls back a storage failure before publishing and allows a same-key retry", async () => {
    const database = createDatabase();
    const committed = vi.fn(async () => undefined);
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database),
      Date.now,
      committed,
    );
    const operationAdd = vi
      .spyOn(database.annotationOperations, "add")
      .mockRejectedValueOnce(new DOMException("Storage quota", "QuotaExceededError"));

    await expect(
      service.applyBatch({
        changes: [createChange()],
        requestKey: "storage-failure-recovery",
        context,
      }),
    ).rejects.toThrow("Storage quota");
    operationAdd.mockRestore();

    expect(await database.pageAnnotations.count()).toBe(0);
    expect(await database.annotationOperations.count()).toBe(0);
    expect(committed).not.toHaveBeenCalled();

    const recovered = await service.applyBatch({
      changes: [createChange()],
      requestKey: "storage-failure-recovery",
      context,
    });
    expect(recovered).toMatchObject({ saved: true, status: "committed" });
    expect(recovered).not.toHaveProperty("replayed", true);
    expect(await database.pageAnnotations.count()).toBe(1);
    expect(await database.annotationOperations.count()).toBe(1);
    expect(committed).toHaveBeenCalledOnce();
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
    expect(undone.counts.deleted).toBe(1);
    expect(replayed).toMatchObject({
      status: "undone",
      operationId: undone.operationId,
      replayed: true,
    });
    expect((await database.pageAnnotations.get(createdId))?.tombstone).toBe(true);
  });

  it("keeps inverse operations inside the per-page operation retention limit", async () => {
    const database = createDatabase();
    const repository = new PageAnnotationRepository(database, () => 43);
    const operationIds: string[] = [];

    for (let index = 0; index < 20; index += 1) {
      const result = await repository.commit({
        requestKey: `retention-${index}`,
        requestHash: `retention-hash-${index}`,
        changes: [createChange(`retention-item-${index}`)],
        failureMode: "all_or_nothing",
        context,
      });
      operationIds.push(result.operationId);
    }

    expect(await database.annotationOperations.count()).toBe(20);
    const oldestOperationId = operationIds[0];
    if (!oldestOperationId) throw new Error("oldest operation id missing");
    const undone = await repository.undo({ operationId: oldestOperationId, context });
    const replayed = await repository.undo({ operationId: oldestOperationId, context });

    expect(await database.annotationOperations.count()).toBe(20);
    expect(replayed).toMatchObject({ operationId: undone.operationId, replayed: true });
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

  it("lists annotations by oldest update first with a stable id tie-breaker", async () => {
    const database = createDatabase();
    const repository = new PageAnnotationRepository(database);
    const makeRecord = (id: string, updatedAt: number) =>
      PageAnnotationRecordSchema.parse({
        schemaVersion: 3,
        id,
        pageKey: "https://example.test/article",
        target: { kind: "text", anchor: { exact: id } },
        presentation: { style: "highlight", color: "yellow" },
        revision: 1,
        createdAt: 1,
        updatedAt,
        provenance: { source: "user" },
        tombstone: false,
      });
    const id1 = AnnotationIdSchema.parse("annotation_00000000-0000-4000-8000-000000000001");
    const id2 = AnnotationIdSchema.parse("annotation_00000000-0000-4000-8000-000000000002");
    const id3 = AnnotationIdSchema.parse("annotation_00000000-0000-4000-8000-000000000003");
    await database.pageAnnotations.bulkPut([
      makeRecord(id1, 10),
      makeRecord(id2, 10),
      makeRecord(id3, 20),
    ]);

    const firstPage = await repository.list({ pageUrl: context.pageUrl, limit: 2 });

    expect(firstPage.items.map(({ id }) => id)).toEqual([id1, id2]);
    expect(firstPage.items.map(({ updatedAt }) => updatedAt)).toEqual([10, 10]);
    const cursor = firstPage.nextCursor;
    expect(cursor).toBeTruthy();
    if (!cursor) throw new Error("annotation page should have a continuation cursor");
    const last = await repository.list({
      pageUrl: context.pageUrl,
      limit: 2,
      cursor,
    });
    expect(last.items.map(({ id }) => id)).toEqual([id3]);
    expect(last.nextCursor).toBeNull();

    await expect(
      repository.list({ pageUrl: context.pageUrl, limit: 2, cursor, includeTombstones: true }),
    ).rejects.toMatchObject({ code: "STALE_CURSOR", message: "Annotation cursor is stale" });

    const third = await database.pageAnnotations.get(id3);
    if (!third) throw new Error("third annotation is missing");
    await database.pageAnnotations.put({ ...third, revision: 2, updatedAt: 30 });
    await expect(
      repository.list({ pageUrl: context.pageUrl, limit: 2, cursor }),
    ).rejects.toMatchObject({ code: "STALE_CURSOR", message: "Annotation cursor is stale" });
    await expect(
      repository.list({ pageUrl: context.pageUrl, cursor: "not-a-cursor" }),
    ).rejects.toMatchObject({
      code: "INVALID_MESSAGE",
      message: "Annotation cursor is invalid",
    });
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

  it("switches the existing click target between mark and native highlight paint", () => {
    document.body.innerHTML = "<article>Example text</article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "Example text" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "highlight",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal("CSS", { highlights });
    vi.stubGlobal(
      "Highlight",
      class extends Set<Range> {
        constructor(...ranges: Range[]) {
          super(ranges);
        }
      },
    );
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    try {
      renderer.render([record], document.body);
      const mark = document.querySelector<HTMLElement>("mark[data-web-assist-annotation-v3]");
      if (!mark) throw new Error("annotation mark not rendered");
      expect(mark.style.backgroundColor).toBe("rgba(250, 204, 21, 0.38)");

      renderer.setHighlightEngine("highlight");
      expect(mark.style.backgroundColor).toBe("transparent");
      expect(document.querySelectorAll("mark")).toHaveLength(1);
      expect([...(highlights.get("web-assist-yellow") ?? [])].map(String)).toEqual([
        "Example text",
      ]);
      mark.click();
      expect(document.querySelector<HTMLElement>("[data-web-assist-annotation-card]")?.hidden).toBe(
        false,
      );

      renderer.setHighlightEngine("mark");
      expect(mark.isConnected).toBe(true);
      expect(mark.style.backgroundColor).toBe("rgba(250, 204, 21, 0.38)");
      expect(highlights.size).toBe(0);

      renderer.setHighlightEngine("highlight");
      renderer.clear();
      expect(highlights.size).toBe(0);
      expect(document.querySelector("mark")).toBeNull();

      vi.stubGlobal("Highlight", undefined);
      renderer.render([record], document.body);
      expect(document.querySelector<HTMLElement>("mark")?.style.backgroundColor).toBe(
        "rgba(250, 204, 21, 0.38)",
      );
      expect(highlights.size).toBe(0);
    } finally {
      renderer.clear();
      vi.unstubAllGlobals();
    }
  });

  it("restores normalized quote anchors across host whitespace changes", () => {
    document.body.innerHTML = "<article><p>Hello\n  world</p></article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/article",
      target: { kind: "text", anchor: { exact: "Hello world" } },
      presentation: { style: "highlight", color: "yellow" },
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);

    expect(renderer.render([record], document.body)).toEqual([
      expect.objectContaining({ id: record.id, status: "rendered" }),
    ]);
    expect(document.querySelector("mark[data-web-assist-annotation-v3]")?.textContent).toBe(
      "Hello\n  world",
    );

    renderer.clear();
  });

  it("reconciles rendered annotations after a host replaces their DOM nodes", async () => {
    const database = createDatabase();
    const service = new PageAnnotationService(
      new PageAnnotationRepository(database, () => 60),
      () => 60,
    );
    document.body.innerHTML = "<article><p>Stable target text.</p></article>";
    await service.applyBatch({
      changes: [
        {
          ...createChange("automatic-render-recovery"),
          target: { kind: "text", anchor: { exact: "Stable target" } },
        },
      ],
      requestKey: "automatic-render-recovery",
      context,
    });
    const records = (await service.list({ pageUrl: context.pageUrl })).items;
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    renderer.render(records, document.body);
    const mark = document.querySelector<HTMLElement>("mark[data-web-assist-annotation-v3]");
    expect(mark).not.toBeNull();

    mark?.replaceWith(...mark.childNodes);
    await new Promise((resolve) => window.setTimeout(resolve, 220));

    expect(document.querySelector("mark[data-web-assist-annotation-v3]")?.textContent).toBe(
      "Stable target",
    );
    renderer.clear();
  });

  it("recovers an unresolved annotation after the page adds its text inside a large text node", async () => {
    const largeText = document.createTextNode("unrelated page content ".repeat(40_000));
    document.body.replaceChildren(largeText);
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "late-loaded target" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "research",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "agent", sourceConvId: context.ownerConvId },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);

    expect(renderer.render([record], document.body)).toEqual([
      expect.objectContaining({ status: "unresolved" }),
    ]);
    largeText.textContent += " late-loaded target";
    await new Promise((resolve) => window.setTimeout(resolve, 220));

    expect(
      document.querySelector<HTMLElement>(`mark[data-web-assist-annotation-v3="${record.id}"]`)
        ?.textContent,
    ).toBe("late-loaded target");
    renderer.clear();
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

  it("retries every eligible member when an individual grouped reading aid is retried", async () => {
    document.body.innerHTML = "<article>First target, second target, third target</article>";
    const first = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/article",
      target: { kind: "text", anchor: { exact: "First target" } },
      presentation: { style: "underline", color: "auto" },
      content: { sections: [{ title: "译文", markdown: "旧译文一" }] },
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
    });
    const third = PageAnnotationRecordSchema.parse({
      ...first,
      id: createId("annotation"),
      target: { kind: "text", anchor: { exact: "third target" } },
    });
    const note = PageAnnotationRecordSchema.parse({
      ...first,
      id: createId("annotation"),
      target: { kind: "text", anchor: { exact: "First target" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "research",
    });
    const retry = vi.fn(async (record: PageAnnotationRecord) => {
      if (record.id === second.id) throw new Error("temporary provider failure");
      return { ...record, revision: record.revision + 1 };
    });
    const renderer = new PageAnnotationRenderer(retry, document, false);

    renderer.render([first, second, third, note], document.body);
    document
      .querySelector<HTMLElement>(`mark[data-web-assist-annotation-v3="${first.id}"]`)
      ?.click();

    const host = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
    host?.shadowRoot
      ?.querySelector<HTMLButtonElement>(`[data-retry-annotation="${first.id}"]`)
      ?.click();

    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(3));
    expect(retry.mock.calls.map(([record]) => record.id)).toEqual([first.id, second.id, third.id]);
    expect(host?.shadowRoot?.textContent).toContain("temporary provider failure");
    expect(host?.shadowRoot?.textContent).toContain("已更新");

    renderer.clear();
  });

  it("applies a chosen color to an annotation group from the detail card", async () => {
    document.body.innerHTML = "<article>Color this text</article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "Color this text" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "research",
      groupId: "color-group",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "agent", sourceConvId: context.ownerConvId },
      tombstone: false,
    });
    const mutate = vi.fn(
      async (
        records: readonly PageAnnotationRecord[],
        action: "note" | "removeNote" | "color" | "delete",
        value?: string,
      ) =>
        action === "color" && value === "green"
          ? records.map((item) => ({
              ...item,
              revision: item.revision + 1,
              presentation: { ...item.presentation, color: "green" as const },
            }))
          : [...records],
    );
    const renderer = new PageAnnotationRenderer(undefined, document, false, mutate);
    renderer.render([record], document.body);
    document
      .querySelector<HTMLElement>(`mark[data-web-assist-annotation-v3="${record.id}"]`)
      ?.click();
    const card = document.querySelector<HTMLElement>(
      "[data-web-assist-annotation-card]",
    )?.shadowRoot;
    card?.querySelector<HTMLButtonElement>('[data-annotation-color="green"]')?.click();

    await vi.waitFor(() => expect(mutate).toHaveBeenCalledWith([record], "color", "green"));
    renderer.clear();
  });

  it("removes an annotation note while retaining its highlight", async () => {
    document.body.innerHTML = "<article>Keep this highlight</article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "Keep this highlight" } },
      presentation: { style: "note", color: "blue" },
      content: { sections: [{ title: "注释", markdown: "remove this note" }] },
      purpose: "note",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const updated = PageAnnotationRecordSchema.parse({
      ...record,
      presentation: { style: "highlight", color: "blue" },
      content: undefined,
      purpose: undefined,
      revision: 2,
      updatedAt: 2,
    });
    const mutate = vi.fn(
      async (
        _records: readonly PageAnnotationRecord[],
        action: "note" | "removeNote" | "color" | "delete",
      ) => (action === "removeNote" ? [updated] : []),
    );
    const renderer = new PageAnnotationRenderer(undefined, document, false, mutate);
    renderer.render([record], document.body);
    document
      .querySelector<HTMLElement>(`mark[data-web-assist-annotation-v3="${record.id}"]`)
      ?.click();
    const card = document.querySelector<HTMLElement>(
      "[data-web-assist-annotation-card]",
    )?.shadowRoot;
    [...(card?.querySelectorAll<HTMLButtonElement>("button.action") ?? [])]
      .find((button) => button.textContent === "移除注释")
      ?.click();
    [...(card?.querySelectorAll<HTMLButtonElement>("button.action") ?? [])]
      .find((button) => button.textContent === "确认移除注释")
      ?.click();

    await vi.waitFor(() => expect(mutate).toHaveBeenCalledWith([record], "removeNote", undefined));
    renderer.clear();
  });

  it("keeps an annotation note draft open after a revision conflict", async () => {
    document.body.innerHTML = "<article>Keep this note</article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "Keep this note" } },
      presentation: { style: "note", color: "blue" },
      content: { sections: [{ title: "注释", markdown: "旧注释" }] },
      purpose: "note",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const refreshed = PageAnnotationRecordSchema.parse({
      ...record,
      content: { sections: [{ title: "注释", markdown: "远端修改" }] },
      revision: 2,
      updatedAt: 2,
    });
    const saved = PageAnnotationRecordSchema.parse({
      ...refreshed,
      content: { sections: [{ title: "注释", markdown: "本地草稿" }] },
      revision: 3,
      updatedAt: 3,
    });
    const conflict = Object.assign(new Error("Annotation batch preflight failed"), {
      code: "REVISION_CONFLICT",
    });
    const mutate = vi.fn().mockRejectedValueOnce(conflict).mockResolvedValueOnce([saved]);
    const refresh = vi.fn(async () => refreshed);
    const renderer = new PageAnnotationRenderer(undefined, document, false, mutate, refresh);
    renderer.render([record], document.body);
    document
      .querySelector<HTMLElement>(`mark[data-web-assist-annotation-v3="${record.id}"]`)
      ?.click();
    const card = document.querySelector<HTMLElement>(
      "[data-web-assist-annotation-card]",
    )?.shadowRoot;
    [...(card?.querySelectorAll<HTMLButtonElement>("button.action") ?? [])]
      .find((button) => button.textContent === "编辑")
      ?.click();
    const form = card?.querySelector<HTMLFormElement>("form.edit-form");
    const textarea = form?.querySelector<HTMLTextAreaElement>("textarea");
    if (!form || !textarea) throw new Error("annotation editor is missing");
    textarea.value = "本地草稿";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith(record));
    const reopenedForm = card?.querySelector<HTMLFormElement>("form.edit-form");
    const retainedDraft = reopenedForm?.querySelector<HTMLTextAreaElement>("textarea");
    expect(retainedDraft?.value).toBe("本地草稿");
    expect(card?.textContent).toContain("记录已更新，请重新操作");

    reopenedForm?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    expect(mutate.mock.calls[1]?.[0][0]?.revision).toBe(2);
    const currentCard = document.querySelector<HTMLElement>(
      "[data-web-assist-annotation-card]",
    )?.shadowRoot;
    expect(currentCard?.querySelector("form.edit-form")).toBeNull();
    renderer.clear();
  });

  it("opens user highlights and notes on click and closes before the next page selection", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = "<article>Selection target and more text</article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "Selection target" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "highlight",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    try {
      for (const purpose of ["highlight", "note"] as const) {
        renderer.render([{ ...record, purpose }], document.body);
        const mark = document.querySelector<HTMLElement>("mark[data-web-assist-annotation-v3]");
        if (!mark) throw new Error("annotation mark not rendered");
        mark.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(300);
        expect(document.querySelector("[data-web-assist-annotation-card]")).toBeNull();

        mark.click();
        const host = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
        expect(host?.hidden).toBe(false);
        document
          .querySelector("article")
          ?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        expect(host?.hidden).toBe(true);
      }
    } finally {
      renderer.clear();
      vi.useRealTimers();
    }
  });

  it("delays hover, lets a user switch overlapping candidates, and suppresses reopen after close", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = "<article>First target and second target</article>";
    const makeRecord = (id: string, exact: string, groupId: string) =>
      PageAnnotationRecordSchema.parse({
        schemaVersion: 3,
        id,
        pageKey: "https://example.test/article",
        target: { kind: "text", anchor: { exact } },
        presentation: { style: "highlight", color: "yellow" },
        content: { title: id, sections: [{ markdown: id }] },
        purpose: "research",
        groupId,
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        provenance: { source: "agent", sourceConvId: "page-ui" },
        tombstone: false,
      });
    const first = makeRecord(createId("annotation"), "First target", "group-first");
    const second = makeRecord(createId("annotation"), "second target", "group-second");
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    renderer.render([first, second], document.body);
    const firstMark = document.querySelector<HTMLElement>(
      `mark[data-web-assist-annotation-v3="${first.id}"]`,
    );
    const secondMark = document.querySelector<HTMLElement>(
      `mark[data-web-assist-annotation-v3="${second.id}"]`,
    );
    if (!firstMark || !secondMark) throw new Error("annotation marks not rendered");
    firstMark.getBoundingClientRect = () => new DOMRect(10, 10, 80, 20);
    secondMark.getBoundingClientRect = () => new DOMRect(10, 10, 80, 20);

    firstMark.dispatchEvent(
      new MouseEvent("pointerenter", {
        bubbles: true,
        clientX: 20,
        clientY: 15,
      }),
    );
    expect(document.querySelector("[data-web-assist-annotation-card]")).toBeNull();
    await vi.advanceTimersByTimeAsync(180);

    const host = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
    const card = host?.shadowRoot;
    expect(
      card
        ?.querySelector(`[data-wa-annotation-target='${first.id}']`)
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(card?.querySelector(`[data-wa-annotation-target='${second.id}']`)).not.toBeNull();
    card?.querySelector<HTMLButtonElement>(`[data-wa-annotation-target='${second.id}']`)?.click();
    expect(card?.querySelector(`[data-annotation-id='${second.id}']`)).not.toBeNull();
    expect(
      card
        ?.querySelector(`[data-wa-annotation-target='${second.id}']`)
        ?.getAttribute("aria-pressed"),
    ).toBe("true");

    card?.querySelector<HTMLButtonElement>(".close")?.click();
    expect(host?.hidden).toBe(true);
    document.dispatchEvent(
      new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 20,
        clientY: 15,
      }),
    );
    firstMark.dispatchEvent(
      new MouseEvent("pointerenter", {
        bubbles: true,
        clientX: 20,
        clientY: 15,
      }),
    );
    await vi.advanceTimersByTimeAsync(250);
    expect(host?.hidden).toBe(true);

    renderer.clear();
  });

  it("keeps a hovered detail card open for two seconds and cancels an in-flight exit on re-entry", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = "<article>Hover target</article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "Hover target" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "research",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
    const animations: Array<{ cancel: ReturnType<typeof vi.fn>; onfinish: (() => void) | null }> =
      [];
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: () => {
        const animation = { cancel: vi.fn(), onfinish: null };
        animations.push(animation);
        return animation;
      },
    });
    try {
      renderer.render([record], document.body);
      const mark = document.querySelector<HTMLElement>(
        `mark[data-web-assist-annotation-v3="${record.id}"]`,
      );
      if (!mark) throw new Error("annotation mark not rendered");
      mark.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(180);
      const host = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
      expect(host?.hidden).toBe(false);
      animations[0]?.onfinish?.();
      mark.dispatchEvent(new MouseEvent("pointerleave", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(1_999);
      expect(host?.hidden).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const firstExit = animations[1];
      expect(firstExit).toBeDefined();
      mark.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }));
      expect(firstExit?.cancel).toHaveBeenCalledOnce();
      firstExit?.onfinish?.();
      expect(host?.hidden).toBe(false);
      mark.dispatchEvent(new MouseEvent("pointerleave", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(2_000);
      animations[2]?.onfinish?.();
      expect(host?.hidden).toBe(true);
    } finally {
      renderer.clear();
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "animate", descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
      vi.useRealTimers();
    }
  });

  it("dismisses the detail card when a blocking Web Assist dialog opens in its Shadow DOM", async () => {
    document.body.innerHTML = "<div data-web-assist-root></div><article>Example</article>";
    const uiHost = document.querySelector<HTMLElement>("[data-web-assist-root]");
    const uiRoot = uiHost?.attachShadow({ mode: "open" });
    if (!uiRoot) throw new Error("Web Assist UI root is missing");
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: context.pageUrl,
      target: { kind: "text", anchor: { exact: "Example" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "research",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "agent", sourceConvId: context.ownerConvId },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    renderer.render([record], document.body);
    const mark = document.querySelector<HTMLElement>(
      `mark[data-web-assist-annotation-v3="${record.id}"]`,
    );
    mark?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const card = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
    expect(card?.hidden).toBe(false);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    uiRoot.append(dialog);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(card?.hidden).toBe(true);
    renderer.clear();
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

  it("renders partially overlapping annotations (A-B and B-C) without dropping the second record (#1)", () => {
    document.body.innerHTML = "<article><p>Alpha Bravo Charlie Delta</p></article>";
    const first = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/overlap",
      target: { kind: "text", anchor: { exact: "Alpha Bravo", startHint: 0 } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "highlight",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const second = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/overlap",
      target: { kind: "text", anchor: { exact: "Bravo Charlie", startHint: 6 } },
      presentation: { style: "note", color: "blue" },
      purpose: "note",
      content: { sections: [{ title: "注释", markdown: "重叠批注" }] },
      revision: 1,
      createdAt: 2,
      updatedAt: 2,
      provenance: { source: "user" },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    try {
      const results = renderer.render([first, second], document.body);
      expect(results.map((r) => r.status)).toEqual(["rendered", "rendered"]);
      expect(
        document.querySelectorAll(`mark[data-web-assist-annotation-v3="${first.id}"]`).length,
      ).toBeGreaterThanOrEqual(1);
      expect(
        document.querySelectorAll(`mark[data-web-assist-annotation-v3="${second.id}"]`).length,
      ).toBeGreaterThanOrEqual(1);
      expect(document.body.textContent).toBe("Alpha Bravo Charlie Delta");
    } finally {
      renderer.dispose();
    }
  });

  it("keeps inline text marks draggable without tabIndex=0 and adapts highlight contrast on dark pages (#6, #7)", () => {
    document.body.innerHTML =
      '<article style="color: rgb(241, 245, 249); background: rgb(15, 23, 42);"><p>Dark contrast text</p></article>';
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/dark",
      target: { kind: "text", anchor: { exact: "Dark contrast" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "highlight",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    try {
      renderer.render([record], document.body);
      const mark = document.querySelector<HTMLElement>("mark[data-web-assist-annotation-v3]");
      expect(mark).not.toBeNull();
      expect(mark?.hasAttribute("tabindex")).toBe(false);
      expect(mark?.style.userSelect).toBe("text");
      expect(mark?.style.backgroundColor).toBe("rgba(250, 204, 21, 0.28)");
    } finally {
      renderer.dispose();
    }
  });

  it("does not include a distant nested inner mark when clicking non-overlapping outer text with pointer coordinates", () => {
    document.body.innerHTML = "<article><p>Outer head inner tail</p></article>";
    const outer = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/outer-tail",
      target: { kind: "text", anchor: { exact: "Outer head inner tail" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "highlight",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const inner = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/outer-tail",
      target: { kind: "text", anchor: { exact: "inner" } },
      presentation: { style: "note", color: "blue" },
      purpose: "note",
      content: { sections: [{ title: "注释", markdown: "内层注释" }] },
      revision: 1,
      createdAt: 2,
      updatedAt: 2,
      provenance: { source: "user" },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    try {
      renderer.render([outer, inner], document.body);
      const outerMark = document.querySelector<HTMLElement>(
        `mark[data-web-assist-annotation-v3="${outer.id}"]`,
      );
      const innerMark = document.querySelector<HTMLElement>(
        `mark[data-web-assist-annotation-v3="${inner.id}"]`,
      );
      if (!outerMark || !innerMark) throw new Error("marks missing");
      vi.spyOn(outerMark, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 200, 20));
      vi.spyOn(innerMark, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 10, 40, 20));
      outerMark.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 25, clientY: 18 }));
      const card = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
      expect(card?.hidden).toBe(false);
      // Only the outer highlight should match at x=25 (not the inner note at x=120..160).
      expect(card?.shadowRoot?.querySelectorAll(".targets button.target").length ?? 0).toBe(0);
      expect(card?.shadowRoot?.textContent).not.toContain("内层注释");
    } finally {
      renderer.dispose();
    }
  });

  it("discovers overlapping candidates on later fragments of cross-element annotations (#4)", () => {
    document.body.innerHTML =
      "<article><p>Start <strong>bold part</strong> and <em>italic tail</em> end</p></article>";
    const outer = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/cross",
      target: { kind: "text", anchor: { exact: "bold part and italic tail" } },
      presentation: { style: "highlight", color: "yellow" },
      purpose: "highlight",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const inner = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "https://example.test/cross",
      target: { kind: "text", anchor: { exact: "italic tail" } },
      presentation: { style: "note", color: "green" },
      purpose: "note",
      content: { sections: [{ title: "注释", markdown: "尾部注释" }] },
      revision: 1,
      createdAt: 2,
      updatedAt: 2,
      provenance: { source: "user" },
      tombstone: false,
    });
    const renderer = new PageAnnotationRenderer(undefined, document, false);
    try {
      renderer.render([outer, inner], document.body);
      const innerMarks = document.querySelectorAll<HTMLElement>(
        `mark[data-web-assist-annotation-v3="${inner.id}"]`,
      );
      expect(innerMarks.length).toBeGreaterThanOrEqual(1);
      innerMarks[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const card = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
      expect(card?.hidden).toBe(false);
      const targetButtons = card?.shadowRoot?.querySelectorAll(".targets button.target") ?? [];
      expect(targetButtons.length).toBe(2);
    } finally {
      renderer.dispose();
    }
  });
});
