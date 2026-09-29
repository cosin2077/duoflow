import { describe, expect, it } from "vitest";

import {
  contextSummaryInstruction,
  contextSummaryOutputLimit,
  composeContextSummary,
  findContextSummaryChunkEnd,
  prepareContextSummaryUserHistory,
  CONTEXT_SUMMARY_USER_BRIEF_MAX_TOKENS,
  validateContextSummary,
} from "./context-summary";

const summary = [
  "1. 用户的最终目标与偏好：完成用户请求。",
  "2. 关键技术概念与使用的工具：TypeScript 与 Vitest。",
  "3. 涉及的页面与操作：打开设置页面并保存。",
  "4. 错误与修复：修正校验条件。",
  "5. 已解决的问题与进行中的排查：实现已完成。",
  "6. 所有用户消息：用户要求完成该功能。",
  "7. 待办任务：无。",
  "8. 当前工作：实现并验证。",
  "9. 可选的下一步：无。",
].join("\n");

describe("context summary protocol", () => {
  it("builds nine handoff sections and keeps the super mode notice in the instruction", () => {
    const instruction = contextSummaryInstruction("super");

    expect(instruction).toContain("1. 用户的最终目标与偏好");
    expect(instruction).toContain("9. 可选的下一步");
    expect(instruction).toContain("全量压缩");
    expect(instruction).toContain("九段");
    expect(instruction).toContain("不超过 10000 tokens");
    expect(contextSummaryInstruction("normal")).toContain("跳过第 6 段");
    expect(contextSummaryInstruction("normal", false, true)).toContain("不超过 2000 tokens");
    expect(instruction).not.toContain("<analysis>");
    expect(contextSummaryInstruction("normal", true)).toContain("精简重写");
  });

  it("uses the upstream output cap in both modes", () => {
    expect(contextSummaryOutputLimit("normal")).toBe(10_000);
    expect(contextSummaryOutputLimit("super")).toBe(10_000);
  });

  it("accepts complete nine section handoff summaries", () => {
    expect(validateContextSummary(summary)).toMatchObject({ ok: true, missing: [] });
  });

  it("accepts heading aliases while requiring core recovery sections", () => {
    const aliases = [
      "1. 用户最终目标和偏好：完成用户请求。",
      "2. 技术概念与工具：TypeScript 与 Vitest。",
      "3. 页面和操作记录：打开设置页面并保存。",
      "4. 失败及修复：修正校验条件。",
      "5. 问题与进行中的调查：实现已完成。",
      "6. 用户消息汇总：用户要求完成该功能。",
      "7. 待办事项：无。",
      "8. 当前工作状态：实现并验证。",
      "9. 下一步建议：无。",
    ].join("\n");
    expect(validateContextSummary(aliases)).toMatchObject({ ok: true, missing: [] });
    expect(validateContextSummary("乱码摘要")).toMatchObject({
      ok: false,
      reason: "摘要缺少核心信息：用户目标、当前状态或后续动作",
    });
  });

  it("accepts concise summaries that preserve the goal, state, and next action", () => {
    const partial = [
      "用户的最终目标与偏好：继续修复。",
      "当前工作：测试失败。",
      "可选的下一步：重新运行测试。",
    ].join("\n");
    expect(validateContextSummary(partial)).toMatchObject({ ok: true });
  });

  it("keeps recent canonical user text and attachment metadata within its own budget", () => {
    const history = prepareContextSummaryUserHistory(
      [
        { id: "u1", text: `旧要求 ${"旧".repeat(12_000)}` },
        {
          id: "u2",
          text: "HEAD 最新纠正 TAIL",
          attachments: [{ id: "artifact-1", name: "report.pdf", mimeType: "application/pdf", size: 5 }],
        },
      ],
      (value) => value.length,
    );
    expect(history.overflow).toBe(true);
    expect(history.text).toContain("HEAD 最新纠正 TAIL");
    expect(history.text).toContain("report.pdf");
    expect(history.text).not.toContain(history.entries[0] ?? "");
    expect(history.text.length).toBeLessThan(10_000);
  });

  it("composes user history once and requires a bounded brief only on overflow", () => {
    const generated = summary.replace("6. 所有用户消息：用户要求完成该功能。\n", "");
    const history = prepareContextSummaryUserHistory([{ id: "u1", text: "完成该功能" }], (v) => v.length);
    const composed = composeContextSummary(generated, history, (v) => v.length);
    expect(composed?.match(/6\. 所有用户消息/g)).toHaveLength(1);
    expect(composed).toContain('"text":"完成该功能"');

    const overflowHistory = {
      overflow: true,
      text: "最近用户原文：HEAD TAIL",
      entries: [],
    };
    expect(composeContextSummary(generated, overflowHistory, (v) => v.length)).toBeUndefined();
    const withBrief = generated.replace(
      "5. 已解决的问题与进行中的排查：实现已完成。\n",
      `5. 已解决的问题与进行中的排查：实现已完成。\n6. 所有用户消息：${"要求".repeat(CONTEXT_SUMMARY_USER_BRIEF_MAX_TOKENS + 1)}\n`,
    );
    expect(composeContextSummary(withBrief, overflowHistory, (v) => v.length)).toBeUndefined();
  });

  it("fits consecutive source fragments to a request token budget", () => {
    const source = "0123456789";
    const firstEnd = findContextSummaryChunkEnd(source, 0, 4, (fragment) => fragment.length);
    const secondEnd = findContextSummaryChunkEnd(
      source,
      firstEnd,
      3,
      (fragment) => fragment.length,
    );

    expect(source.slice(0, firstEnd)).toBe("0123");
    expect(source.slice(firstEnd, secondEnd)).toBe("456");
    expect(findContextSummaryChunkEnd(source, 0, 0, (fragment) => fragment.length)).toBe(0);
  });
});
