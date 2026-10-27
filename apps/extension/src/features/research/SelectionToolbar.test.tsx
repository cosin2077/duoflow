import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SelectionToolbar } from "./selection-toolbar";

afterEach(cleanup);

it("matches the userscript selection bar: icon plus label, speak hidden until enabled", () => {
  const { rerender } = render(
    <SelectionToolbar
      text="示例选区"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
    />,
  );

  for (const label of ["高亮", "注释", "翻译", "问 Agent"]) {
    expect(screen.getByText(label)).toBeVisible();
  }
  expect(screen.queryByText("朗读")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "高亮" })).toHaveAttribute(
    "title",
    expect.stringContaining("高亮颜色"),
  );
  expect(screen.getByRole("toolbar")).toHaveClass("wa-sel-bar");

  rerender(
    <SelectionToolbar
      text="示例选区"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      speakEnabled
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: "朗读" })).toBeVisible();
});
