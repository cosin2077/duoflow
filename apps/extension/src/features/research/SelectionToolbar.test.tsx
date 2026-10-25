import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SelectionToolbar } from "./selection-toolbar";

afterEach(cleanup);

it("shows short visible labels at wide widths while keeping tooltip names", () => {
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
  expect(screen.getByRole("button", { name: "翻译选中文本" })).toHaveAttribute("title", "翻译");
  expect(screen.getByRole("button", { name: "询问 Inline Agent" })).toHaveAttribute("title", "询问");
});
