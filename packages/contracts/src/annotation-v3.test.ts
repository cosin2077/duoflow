import { describe, expect, it } from "vitest";

import { createId, ManagePageAnnotationsInputSchema, PageAnnotationRecordSchema } from "./index";

function record(target: "text" | "element", style: "highlight" | "outline" | "note") {
  return {
    schemaVersion: 3,
    id: createId("annotation"),
    pageKey: "https://example.test/article",
    target:
      target === "text"
        ? { kind: "text", anchor: { exact: "Example" } }
        : { kind: "element", selectorHint: "main", fingerprint: "sha256:example" },
    presentation: { style, color: "yellow" },
    ...(style === "note" ? { content: { sections: [{ markdown: "note" }] } } : {}),
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    provenance: { source: "agent", sourceConvId: "conversation-1" },
    tombstone: false,
  };
}

describe("Annotation V3 contracts", () => {
  it("rejects presentation styles that are incompatible with the target", () => {
    expect(PageAnnotationRecordSchema.safeParse(record("text", "outline")).success).toBe(false);
    expect(PageAnnotationRecordSchema.safeParse(record("element", "highlight")).success).toBe(
      false,
    );
    expect(PageAnnotationRecordSchema.safeParse(record("element", "outline")).success).toBe(true);
  });

  it("requires exactly one batch source and strict action fields", () => {
    expect(
      ManagePageAnnotationsInputSchema.safeParse({
        action: "apply_batch",
        requestKey: "request-1",
        changes: [],
        planRef: "plan-1",
      }).success,
    ).toBe(false);
    expect(
      ManagePageAnnotationsInputSchema.safeParse({ action: "list", unknown: true }).success,
    ).toBe(false);
  });

  it("requires one typed target reference for every verify target", () => {
    expect(
      ManagePageAnnotationsInputSchema.safeParse({
        action: "verify",
        ids: [createId("annotation")],
        expectedTargetRefs: [{ textRef: "text-1" }],
      }).success,
    ).toBe(true);
    expect(
      ManagePageAnnotationsInputSchema.safeParse({
        action: "verify",
        ids: [createId("annotation")],
        expectedTargetRefs: [{ textRef: "text-1", elementRef: "element-1" }],
      }).success,
    ).toBe(false);
  });
});
