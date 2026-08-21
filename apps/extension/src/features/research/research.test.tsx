import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AnnotationRecordSchema, createId, type ProviderProfile } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageAgentApp } from "../../app/PageAgentApp";
import { RpcRouter } from "../../platform/messaging/router";
import { WebAssistDatabase } from "../../platform/storage/database";
import { AnnotationEditor } from "./annotation-editor";
import { AnnotationRenderer } from "./annotation-renderer";
import { AnnotationService } from "./annotations";
import { completeResearchRequest } from "./completion";
import { positionResearchPopover } from "./floating-position";
import { createInlineAgentSession, InlineAgentCard } from "./inline-agent";
import { MemoryService } from "./memory";
import { registerResearchRoutes } from "./routes";
import { SelectionToolbar } from "./selection-toolbar";
import { createTextQuote, normalizePageKey, resolveTextQuote } from "./text-quote";
import { TranslationService } from "./translation";

const databases: WebAssistDatabase[] = [];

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
        position={{ x: 120, y: 100, placement: "top" }}
        onAsk={() => undefined}
        onPromote={onPromote}
        onClose={() => undefined}
      />,
    );

    await user.click(screen.getByRole("button", { name: "转到主会话" }));

    expect(onPromote).toHaveBeenCalledWith("这是内联回答");
  });
});

describe("SelectionToolbar", () => {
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

  it("exposes annotation, translation, and inline-agent actions without hover", async () => {
    const user = userEvent.setup();
    const onAnnotate = vi.fn();
    const onTranslate = vi.fn();
    const onAsk = vi.fn();
    render(
      <SelectionToolbar
        text="目标文本"
        position={{ x: 120, y: 80, placement: "top" }}
        onAnnotate={onAnnotate}
        onTranslate={onTranslate}
        onAsk={onAsk}
      />,
    );

    await user.click(screen.getByRole("button", { name: "添加批注" }));
    await user.click(screen.getByRole("button", { name: "翻译选中文本" }));
    await user.click(screen.getByRole("button", { name: "询问 Inline Agent" }));

    expect(onAnnotate).toHaveBeenCalledOnce();
    expect(onTranslate).toHaveBeenCalledOnce();
    expect(onAsk).toHaveBeenCalledOnce();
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
    const researchSource = {
      listAnnotations: vi.fn(async () => []),
      createAnnotation: vi.fn(async () => annotation),
      updateAnnotation: vi.fn(async () => annotation),
      deleteAnnotation: vi.fn(async () => undefined),
      complete: vi.fn(async () => ({ text: "研究结果", model: "test-model" })),
    };
    render(<PageAgentApp researchSource={researchSource} />);

    fireEvent.pointerUp(document);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "添加批注" }));
    expect(screen.getByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存批注" }));

    await waitFor(() =>
      expect(researchSource.createAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({
          pageUrl: location.href,
          anchor: expect.objectContaining({ exact: "目标文本" }),
          color: "yellow",
        }),
      ),
    );
  });
});
