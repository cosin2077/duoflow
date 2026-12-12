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
