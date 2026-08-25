import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AnnotationRecordSchema,
  createId,
  type ProviderProfile,
  ResearchAnchorRecordSchema,
} from "@web-assist/contracts";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PageAgentApp } from "../../app/PageAgentApp";
import { RpcRouter } from "../../platform/messaging/router";
import { WebAssistDatabase } from "../../platform/storage/database";
import { AnnotationEditor } from "./annotation-editor";
import {
  AnnotationRenderer,
  MarkAnnotationRenderer,
  ResearchAnchorRenderer,
} from "./annotation-renderer";
import { AnnotationService } from "./annotations";
import { completeResearchRequest } from "./completion";
import { positionResearchPopover } from "./floating-position";
import { createInlineAgentSession, InlineAgentCard, TranslationCard } from "./inline-agent";
import { MemoryService } from "./memory";
import { ResearchAnchorService } from "./research-anchors";
import { registerResearchRoutes } from "./routes";
import { SelectionToolbar } from "./selection-toolbar";
import type { ResearchSource } from "./source";
import { createTextQuote, normalizePageKey, resolveTextQuote } from "./text-quote";
import { TranslationService } from "./translation";

const databases: WebAssistDatabase[] = [];
const NativePointerEvent = globalThis.PointerEvent;

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: TestPointerEvent,
  });
});

afterAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: NativePointerEvent,
  });
});

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-research-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function selectText(node: Text, start = 0, end = node.data.length): Range {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
}

function researchSource(overrides: Partial<ResearchSource> = {}): ResearchSource {
  return {
    listAnnotations: vi.fn(async () => []),
    listResearchAnchors: vi.fn(async () => []),
    createAnnotation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    updateAnnotation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    deleteAnnotation: vi.fn(async () => undefined),
    createResearchAnchor: vi.fn(async () => {
      throw new Error("not configured");
    }),
    deleteResearchAnchor: vi.fn(async () => undefined),
    updateResearchTranslation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    complete: vi.fn(async () => ({ text: "研究结果", model: "test-model" })),
    ...overrides,
  };
}

afterEach(async () => {
  cleanup();
  document.body.replaceChildren();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("text quote anchors", () => {
  it("places research popovers below top-edge selections and clamps them horizontally", () => {
    expect(positionResearchPopover({ left: 0, top: 24, bottom: 60, width: 120 }, 1280)).toEqual({
      x: 168,
      y: 68,
      placement: "bottom",
    });
    expect(
      positionResearchPopover({ left: 1000, top: 300, bottom: 340, width: 100 }, 1280),
    ).toEqual({ x: 1050, y: 292, placement: "top" });
  });

  it("places the selection toolbar at the selection head and keeps it inside the viewport", () => {
    expect(
      positionResearchPopover({ left: 100, top: 300, bottom: 340, width: 500 }, 1280, {
        alignment: "left",
        width: 228,
      }),
    ).toEqual({ x: 100, y: 292, placement: "top", alignment: "left" });
    expect(
      positionResearchPopover({ left: 1200, top: 300, bottom: 340, width: 70 }, 1280, {
        alignment: "left",
        width: 228,
      }),
    ).toEqual({ x: 1044, y: 292, placement: "top", alignment: "left" });
  });

  it("relocates the same quote after surrounding markup changes", () => {
    document.body.innerHTML = "<article>开头 <strong>目标文本</strong> 结尾</article>";
    const article = document.querySelector("article");
    const original = document.querySelector("strong")?.firstChild;
    if (!(article instanceof HTMLElement) || !(original instanceof Text))
      throw new Error("fixture");
    const anchor = createTextQuote(selectText(original), article);

    article.innerHTML = "<p>新增内容。开头 <em>目标</em>文本 结尾</p>";
    const relocated = resolveTextQuote(anchor, article);

    expect(relocated?.toString()).toBe("目标文本");
  });

  it("uses quote context to disambiguate repeated text", () => {
    document.body.innerHTML = "<article>甲之前 目标 甲之后。乙之前 目标 乙之后。</article>";
    const article = document.querySelector("article");
    const text = article?.firstChild;
    if (!(article instanceof HTMLElement) || !(text instanceof Text)) throw new Error("fixture");
    const secondStart = text.data.lastIndexOf("目标");
    const anchor = createTextQuote(selectText(text, secondStart, secondStart + 2), article);

    article.textContent = "插入。甲之前 目标 甲之后。乙之前 目标 乙之后。";

    expect(resolveTextQuote(anchor, article)?.startOffset).toBe(
      article.textContent.lastIndexOf("目标"),
    );
  });

  it("normalizes page identity without fragments or embedded credentials", () => {
    expect(normalizePageKey("https://user:secret@example.test/article?q=1#section")).toBe(
      "https://example.test/article?q=1",
    );
  });
});

describe("research persistence", () => {
  it("stores validated annotations and lists only the normalized page", async () => {
    const service = new AnnotationService(createDatabase(), () => 10);
    const anchor = { exact: "目标", prefix: "之前", suffix: "之后", start: 3, end: 5 };

    const annotation = await service.create({
      pageUrl: "https://example.test/article#section",
      anchor,
      color: "yellow",
      note: "回来看",
    });

    expect(annotation.pageKey).toBe("https://example.test/article");
    await expect(service.list("https://example.test/article#other")).resolves.toEqual([annotation]);
    await expect(service.list("https://example.test/other")).resolves.toEqual([]);
  });

  it("creates and lists annotations through validated background RPC routes", async () => {
    const database = createDatabase();
    const router = registerResearchRoutes(new RpcRouter(), database, () => 30);
    const anchor = { exact: "目标", prefix: "之前", suffix: "之后", start: 3, end: 5 };
    const createRequestId = createId("request");

    const created = await router.dispatch({
      version: 1,
      id: createRequestId,
      method: "research.annotation.create",
      params: {
        pageUrl: "https://example.test/article#one",
        anchor,
        color: "blue",
        note: "检查定义",
      },
    });
    const listed = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "research.annotation.list",
      params: { pageUrl: "https://example.test/article#two" },
    });

    expect(created).toMatchObject({
      id: createRequestId,
      ok: true,
      value: { pageKey: "https://example.test/article", color: "blue" },
    });
    expect(listed).toMatchObject({
      ok: true,
      value: [expect.objectContaining({ note: "检查定义" })],
    });
  });

  it("updates and deletes persisted annotations through background RPC routes", async () => {
    const database = createDatabase();
    const router = registerResearchRoutes(new RpcRouter(), database, () => 30);
    const service = new AnnotationService(database, () => 20);
    const annotation = await service.create({
      pageUrl: "https://example.test/article",
      anchor: { exact: "目标", prefix: "", suffix: "", start: 0, end: 2 },
      color: "yellow",
    });

    const updated = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "research.annotation.update",
      params: { id: annotation.id, color: "blue", note: "新备注" },
    });
    const removed = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "research.annotation.delete",
      params: { id: annotation.id },
    });

    expect(updated).toMatchObject({ ok: true, value: { color: "blue", note: "新备注" } });
    expect(removed).toMatchObject({ ok: true, value: { deleted: true } });
    await expect(service.list("https://example.test/article")).resolves.toEqual([]);
  });

  it("keeps global memory separate from matching site memory", async () => {
    const service = new MemoryService(createDatabase(), () => 20);
    const global = await service.remember({
      scope: "global",
      content: "回答使用中文",
      provenance: "user setting",
    });
    const local = await service.remember({
      scope: "site",
      site: "example.test",
      content: "文章术语表",
      provenance: "user selection",
    });
    await service.remember({
      scope: "site",
      site: "other.test",
      content: "其他站点",
      provenance: "user selection",
    });

    await expect(service.relevantTo("https://example.test/article")).resolves.toEqual([
      global,
      local,
    ]);
  });

  it("persists translation and Inline Agent anchors by normalized page identity", async () => {
    const service = new ResearchAnchorService(createDatabase(), () => 40);
    const anchor = { exact: "目标", prefix: "之前", suffix: "之后", start: 3, end: 5 };
    const conversationId = createId("conversation");
    const translation = await service.create({
      kind: "translation",
      pageUrl: "https://example.test/article#section",
      anchor,
      content: "target",
      model: "translation-model",
      targetLanguage: "en",
    });
    const agent = await service.create({
      kind: "agent",
      pageUrl: "https://example.test/article#other",
      anchor,
      conversationId,
    });

    const records = await service.list("https://example.test/article#third");
    expect(records).toHaveLength(2);
    expect(records).toEqual(
      expect.arrayContaining([
        ResearchAnchorRecordSchema.parse(translation),
        ResearchAnchorRecordSchema.parse(agent),
      ]),
    );
    await expect(service.list("https://example.test/other")).resolves.toEqual([]);
  });

  it("updates a persisted translation without changing its anchor identity", async () => {
    const service = new ResearchAnchorService(createDatabase(), () => 50);
    const created = await service.create({
      kind: "translation",
      pageUrl: "https://example.test/article",
      anchor: { exact: "目标", prefix: "", suffix: "", start: 0, end: 2 },
      content: "旧译文",
      model: "old-model",
      targetLanguage: "zh-CN",
    });
    const updated = await service.updateTranslation(created.id, {
      content: "新译文",
      model: "new-model",
    });
    expect(updated).toMatchObject({ id: created.id, content: "新译文", model: "new-model" });
    expect(updated.updatedAt).toBe(50);
  });
});

describe("AnnotationRenderer", () => {
  it("renders relocated ranges by color and skips unresolved anchors", () => {
    document.body.innerHTML = "<article>之前 目标 之后</article>";
    const article = document.querySelector("article");
    const text = article?.firstChild;
    if (!(article instanceof HTMLElement) || !(text instanceof Text)) throw new Error("fixture");
    const anchor = createTextQuote(selectText(text, 3, 5), article);
    const registry = { set: vi.fn(), delete: vi.fn() };
    const createHighlight = vi.fn((...ranges: Range[]) => ({ ranges }));
    const renderer = new AnnotationRenderer(registry, createHighlight);

    const unresolved = renderer.render(
      [
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: "https://example.test/",
          anchor,
          color: "yellow",
          createdAt: 1,
          updatedAt: 1,
        }),
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: "https://example.test/",
          anchor: { ...anchor, exact: "不存在" },
          color: "red",
          createdAt: 1,
          updatedAt: 1,
        }),
      ],
      article,
    );

    expect(registry.set).toHaveBeenCalledWith("web-assist-yellow", {
      ranges: [expect.objectContaining({})],
    });
    expect(unresolved).toHaveLength(1);
  });

  it("renders and clears annotations with mark elements when the mark engine is selected", () => {
    document.body.innerHTML = "<article>之前 目标 之后</article>";
    const article = document.querySelector("article");
    const text = article?.firstChild;
    if (!(article instanceof HTMLElement) || !(text instanceof Text)) throw new Error("fixture");
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: "https://example.test/",
      anchor: createTextQuote(selectText(text, 3, 5), article),
      color: "green",
      createdAt: 1,
      updatedAt: 1,
    });
    const renderer = new MarkAnnotationRenderer();

    expect(renderer.render([annotation], article)).toEqual([]);
    expect(article.querySelector("mark[data-web-assist-highlight='green']")).toHaveTextContent(
      "目标",
    );

    renderer.clear();
    expect(article.querySelector("mark")).toBeNull();
    expect(article).toHaveTextContent("之前 目标 之后");
  });

  it("wraps persisted research anchors and restores the original text on clear", () => {
    document.body.innerHTML = "<article>之前 目标 之后</article>";
    const article = document.querySelector("article");
    const text = article?.firstChild;
    if (!(article instanceof HTMLElement) || !(text instanceof Text)) throw new Error("fixture");
    const anchor = createTextQuote(selectText(text, 3, 5), article);
    const record = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      pageKey: "https://example.test/",
      anchor,
      kind: "translation",
      content: "target",
      model: "test-model",
      targetLanguage: "en",
      createdAt: 1,
      updatedAt: 1,
    });
    const renderer = new ResearchAnchorRenderer();

    expect(renderer.render([record], article)).toEqual([]);
    expect(article.querySelector("mark.wa-research-text.is-translation")).toHaveTextContent("目标");
    renderer.clear();
    expect(article).toHaveTextContent("之前 目标 之后");
    expect(article.querySelector("mark.wa-research-text")).toBeNull();
  });
});

describe("translation and inline agent", () => {
  it("uses the dedicated translation model and falls back to the main model", async () => {
    const requestedModels: string[] = [];
    const createProvider = vi.fn((profile: ProviderProfile) => ({
      profile,
      async *stream() {
        requestedModels.push(profile.model);
        yield { type: "text" as const, delta: "译文" };
        yield { type: "finish" as const, reason: "stop" };
      },
    }));
    const base = {
      id: "provider",
      name: "Provider",
      kind: "openai-compatible" as const,
      baseUrl: "https://provider.example/v1",
      model: "main-model",
      translationModel: "translation-model",
      visionModel: "",
      contextWindow: 100_000,
      maxTurns: 20,
      apiKey: "secret",
    };

    await completeResearchRequest(
      {
        kind: "translate",
        text: "hello",
        targetLanguage: "zh-CN",
        pageUrl: "https://example.test",
      },
      { loadProfile: async () => base, createProvider },
    );
    await completeResearchRequest(
      {
        kind: "translate",
        text: "hello",
        targetLanguage: "zh-CN",
        pageUrl: "https://example.test",
      },
      { loadProfile: async () => ({ ...base, translationModel: "" }), createProvider },
    );

    expect(requestedModels).toEqual(["translation-model", "main-model"]);
  });

  it("does not send text selected from a credential-labelled region", async () => {
    document.body.innerHTML = '<div aria-label="API key">secret-value</div>';
    const text = document.querySelector("div")?.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const adapter = { translate: vi.fn(async () => "不会执行") };
    const service = new TranslationService(adapter);

    await expect(
      service.translate(selectText(text), { targetLanguage: "zh-CN", pageUrl: location.href }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(adapter.translate).not.toHaveBeenCalled();
  });

  it("rejects a range that crosses a sensitive descendant", () => {
    document.body.innerHTML =
      '<article><span>公开开头</span><span aria-label="access token">hidden-token</span><span>公开结尾</span></article>';
    const article = document.querySelector("article");
    const start = article?.firstElementChild?.firstChild;
    const end = article?.lastElementChild?.firstChild;
    if (!(article instanceof HTMLElement) || !(start instanceof Text) || !(end instanceof Text)) {
      throw new Error("fixture");
    }
    const range = document.createRange();
    range.setStart(start, 0);
    range.setEnd(end, end.data.length);

    expect(() => createTextQuote(range, article)).toThrow(
      "Sensitive selections cannot enter research tools",
    );
  });

  it("creates an isolated canonical conversation for each inline question", () => {
    const anchor = { exact: "目标", prefix: "之前", suffix: "之后", start: 3, end: 5 };
    const first = createInlineAgentSession(anchor, "这是什么意思？", 10);
    const second = createInlineAgentSession(anchor, "给我例子", 10);

    expect(first.conversation.id).not.toBe(second.conversation.id);
    expect(first.messages[0]).toMatchObject({
      conversationId: first.conversation.id,
      role: "user",
      content: expect.stringContaining("这是什么意思？"),
    });
  });

  it("promotes an inline answer into the main conversation", async () => {
    const onPromote = vi.fn();
    const user = userEvent.setup();
    render(
      <InlineAgentCard
        mode="answer"
        selectedText="目标文本"
        response="这是内联回答"
        attachments={[]}
        position={{ x: 120, y: 100, placement: "top" }}
        onAsk={() => undefined}
        onAttachmentsChange={() => undefined}
        onPromote={onPromote}
        onClose={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开主会话" }));

    expect(onPromote).toHaveBeenCalledWith("这是内联回答");
  });

  it("stops the active run from the loading Inline Agent", async () => {
    const onStop = vi.fn();
    render(
      <InlineAgentCard
        mode="loading"
        selectedText="目标文本"
        attachments={[]}
        position={{ x: 120, y: 100, placement: "top" }}
        onAsk={() => undefined}
        onAttachmentsChange={() => undefined}
        onPromote={() => undefined}
        onStop={onStop}
        onClose={() => undefined}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "停止运行" }));

    expect(onStop).toHaveBeenCalledOnce();
  });

  it("moves and resizes the Inline Agent inside the viewport", async () => {
    const onPositionChange = vi.fn();
    const onSizeChange = vi.fn();
    render(
      <InlineAgentCard
        mode="question"
        selectedText="目标文本"
        attachments={[]}
        position={{ x: 120, y: 100, placement: "top" }}
        onPositionChange={onPositionChange}
        onSizeChange={onSizeChange}
        onAsk={() => undefined}
        onAttachmentsChange={() => undefined}
        onPromote={() => undefined}
        onClose={() => undefined}
      />,
    );

    const header = screen.getByRole("dialog", { name: "Inline Agent" }).querySelector("header");
    if (!header) throw new Error("Inline Agent header is missing");
    fireEvent.pointerDown(header, { button: 0, clientX: 120, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 320, clientY: 260, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 320, clientY: 260, pointerId: 1 });
    expect(onPositionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ alignment: "left", x: expect.any(Number), y: expect.any(Number) }),
    );

    const resize = screen.getByRole("button", { name: "调整 Inline Agent 大小" });
    fireEvent.pointerDown(resize, { button: 0, clientX: 300, clientY: 300, pointerId: 2 });
    fireEvent.pointerMove(window, { clientX: 80, clientY: 80, pointerId: 2 });
    fireEvent.pointerUp(window, { clientX: 80, clientY: 80, pointerId: 2 });
    expect(onSizeChange).toHaveBeenLastCalledWith({ width: 320, height: 280 });
  });

  it("renders translation as a dedicated card with source and result sections", async () => {
    const onClose = vi.fn();
    const onRetry = vi.fn();
    render(
      <TranslationCard
        selectedText="原文"
        result="**译文**"
        position={{ x: 120, y: 100, placement: "bottom" }}
        onClose={onClose}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("dialog", { name: "翻译" })).toBeInTheDocument();
    expect(screen.getByText(/原文/)).toBeInTheDocument();
    expect(screen.getAllByText("译文")).toHaveLength(2);
    expect(screen.getByText("译文", { selector: "strong" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重新翻译" }));
    expect(onRetry).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "关闭翻译" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("contains Inline Agent focus, closes with Escape, and restores the trigger", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            打开 Inline Agent
          </button>
          {open ? (
            <InlineAgentCard
              mode="question"
              selectedText="目标文本"
              attachments={[]}
              position={{ x: 120, y: 100, placement: "top" }}
              onAsk={() => undefined}
              onAttachmentsChange={() => undefined}
              onPromote={() => undefined}
              onClose={() => setOpen(false)}
            />
          ) : null}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "打开 Inline Agent" });

    await user.click(trigger);

    const textbox = screen.getByRole("textbox", { name: "围绕选区提问" });
    const attachmentInput = screen.getByLabelText("添加 Inline 附件");
    const close = screen.getByRole("button", { name: "关闭 Inline Agent" });
    await waitFor(() => expect(textbox).toHaveFocus());
    close.focus();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(attachmentInput).toHaveFocus();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "Inline Agent" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe("SelectionToolbar", () => {
  it("focuses the annotation dialog, closes it with Escape, and restores its trigger", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            添加测试批注
          </button>
          {open ? (
            <AnnotationEditor
              text="目标文本"
              position={{ x: 120, y: 80, placement: "top" }}
              onSave={() => undefined}
              onCancel={() => setOpen(false)}
            />
          ) : null}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "添加测试批注" });

    await user.click(trigger);

    const note = screen.getByRole("textbox", { name: "批注备注" });
    await waitFor(() => expect(note).toHaveFocus());
    expect(screen.getByRole("dialog", { name: "编辑批注" })).toHaveAttribute("aria-modal", "true");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "编辑批注" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("saves the chosen annotation color and optional note", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <AnnotationEditor
        text="目标文本"
        position={{ x: 120, y: 80, placement: "top" }}
        onSave={onSave}
        onCancel={() => undefined}
      />,
    );

    await user.click(screen.getByRole("radio", { name: "红色批注" }));
    await user.type(screen.getByRole("textbox", { name: "批注备注" }), "核对来源");
    await user.click(screen.getByRole("button", { name: "保存批注" }));

    expect(onSave).toHaveBeenCalledWith({ color: "red", note: "核对来源" });
  });

  it("exposes highlight, annotation, translation, inline-agent, and speech actions", async () => {
    const user = userEvent.setup();
    const onHighlight = vi.fn();
    const onAnnotate = vi.fn();
    const onTranslate = vi.fn();
    const onAsk = vi.fn();
    const onSpeak = vi.fn();
    render(
      <SelectionToolbar
        text="目标文本"
        position={{ x: 120, y: 80, placement: "top" }}
        onHighlight={onHighlight}
        onAnnotate={onAnnotate}
        onTranslate={onTranslate}
        onAsk={onAsk}
        onSpeak={onSpeak}
      />,
    );

    await user.click(screen.getByRole("button", { name: "高亮选中文本" }));
    await user.click(screen.getByRole("button", { name: "添加批注" }));
    await user.click(screen.getByRole("button", { name: "翻译选中文本" }));
    await user.click(screen.getByRole("button", { name: "询问 Inline Agent" }));
    await user.click(screen.getByRole("button", { name: "朗读选中文本" }));

    expect(onHighlight).toHaveBeenCalledOnce();
    expect(onAnnotate).toHaveBeenCalledOnce();
    expect(onTranslate).toHaveBeenCalledOnce();
    expect(onAsk).toHaveBeenCalledOnce();
    expect(onSpeak).toHaveBeenCalledOnce();
  });

  it("highlights a live selection directly and confirms the result", async () => {
    const article = document.createElement("p");
    article.textContent = "之前 直接高亮 之后";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = selectText(text, 3, 7);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: location.href,
      anchor: createTextQuote(range),
      color: "yellow",
      createdAt: 1,
      updatedAt: 1,
    });
    const source = researchSource({
      createAnnotation: vi.fn(async () => annotation),
    });
    render(<PageAgentApp researchSource={source} />);

    fireEvent.pointerUp(document);
    await userEvent.click(await screen.findByRole("button", { name: "高亮选中文本" }));

    await waitFor(() =>
      expect(source.createAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({
          anchor: expect.objectContaining({ exact: "直接高亮" }),
          color: "yellow",
        }),
      ),
    );
    expect(await screen.findByText("已高亮选中文本")).toBeInTheDocument();
  });

  it("reads a live selection and reports speech failures", async () => {
    const article = document.createElement("p");
    article.textContent = "需要朗读";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = selectText(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const ttsSource = {
      speak: vi.fn(async () => {
        throw new Error("speech unavailable");
      }),
    };
    render(<PageAgentApp ttsSource={ttsSource} />);

    fireEvent.pointerUp(document);
    await userEvent.click(await screen.findByRole("button", { name: "朗读选中文本" }));

    expect(ttsSource.speak).toHaveBeenCalledWith("需要朗读");
    expect(await screen.findByText("朗读失败，请检查语音服务后重试")).toBeInTheDocument();
  });

  it("connects a real page selection to the background annotation source", async () => {
    const article = document.createElement("p");
    article.textContent = "之前 目标文本 之后";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = selectText(text, 3, 7);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: location.href,
      anchor: createTextQuote(range),
      color: "yellow" as const,
      createdAt: 1,
      updatedAt: 1,
    });
    const source = researchSource({
      createAnnotation: vi.fn(async () => annotation),
    });
    render(<PageAgentApp researchSource={source} />);

    fireEvent.pointerUp(document);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "添加批注" }));
    expect(screen.getByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存批注" }));

    await waitFor(() =>
      expect(source.createAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({
          pageUrl: location.href,
          anchor: expect.objectContaining({ exact: "目标文本" }),
          color: "blue",
        }),
      ),
    );
  });

  it("reports annotation save failures without closing the editor", async () => {
    const article = document.createElement("p");
    article.textContent = "需要保存的批注";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = selectText(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const source = researchSource({
      createAnnotation: vi.fn(async () => {
        throw new Error("annotation storage unavailable");
      }),
    });
    render(<PageAgentApp researchSource={source} />);

    fireEvent.pointerUp(document);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "添加批注" }));
    await user.click(screen.getByRole("button", { name: "保存批注" }));

    expect(await screen.findByText("批注保存失败，请重新选择文本后重试")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
  });
});
