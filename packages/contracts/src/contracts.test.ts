import { describe, expect, it } from "vitest";

import {
  AgentRunSchema,
  AnnotationRecordSchema,
  createId,
  EnhancedControlSettingsSchema,
  MemoryEntrySchema,
  ProviderSettingsSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RunIdSchema,
  RunSnapshotEnvelopeSchema,
  ToolCapabilitySchema,
} from "./index";

describe("shared contracts", () => {
  it("rejects an unversioned RPC request", () => {
    const parsed = RpcRequestSchema.safeParse({ id: "request-1", method: "run.list", params: {} });

    expect(parsed.success).toBe(false);
  });

  it("creates a run ID accepted by the run schema", () => {
    const id = createId("run");

    expect(RunIdSchema.parse(id)).toBe(id);
  });

  it("rejects RPC responses that contain both a value and an error", () => {
    const parsed = RpcResponseSchema.safeParse({
      version: 1,
      id: "request-1",
      ok: true,
      value: { runs: [] },
      error: { code: "INTERNAL", message: "no", retryable: false },
    });

    expect(parsed.success).toBe(false);
  });

  it("rejects an unknown tool executor", () => {
    const parsed = ToolCapabilitySchema.safeParse({
      scope: "page",
      effect: "read",
      risk: "low",
      executor: "page-eval",
      replay: "safe",
      permissions: [],
    });

    expect(parsed.success).toBe(false);
  });

  it("rejects a running run without a target document", () => {
    const parsed = AgentRunSchema.safeParse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "autonomous",
      status: "running",
      revision: 1,
      eventSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    });

    expect(parsed.success).toBe(false);
  });

  it("rejects Enhanced Page Control enabled without a recorded acknowledgement", () => {
    expect(
      EnhancedControlSettingsSchema.safeParse({ enabled: true, acknowledgedAt: undefined }).success,
    ).toBe(false);
  });

  it("rejects an active provider that is not present in the profile list", () => {
    expect(
      ProviderSettingsSchema.safeParse({ profiles: [], activeProfileId: "missing" }).success,
    ).toBe(false);
  });

  it("rejects a run snapshot event without a valid run record", () => {
    expect(
      RunSnapshotEnvelopeSchema.safeParse({
        version: 1,
        type: "run.snapshot",
        run: { id: createId("run"), status: "running" },
      }).success,
    ).toBe(false);
  });

  it("rejects an annotation without an exact quote", () => {
    expect(
      AnnotationRecordSchema.safeParse({
        id: createId("annotation"),
        pageKey: "https://example.test/article",
        anchor: { exact: "", prefix: "before", suffix: "after", start: 7, end: 8 },
        color: "yellow",
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
  });

  it("requires a site identifier only for site-scoped memories", () => {
    expect(
      MemoryEntrySchema.safeParse({
        id: createId("memory"),
        scope: "site",
        content: "偏好中文",
        provenance: "user",
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
    expect(
      MemoryEntrySchema.safeParse({
        id: createId("memory"),
        scope: "global",
        site: "example.test",
        content: "偏好中文",
        provenance: "user",
        createdAt: 1,
        updatedAt: 1,
      }).success,
    ).toBe(false);
  });
});
