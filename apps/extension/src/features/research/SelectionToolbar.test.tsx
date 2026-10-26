import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SelectionToolbar } from "./selection-toolbar";

afterEach(cleanup);

it("shows short visible labels without duplicating them as tooltips", () => {
  render(
    <SelectionToolbar
      text="示例选区"
      position={{ x: 40, y: 60, placement: "top" }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
    />,
  );

  expect(screen.getByText("翻译")).toBeVisible();
  expect(screen.getByText("问这段")).toBeVisible();
  for (const name of ["翻译选中文本", "询问 Inline Agent"]) {
    const button = screen.getByRole("button", { name });
    expect(button).not.toHaveAttribute("title");
    expect(button).not.toHaveAttribute("data-tip");
  }
  expect(screen.getByRole("button", { name: "高亮选中文本" })).toHaveAttribute("data-tip", "高亮");
});
