import "@testing-library/jest-dom/vitest";

import { createId, ResearchAnchorRecordSchema } from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UiRootProvider } from "../../platform/ui/ui-root";
import { HOVER_DISMISS_DELAY_MS } from "./hover-surface";
import { ResearchAnchorIcons } from "./research-anchor-icons";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function record(kind: "translation" | "explanation" | "agent") {
  const common = {
    id: createId("research"),
    pageKey: "https://example.test/",
    anchor: { exact: "目标文本", prefix: "", suffix: "", start: 0, end: 4 },
    createdAt: 1,
    updatedAt: 1,
  };
  if (kind === "agent") {
    return ResearchAnchorRecordSchema.parse({
      ...common,
      kind,
      conversationId: createId("conversation"),
    });
  }
  return ResearchAnchorRecordSchema.parse({
    ...common,
    kind,
    content: kind === "translation" ? "translated" : "explained",
    model: "test-model",
    ...(kind === "translation" ? { targetLanguage: "zh-CN" } : {}),
  });
}

describe("ResearchAnchorIcons", () => {
  it("renders Light DOM icons with distinct accessible labels and opens the selected record", async () => {
    const article = document.createElement("article");
    article.textContent = "English 目标文本";
    document.body.append(article);
    const original = Range.prototype.getBoundingClientRect;
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const onOpen = vi.fn();
    const translation = {
      ...record("translation"),
      anchor: { exact: "English", prefix: "", suffix: " 目标文本", start: 0, end: 7 },
    };
    const explanation = record("explanation");

    try {
      render(
        <ResearchAnchorIcons
          records={[translation, explanation]}
          onOpen={onOpen}
          onDelete={vi.fn(async () => true)}
        />,
      );

      expect(screen.getByRole("button", { name: "打开已保存翻译" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "打开已保存解释" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "打开已保存解释" }).parentElement).toHaveStyle({
        top: "66px",
      });
      screen.getByRole("button", { name: "打开已保存翻译" }).click();
      expect(onOpen).toHaveBeenCalledWith(translation, { x: window.innerWidth - 38, y: 30 });
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });

  it("offers accessible continue and confirmed delete actions on hover and focus", async () => {
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const original = Range.prototype.getBoundingClientRect;
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const agent = record("agent");
    const onOpen = vi.fn();
    const onDelete = vi.fn(async () => false);

    try {
      render(<ResearchAnchorIcons records={[agent]} onOpen={onOpen} onDelete={onDelete} />);

      const icon = screen.getByRole("button", { name: "打开已保存 Inline 对话" });
      fireEvent.focus(icon);
      expect(screen.getByRole("button", { name: "继续对话：目标文本" })).toBeInTheDocument();
      const deleteButton = screen.getByRole("button", { name: "删除对话：目标文本" });
      fireEvent.click(deleteButton);

      const confirmation = await screen.findByRole("alertdialog", { name: "删除 Inline 对话" });
      expect(confirmation).toHaveTextContent("删除这段对话及全部记录？");
      fireEvent.click(confirmation.querySelector<HTMLButtonElement>("button") as HTMLButtonElement);
      await waitFor(() =>
        expect(confirmation).toHaveTextContent("删除失败；锚点和会话仍保留，请重试。"),
      );
      expect(onDelete).toHaveBeenCalledWith(agent);
      expect(icon).toBeInTheDocument();

      fireEvent.click(confirmation.getElementsByTagName("button")[1] as HTMLButtonElement);
      await waitFor(() =>
        expect(screen.queryByRole("alertdialog", { name: "删除 Inline 对话" })).toBeNull(),
      );
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "删除对话：目标文本" })).toHaveFocus(),
      );
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });

  it("delays pointer dismissal and keeps the strip open while keyboard focus stays inside", () => {
    vi.useFakeTimers();
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const originalBodyTabIndex = document.body.getAttribute("tabindex");
    const agent = record("agent");

    try {
      render(
        <ResearchAnchorIcons
          records={[agent]}
          onOpen={vi.fn()}
          onDelete={vi.fn(async () => true)}
        />,
      );
      const icon = screen.getByRole("button", { name: "打开已保存 Inline 对话" });
      const toolbar = screen.getByRole("toolbar", { name: "网页锚点操作：目标文本" });
      fireEvent.mouseEnter(icon);
      const continueButton = screen.getByRole("button", { name: "继续对话：目标文本" });

      fireEvent.mouseLeave(toolbar);
      act(() => vi.advanceTimersByTime(HOVER_DISMISS_DELAY_MS - 1));
      expect(continueButton).toBeInTheDocument();
      fireEvent.mouseEnter(icon);
      act(() => vi.advanceTimersByTime(HOVER_DISMISS_DELAY_MS + 1));
      expect(continueButton).toBeInTheDocument();

      icon.focus();
      fireEvent.mouseLeave(toolbar);
      act(() => vi.advanceTimersByTime(HOVER_DISMISS_DELAY_MS + 1));
      expect(continueButton).toBeInTheDocument();

      document.body.tabIndex = -1;
      document.body.focus();
      act(() => vi.advanceTimersByTime(HOVER_DISMISS_DELAY_MS));
      expect(screen.queryByRole("button", { name: "继续对话：目标文本" })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      if (originalBodyTabIndex === null) document.body.removeAttribute("tabindex");
      else document.body.setAttribute("tabindex", originalBodyTabIndex);
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("supports arrow navigation and Escape focus recovery in the delete confirmation", async () => {
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const agent = record("agent");

    try {
      render(
        <ResearchAnchorIcons
          records={[agent]}
          onOpen={vi.fn()}
          onDelete={vi.fn(async () => true)}
        />,
      );
      const icon = screen.getByRole("button", { name: "打开已保存 Inline 对话" });
      fireEvent.focus(icon);
      const continueButton = screen.getByRole("button", { name: "继续对话：目标文本" });
      const deleteButton = screen.getByRole("button", { name: "删除对话：目标文本" });

      continueButton.focus();
      fireEvent.keyDown(continueButton, { key: "ArrowRight" });
      expect(deleteButton).toHaveFocus();
      fireEvent.keyDown(deleteButton, { key: "ArrowLeft" });
      expect(continueButton).toHaveFocus();

      fireEvent.click(deleteButton);
      const confirmation = await screen.findByRole("alertdialog", { name: "删除 Inline 对话" });
      const confirmButton = confirmation.querySelector<HTMLButtonElement>("button");
      if (!confirmButton) throw new Error("Delete confirmation action is missing");
      await waitFor(() => expect(confirmButton).toHaveFocus());
      fireEvent.keyDown(confirmButton, { key: "Escape" });

      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "删除对话：目标文本" })).toHaveFocus(),
      );
    } finally {
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("keeps the operation strip recoverable when the delete callback rejects", async () => {
    const article = document.createElement("article");
    const agent = record("agent");
    const mark = document.createElement("mark");
    mark.dataset.duoflowResearch = agent.id;
    mark.textContent = "目标文本";
    article.append(mark);
    document.body.append(article);
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const onDelete = vi
      .fn()
      .mockRejectedValueOnce(new Error("synthetic delete failure"))
      .mockResolvedValueOnce(true);
    const originalBodyTabIndex = document.body.getAttribute("tabindex");

    try {
      render(<ResearchAnchorIcons records={[agent]} onOpen={vi.fn()} onDelete={onDelete} />);
      const icon = screen.getByRole("button", { name: "打开已保存 Inline 对话" });
      fireEvent.focus(icon);
      fireEvent.click(screen.getByRole("button", { name: "删除对话：目标文本" }));
      const confirmation = await screen.findByRole("alertdialog", { name: "删除 Inline 对话" });
      fireEvent.click(confirmation.querySelector<HTMLButtonElement>("button") as HTMLButtonElement);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "删除失败；锚点和会话仍保留，请重试。",
      );
      expect(onDelete).toHaveBeenCalledExactlyOnceWith(agent);
      expect(icon).toBeInTheDocument();
      expect(confirmation).toBeInTheDocument();

      document.body.tabIndex = -1;
      document.body.focus();
      expect(document.activeElement).toBe(document.body);
      vi.useFakeTimers();
      try {
        act(() => {
          fireEvent.mouseOut(mark, { relatedTarget: document.body });
          vi.advanceTimersByTime(HOVER_DISMISS_DELAY_MS);
        });
        expect(confirmation).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }

      const retryButton = confirmation.querySelector<HTMLButtonElement>("button");
      if (!retryButton) throw new Error("Delete confirmation action is missing");
      fireEvent.click(retryButton);
      await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(screen.queryByRole("button", { name: "继续对话：目标文本" })).not.toBeInTheDocument();
    } finally {
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
      if (originalBodyTabIndex === null) document.body.removeAttribute("tabindex");
      else document.body.setAttribute("tabindex", originalBodyTabIndex);
    }
  });

  it("locks confirmation actions and prevents duplicate delete calls while deletion is pending", async () => {
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const agent = record("agent");
    const deletion = Promise.withResolvers<boolean>();
    const onDelete = vi.fn(() => deletion.promise);

    try {
      render(<ResearchAnchorIcons records={[agent]} onOpen={vi.fn()} onDelete={onDelete} />);
      fireEvent.focus(screen.getByRole("button", { name: "打开已保存 Inline 对话" }));
      fireEvent.click(screen.getByRole("button", { name: "删除对话：目标文本" }));
      const confirmation = await screen.findByRole("alertdialog", { name: "删除 Inline 对话" });
      const confirm = confirmation.querySelector<HTMLButtonElement>("button");
      const cancel = confirmation.querySelectorAll<HTMLButtonElement>("button")[1];
      if (!confirm || !cancel) throw new Error("Delete confirmation actions are missing");
      fireEvent.click(confirm);

      await waitFor(() => expect(confirm).toBeDisabled());
      expect(confirm).toHaveTextContent("正在删除");
      expect(cancel).toBeDisabled();
      fireEvent.click(confirm);
      fireEvent.click(cancel);
      expect(onDelete).toHaveBeenCalledExactlyOnceWith(agent);
      expect(confirmation).toBeInTheDocument();

      await act(async () => deletion.resolve(false));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "删除失败；锚点和会话仍保留，请重试。",
      );
    } finally {
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("shows the actions when hovering the persisted text mark and continues beside that quote", async () => {
    const article = document.createElement("article");
    const agent = record("agent");
    const mark = document.createElement("mark");
    mark.dataset.duoflowResearch = agent.id;
    mark.textContent = "目标文本";
    article.append(mark);
    document.body.append(article);
    const original = Range.prototype.getBoundingClientRect;
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const onOpen = vi.fn();

    try {
      render(
        <ResearchAnchorIcons
          records={[agent]}
          onOpen={onOpen}
          onDelete={vi.fn(async () => true)}
        />,
      );
      fireEvent.mouseOver(mark);

      const continueButton = await screen.findByRole("button", {
        name: "继续对话：目标文本",
      });
      fireEvent.click(continueButton);

      expect(onOpen).toHaveBeenCalledWith(agent, { x: 80, y: 52 });
      expect(screen.queryByRole("button", { name: "继续对话：目标文本" })).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });

  it("closes the operation strip after a successful delete callback", async () => {
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const original = Range.prototype.getBoundingClientRect;
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const agent = record("agent");
    const onDelete = vi.fn(async () => true);

    try {
      render(<ResearchAnchorIcons records={[agent]} onOpen={vi.fn()} onDelete={onDelete} />);
      fireEvent.mouseEnter(screen.getByRole("button", { name: "打开已保存 Inline 对话" }));
      fireEvent.click(screen.getByRole("button", { name: "删除对话：目标文本" }));
      const confirmation = await screen.findByRole("alertdialog", {
        name: "删除 Inline 对话",
      });
      fireEvent.click(confirmation.querySelector<HTMLButtonElement>("button") as HTMLButtonElement);

      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "继续对话：目标文本" })).toBeNull(),
      );
      expect(onDelete).toHaveBeenCalledExactlyOnceWith(agent);
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });

  it("filters off-screen anchors, suppresses open anchor hover strip, and dismisses on outside pointerdown (#18, #20)", () => {
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const original = Range.prototype.getBoundingClientRect;
    const agent = record("agent");

    try {
      // Off-screen anchor above viewport must NOT pile up at top: 8px.
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 40, top: -120, right: 120, bottom: -90, width: 80, height: 30 }),
      });
      const { rerender } = render(
        <ResearchAnchorIcons
          records={[agent]}
          onOpen={vi.fn()}
          onDelete={vi.fn(async () => true)}
        />,
      );
      expect(screen.queryByRole("button", { name: "打开已保存 Inline 对话" })).toBeNull();

      // Bring anchor into viewport, verify hideIcons hides it, then verify openAnchorIds suppresses hover strip.
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 40, top: 60, right: 120, bottom: 82, width: 80, height: 22 }),
      });
      rerender(
        <ResearchAnchorIcons
          records={[agent]}
          hideIcons
          onOpen={vi.fn()}
          onDelete={vi.fn(async () => true)}
        />,
      );
      expect(screen.queryByRole("button", { name: "打开已保存 Inline 对话" })).toBeNull();

      rerender(
        <ResearchAnchorIcons
          records={[agent]}
          openAnchorIds={new Set([agent.id])}
          onOpen={vi.fn()}
          onDelete={vi.fn(async () => true)}
        />,
      );
      fireEvent.mouseEnter(screen.getByRole("button", { name: "打开已保存 Inline 对话" }));
      expect(screen.queryByRole("button", { name: "继续对话：目标文本" })).toBeNull();

      // When not open, hover opens the strip and an outside pointerdown dismisses it cleanly.
      rerender(
        <ResearchAnchorIcons
          records={[agent]}
          onOpen={vi.fn()}
          onDelete={vi.fn(async () => true)}
        />,
      );
      fireEvent.mouseEnter(screen.getByRole("button", { name: "打开已保存 Inline 对话" }));
      expect(screen.getByRole("button", { name: "继续对话：目标文本" })).toBeInTheDocument();
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole("button", { name: "继续对话：目标文本" })).toBeNull();
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });

  it("keeps toolbar interactive inside an open ShadowRoot across pointerdown and click", async () => {
    const article = document.createElement("article");
    article.textContent = "目标文本";
    document.body.append(article);
    const shadowHost = document.createElement("div");
    const shadowRoot = shadowHost.attachShadow({ mode: "open" });
    const mount = document.createElement("div");
    mount.className = "wa-root";
    const appMount = document.createElement("div");
    mount.append(appMount);
    shadowRoot.append(mount);
    document.body.append(shadowHost);

    const original = Range.prototype.getBoundingClientRect;
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, top: 30, right: 120, bottom: 52, width: 80, height: 22 }),
    });
    const onOpen = vi.fn();
    const agent = record("agent");

    try {
      render(
        <UiRootProvider container={mount}>
          <ResearchAnchorIcons
            records={[agent]}
            onOpen={onOpen}
            onDelete={vi.fn(async () => true)}
          />
        </UiRootProvider>,
        { container: appMount },
      );

      const trigger = shadowRoot.querySelector<HTMLButtonElement>(
        'button[aria-label="打开已保存 Inline 对话"]',
      );
      expect(trigger).not.toBeNull();
      fireEvent.mouseEnter(trigger as HTMLButtonElement);

      const continueButton = shadowRoot.querySelector<HTMLButtonElement>(
        'button[aria-label="继续对话：目标文本"]',
      );
      expect(continueButton).not.toBeNull();
      fireEvent.pointerDown(continueButton as HTMLButtonElement, { bubbles: true, composed: true });
      // Must stay mounted through pointerdown so the subsequent click fires onOpen.
      expect(shadowRoot.querySelector('button[aria-label="继续对话：目标文本"]')).not.toBeNull();
      fireEvent.click(continueButton as HTMLButtonElement);
      expect(onOpen).toHaveBeenCalledWith(agent, expect.any(Object));
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });
});
