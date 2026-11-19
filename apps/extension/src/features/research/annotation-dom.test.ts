import {
  AnnotationRecordSchema,
  createId,
  PageAnnotationRecordSchema,
  ResearchAnchorRecordSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  MarkAnnotationRenderer,
  PageAnnotationRenderer,
  ResearchAnchorRenderer,
} from "./annotation-renderer";

afterEach(() => document.body.replaceChildren());

describe.each(["page", "mark", "research"] as const)("%s annotation DOM", (engine) => {
  it.each(["目标", "目标链接 后续", "链接 后续末段"])(
    "preserves host elements for %s through redraw and removal",
    (exact) => {
      document.body.innerHTML =
        '<article><p id="before">前段</p><p id="draft">目标<a id="link" href="#ok">链接</a> 后续</p><p id="after">末段</p></article>';
      const article = document.querySelector("article");
      if (!article) throw new Error("Missing article fixture");
      const elements = [...article.querySelectorAll("[id]")];
      const html = article.innerHTML;
      const text = article.textContent ?? "";
      const start = text.indexOf(exact);
      const anchor = {
        exact,
        prefix: text.slice(0, start),
        suffix: text.slice(start + exact.length),
        start,
        end: start + exact.length,
      };
      const common = { pageKey: "https://example.test/", createdAt: 1, updatedAt: 1 };
      const markRecord = AnnotationRecordSchema.parse({
        ...common,
        id: createId("annotation"),
        anchor,
        color: "green",
      });
      const researchRecord = ResearchAnchorRecordSchema.parse({
        ...common,
        id: createId("research"),
        anchor,
        kind: "translation",
        content: "target",
        model: "test",
        targetLanguage: "en",
      });
      const pageRecord = PageAnnotationRecordSchema.parse({
        ...common,
        id: createId("annotation"),
        schemaVersion: 3,
        target: {
          kind: "text",
          anchor: { exact, startHint: start, endHint: start + exact.length },
        },
        presentation: { style: "highlight", color: "yellow" },
        purpose: "research",
        revision: 1,
        provenance: { source: "user", sourceConvId: "page-ui" },
        tombstone: false,
      });
      const page = new PageAnnotationRenderer(undefined, document, false);
      const mark = new MarkAnnotationRenderer();
      const research = new ResearchAnchorRenderer();
      const render = () =>
        engine === "page"
          ? page.render([pageRecord], article)
          : engine === "mark"
            ? mark.render([markRecord], article)
            : research.render([researchRecord], article);
      const clear = () => {
        page.clear();
        mark.clear();
        research.clear();
      };
      try {
        for (let index = 0; index < 3; index += 1) {
          render();
          expect([...article.querySelectorAll("[id]")]).toEqual(elements);
          for (const element of elements)
            expect(article.querySelector(`#${element.id}`)).toBe(element);
          expect(article.textContent).toBe(text);
          expect(
            [...article.querySelectorAll("mark")].map((node) => node.textContent).join(""),
          ).toBe(exact);
          expect(article.querySelector("mark p, mark a")).toBeNull();
        }
      } finally {
        clear();
      }
      expect(article.innerHTML).toBe(html);
      expect([...article.querySelectorAll("[id]")]).toEqual(elements);
    },
  );
});

describe("annotation renderers", () => {
  afterEach(() => document.body.replaceChildren());

  function fixture() {
    document.body.innerHTML =
      '<article><p id="draft">甲段目标文字</p><p id="after">乙段目标文字</p></article>';
    const article = document.querySelector("article");
    const first = document.querySelector("#draft")?.firstChild;
    const second = document.querySelector("#after")?.firstChild;
    if (!(article instanceof HTMLElement) || !(first instanceof Text) || !(second instanceof Text))
      throw new Error("fixture");
    return { article, first, second };
  }

  const common = { pageKey: "https://example.test/", createdAt: 1, updatedAt: 1 };

  it("keeps host text nodes when clearing, so a later sibling is not merged", () => {
    const { article, first, second } = fixture();
    // Two adjacent text nodes inside one element: normalize() would fuse them during clear().
    const extra = document.createTextNode("追加");
    first.parentNode?.append(extra);
    const firstParent = first.parentNode;
    const mark = new MarkAnnotationRenderer();
    mark.render(
      [
        AnnotationRecordSchema.parse({
          ...common,
          id: createId("annotation"),
          anchor: { exact: "目标", prefix: "甲段", suffix: "文字", start: 2, end: 4 },
          color: "green",
        }),
      ],
      article,
    );
    expect(article.querySelector("mark")).not.toBeNull();

    mark.clear();

    expect(article.querySelector("mark")).toBeNull();
    // The host's own adjacent text nodes must survive as separate nodes.
    expect(first.parentNode).toBe(firstParent);
    expect(second.data).toBe("乙段目标文字");
    expect(article.textContent).toBe("甲段目标文字追加乙段目标文字");
  });

  it("reports a record that finds no live text instead of dropping it silently", () => {
    const { article } = fixture();
    // Both records resolve to the same span before any wrapping happens; wrapping the first
    // detaches the text node the second still points at, so the second yields no slices. That used
    // to be dropped without a trace, leaving the UI with no way to say "not located".
    const records = [
      AnnotationRecordSchema.parse({
        ...common,
        id: createId("annotation"),
        anchor: { exact: "目标", prefix: "甲段", suffix: "文字", start: 2, end: 4 },
        color: "green",
      }),
      AnnotationRecordSchema.parse({
        ...common,
        id: createId("annotation"),
        anchor: { exact: "目标", prefix: "甲段", suffix: "文字", start: 2, end: 4 },
        color: "blue",
      }),
    ];
    const mark = new MarkAnnotationRenderer();
    const unresolved = mark.render(records, article);

    expect(article.querySelectorAll("mark")).toHaveLength(1);
    expect(unresolved.map(({ id }) => id)).toEqual([records[1]?.id]);
  });

  it("restores distinct overlapping agent anchors without duplicating a record", () => {
    document.body.innerHTML = "<article><p>前缀目标文字后缀</p></article>";
    const article = document.querySelector("article");
    if (!(article instanceof HTMLElement)) throw new Error("Missing article fixture");
    const conversationId = createId("conversation");
    const anchors = [
      ResearchAnchorRecordSchema.parse({
        ...common,
        id: createId("research"),
        kind: "agent",
        pageKey: "https://example.test/",
        anchor: { exact: "目标文", prefix: "前缀", suffix: "字后缀", start: 2, end: 5 },
        conversationId,
      }),
      ResearchAnchorRecordSchema.parse({
        ...common,
        id: createId("research"),
        kind: "agent",
        pageKey: "https://example.test/",
        anchor: { exact: "文字", prefix: "前缀目标文", suffix: "后缀", start: 4, end: 6 },
        conversationId,
      }),
      ResearchAnchorRecordSchema.parse({
        ...common,
        id: createId("research"),
        kind: "agent",
        pageKey: "https://example.test/",
        anchor: { exact: "前缀", prefix: "", suffix: "目标文字后缀", start: 0, end: 2 },
        conversationId: createId("conversation"),
      }),
    ];
    const renderer = new ResearchAnchorRenderer();

    const unresolved = renderer.render([...anchors, ...anchors.slice(0, 1)], article);

    expect(unresolved).toEqual([]);
    const marks = [...article.querySelectorAll<HTMLElement>("mark[data-web-assist-research]")];
    for (const anchor of anchors) {
      const fragments = marks.filter(({ dataset }) => dataset.webAssistResearch === anchor.id);
      expect(fragments.map(({ textContent }) => textContent).join("")).toBe(anchor.anchor.exact);
      expect(fragments.every(({ style }) => style.backgroundColor === "transparent")).toBe(true);
      expect(fragments.every(({ style }) => style.textDecoration.includes("dotted"))).toBe(true);
    }
    expect(article.textContent).toBe("前缀目标文字后缀");
    renderer.clear();
  });

  it("creates highlight marks from the root's owner document", () => {
    const { article, first } = fixture();
    const frame = document.createElement("div");
    const mark = new MarkAnnotationRenderer();
    mark.render(
      [
        AnnotationRecordSchema.parse({
          ...common,
          id: createId("annotation"),
          anchor: { exact: "目标", prefix: "甲段", start: 2, end: 4, suffix: "文字" },
          color: "green",
        }),
      ],
      article,
    );

    const created = article.querySelector("mark");
    expect(created?.ownerDocument).toBe(article.ownerDocument);
    expect(frame.ownerDocument).toBe(article.ownerDocument);
    expect(first.data.length).toBeGreaterThan(0);
    mark.clear();
  });
});
