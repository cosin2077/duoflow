import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SelectionToolbar } from "./selection-toolbar";

afterEach(cleanup);

const renderToolbar = (text: string, speakEnabled = false) =>
  render(
    <SelectionToolbar
      text={text}
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      {...(speakEnabled ? { speakEnabled } : {})}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
    />,
  );

it("matches the userscript selection bar: icon plus label, speak hidden until enabled", () => {
  const { rerender } = render(
    <SelectionToolbar
      text="Plain English selection"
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
  const highlight = screen.getByRole("button", { name: "高亮" });
  expect(highlight).not.toHaveAttribute("title");
  expect(highlight).not.toHaveAttribute("data-tip");
  expect(screen.getByRole("toolbar")).toHaveClass("wa-sel-bar");

  rerender(
    <SelectionToolbar
      text="Plain English selection"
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

it("labels the Chinese selection action as 解释 rather than 翻译", () => {
  renderToolbar("选中的是一段中文，翻译工具只会给出释义。");

  expect(screen.getByText("解释")).toBeVisible();
  expect(screen.queryByText("翻译")).not.toBeInTheDocument();
  const action = screen.getByRole("button", { name: "解释" });
  expect(action).not.toHaveAttribute("title");
  expect(action).not.toHaveAttribute("data-tip");
});

it("gives every toolbar button an accessible name", () => {
  renderToolbar("Plain English selection", true);

  // The visible text is the accessible name; labeled controls do not need tooltip attributes.
  for (const name of ["高亮", "注释", "翻译", "问 Agent", "朗读"]) {
    const button = screen.getByRole("button", { name });
    expect(button.textContent?.trim()).toBe(name);
    expect(button).not.toHaveAttribute("title");
    expect(button).not.toHaveAttribute("data-tip");
  }
  expect(screen.queryByRole("button", { name: "关闭划词操作面板" })).not.toBeInTheDocument();
});

it("renders the hover-revealed disable button when onRequestDisable is provided", async () => {
  const onRequestDisable = vi.fn();
  render(
    <SelectionToolbar
      text="Plain English selection"
      position={{ x: 40, y: 60, placement: "top", alignment: "left" }}
      onHighlight={vi.fn()}
      onAnnotate={vi.fn()}
      onTranslate={vi.fn()}
      onAsk={vi.fn()}
      onSpeak={vi.fn()}
      onRequestDisable={onRequestDisable}
    />,
  );

  const disableBtn = screen.getByRole("button", { name: "关闭划词操作面板" });
  expect(disableBtn).toHaveClass("wa-sel-bar-disable");
  disableBtn.click();
  expect(onRequestDisable).toHaveBeenCalledTimes(1);
});
