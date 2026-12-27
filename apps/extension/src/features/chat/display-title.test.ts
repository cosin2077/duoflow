import { describe, expect, it } from "vitest";
import { displayConversationTitle } from "./display-title";

describe("conversation display title", () => {
  it("cleans the shared header/history prefix without truncating the title", () => {
    expect(displayConversationTitle(" ## **一个超过九个字的完整历史会话标题")).toBe(
      "一个超过九个字的完整历史会话标题",
    );
    expect(displayConversationTitle("普通标题 # 内容")).toBe("普通标题 # 内容");
    expect(displayConversationTitle(" # > ** ")).toBe("新会话");
    expect(displayConversationTitle("## **服务器概览**| `节点`")).toBe("服务器概览 节点");
    expect(displayConversationTitle("[部署记录](https://example.com) ~~已过期~~")).toBe(
      "部署记录 已过期",
    );
    expect(displayConversationTitle("RENAMED_SESS_A_2026")).toBe("RENAMED_SESS_A_2026");
  });
});
