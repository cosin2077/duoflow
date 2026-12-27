import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionMenu } from "./ActionMenu";

afterEach(cleanup);
describe("ActionMenu", () => {
  it("keeps every sidepanel action in one flat list with no nested submenu", async () => {
    const exportAction = vi.fn();
    render(
      <ActionMenu label="更多对话操作" compact>
        <button type="button">历史会话</button>
        <button type="button" className="wa-r9-secondary-action" onClick={exportAction}>
          导出 Markdown
        </button>
      </ActionMenu>,
    );
    const trigger = screen.getByRole("button", { name: "更多对话操作" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "导出 Markdown" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "更多操作" })).toBeNull();
    expect(screen.getByRole("menu")).toHaveClass("wa-sidepanel-menu");
    expect(screen.getByRole("menuitem", { name: "导出 Markdown" })).toHaveClass(
      "wa-r9-secondary-action-first",
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "导出 Markdown" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(exportAction).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
  });
  it("suppresses pointer/programmatic rings until keyboard navigation", async () => {
    render(
      <ActionMenu label="更多">
        <button type="button">操作</button>
      </ActionMenu>,
    );
    const trigger = screen.getByRole("button", { name: "更多" });
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu");
    expect(menu).toHaveClass("wa-pointer-focus");
    fireEvent.click(screen.getByRole("menuitem"));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveClass("wa-pointer-focus");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByRole("menu")).not.toHaveClass("wa-pointer-focus");
    fireEvent.keyDown(screen.getByRole("menuitem"), { key: "Escape" });
    expect(trigger).not.toHaveClass("wa-pointer-focus");
  });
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
    const first = screen.getByRole("menuitem", { name: "重命名" });
    const last = screen.getByRole("menuitem", { name: "删除" });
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
  it("announces titled actions once and does not duplicate an existing visible label", () => {
    render(
      <ActionMenu label="更多">
        <button type="button" title="导出">
          <svg role="img" aria-label="导出" />
          <span>导出</span>
        </button>
      </ActionMenu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    const item = screen.getByRole("menuitem", { name: "导出" });
    expect(item).toHaveTextContent(/^导出$/);
  });
  it("shows accessible names for icon-only items instead of using menu tooltips", () => {
    render(
      <ActionMenu label="会话操作">
        <button type="button" aria-label="导出 Markdown" title="导出 Markdown">
          <svg aria-hidden="true" />
        </button>
      </ActionMenu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "会话操作" }));
    const item = screen.getByRole("menuitem", { name: "导出 Markdown" });
    expect(item).not.toHaveAttribute("title");
    expect(item).not.toHaveAttribute("data-tip");
    expect(item).toHaveTextContent("导出 Markdown");
  });
  it("keeps accessible labels visible for disabled sidepanel secondary actions", () => {
    render(
      <ActionMenu label="更多对话操作" compact>
        <button type="button" aria-label="历史会话">
          历史会话
        </button>
        <button
          type="button"
          className="wa-r9-secondary-action"
          aria-label="导出会话为 JSON"
          disabled
        >
          <svg aria-hidden="true" />
        </button>
      </ActionMenu>,
    );
    const trigger = screen.getByRole("button", { name: "更多对话操作" });
    expect(trigger).not.toHaveAttribute("title");
    expect(trigger).toHaveAttribute("data-tip", "更多对话操作");
    fireEvent.click(trigger);
    const item = screen.getByRole("menuitem", { name: "导出会话为 JSON" });
    expect(item).toBeDisabled();
    expect(item.querySelector("span")).toHaveTextContent("导出会话为 JSON");
    expect(item).not.toHaveAttribute("title");
  });
  it("renders a lone secondary action as a first-level row", () => {
    render(
      <ActionMenu label="更多对话操作" compact>
        <button type="button" className="wa-r9-secondary-action" aria-label="在页面输入">
          在页面输入
        </button>
      </ActionMenu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "更多对话操作" }));
    expect(screen.getByRole("menuitem", { name: "在页面输入" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "更多操作" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "在页面输入" })).not.toHaveClass(
      "wa-r9-secondary-action-first",
    );
  });
  it("lets Tab and Shift+Tab leave the menu without a focus trap", () => {
    render(
      <ActionMenu label="操作">
        <button type="button">动作</button>
      </ActionMenu>,
    );
    const trigger = screen.getByRole("button", { name: "操作" });
    for (const shiftKey of [false, true]) {
      fireEvent.click(trigger);
      const action = screen.getByRole("menuitem");
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(action, event);
      expect(event.defaultPrevented).toBe(false);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(trigger).toHaveFocus();
    }
  });
  it("never combines native title and instant tooltip on one control", () => {
    const { container } = render(
      <ActionMenu label="更多操作">
        <button type="button" aria-label="下载" title="下载">
          <svg aria-hidden="true" />
        </button>
      </ActionMenu>,
    );
    for (const control of container.querySelectorAll("button, [role='menuitem']")) {
      expect(control.hasAttribute("title") && control.hasAttribute("data-tip")).toBe(false);
    }
    expect(screen.getByRole("button", { name: "更多操作" })).toHaveAttribute(
      "data-tip",
      "更多操作",
    );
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
    expect(first).toHaveFocus();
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

it.each([
  { align: "start" as const, x: 120, y: 100, left: 120, top: 124, origin: "top left" },
  { align: "end" as const, x: 120, y: 100, left: 8, top: 124, origin: "top right" },
  { align: "start" as const, x: 900, y: 720, left: 816, top: 576, origin: "bottom left" },
])("anchors $align and clamps/flips with matching origin", ({ align, x, y, left, top, origin }) => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(140);
  const { unmount } = render(
    <ActionMenu label="定位菜单" align={align}>
      <button type="button">选项</button>
    </ActionMenu>,
  );
  const trigger = screen.getByRole("button", { name: "定位菜单" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
    left: x,
    right: x + 60,
    top: y,
    bottom: y + 20,
  } as DOMRect);
  fireEvent.click(trigger);
  const menu = screen.getByRole("menu");
  expect(menu.style.left).toBe(`${left}px`);
  expect(menu.style.top).toBe(`${top}px`);
  expect(menu.style.transformOrigin).toBe(origin);
  unmount();
  vi.restoreAllMocks();
});

it("exposes the same handlers as inline header actions without an overflow trigger", () => {
  const onClick = vi.fn();
  render(
    <ActionMenu label="更多对话操作" inline>
      <button type="button" aria-label="导出会话为 JSON" onClick={onClick}>
        <svg aria-hidden="true" />
      </button>
      <button type="button" className="wa-r1-compact-header-item" aria-label="历史会话">
        历史会话
      </button>
    </ActionMenu>,
  );
  expect(screen.queryByRole("button", { name: "更多对话操作" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "历史会话" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "导出会话为 JSON" }));
  expect(onClick).toHaveBeenCalledOnce();
});

it("closes the overflow from its trigger without bubbling Escape into the page panel", () => {
  const parentKey = vi.fn();
  render(
    <dialog open onKeyDown={parentKey}>
      <ActionMenu label="更多对话操作">
        <button type="button">打开文件</button>
      </ActionMenu>
    </dialog>,
  );
  const trigger = screen.getByRole("button", { name: "更多对话操作" });
  fireEvent.click(trigger);
  expect(screen.getByRole("menu")).toBeInTheDocument();
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(parentKey).not.toHaveBeenCalled();
});

it("wraps bare text children in an ellipsizing label span", () => {
  render(
    <ActionMenu label="更多操作">
      <button type="button" aria-label="超长菜单标签">
        <svg aria-hidden="true" />
        超长菜单标签
      </button>
    </ActionMenu>,
  );
  fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
  const item = screen.getByRole("menuitem", { name: "超长菜单标签" });
  expect(item.querySelector("span.wa-action-menu-label")).toHaveTextContent("超长菜单标签");
});
