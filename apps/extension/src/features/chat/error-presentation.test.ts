import { describe, expect, it } from "vitest";
import { presentError } from "./error-presentation";

describe("presentError", () => {
  it("maps raw English provider failures to one Chinese summary with raw details", () => {
    expect(presentError("请求失败：Provider HTTP 401: unauthorized")).toMatchObject({
      summary: "API 密钥无效或已过期",
      settingsRelated: true,
      detail: "Provider HTTP 401: unauthorized",
    });
    expect(presentError("The OpenAI-compatible stream is invalid (choices: x)").summary).toBe(
      "模型返回的数据无法解析",
    );
    expect(presentError("Failed to fetch").summary).toBe("网络连接失败");
    expect(presentError("weird thing happened").summary).toBe("请求失败");
  });

  it.each([
    "The sender document is not registered",
    "STALE_TARGET: page changed",
    "STALE_TARGET: approval view closed",
  ])("explains lost page context without inventing a cause: %s", (message) => {
    expect(presentError(message)).toMatchObject({
      summary: "页面连接已失效",
      hint: "请回到目标网页，等待加载完成后重试；仍不可用时刷新页面。",
    });
  });

  it("keeps short Chinese messages verbatim", () => {
    expect(presentError("请求失败：模型服务暂时不可用").summary).toBe("模型服务暂时不可用");
  });
});
