import { describe, expect, it } from "vitest";
import { displayConversationTitle } from "./display-title";

describe("conversation display title", () => {
  it("cleans the shared header/history prefix without truncating the title", () => {
    expect(displayConversationTitle(" ## **一个超过九个字的完整历史会话标题")).toBe(
      "一个超过九个字的完整历史会话标题",
    );
    expect(displayConversationTitle("普通标题 # 内容")).toBe("普通标题 # 内容");
    expect(displayConversationTitle(" # > ** ")).toBe("新会话");
  });
});
