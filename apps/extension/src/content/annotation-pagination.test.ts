import { describe, expect, it, vi } from "vitest";

import { collectAllAnnotationPages } from "./annotation-pagination";

describe("collectAllAnnotationPages", () => {
  it("loads every page without truncating after 500 records", async () => {
    const readPage = vi.fn(async (cursor?: string) => {
      const offset = cursor === undefined ? 0 : Number(cursor);
      const items = Array.from(
        { length: Math.min(100, 620 - offset) },
        (_, index) => offset + index,
      );
      const nextOffset = offset + items.length;
      return { items, nextCursor: nextOffset < 620 ? String(nextOffset) : null };
    });

    const items = await collectAllAnnotationPages(readPage);

    expect(items).toHaveLength(620);
    expect(items.at(-1)).toBe(619);
    expect(readPage).toHaveBeenCalledTimes(7);
  });

  it("stops when a server returns a repeated cursor", async () => {
    const readPage = vi
      .fn<(cursor?: string) => Promise<{ items: number[]; nextCursor: string | null }>>()
      .mockResolvedValueOnce({ items: [1], nextCursor: "100" })
      .mockResolvedValueOnce({ items: [2], nextCursor: "100" });

    await expect(collectAllAnnotationPages(readPage)).rejects.toThrow("分页游标重复");
    expect(readPage).toHaveBeenCalledTimes(2);
  });
});
