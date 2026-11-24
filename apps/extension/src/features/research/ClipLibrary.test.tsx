import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AnnotationRecordSchema,
  createId,
  ResearchAnchorRecordSchema,
} from "@duoflow/contracts";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClipLibrary, type ClipLibraryProps } from "./ClipLibrary";
import { buildClipEntries, type ClipFilterState } from "./clips";

afterEach(cleanup);

function clipEntries() {
  const conversationId = createId("conversation");
  return buildClipEntries({
    currentPageUrl: "https://example.test/article",
    annotations: [
      AnnotationRecordSchema.parse({
        id: createId("annotation"),
        pageKey: "https://example.test/article",
        anchor: { exact: "当前页高亮", prefix: "", suffix: "", start: 0, end: 6 },
        color: "yellow",
        createdAt: 1,
        updatedAt: 1,
      }),
      AnnotationRecordSchema.parse({
        id: createId("annotation"),
        pageKey: "https://example.test/other",
        anchor: { exact: "跨页注释", prefix: "", suffix: "", start: 0, end: 4 },
        color: "blue",
        note: "待核对",
        createdAt: 2,
        updatedAt: 2,
      }),
    ],
    researchAnchors: [
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        pageKey: "https://example.test/article",
        anchor: { exact: "translation source", prefix: "", suffix: "", start: 7, end: 25 },
        kind: "translation",
        content: "翻译结果",
        model: "translation-model",
        targetLanguage: "zh-CN",
        createdAt: 3,
        updatedAt: 3,
      }),
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        pageKey: "https://example.test/article",
        anchor: { exact: "explanation source", prefix: "", suffix: "", start: 35, end: 53 },
        kind: "explanation",
        content: "解释结果",
        model: "translation-model",
        createdAt: 35,
        updatedAt: 35,
      }),
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        pageKey: "https://example.test/article",
        anchor: { exact: "Agent 来源", prefix: "", suffix: "", start: 26, end: 34 },
        kind: "agent",
        conversationId,
        createdAt: 4,
        updatedAt: 4,
      }),
    ],
    conversationTitles: new Map([[conversationId, "调研会话"]]),
  });
}

function StatefulClipLibrary(props: Omit<ClipLibraryProps, "state" | "onStateChange">) {
  const [state, setState] = useState<ClipFilterState>({ scope: "page", kind: "all", query: "" });
  return <ClipLibrary {...props} state={state} onStateChange={setState} />;
}

function callbacks(): Omit<ClipLibraryProps, "entries" | "state" | "onStateChange"> {
  return {
    onLocate: vi.fn(),
    onEditAnnotation: vi.fn(),
    onCycleAnnotationColor: vi.fn(),
    onOpenTranslation: vi.fn(),
    onRetranslate: vi.fn(),
    onOpenConversation: vi.fn(),
    onDelete: vi.fn(),
  };
}

describe("ClipLibrary", () => {
  it("filters projected entries by page, site, type, and search text", async () => {
    const user = userEvent.setup();
    render(<StatefulClipLibrary entries={clipEntries()} {...callbacks()} />);

    expect(screen.getByText("当前页高亮")).toBeInTheDocument();
    expect(screen.queryByText("跨页注释")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "当前网站" }));
    expect(screen.getByText("跨页注释")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "注释" }));
    expect(screen.getByText("跨页注释")).toBeInTheDocument();
    expect(screen.queryByText("当前页高亮")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "当前页面" }));
    await user.click(screen.getByRole("button", { name: "解释" }));
    expect(screen.getByText("explanation source")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "查看详情：explanation source" }),
    ).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "搜索摘录" }), "不存在");
    expect(screen.getByText("没有匹配的摘录")).toBeInTheDocument();
  });

  it("offers the source-specific actions from the upstream library", async () => {
    const handlers = callbacks();
    const user = userEvent.setup();
    render(<StatefulClipLibrary entries={clipEntries()} {...handlers} />);

    await user.click(screen.getByRole("button", { name: "定位原文: 当前页高亮" }));
    await user.click(screen.getByRole("button", { name: "切换颜色：当前页高亮" }));
    await user.click(screen.getByRole("button", { name: "添加注释：当前页高亮" }));
    await user.click(screen.getByRole("button", { name: "查看详情：translation source" }));
    await user.click(screen.getByRole("button", { name: "重新生成：translation source" }));
    await user.click(screen.getByRole("button", { name: "打开会话：Agent 来源" }));
    await user.click(screen.getByRole("button", { name: "删除摘录：Agent 来源" }));

    expect(handlers.onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "确认删除这条问 Agent 记录及其绑定的完整主会话？",
    );
    await user.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "删除摘录：Agent 来源" }),
    );

    expect(handlers.onLocate).toHaveBeenCalledOnce();
    expect(handlers.onCycleAnnotationColor).toHaveBeenCalledOnce();
    expect(handlers.onEditAnnotation).toHaveBeenCalledOnce();
    expect(handlers.onOpenTranslation).toHaveBeenCalledOnce();
    expect(handlers.onRetranslate).toHaveBeenCalledOnce();
    expect(handlers.onOpenConversation).toHaveBeenCalledOnce();
    expect(handlers.onDelete).toHaveBeenCalledOnce();
  });

  it("labels an unavailable Agent conversation and removes its open action", () => {
    const entries = clipEntries().map((entry) =>
      entry.kind === "conversation" ? { ...entry, conversationAvailable: false } : entry,
    );
    render(<StatefulClipLibrary entries={entries} {...callbacks()} />);

    expect(screen.getByText("会话已失效")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开会话：Agent 来源" })).not.toBeInTheDocument();
  });

  it("labels a current-page clip whose original quote changed", () => {
    const entries = clipEntries().map((entry) =>
      entry.text === "当前页高亮" ? { ...entry, locatable: false } : entry,
    );
    render(<StatefulClipLibrary entries={entries} {...callbacks()} />);

    expect(screen.getByText("原文已变化")).toBeInTheDocument();
  });
});
