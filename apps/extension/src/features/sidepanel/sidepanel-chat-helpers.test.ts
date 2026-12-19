import { describe, expect, it } from "vitest";
import {
  buildSendEnvironment,
  errorText,
  extensionPageLabel,
  historySourceLabel,
  isExtensionPageUrl,
  isStaleRunConflictError,
  unavailablePageHint,
} from "./sidepanel-chat-helpers";

describe("sidepanel-chat-helpers", () => {
  it("classifies extension and unavailable pages accurately", () => {
    expect(isExtensionPageUrl("chrome-extension://abcdef123/options.html")).toBe(true);
    expect(extensionPageLabel("chrome-extension://abcdef123/options.html", "abcdef123")).toContain(
      "设置",
    );
    expect(isExtensionPageUrl("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/a.pdf")).toBe(
      false,
    );
    expect(unavailablePageHint("chrome://extensions")).toContain("浏览器内部页");
    expect(unavailablePageHint("https://example.com/article")).toBeUndefined();
    expect(
      unavailablePageHint(
        "https://web.ics.purdue.edu/~drkelly/ClarkChalmersTheExtendedMind1998.pdf?utm_source=chatgpt.com#page=1",
      ),
    ).toBeUndefined();
    expect(
      unavailablePageHint("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html"),
    ).toBeUndefined();
    expect(historySourceLabel("https://example.com/path")).toBe("example.com");
    expect(
      historySourceLabel(
        "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/https://example.com/paper.pdf",
      ),
    ).toBe("example.com");
    expect(historySourceLabel("about:blank")).toBe("纯对话");
  });

  it("maps stale run conflicts to actionable user messages", () => {
    const conflict = new Error("The conversation already has an active run");
    expect(isStaleRunConflictError(conflict)).toBe(true);
    expect(errorText(conflict, "fallback")).toContain("同步最新状态");
  });

  it("preserves Live Gemini API key errors instead of collapsing them to generic noActiveProvider", () => {
    const liveErr = new Error(
      "未配置 Google Gemini API Key，请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」填写有效凭据后再开启 Live。",
    );
    expect(errorText(liveErr, "fallback")).toContain("未配置 Google Gemini API Key");
    expect(errorText(liveErr, "fallback")).not.toContain("尚未配置模型");

    const normalErr = new Error("No active provider configured");
    expect(errorText(normalErr, "fallback")).toContain("尚未配置模型");
  });

  it("builds send environment with selection metadata and caps references", () => {
    const env = buildSendEnvironment(undefined, [
      {
        id: "ref_1",
        kind: "selection",
        label: "选中：hello",
        text: "hello world",
        sourceUrl: "https://docs.example.com/guide",
      },
    ]);
    expect(env?.selection).toEqual({
      text: "hello world",
      sourceHost: "docs.example.com",
      sourcePath: "/guide",
    });
  });
});
