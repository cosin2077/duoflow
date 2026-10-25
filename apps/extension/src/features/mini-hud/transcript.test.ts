import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { miniEntries } from "./transcript";

function msg(role: "user" | "assistant" | "system" | "tool", content: string, extra = {}) {
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role,
    content,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
}

describe("miniEntries", () => {
  it("keeps only user and assistant content", () => {
    const entries = miniEntries([
      msg("system", "引导"),
      msg("user", "打开设置"),
      msg("assistant", "已打开", { reasoning: "思考中", toolCalls: [] }),
      msg("tool", "工具输出"),
    ]);
    expect(entries.map((entry) => [entry.role, entry.content])).toEqual([
      ["user", "打开设置"],
      ["assistant", "已打开"],
    ]);
  });

  it("drops notices and blank assistant messages", () => {
    const entries = miniEntries([
      msg("assistant", "  "),
      msg("system", "后台任务完成", { kind: "notice", noticeLevel: "info" }),
    ]);
    expect(entries).toEqual([]);
  });

  it("keeps background-tab outcomes because they are user-visible context", () => {
    const entries = miniEntries([
      msg("user", "后台标签页结果", { kind: "background-tab-outcome" }),
    ]);
    expect(entries).toHaveLength(1);
  });
});
