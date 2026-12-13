import { AnnotationRecordSchema, createId, ResearchAnchorRecordSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { buildClipEntries, filterClipEntries } from "./clips";

describe("clip library projection", () => {
  it("projects existing annotations and research anchors without creating another storage model", () => {
    const conversationId = createId("conversation");
    const annotations = [
      AnnotationRecordSchema.parse({
        id: createId("annotation"),
        pageKey: "https://example.test/article",
        anchor: { exact: "纯高亮", prefix: "前", suffix: "后", start: 1, end: 4 },
        color: "yellow",
        createdAt: 10,
        updatedAt: 10,
      }),
      AnnotationRecordSchema.parse({
        id: createId("annotation"),
        pageKey: "https://example.test/other",
        anchor: { exact: "带注释", prefix: "", suffix: "", start: 2, end: 6 },
        color: "blue",
        note: "核心证据",
        createdAt: 20,
        updatedAt: 20,
      }),
    ];
    const researchAnchors = [
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        pageKey: "https://example.test/article",
        anchor: { exact: "foreign term", prefix: "", suffix: "", start: 7, end: 19 },
        kind: "translation",
        content: "译文",
        model: "translation-model",
        targetLanguage: "zh-CN",
        createdAt: 30,
        updatedAt: 30,
      }),
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        pageKey: "https://other.test/article",
        anchor: { exact: "Agent 证据", prefix: "", suffix: "", start: 3, end: 11 },
        kind: "agent",
        conversationId,
        createdAt: 40,
        updatedAt: 40,
      }),
    ];

    const entries = buildClipEntries({
      annotations,
      researchAnchors,
      currentPageUrl: "https://example.test/article#section",
      conversationTitles: new Map([[conversationId, "页面调研"]]),
    });

    expect(
      entries.map(({ kind, text, detail, currentPage, currentSite }) => ({
        kind,
        text,
        detail,
        currentPage,
        currentSite,
      })),
    ).toEqual([
      {
        kind: "conversation",
        text: "Agent 证据",
        detail: "页面调研",
        currentPage: false,
        currentSite: false,
      },
      {
        kind: "translation",
        text: "foreign term",
        detail: "译文：译文",
        currentPage: true,
        currentSite: true,
      },
      {
        kind: "note",
        text: "带注释",
        detail: "核心证据",
        currentPage: false,
        currentSite: true,
      },
      {
        kind: "highlight",
        text: "纯高亮",
        detail: "",
        currentPage: true,
        currentSite: true,
      },
    ]);
  });

  it("filters by page or site, type, and case-insensitive searchable content", () => {
    const entries = buildClipEntries({
      annotations: [
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: "https://example.test/article",
          anchor: { exact: "Primary Evidence", prefix: "", suffix: "", start: 0, end: 16 },
          color: "green",
          createdAt: 2,
          updatedAt: 2,
        }),
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: "https://example.test/other",
          anchor: { exact: "次要证据", prefix: "", suffix: "", start: 0, end: 4 },
          color: "pink",
          note: "Review Later",
          createdAt: 1,
          updatedAt: 1,
        }),
      ],
      researchAnchors: [],
      currentPageUrl: "https://example.test/article#heading",
    });

    expect(filterClipEntries(entries, { scope: "page", kind: "all", query: "" })).toHaveLength(1);
    expect(
      filterClipEntries(entries, { scope: "site", kind: "note", query: "review" }),
    ).toMatchObject([{ text: "次要证据", detail: "Review Later" }]);
    expect(
      filterClipEntries(entries, { scope: "site", kind: "highlight", query: "EVIDENCE" }),
    ).toMatchObject([{ text: "Primary Evidence" }]);
  });

  it("marks an Agent clip unavailable when its bound conversation no longer exists", () => {
    const conversationId = createId("conversation");
    const [entry] = buildClipEntries({
      annotations: [],
      researchAnchors: [
        ResearchAnchorRecordSchema.parse({
          id: createId("research"),
          pageKey: "https://example.test/article",
          anchor: { exact: "失效会话", prefix: "", suffix: "", start: 0, end: 4 },
          kind: "agent",
          conversationId,
          createdAt: 1,
          updatedAt: 1,
        }),
      ],
      currentPageUrl: "https://example.test/article",
      conversationTitles: new Map(),
    });

    expect(entry).toMatchObject({ kind: "conversation", conversationAvailable: false });
  });

  it("projects whether each current-page quote can still be located", () => {
    const current = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: "https://example.test/article",
      anchor: { exact: "已变化原文", prefix: "", suffix: "", start: 0, end: 5 },
      color: "yellow",
      createdAt: 2,
      updatedAt: 2,
    });
    const other = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: "https://example.test/other",
      anchor: { exact: "其他页面", prefix: "", suffix: "", start: 0, end: 4 },
      color: "blue",
      createdAt: 1,
      updatedAt: 1,
    });

    const entries = buildClipEntries({
      annotations: [current, other],
      researchAnchors: [],
      currentPageUrl: "https://example.test/article",
      isLocatable: (anchor) => anchor.exact !== "已变化原文",
    });

    expect(entries.find(({ sourceId }) => sourceId === current.id)).toMatchObject({
      currentPage: true,
      locatable: false,
    });
    expect(entries.find(({ sourceId }) => sourceId === other.id)).not.toHaveProperty("locatable");
  });

  it("does not prepend 译文： to explanation anchors", () => {
    const [entry] = buildClipEntries({
      annotations: [],
      researchAnchors: [
        ResearchAnchorRecordSchema.parse({
          id: createId("research"),
          pageKey: "https://example.test/article",
          anchor: { exact: "中文概念", prefix: "", suffix: "", start: 0, end: 4 },
          kind: "explanation",
          content: "释义：这是核心原理",
          model: "translation-model",
          targetLanguage: "zh-CN",
          createdAt: 10,
          updatedAt: 10,
        }),
      ],
      currentPageUrl: "https://example.test/article",
    });
    expect(entry?.detail).toBe("释义：这是核心原理");
  });
});
