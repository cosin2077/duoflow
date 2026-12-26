import { describe, expect, it } from "vitest";

import {
  composeContextSummary,
  contextSummaryInstruction,
  contextSummaryOutputLimit,
  findContextSummaryChunkEnd,
  prepareContextSummaryUserHistory,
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
  it("uses the userscript compact protocol and keeps the super mode notice", () => {
    const instruction = contextSummaryInstruction("super");

    expect(instruction).toContain("1. 用户的最终目标与偏好");
    expect(instruction).toContain("9. 可选的下一步");
    expect(instruction).toContain("全量压缩");
    expect(instruction).toContain("<compact_request>");
    expect(instruction).toContain("优先保留最新有效目标、用户纠正、约束");
    expect(instruction).toContain("9. 可选的下一步");
    expect(instruction).toContain("不超过 4500 tokens");
    expect(contextSummaryInstruction("normal", false, false, 8_192)).toContain(
      "不超过 3686 tokens",
    );
    expect(contextSummaryInstruction("normal", false, false, 16_384)).toContain(
      "不超过 6000 tokens",
    );
    expect(contextSummaryInstruction("normal")).toContain("独立附录");
    expect(contextSummaryInstruction("normal", false, true)).toContain("用户原文超过预算");
    expect(instruction).not.toContain("<analysis>");
    expect(contextSummaryInstruction("normal", true)).toContain("更精简地重写");
  });

  it("uses the upstream output cap in both modes", () => {
    expect(contextSummaryOutputLimit("normal")).toBe(10_000);
    expect(contextSummaryOutputLimit("super")).toBe(10_000);
  });

  it("accepts complete nine section handoff summaries", () => {
    expect(validateContextSummary(summary)).toMatchObject({ ok: true, missing: [] });
  });

  it("accepts heading aliases and reports absent recovery sections", () => {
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
    expect(validateContextSummary("乱码摘要")).toMatchObject({ ok: true });
  });

  it("accepts concise summaries with a subset of the recovery sections", () => {
    const partial = [
      "用户的最终目标与偏好：继续修复。",
      "当前工作：测试失败。",
      "可选的下一步：重新运行测试。",
    ].join("\n");
    expect(validateContextSummary(partial)).toMatchObject({ ok: true });
  });

  it("accepts non-empty free text and missing sections while reporting them for diagnostics", () => {
    const freeText = "导出修复已经完成，下载测试还没执行。下一步运行下载测试。";
    expect(validateContextSummary(freeText)).toMatchObject({
      ok: true,
      missing: expect.arrayContaining(["用户的最终目标与偏好", "当前工作", "可选的下一步"]),
    });
    expect(
      validateContextSummary("## Current progress\nExport fix implemented; download test pending."),
    ).toMatchObject({ ok: true });
  });

  it("rejects output with only headings, markup wrappers, or punctuation", () => {
    for (const empty of [
      "1. 用户的最终目标与偏好\n2. 当前工作",
      "...",
      "---\n***",
      "```markdown\n...\n```",
      "<summary>\n…\n</summary>",
    ]) {
      expect(validateContextSummary(empty).ok, empty).toBe(false);
    }
  });

  it("keeps recent canonical user text and attachment metadata within its own budget", () => {
    const history = prepareContextSummaryUserHistory(
      [
        { id: "u1", text: `旧要求 ${"旧".repeat(12_000)}` },
        {
          id: "u2",
          text: "HEAD 最新纠正 TAIL",
          attachments: [
            { id: "artifact-1", name: "report.pdf", mimeType: "application/pdf", size: 5 },
          ],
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

  it("composes user history once and excludes optional model generated user history on overflow", () => {
    const generated = summary.replace("6. 所有用户消息：用户要求完成该功能。\n", "");
    const history = prepareContextSummaryUserHistory(
      [{ id: "u1", text: "完成该功能" }],
      (v) => v.length,
    );
    const composed = composeContextSummary(generated, history, (v) => v.length);
    expect(composed?.match(/6\. 所有用户消息/g)).toHaveLength(1);
    expect(composed).toContain('"text":"完成该功能"');

    const overflowHistory = {
      overflow: true,
      text: "最近用户原文：HEAD TAIL",
      entries: [],
    };
    expect(composeContextSummary(generated, overflowHistory, (v) => v.length)).toContain(
      "最近用户原文：HEAD TAIL",
    );
    const withOversizedBrief = generated.replace(
      "5. 已解决的问题与进行中的排查：实现已完成。\n",
      `5. 已解决的问题与进行中的排查：实现已完成。\n6. 所有用户消息：${"要求".repeat(3_000)}\n`,
    );
    const withCanonicalOnly = composeContextSummary(
      withOversizedBrief,
      overflowHistory,
      (v) => v.length,
    );
    expect(withCanonicalOnly).toContain("最近用户原文：HEAD TAIL");
    expect(withCanonicalOnly).not.toContain("要求".repeat(100));
  });

  it("composes overflowing canonical user history when the summary omits its optional section", () => {
    const history = {
      overflow: true,
      text: "最近用户原文：HEAD TAIL",
      entries: [],
    };
    const composed = composeContextSummary(
      "导出修复已经完成。下一步运行下载测试。",
      history,
      (value) => value.length,
    );
    expect(composed).toContain("6. 所有用户消息");
    expect(composed).toContain("HEAD TAIL");
    expect(composed).not.toContain("用户要求简述（模型生成）");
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

  it("caps extracted user history and composed summary to a tighter window budget", () => {
    const manyUsers = Array.from({ length: 40 }, (_, index) => ({
      id: `u${index + 1}`,
      text: `第 ${index + 1} 轮：请核对运营看板中第 ${index + 1} 批订单的异常状态并记录结论。`,
    }));
    const history = prepareContextSummaryUserHistory(manyUsers, (value) => value.length, 600);
    expect(history.overflow).toBe(true);
    expect(history.text).toContain("第 40 轮");
    expect(history.text).not.toContain("第 1 轮");
    expect(`6. 所有用户消息\n${history.text}`.length).toBeLessThanOrEqual(600);

    const composed = composeContextSummary(summary, history, (value) => value.length, 600);
    expect(composed).toBeDefined();
    expect(composed).toContain("第 40 轮");
  });

  it("recognizes section 6 heading '用户要求的演变与关键纠正' without duplicating section 6", () => {
    const promptAligned = summary.replace(
      "6. 所有用户消息：用户要求完成该功能。",
      "6. 用户要求的演变与关键纠正：用户最初要求橙色，后改为青色并确定编号 K-204。",
    );
    const validation = validateContextSummary(promptAligned);
    expect(validation.ok).toBe(true);
    expect(validation.missing).toEqual([]);
    const history = prepareContextSummaryUserHistory(
      [{ id: "u1", text: "请把配色改为青色，编号 K-204。" }],
      (value) => value.length,
    );
    const composed = composeContextSummary(promptAligned, history, (value) => value.length);
    expect(composed).toBeDefined();
    expect(composed?.match(/^6\.\s/gm)).toHaveLength(1);
    expect(composed).toContain("K-204");
  });

  it("preserves unrecognized numbered sections after section 6 during normalization", () => {
    const withUnrecognizedHeadings = [
      "1. 用户的最终目标与偏好：完成发布验收。",
      "2. 关键技术概念与使用的工具：Vitest。",
      "3. 涉及的页面与操作：Options 页面。",
      "4. 错误与修复：无。",
      "5. 已解决的问题与进行中的排查：已修复 P1。",
      "6. 用户要求的演变与关键纠正：仅保留核心回归。",
      "7. 当前工作进度：保留标记 MARKER-WORK-7。",
      "8. 下一步具体行动：保留标记 MARKER-NEXT-8。",
      "9. 补充备忘录：保留标记 MARKER-EXTRA-9。",
    ].join("\n");
    const history = prepareContextSummaryUserHistory(
      [{ id: "u1", text: "请保留后续章节正文" }],
      (value) => value.length,
    );
    const composed = composeContextSummary(
      withUnrecognizedHeadings,
      history,
      (value) => value.length,
    );
    expect(composed).toBeDefined();
    expect(composed).toContain("MARKER-WORK-7");
    expect(composed).toContain("MARKER-NEXT-8");
    expect(composed).toContain("MARKER-EXTRA-9");
  });
});
