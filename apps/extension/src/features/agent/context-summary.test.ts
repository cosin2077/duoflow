import { describe, expect, it } from "vitest";

import {
  contextSummaryInstruction,
  contextSummaryOutputLimit,
  contextSummaryTargetTokens,
  validateContextSummary,
} from "./context-summary";

const summary = [
  "1. 当前目标与有效约束：完成用户请求。",
  "2. 已完成事项：实现并验证。",
  "3. 当前状态：实现已完成。",
  "4. 必要资料：/workspace/file.ts。",
  "5. 后续动作：无。",
].join("\n");

describe("context summary protocol", () => {
  it("builds five handoff sections and keeps the super mode notice in the instruction", () => {
    const instruction = contextSummaryInstruction("super", 6_000);

    expect(instruction).toContain("1. 当前目标与有效约束");
    expect(instruction).toContain("5. 后续动作");
    expect(instruction).toContain("全量压缩");
    expect(instruction).toContain("6000 tokens");
    expect(instruction).not.toContain("九段");
  });

  it("uses upstream output caps and summary size targets", () => {
    expect(contextSummaryOutputLimit("normal")).toBe(8_192);
    expect(contextSummaryOutputLimit("super")).toBe(16_384);
    expect(contextSummaryTargetTokens("normal", 8_192)).toBe(3_000);
    expect(contextSummaryTargetTokens("super", 16_384)).toBe(6_000);
    expect(contextSummaryTargetTokens("normal", 100)).toBe(50);
  });

  it("accepts complete five section handoff summaries", () => {
    expect(validateContextSummary(summary)).toEqual({ ok: true, missing: [] });
  });

  it("accepts legacy headings while requiring nonempty goal, state, and next steps", () => {
    const legacy = [
      "1. 用户的最终目标与偏好：完成用户请求。",
      "8. 当前工作：改动已经验证。",
      "9. 下一步：无。",
    ].join("\n");
    expect(validateContextSummary(legacy)).toMatchObject({ ok: true });
    expect(validateContextSummary("乱码摘要")).toMatchObject({
      ok: false,
      reason: "摘要缺少核心信息：目标、当前状态或后续动作",
    });
  });

  it("reports omitted secondary sections without rejecting a usable handoff", () => {
    const partial = [
      "目标与约束：继续修复。",
      "当前状态：测试失败。",
      "后续动作：重新运行测试。",
    ].join("\n");
    expect(validateContextSummary(partial)).toEqual({
      ok: true,
      missing: ["已完成事项", "必要资料"],
    });
  });
});
