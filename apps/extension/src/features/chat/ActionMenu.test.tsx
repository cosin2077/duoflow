import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionMenu } from "./ActionMenu";

afterEach(cleanup);
describe("ActionMenu", () => {
  it("skips disabled actions, supports arrows and returns Escape focus", async () => {
    render(
      <ActionMenu label="会话操作">
        <button type="button" title="重命名">
          A
        </button>
        <button type="button" disabled title="不可用">
          B
        </button>
        <button type="button" title="删除">
          C
        </button>
      </ActionMenu>,
    );
    const trigger = screen.getByRole("button", { name: "会话操作" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const first = screen.getByRole("menuitem", { name: /A\s*重命名/u });
    const last = screen.getByRole("menuitem", { name: /C\s*删除/u });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Home" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "End" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
  it("runs an action once and closes on outside, viewport and another menu", async () => {
    const action = vi.fn();
    render(
      <>
        <ActionMenu label="一">
          <button type="button" title="动作" onClick={action}>
            执行
          </button>
        </ActionMenu>
        <ActionMenu label="二">
          <button type="button">另一</button>
        </ActionMenu>
      </>,
    );
    const first = screen.getByRole("button", { name: "一" });
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("menuitem"));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(action).toHaveBeenCalledOnce();
    fireEvent.click(first);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(first);
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("button", { name: "二" }));
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getByRole("menu", { name: "二" })).toBeInTheDocument();
  });
});
