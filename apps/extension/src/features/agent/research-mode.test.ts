import { describe, expect, it } from "vitest";

import { isDeepResearchRequest } from "./research-mode";

describe("isDeepResearchRequest", () => {
  it.each(["/research 比较浏览器 Agent 架构"])("detects research requests: %s", (prompt) => {
    expect(isDeepResearchRequest(prompt)).toBe(true);
  });

  it.each([
    "/research-lite 不是研究命令",
    "请帮我深入研究 Chrome 扩展的 MV3 生命周期",
    "对本地优先数据库做一次系统调研",
    "Please deep research: browser agent recovery",
    "研究一下这个变量名",
    "总结当前页面",
  ])("leaves ordinary requests unchanged: %s", (prompt) => {
    expect(isDeepResearchRequest(prompt)).toBe(false);
  });
});
