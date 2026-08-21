import { beforeEach, describe, expect, it, vi } from "vitest";

import { ContentPageExecutor } from "./executor";

describe("ContentPageExecutor", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = "<head><title>Fixture</title></head><body></body>";
    history.replaceState({}, "", "/fixture");
  });

  it("indexes visible actionable elements with positive integers", () => {
    document.head.insertAdjacentHTML(
      "beforeend",
      "<style>.fixture-hidden { display: none }</style>",
    );
    document.body.innerHTML = `
      <button aria-label="Save">Save</button>
      <a href="/next">Next</a>
      <button hidden>Hidden</button>
      <button class="fixture-hidden">Stylesheet hidden</button>
      <div data-web-assist-root><button>Extension control</button></div>
    `;

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes.map(({ index, name }) => ({ index, name }))).toEqual([
      { index: 1, name: "Save" },
      { index: 2, name: "Next" },
    ]);
    expect(snapshot.nodes.every(({ index }) => Number.isInteger(index) && index > 0)).toBe(true);
  });

  it("traverses open shadow roots and marks frame boundaries", () => {
    const host = document.createElement("section");
    const shadow = host.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    button.textContent = "Inside shadow";
    shadow.append(button);
    const frame = document.createElement("iframe");
    frame.title = "Payment frame";
    document.body.append(host, frame);

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Inside shadow" }),
        expect.objectContaining({ name: "Payment frame", frameBoundary: true }),
      ]),
    );
  });

  it("redacts password and credential-like field values", () => {
    document.body.innerHTML = `
      <input type="password" value="hunter2" aria-label="Password">
      <input name="api_key" value="secret-token" aria-label="API key">
      <input name="query" value="public value" aria-label="Search">
    `;

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: "Password", value: "[redacted]" },
      { name: "API key", value: "[redacted]" },
      { name: "Search", value: "public value" },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("hunter2");
    expect(JSON.stringify(snapshot)).not.toContain("secret-token");
  });

  it("rejects an action from an older snapshot revision", async () => {
    document.body.innerHTML = "<button>First</button>";
    const executor = new ContentPageExecutor(document, "document-1");
    const first = executor.snapshot();
    document.body.innerHTML = "<button>Replacement</button>";
    executor.snapshot();

    await expect(executor.click({ index: 1, revision: first.revision })).rejects.toMatchObject({
      code: "STALE_TARGET",
    });
  });

  it("clicks only the element bound to the current revision", async () => {
    const button = document.createElement("button");
    button.textContent = "Run";
    const clicked = vi.fn();
    button.addEventListener("click", clicked);
    document.body.append(button);
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.click({ index: 1, revision: snapshot.revision });

    expect(clicked).toHaveBeenCalledOnce();
  });

  it("sets ordinary input values and refuses sensitive fields", async () => {
    document.body.innerHTML = `
      <input aria-label="Query">
      <input type="password" aria-label="Password">
    `;
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.input({ index: 1, revision: snapshot.revision, value: "browser agent" });
    expect((document.querySelector('[aria-label="Query"]') as HTMLInputElement).value).toBe(
      "browser agent",
    );
    await expect(
      executor.input({ index: 2, revision: snapshot.revision, value: "do-not-write" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect((document.querySelector('[aria-label="Password"]') as HTMLInputElement).value).toBe("");
  });

  it("executes the complete indexed interaction set against the current revision", async () => {
    document.body.innerHTML = `
      <button aria-label="Menu">Menu</button>
      <select aria-label="Region"><option value="cn">中国</option><option value="us">美国</option></select>
      <input type="checkbox" aria-label="Accept">
      <div role="button" tabindex="0" aria-label="Drop target">Target</div>
    `;
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const button = document.querySelector("button");
    const select = document.querySelector("select");
    const checkbox = document.querySelector('input[type="checkbox"]');
    const target = document.querySelector('[aria-label="Drop target"]');
    if (!button || !select || !checkbox || !target)
      throw new Error("interaction fixture is missing");
    const keydown = vi.fn();
    const hovered = vi.fn();
    button.addEventListener("keydown", keydown);
    target.addEventListener("mouseover", hovered);

    await executor.execute({
      type: "pressKey",
      index: 1,
      revision: snapshot.revision,
      key: "Enter",
    });
    await executor.execute({
      type: "selectOption",
      index: 2,
      revision: snapshot.revision,
      values: ["us"],
    });
    await executor.execute({
      type: "check",
      index: 3,
      revision: snapshot.revision,
      checked: true,
    });
    await executor.execute({ type: "hover", index: 4, revision: snapshot.revision });

    expect(keydown).toHaveBeenCalledOnce();
    expect((select as HTMLSelectElement).value).toBe("us");
    expect((checkbox as HTMLInputElement).checked).toBe(true);
    expect(hovered).toHaveBeenCalledOnce();
    await expect(
      executor.execute({ type: "getElementText", index: 4, revision: snapshot.revision }),
    ).resolves.toEqual({ text: "Target" });
  });

  it("refuses disabled, detached, and out-of-range indexed targets", async () => {
    document.body.innerHTML = '<button disabled>Disabled</button><button id="live">Live</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await expect(
      executor.execute({ type: "click", index: 1, revision: snapshot.revision }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    document.querySelector("#live")?.remove();
    await expect(
      executor.execute({ type: "click", index: 2, revision: snapshot.revision }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    await expect(
      executor.execute({ type: "click", index: 99, revision: snapshot.revision }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("applies structured page modifications and removes every run-owned change", async () => {
    document.body.innerHTML = '<main><button aria-label="Anchor">Anchor</button></main>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    const added = await executor.execute({
      type: "addElement",
      revision: snapshot.revision,
      parentIndex: 1,
      position: "after",
      element: { tag: "aside", text: "Agent note", attributes: { "data-kind": "note" } },
      ownerId: "run-1",
    });
    expect(added).toMatchObject({ modificationId: expect.any(String) });
    expect(document.querySelector('[data-kind="note"]')?.textContent).toBe("Agent note");

    await executor.execute({
      type: "injectCss",
      css: '[data-kind="note"] { color: rgb(1, 2, 3); }',
      ownerId: "run-1",
    });
    expect(document.querySelectorAll("style[data-web-assist-modification]")).toHaveLength(1);

    await executor.execute({ type: "cleanupModifications", ownerId: "run-1" });
    expect(document.querySelector('[data-kind="note"]')).toBeNull();
    expect(document.querySelector("style[data-web-assist-modification]")).toBeNull();
  });

  it("returns page text without extension UI or sensitive field values", async () => {
    document.body.innerHTML = `
      <article>Public article</article>
      <input type="password" value="hunter2">
      <div data-web-assist-root>Private extension UI</div>
    `;
    const executor = new ContentPageExecutor(document, "document-1");

    const result = await executor.execute({ type: "getPageText", maxChars: 10_000 });

    expect(result).toEqual({ text: expect.stringContaining("Public article"), truncated: false });
    expect(JSON.stringify(result)).not.toContain("hunter2");
    expect(JSON.stringify(result)).not.toContain("Private extension UI");
  });

  it("redacts credential-shaped network URL parameters", async () => {
    const entry = {
      name: "https://api.example.test/data?token=network-secret&query=public",
      entryType: "resource",
      startTime: 12,
      duration: 8,
      initiatorType: "fetch",
      transferSize: 120,
    } as PerformanceResourceTiming;
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([entry]);
    const executor = new ContentPageExecutor(document, "document-1");

    const result = await executor.execute({ type: "networkLog", action: "snapshot" });

    expect(result).toEqual({
      entries: [
        expect.objectContaining({
          url: "https://api.example.test/data?token=%5Bredacted%5D&query=public",
          initiatorType: "fetch",
        }),
      ],
    });
    expect(JSON.stringify(result)).not.toContain("network-secret");
    getEntries.mockRestore();
  });
});
