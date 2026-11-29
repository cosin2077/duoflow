import { createId, PageAnnotationRecordSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import {
  createTextQuoteSegments,
  findExactPageAnnotationMatches,
  normalizePageKey,
  resolveTextQuote,
} from "./text-quote";

function rangeBetween(start: Text, startOffset: number, end: Text, endOffset: number): Range {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  return range;
}

function groupedRecord(
  anchor: ReturnType<typeof createTextQuoteSegments>[number],
  groupId: string,
) {
  return PageAnnotationRecordSchema.parse({
    schemaVersion: 3,
    id: createId("annotation"),
    pageKey: "https://example.test/article",
    target: {
      kind: "text",
      anchor: {
        exact: anchor.exact,
        prefix: anchor.prefix,
        suffix: anchor.suffix,
        startHint: anchor.start,
        endHint: anchor.end,
      },
    },
    presentation: { style: "highlight", color: "yellow" },
    groupId,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    provenance: { source: "user" },
    tombstone: false,
  });
}

describe("selection annotation text quotes", () => {
  it("normalizes task and fragment markers out of the annotation page key", () => {
    expect(
      normalizePageKey("https://example.test/article?q=hello%20world&_wa_task=run-1#section"),
    ).toBe("https://example.test/article?q=hello+world");
  });

  it("splits selections by block while preserving inline text and excluding SVG text", () => {
    document.body.innerHTML =
      '<article><p id="first">Alpha <strong>beta</strong> gamma</p><svg><text>SVG noise</text></svg><p id="second">delta <a>epsilon</a> zeta</p></article>';
    const firstText = document.querySelector("#first")?.firstChild;
    const secondText = document.querySelector("#second a")?.firstChild;
    if (!(firstText instanceof Text) || !(secondText instanceof Text)) {
      throw new Error("selection fixture is missing text nodes");
    }

    const segments = createTextQuoteSegments(rangeBetween(firstText, 2, secondText, 3));

    expect(segments.map(({ exact }) => exact)).toEqual(["pha beta gamma", "delta eps"]);
    for (const segment of segments) {
      const restored = resolveTextQuote(segment);
      expect(restored?.toString()).toBe(segment.exact);
    }
  });

  it("handles Range endpoints on block elements without including adjacent text", () => {
    document.body.innerHTML = "<p>before<strong>selected</strong>after</p>";
    const paragraph = document.querySelector("p");
    if (!paragraph) throw new Error("selection fixture is missing its paragraph");
    const range = document.createRange();
    range.setStart(paragraph, 1);
    range.setEnd(paragraph, 2);

    expect(createTextQuoteSegments(range).map(({ exact }) => exact)).toEqual(["selected"]);
  });

  it("matches every stored member of a group for the same multi-block selection", () => {
    document.body.innerHTML =
      "<article><p>First selected block</p><p>Second selected block</p></article>";
    const first = document.querySelector("p")?.firstChild;
    const second = document.querySelectorAll("p")[1]?.firstChild;
    if (!(first instanceof Text) || !(second instanceof Text)) {
      throw new Error("selection fixture is missing text nodes");
    }
    const range = rangeBetween(first, 0, second, second.length);
    const segments = createTextQuoteSegments(range);
    const records = segments.map((anchor) => groupedRecord(anchor, "selection-group"));

    expect(findExactPageAnnotationMatches(records, range)).toEqual(records);
    expect(findExactPageAnnotationMatches(records.slice(0, 1), range)).toEqual([]);
    const firstBlock = document.querySelector("p")?.firstChild;
    if (!(firstBlock instanceof Text)) throw new Error("first block is missing its text node");
    expect(
      findExactPageAnnotationMatches(
        records,
        rangeBetween(firstBlock, 0, firstBlock, firstBlock.length),
      ),
    ).toEqual([records[0]]);
  });

  it("accepts a 200K selection and rejects an oversized batch", () => {
    const blocks = Array.from({ length: 10 }, (_, idx) => `<p>${String(idx).repeat(20_000)}</p>`);
    document.body.innerHTML = blocks.join("");
    const paragraphs = document.querySelectorAll("p");
    const first = paragraphs[0]?.firstChild;
    const last = paragraphs[9]?.firstChild;
    if (!(first instanceof Text) || !(last instanceof Text)) {
      throw new Error("selection fixture is missing text nodes");
    }
    expect(createTextQuoteSegments(rangeBetween(first, 0, last, last.length))).toHaveLength(10);

    paragraphs[9]?.replaceChildren(document.createTextNode("9".repeat(20_001)));
    const oversized = paragraphs[9]?.firstChild;
    if (!(oversized instanceof Text)) throw new Error("oversized selection fixture is missing");
    expect(() =>
      createTextQuoteSegments(rangeBetween(first, 0, oversized, oversized.length)),
    ).toThrow("选中文本超过 200K");
  });

  it("counts selected inter-block whitespace against the 200K input limit", () => {
    document.body.innerHTML = `<p>${"a".repeat(100_000)}</p>\n<p>${"b".repeat(100_000)}</p>`;
    const first = document.querySelector("p")?.firstChild;
    const second = document.querySelectorAll("p")[1]?.firstChild;
    if (!(first instanceof Text) || !(second instanceof Text)) {
      throw new Error("whitespace boundary fixture is missing text nodes");
    }
    const range = rangeBetween(first, 0, second, second.length);

    expect(range.toString()).toHaveLength(200_001);
    expect(() => createTextQuoteSegments(range)).toThrow("选中文本超过 200K");
  });
});
