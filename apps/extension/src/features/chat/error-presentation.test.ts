import { describe, expect, it } from "vitest";
import { presentError } from "./error-presentation";

describe("presentError", () => {
  it("explains a stale stop receipt without exposing raw English in the alert", () => {
    expect(presentError("The run is not active")).toMatchObject({
      summary: "任务状态已更新",
      detail: "The run is not active",
      settingsRelated: false,
    });
  });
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

  it("summarizes the provider stream timeout messages emitted by run-agent", () => {
    for (const message of [
      "The provider returned no valid stream event within 180 seconds",
      "The model produced no output within 180 seconds",
      "The model stream made no progress for 180 seconds",
    ]) {
      expect(presentError(message)).toMatchObject({
        summary: "请求超时",
        hint: "网络较慢或模型响应过久，可手动重试。",
      });
    }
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

  it("explains a DNS failure as a settings problem instead of a generic network error", () => {
    const presented = presentError(
      "请求失败：无法解析模型服务地址（DNS）：Failed to fetch · getaddrinfo ENOTFOUND invalid.example",
    );
    expect(presented).toMatchObject({
      summary: "无法解析模型服务地址",
      settingsRelated: true,
    });
    expect(presented.detail).toContain("ENOTFOUND");
  });

  it("offers settings for an unclassified provider failure", () => {
    // No rule matches this text, so the endpoint is the most likely culprit.
    expect(presentError("The provider returned an unexpected response shape").settingsRelated).toBe(
      true,
    );
    // An upstream/server outage keeps pointing at retrying, not at the configuration.
    expect(presentError("upstream rejected the request").settingsRelated).toBe(false);
  });

  it("keeps short Chinese messages verbatim", () => {
    expect(presentError("请求失败：模型服务暂时不可用").summary).toBe("模型服务暂时不可用");
  });

  it("strips raw Provider stream error prefix from Chinese provider messages while preserving detail", () => {
    const raw =
      "请求失败：Provider stream error: 1301 系统检测到输入或生成内容可能包含不安全或敏感内容，请您避免输入易产生敏感内容的提示语，感谢您的配合。";
    const presented = presentError(raw);
    expect(presented.summary).toBe(
      "1301 系统检测到输入或生成内容可能包含不安全或敏感内容，请您避免输入易产生敏感内容的提示语，感谢您的配合。",
    );
    expect(presented.detail).toBe(
      "Provider stream error: 1301 系统检测到输入或生成内容可能包含不安全或敏感内容，请您避免输入易产生敏感内容的提示语，感谢您的配合。",
    );
  });

  it("classifies unknown or unregistered tool failures without directing users to model settings", () => {
    for (const message of [
      "Model requested an unknown tool: click",
      "Tool foo not found",
      "UI tool is not registered",
    ]) {
      expect(presentError(message)).toMatchObject({
        summary: "工具调用失败",
        settingsRelated: false,
      });
    }
  });

  it("classifies Live configuration errors with settingsTarget='live' instead of generic model settings", () => {
    expect(
      presentError(
        "未配置 Google Gemini API Key，请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」填写有效凭据后再开启 Live。",
      ),
    ).toMatchObject({
      summary: "Live 模式尚未配置 Google Gemini API Key",
      settingsRelated: true,
      settingsTarget: "live",
    });
    expect(presentError("Live 模式尚未配置 Google Gemini API Key")).toMatchObject({
      summary: "Live 模式尚未配置 Google Gemini API Key",
      settingsRelated: true,
      settingsTarget: "live",
    });
    expect(presentError("实时视频流模型已关闭")).toMatchObject({
      summary: "实时视频流模型已关闭",
      settingsRelated: true,
      settingsTarget: "live",
    });
    expect(
      presentError(
        "模型「gemini-2.5-flash」不支持 Gemini Live Interactions API，请改用 gemini-live-1 或 gemini-live-duplex-1。",
      ),
    ).toMatchObject({
      summary: "Live 模式当前所选模型不受支持",
      settingsRelated: true,
      settingsTarget: "live",
    });
  });
});
