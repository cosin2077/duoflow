import { describe, expect, it } from "vitest";
import { conversationJson, conversationMarkdown, exportFileBase } from "./conversation-download";

const messages = [
  { role: "user", content: "总结这个页面", createdAt: 1 },
  { role: "tool", content: "{raw}", createdAt: 2 },
  { role: "assistant", content: "这是摘要。", createdAt: 3 },
] as never;

describe("conversation export", () => {
  it("exports readable markdown without tool noise", () => {
    const md = conversationMarkdown("网页总结", messages);
    expect(md).toContain("# 网页总结");
    expect(md).toContain("## 我");
    expect(md).toContain("这是摘要。");
    expect(md).not.toContain("{raw}");
  });

  it("exports structured json", () => {
    const parsed = JSON.parse(conversationJson("网页总结", messages));
    expect(parsed.title).toBe("网页总结");
    expect(parsed.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
  });

  it("builds a safe file name", () => {
    expect(exportFileBase('a/b: "c"')).toMatch(/^a-b-c-\d{4}-\d{2}-\d{2}$/u);
  });
});
