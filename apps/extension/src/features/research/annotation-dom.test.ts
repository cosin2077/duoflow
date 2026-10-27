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
