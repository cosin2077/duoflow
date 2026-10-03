import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createId, ResearchAnchorRecordSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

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
    } finally {
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value: original,
      });
    }
  });

  it("shows the actions when hovering the persisted text mark and continues beside that quote", async () => {
    const article = document.createElement("article");
    const agent = record("agent");
    const mark = document.createElement("mark");
    mark.dataset.webAssistResearch = agent.id;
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
});
