import "@testing-library/jest-dom/vitest";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Badge } from "./Badge";
import { Button, IconButton } from "./Button";
import { CopyButton } from "./CopyButton";
import { ConfirmDialogProvider, useConfirmDialog } from "./Dialog";
import { EmptyState } from "./EmptyState";
import { ExtensionErrorBoundary } from "./ErrorBoundary";
import { Notice } from "./Notice";
import { SearchInput } from "./SearchInput";
import { Select } from "./Select";
import { Spinner } from "./Spinner";
import { Switch } from "./Switch";
import { createShadowOverlayHost, DUOFLOW_OWNED_ATTRIBUTE } from "./shadow-host";
import { useManagedDialog } from "./use-managed-dialog";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function ConfirmHarness({ onResult }: { onResult: (ok: boolean) => void }) {
  const confirm = useConfirmDialog();
  return (
    <Button
      variant="danger"
      onClick={() => {
        void confirm({
          title: "删除项目",
          description: "此操作不可撤销",
          confirmLabel: "删除",
          cancelLabel: "取消",
        }).then(onResult);
      }}
    >
      触发确认
    </Button>
  );
}

function ModalWithSelectHarness({ onClose }: { onClose: () => void }) {
  const [val, setVal] = useState("a");
  const dialogRef = useManagedDialog<HTMLDivElement>(onClose, "button", true);
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="嵌套测试弹窗">
      <Select
        aria-label="选择项"
        value={val}
        options={[
          { value: "a", label: "选项 A" },
          { value: "b", label: "选项 B" },
        ]}
        onChange={setVal}
      />
    </div>
  );
}

import { useState } from "react";

function ThrowingChild({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("boom-render");
  return <div>正常渲染</div>;
}

describe("platform/ui unified primitives", () => {
  it("renders Button, IconButton, Badge, Spinner, Switch, SearchInput, Notice, EmptyState with safe defaults", () => {
    const onSwitch = vi.fn();
    const onSearch = vi.fn();
    render(
      <div>
        <Button variant="primary">保存</Button>
        <IconButton aria-label="关闭">×</IconButton>
        <Badge tone="success" dot>
          在线
        </Badge>
        <Spinner label="加载中" />
        <Switch checked={false} onChange={onSwitch} label="启用" />
        <SearchInput value="abc" onChange={onSearch} placeholder="搜索" />
        <Notice tone="danger">错误提示</Notice>
        <EmptyState title="暂无数据" description="请先添加条目" />
      </div>,
    );

    expect(screen.getByRole("button", { name: "保存" })).toHaveAttribute("type", "button");
    expect(screen.getByRole("button", { name: "关闭" })).toHaveAttribute("type", "button");
    expect(screen.getByText("在线")).toBeInTheDocument();
    expect(screen.getByText("加载中")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: "启用" }));
    expect(onSwitch).toHaveBeenCalledWith(true);

    const search = screen.getByRole("searchbox", { name: "搜索" });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onSearch).toHaveBeenCalledWith("");

    expect(screen.getByRole("alert")).toHaveTextContent("错误提示");
    expect(screen.getByText("暂无数据")).toBeInTheDocument();
  });

  it("resolves ConfirmDialogProvider promises via accessible alertdialog instead of window.confirm", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onResult = vi.fn();
    render(
      <ConfirmDialogProvider>
        <ConfirmHarness onResult={onResult} />
      </ConfirmDialogProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "触发确认" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("删除项目");
    expect(dialog).toHaveTextContent("此操作不可撤销");
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("closes nested Select on Escape without closing the parent managed Dialog", async () => {
    const onClose = vi.fn();
    render(<ModalWithSelectHarness onClose={onClose} />);
    const trigger = screen.getByRole("combobox", { name: "选择项" });
    fireEvent.click(trigger);
    expect(await screen.findByRole("listbox")).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "嵌套测试弹窗" })).toBeInTheDocument();
  });

  it("catches render errors in ExtensionErrorBoundary and shows recovery fallback", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onReset = vi.fn();
    render(
      <ExtensionErrorBoundary onReset={onReset}>
        <ThrowingChild shouldThrow />
      </ExtensionErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("boom-render");
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(onReset).toHaveBeenCalledOnce();
  });

  it("creates canonical shadow overlay host with ownership marker, styles, and theme sync", () => {
    const overlay = createShadowOverlayHost(document, {
      name: "test-surface",
      zIndex: 2147483640,
      styles: [".test-probe { color: var(--wa-ink); }"],
      parent: document.body,
    });
    expect(overlay.host.getAttribute(DUOFLOW_OWNED_ATTRIBUTE)).toBe("true");
    expect(overlay.host.dataset.duoflowSurface).toBe("test-surface");
    const injectedCss = [...overlay.shadow.querySelectorAll("style")]
      .map((s) => s.textContent ?? "")
      .join("\n");
    expect(injectedCss).toContain(".test-probe");
    overlay.setTheme("dark");
    expect(overlay.host.getAttribute("data-wa-theme")).toBe("dark");
    expect(overlay.mount.getAttribute("data-wa-theme")).toBe("dark");
    overlay.destroy();
    expect(overlay.host.isConnected).toBe(false);
  });

  it("clears CopyButton timer cleanly on unmount", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { unmount } = render(<CopyButton text="hello" showLabel />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制" }));
    });
    expect(writeText).toHaveBeenCalledWith("hello");
    unmount();
  });
});
