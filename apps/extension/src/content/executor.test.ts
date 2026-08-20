import { beforeEach, describe, expect, it, vi } from "vitest";

import { ContentPageExecutor } from "./executor";

describe("ContentPageExecutor", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = "<head><title>Fixture</title></head><body></body>";
    history.replaceState({}, "", "/fixture");
  });

  it("indexes visible actionable elements with positive integers", () => {
    document.body.innerHTML = `
      <button aria-label="Save">Save</button>
      <a href="/next">Next</a>
      <button hidden>Hidden</button>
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
});
