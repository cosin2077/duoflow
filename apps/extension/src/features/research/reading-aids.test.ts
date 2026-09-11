import "fake-indexeddb/auto";

import {
  createId,
  type ReadingAidCandidate,
  ReadingAidCandidateSchema,
  ResearchAnchorRecordSchema,
  type TextQuoteAnchor,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { type ReadingAidLocation, ReadingAidService } from "./reading-aids";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-reading-aid-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function anchor(exact: string, start: number, prefix = "", suffix = ""): TextQuoteAnchor {
  return { exact, prefix, suffix, start, end: start + exact.length };
}

function located(value: TextQuoteAnchor): ReadingAidLocation {
  return { status: "found", anchor: value };
}

function candidate(overrides: Partial<ReadingAidCandidate> = {}): ReadingAidCandidate {
  return ReadingAidCandidateSchema.parse({
    kind: "explanation",
    text: "idempotent",
    before: "An ",
    after: " operation",
    explanation: "重复执行不会改变最终结果。",
    sources: [],
    ...overrides,
  });
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("ReadingAidService", () => {
  it("previews a found candidate and applies it atomically before rendering", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    const quote = anchor("idempotent", 3, "An ", " operation");
    const rendered: string[] = [];

    const preview = await service.previewBatch({
      pageUrl: "https://example.test/article#intro",
      items: [candidate()],
      locate: () => located(quote),
    });
    expect(preview).toMatchObject({
      ok: true,
      pageKey: "https://example.test/article",
      summary: { total: 1, ready: 1 },
      items: [{ status: "ready", operation: "add", anchor: quote }],
    });

    const result = await service.applyBatch({
      pageUrl: "https://example.test/article#intro",
      documentId: "document-1",
      items: [candidate()],
      locate: () => located(quote),
      isCurrent: ({ pageKey, documentId }) =>
        pageKey === "https://example.test/article" && documentId === "document-1",
      render: (record) => {
        rendered.push(record.id);
      },
    });

    expect(result).toMatchObject({ ok: true, saved: 1, added: 1, updated: 0, rendered: 1 });
    expect(rendered).toEqual([expect.any(String)]);
    await expect(service.list("https://example.test/article")).resolves.toHaveLength(1);
  });

  it("does not report records as rendered when no renderer is supplied", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    const result = await service.applyBatch({
      pageUrl: "https://example.test/article",
      items: [candidate({ before: "", after: "" })],
      locate: () => located(anchor("idempotent", 0)),
    });

    expect(result).toMatchObject({
      ok: true,
      saved: 1,
      rendered: 0,
      renderFailed: 0,
    });
  });

  it("rechecks the candidate key in the transaction across service instances", async () => {
    const database = createDatabase();
    const first = new ReadingAidService(database, () => 100);
    const second = new ReadingAidService(database, () => 100);
    const quote = anchor("idempotent", 0);
    const input = {
      pageUrl: "https://example.test/article",
      items: [candidate({ before: "", after: "" })],
      locate: () => located(quote),
    };

    const results = await Promise.all([first.applyBatch(input), second.applyBatch(input)]);

    expect(results.every((result) => result.ok && result.saved === 1)).toBe(true);
    expect(results.map((result) => (result.ok ? result.added : -1)).sort()).toEqual([0, 1]);
    await expect(first.list("https://example.test/article")).resolves.toHaveLength(1);
  });

  it("enforces the count quota per page", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    const existing = Array.from({ length: 200 }, (_, index) =>
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        pageKey: "https://full.test/article",
        anchor: anchor(`term-${index}`, index),
        kind: "explanation",
        explanation: "已有解释",
        sources: [],
        source: "agent",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await database.researchAnchors.bulkPut(existing);

    const result = await service.applyBatch({
      pageUrl: "https://other.test/article",
      items: [candidate({ text: "new-term", before: "", after: "" })],
      locate: () => located(anchor("new-term", 0)),
    });

    expect(result).toMatchObject({ ok: true, saved: 1, added: 1 });
    await expect(service.list("https://full.test/article")).resolves.toHaveLength(200);
    await expect(service.list("https://other.test/article")).resolves.toHaveLength(1);
  });

  it("returns the completed render count when cancellation happens during rendering", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    const controller = new AbortController();
    const rendered: string[] = [];
    const result = await service.applyBatch({
      pageUrl: "https://example.test/article",
      items: [
        candidate({ text: "first", before: "", after: "" }),
        candidate({ text: "second", before: "", after: "" }),
      ],
      locate: (item) => located(anchor(item.text, item.text === "first" ? 0 : 10)),
      render: async (record) => {
        rendered.push(record.anchor.exact);
        if (rendered.length === 1) controller.abort();
      },
      signal: controller.signal,
    });

    expect(result).toMatchObject({ ok: true, saved: 2, rendered: 1, cancelled: true });
    expect(rendered).toEqual(["first"]);
  });

  it("classifies ambiguous, duplicate, overlapping, and invalid candidates", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    const first = candidate();
    const second = candidate({ text: "idempotent operation", explanation: "整体解释。" });
    const ambiguous = candidate({ text: "ambiguous", explanation: "歧义项。" });
    const preview = await service.previewBatch({
      pageUrl: "https://example.test/article",
      items: [
        first,
        first,
        second,
        { ...first, kind: "translation", explanation: "" },
        ambiguous,
        candidate({ text: "missing" }),
      ],
      locate: (item) =>
        item.text === "missing"
          ? { status: "missing" }
          : item.text === "idempotent operation"
            ? located(anchor(item.text, 3, "An ", ""))
            : item.text === "ambiguous"
              ? { status: "ambiguous" }
              : { status: "ambiguous" },
    });

    expect(preview).toMatchObject({
      ok: true,
      summary: { total: 6, conflict: 2, ambiguous: 1, not_found: 1, invalid: 1 },
    });
    if (!preview.ok) throw new Error("Preview unexpectedly failed");
    expect(preview.items.map((item) => item.status)).toEqual([
      "conflict",
      "conflict",
      "ready",
      "invalid",
      "ambiguous",
      "not_found",
    ]);
  });

  it("revalidates the page and document before writing, and does not render after save failure", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    const quote = anchor("idempotent", 0);
    const current = false;
    const rendered: string[] = [];

    await expect(
      service.applyBatch({
        pageUrl: "https://example.test/article",
        documentId: "document-1",
        items: [candidate({ before: "", after: "" })],
        locate: () => located(quote),
        isCurrent: () => current,
        render: (record) => {
          rendered.push(record.id);
        },
      }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(rendered).toEqual([]);
    await expect(service.list("https://example.test/article")).resolves.toEqual([]);
  });

  it("rolls back when the document becomes stale after the transaction read", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    let checks = 0;
    const result = service.applyBatch({
      pageUrl: "https://example.test/article",
      documentId: "document-1",
      items: [candidate({ before: "", after: "" })],
      locate: () => located(anchor("idempotent", 0)),
      isCurrent: () => {
        checks += 1;
        return checks < 4;
      },
    });

    await expect(result).rejects.toMatchObject({ code: "STALE_TARGET" });
    await expect(service.list("https://example.test/article")).resolves.toEqual([]);
  });

  it("rolls back when the document becomes stale after the write request", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    let checks = 0;
    const result = service.applyBatch({
      pageUrl: "https://example.test/article",
      documentId: "document-1",
      items: [candidate({ before: "", after: "" })],
      locate: () => located(anchor("idempotent", 0)),
      isCurrent: () => {
        checks += 1;
        return checks < 5;
      },
    });

    await expect(result).rejects.toMatchObject({ code: "STALE_TARGET" });
    await expect(service.list("https://example.test/article")).resolves.toEqual([]);
  });

  it("updates and deletes only records belonging to the current page", async () => {
    const database = createDatabase();
    const service = new ReadingAidService(database, () => 100);
    const quote = anchor("idempotent", 0);
    const applied = await service.applyBatch({
      pageUrl: "https://example.test/article",
      items: [candidate({ before: "", after: "" })],
      locate: () => located(quote),
    });
    const id = applied.ok ? applied.items[0]?.record.id : undefined;
    if (!id) throw new Error("Reading aid was not created");

    const updated = await service.update(id, {
      pageUrl: "https://example.test/article#section",
      patch: { explanation: "更新后的解释。", sources: [{ url: "https://docs.example.test/ref" }] },
    });
    expect(updated.explanation).toBe("更新后的解释。");
    expect(updated.sources).toEqual([{ url: "https://docs.example.test/ref" }]);
    await expect(
      service.update(id, { pageUrl: "https://other.test/article", patch: { explanation: "越权" } }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    await expect(service.delete(id, "https://example.test/article")).resolves.toEqual({
      deleted: true,
    });
    await expect(service.list("https://example.test/article")).resolves.toEqual([]);
  });

  it("rejects non-http sources and preserves legacy translation records", () => {
    expect(
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        kind: "translation",
        pageKey: "https://example.test/article",
        anchor: anchor("旧词", 0),
        content: "old translation",
        model: "legacy-model",
        targetLanguage: "en",
        createdAt: 1,
        updatedAt: 1,
      }),
    ).toMatchObject({ content: "old translation" });
    expect(
      ResearchAnchorRecordSchema.safeParse({
        id: createId("research"),
        kind: "explanation",
        pageKey: "https://example.test/article",
        anchor: anchor("词", 0),
        explanation: "解释",
        sources: [{ url: "javascript:alert(1)" }],
        source: "agent",
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
  });
});
