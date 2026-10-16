import { describe, expect, it } from "vitest";
import { toolElementLabel, toolResultSummary, toolSummary } from "./tool-presentation";

const call = (name: string, args: Record<string, unknown> = {}) =>
  ({ id: "c", name, arguments: args, status: "committed" }) as never;

describe("tool card labels and result summaries", () => {
  it("names the element from the page-reported label", () => {
    const result = JSON.stringify({ clicked: true, verified: true, label: "Submit order" });
    expect(toolSummary(call("click_element", { idx: 7 }), toolElementLabel(result))).toBe(
      "点击「Submit order」",
    );
    expect(toolSummary(call("click_element", { idx: 7 }))).toBe("点击元素 7");
    expect(toolResultSummary(call("click_element"), result)).toBe("页面已响应");
  });

  it("summarises reads and searches", () => {
    expect(
      toolResultSummary(call("get_page_text"), JSON.stringify({ text: "abc", truncated: true })),
    ).toBe("3 字（已截断）");
    expect(toolResultSummary(call("web_search"), JSON.stringify({ results: [1, 2] }))).toBe(
      "2 条结果",
    );
    expect(toolResultSummary(call("web_search"), JSON.stringify({ ok: false }))).toBeUndefined();
  });
});
