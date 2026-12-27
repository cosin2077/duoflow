import { afterEach, describe, expect, it, vi } from "vitest";

import { PageContentService } from "./page-content";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("PageContentService", () => {
  it("remembers default page size in a cursor and allows changing maxChars mid-pagination", () => {
    document.body.innerHTML = "<main><p>一二三四五六七八九十甲乙</p></main>";
    const service = new PageContentService(
      document,
      "cursor-doc",
      () => document.querySelector("main") ?? document.body,
    );
    const first = service.read({
      scope: "main",
      maxChars: 4,
      ownerConvId: "conversation",
      pageKey: location.href,
    });
    if (!first.ok || !first.nextCursor) throw new Error("first page missing");
    expect(first.text).toBe("一二三四");

    // Omitting maxChars reuses the cursor's previous maxChars (4):
    const secondSameSize = service.read({
      cursor: first.nextCursor,
      ownerConvId: "conversation",
      pageKey: location.href,
    });
    expect(secondSameSize).toMatchObject({ ok: true, text: "五六七八" });

    // Changing maxChars explicitly continues from the exact offset without duplicating or skipping:
    const secondResized = service.read({
      cursor: first.nextCursor,
      ownerConvId: "conversation",
      pageKey: location.href,
      maxChars: 5,
    });
    expect(secondResized).toMatchObject({ ok: true, text: "五六七八九", complete: false });
    if (!secondResized.ok || !secondResized.nextCursor) throw new Error("second cursor missing");

    const third = service.read({
      cursor: secondResized.nextCursor,
      ownerConvId: "conversation",
      pageKey: location.href,
    });
    expect(third).toMatchObject({ ok: true, text: "十甲乙", complete: true, nextCursor: null });
  });
  it("creates a bounded snapshot, paginates it, and resolves an exact quote", () => {
    document.body.innerHTML = `
      <main>
        <p>第一段包含一个 emoji 😀，用于检查 UTF-16 边界。</p>
        <p>第二段是较长的正文，重复词语。</p>
        <p>第二段是较长的正文，重复词语。</p>
      </main>
      <div data-duoflow-root><p>不应返回的助手内容</p></div>
      <input value="secret" />
    `;
    const service = new PageContentService(document, "document-1", () => {
      const main = document.querySelector("main");
      if (!main) throw new Error("missing main");
      return main;
    });
    const first = service.read({
      scope: "main",
      maxChars: 18,
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.snapshotRef).toMatch(/^snapshot_/u);
    expect(first.text).not.toContain("助手内容");
    expect(first.text).not.toContain("secret");
    expect(first.nextCursor).toBeTruthy();
    const second = service.read({
      cursor: first.nextCursor ?? undefined,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      maxChars: 18,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(`${first.text}${second.text}`).toContain("第一段");
    const resolved = service.resolve({
      snapshotRef: first.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "q1", quote: { exact: "第一段包含一个 emoji 😀" } }],
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok)
      expect(resolved.items[0]).toMatchObject({
        id: "q1",
        status: "resolved",
        text: "第一段包含一个 emoji 😀",
      });
  });

  it("rejects cross-conversation and cross-document references", () => {
    document.body.innerHTML = "<main><p>stable text</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const result = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      service.read({
        snapshotRef: result.snapshotRef,
        ownerConvId: "conversation-2",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: false, code: "owner_mismatch" });
    expect(
      service.read({
        snapshotRef: result.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: "https://other.example/",
      }),
    ).toMatchObject({ ok: false, code: "stale_ref" });
  });

  it("returns ambiguity instead of selecting the first duplicate quote", () => {
    document.body.innerHTML = "<main><p>重复内容</p><p>重复内容</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const result = service.resolve({
      snapshotRef: snapshot.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "duplicate", quote: { exact: "重复内容" } }],
    });
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.items[0]).toMatchObject({
        status: "ambiguous",
        code: "text_ambiguous",
        matchCount: 2,
      });
  });

  it("keeps elementRef bound to the snapshot and resolves it as model input", () => {
    document.body.innerHTML = "<main><article data-target><p>元素正文</p></article></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const resolved = service.resolve({
      snapshotRef: snapshot.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "element", element: { selector: "[data-target]" } }],
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const elementRef = resolved.items[0]?.elementRef;
    expect(elementRef).toMatch(/^element_/u);
    expect(
      service.read({ elementRef, ownerConvId: "conversation-1", pageKey: location.href }),
    ).toMatchObject({ ok: true, text: "元素正文" });
  });

  it("rejects an elementRef after its target is replaced with identical text", () => {
    document.body.innerHTML = "<main><article data-target>稳定元素正文</article></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const resolved = service.resolve({
      snapshotRef: snapshot.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "target", element: { selector: "[data-target]" } }],
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const elementRef = resolved.items[0]?.elementRef;
    const target = document.querySelector("[data-target]");
    if (!elementRef || !target) throw new Error("element reference fixture missing");
    target.replaceWith(target.cloneNode(true));

    expect(
      service.read({
        elementRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: false, code: "stale_ref" });
  });

  it("refuses elementRef text larger than the requested output bound", () => {
    document.body.innerHTML = "<main><article data-target>很长的元素正文</article></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const resolved = service.resolve({
      snapshotRef: snapshot.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "target", element: { selector: "[data-target]" } }],
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const elementRef = resolved.items[0]?.elementRef;
    if (!elementRef) throw new Error("element reference missing");

    expect(
      service.read({
        elementRef,
        maxChars: 2,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: false, code: "resource_limit" });
  });

  it("extends snapshot lifetime on access and expires it after inactivity", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    document.body.innerHTML = "<main><p>持久快照</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;

    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(
      service.read({
        snapshotRef: snapshot.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: true });
    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(
      service.read({
        snapshotRef: snapshot.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: true });
    vi.advanceTimersByTime(31 * 60 * 1000);
    expect(
      service.read({
        snapshotRef: snapshot.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: false, code: "stale_ref" });
  });

  it("evicts the least recently used snapshot when the aggregate byte budget is exceeded", () => {
    document.body.innerHTML = "<main><p></p></main>";
    const paragraph = document.querySelector("p");
    if (!paragraph) throw new Error("large snapshot fixture missing");
    paragraph.textContent = "x".repeat(2_000_000);
    const service = new PageContentService(document, "document-1", () => document.body);
    const first = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    service.read({
      scope: "page",
      ownerConvId: "conversation-2",
      pageKey: location.href,
    });
    service.read({
      scope: "page",
      ownerConvId: "conversation-3",
      pageKey: location.href,
    });

    expect(
      service.read({
        snapshotRef: first.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: false, code: "stale_ref" });
  });

  it("stops indexing after the text-node scan limit", () => {
    const root = document.createElement("main");
    const paragraph = document.createElement("p");
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 50_001; index += 1) {
      fragment.append(document.createTextNode("x"));
    }
    paragraph.append(fragment);
    root.append(paragraph);
    document.body.replaceChildren(root);
    const service = new PageContentService(document, "document-1", () => document.body);

    expect(
      service.read({
        scope: "element",
        selector: "main",
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: false, code: "resource_limit" });
  });

  it("honors withinTextRef and rejects slices that split a grapheme", () => {
    document.body.innerHTML = "<main><p>前缀 😀 后缀</p><p>前缀 😀 后缀</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const firstRef = snapshot.blocks?.[0]?.textRef;
    expect(firstRef).toBeTruthy();
    if (!firstRef) return;
    const resolved = service.resolve({
      snapshotRef: snapshot.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "scoped", quote: { exact: "😀", withinTextRef: firstRef } }],
    });
    expect(resolved).toMatchObject({ ok: true, items: [{ status: "resolved", text: "😀" }] });
    const broken = service.resolve({
      snapshotRef: snapshot.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "broken", slice: { textRef: firstRef, start: 3, end: 4 } }],
    });
    expect(broken).toMatchObject({
      ok: true,
      items: [{ status: "not_found", code: "invalid_arguments" }],
    });
  });

  it("reads only the selected Range across partial text nodes", () => {
    document.body.innerHTML = "<main><p>前缀<strong>选中内容</strong>后缀</p></main>";
    const paragraph = document.querySelector("p");
    const strong = document.querySelector("strong");
    if (!paragraph || !strong?.firstChild) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.setStart(paragraph.firstChild as Text, 1);
    range.setEnd(strong.firstChild, 4);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const service = new PageContentService(document, "document-1", () => document.body);

    const result = service.read({
      scope: "selection",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(result).toMatchObject({ ok: true, text: "缀选中内容" });
    if (result.ok) expect(result.text).not.toContain("后缀");
  });

  it("paginates an oversized textRef without bypassing maxChars", () => {
    document.body.innerHTML = "<main><p>一二三四五六七八九十</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const textRef = snapshot.blocks?.[0]?.textRef;
    expect(textRef).toBeTruthy();
    if (!textRef) return;
    const first = service.read({
      textRef,
      maxChars: 4,
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(first).toMatchObject({ ok: true, text: "一二三四", returnedChars: 4, complete: false });
    if (!first.ok || !first.nextCursor) return;
    const second = service.read({
      cursor: first.nextCursor,
      maxChars: 6,
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(second).toMatchObject({
      ok: true,
      text: "五六七八九十",
      returnedChars: 6,
      complete: true,
      nextCursor: null,
    });
  });

  it("enforces delegated resource references for snapshots and text ranges", () => {
    document.body.innerHTML = "<main><p>授权内容</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const snapshot = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const textRef = snapshot.blocks?.[0]?.textRef;
    expect(textRef).toBeTruthy();
    if (!textRef) return;

    expect(
      service.read({
        snapshotRef: snapshot.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
        authorizedResourceRefs: [],
      }),
    ).toMatchObject({ ok: false, code: "resource_scope_denied" });
    expect(
      service.read({
        textRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
        authorizedResourceRefs: [snapshot.snapshotRef],
      }),
    ).toMatchObject({ ok: false, code: "resource_scope_denied" });
    expect(
      service.read({
        textRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
        authorizedResourceRefs: [textRef],
      }),
    ).toMatchObject({ ok: true, text: "授权内容" });
    expect(
      service.resolve({
        snapshotRef: snapshot.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
        authorizedResourceRefs: [textRef],
        queries: [{ id: "quote", quote: { exact: "授权内容" } }],
      }),
    ).toMatchObject({ ok: false, code: "resource_scope_denied" });
    expect(
      service.resolve({
        snapshotRef: snapshot.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
        authorizedResourceRefs: [snapshot.snapshotRef],
        queries: [{ id: "quote", quote: { exact: "授权内容" } }],
      }),
    ).toMatchObject({ ok: true, items: [{ status: "resolved" }] });
  });

  it("does not allow a delegated reader to create a new page snapshot", () => {
    document.body.innerHTML = "<main><p>未授权页面</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    expect(
      service.read({
        scope: "page",
        ownerConvId: "conversation-1",
        pageKey: location.href,
        authorizedResourceRefs: ["snapshot_parent"],
      }),
    ).toMatchObject({ ok: false, code: "resource_scope_denied" });
  });

  it("reanchors an existing snapshot after surrounding page text changes", () => {
    document.body.innerHTML = "<main><p>原始正文</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const initial = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    const paragraph = document.querySelector("p");
    expect(paragraph).not.toBeNull();
    if (!paragraph) return;
    paragraph.textContent = "新增前缀，原始正文，新增后缀";
    const refreshed = service.read({
      snapshotRef: initial.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(refreshed).toMatchObject({ ok: true, text: "新增前缀，原始正文，新增后缀" });
  });

  it("assigns a valid textRef to blocks added after a snapshot", () => {
    document.body.innerHTML = "<main><p>首段原文</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const initial = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    const added = document.createElement("p");
    added.textContent = "动态加载的新段落";
    document.querySelector("main")?.append(added);

    const refreshed = service.read({
      snapshotRef: initial.snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(refreshed).toMatchObject({
      ok: true,
      blocks: [{ text: "首段原文" }, { text: "动态加载的新段落" }],
    });
    if (!refreshed.ok) return;
    const addedRef = refreshed.blocks?.find((block) => block.text === "动态加载的新段落")?.textRef;
    if (!addedRef) throw new Error("refreshed block textRef missing");
    expect(
      service.read({
        textRef: addedRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: true, text: "动态加载的新段落" });
  });

  it("does not accept a snapshot when a later block changed but the first block survived", () => {
    document.body.innerHTML = "<main><p>首段仍然存在</p><p>第二段原文</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const initial = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    const secondParagraph = document.querySelectorAll("p")[1];
    expect(secondParagraph).not.toBeNull();
    if (!secondParagraph) return;
    secondParagraph.textContent = "第二段已被替换";
    const stale = () =>
      service.read({
        snapshotRef: initial.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      });
    expect(stale()).toMatchObject({ ok: false, code: "stale_ref" });
    expect(stale()).toMatchObject({ ok: false, code: "stale_ref" });
  });

  it("retains a delegated snapshot across snapshot eviction until released", () => {
    document.body.innerHTML = "<main><p>稳定正文</p></main>";
    const service = new PageContentService(document, "document-1", () => document.body);
    const first = service.read({
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const release = service.retain(first.snapshotRef, {
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    for (let index = 0; index < 40; index += 1) {
      service.read({
        scope: "page",
        ownerConvId: `conversation-${index + 2}`,
        pageKey: location.href,
      });
    }
    expect(
      service.read({
        snapshotRef: first.snapshotRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({ ok: true });
    release();
  });

  it("reads non-sensitive contenteditable text when explicitly targeted with scope=element", () => {
    document.body.innerHTML = `
      <main>
        <p>公开正文</p>
        <div data-testid="tweetTextarea_0" contenteditable="true" role="textbox" aria-label="帖子文本">
          <div><span>Hello from Draft.js composer</span></div>
        </div>
        <div data-testid="secretBox" contenteditable="true" role="textbox" aria-label="API Password">
          <span>top-secret-value</span>
        </div>
      </main>
    `;
    const service = new PageContentService(document, "document-1", () => document.body);

    // scope=main still excludes contenteditable editors
    const mainRead = service.read({
      scope: "main",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(mainRead).toMatchObject({ ok: true, text: "公开正文" });

    // scope=element on non-sensitive contenteditable reads the editor text
    const elemRead = service.read({
      scope: "element",
      selector: '[data-testid="tweetTextarea_0"]',
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(elemRead).toMatchObject({ ok: true, text: "Hello from Draft.js composer" });

    // scope=element on sensitive contenteditable keeps it excluded
    const secretRead = service.read({
      scope: "element",
      selector: '[data-testid="secretBox"]',
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    expect(secretRead).toMatchObject({ ok: true, text: "", returnedChars: 0 });
  });

  it("distinguishes text_not_found from text_ambiguous error messages on scope=element", () => {
    document.body.innerHTML = `
      <main>
        <div class="dup">A</div>
        <div class="dup">B</div>
      </main>
    `;
    const service = new PageContentService(document, "document-1", () => document.body);

    expect(
      service.read({
        scope: "element",
        selector: ".missing-node",
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({
      ok: false,
      code: "text_not_found",
      error: "未找到匹配的元素",
    });

    expect(
      service.read({
        scope: "element",
        selector: ".dup",
        ownerConvId: "conversation-1",
        pageKey: location.href,
      }),
    ).toMatchObject({
      ok: false,
      code: "text_ambiguous",
      error: "元素范围必须唯一",
    });
  });
});
