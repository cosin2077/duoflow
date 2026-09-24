import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { createId, ResearchAnchorRecordSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ResearchAnchorIcons } from "./research-anchor-icons";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function record(kind: "translation" | "explanation" | "agent") {
  return ResearchAnchorRecordSchema.parse({
    id: createId("research"),
    pageKey: "https://example.test/",
    anchor: { exact: "目标文本", prefix: "", suffix: "", start: 0, end: 4 },
    kind,
    content: kind === "translation" ? "translated" : "explained",
    model: "test-model",
    ...(kind === "translation" ? { targetLanguage: "zh-CN" } : {}),
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("ResearchAnchorIcons", () => {
  it("renders Light DOM icons with distinct accessible labels and opens the selected record", async () => {
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const original = Range.prototype.getBoundingClientRect;
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const onOpen = vi.fn();
    const translation = record("translation");
    const explanation = record("explanation");

    try {
      render(<ResearchAnchorIcons records={[translation, explanation]} onOpen={onOpen} />);

      expect(screen.getByRole("button", { name: "打开已保存翻译" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "打开已保存解释" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "打开已保存解释" })).toHaveStyle({ top: "66px" });
      screen.getByRole("button", { name: "打开已保存翻译" }).click();
      expect(onOpen).toHaveBeenCalledWith(translation, { x: window.innerWidth - 38, y: 30 });
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });
});
