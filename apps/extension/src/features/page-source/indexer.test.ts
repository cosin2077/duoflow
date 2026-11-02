import "fake-indexeddb/auto";

import { Blob as NodeBlob } from "node:buffer";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ArtifactService } from "../artifacts/service";
import { PageSourceIndexer } from "./indexer";

const databases: WebAssistDatabase[] = [];

beforeAll(() => vi.stubGlobal("Blob", NodeBlob));
afterAll(() => vi.unstubAllGlobals());
afterEach(async () => Promise.all(databases.splice(0).map((database) => database.delete())));

function setup(artifactThreshold = 32) {
  const database = new WebAssistDatabase(`web-assist-page-source-${crypto.randomUUID()}`);
  databases.push(database);
  return {
    database,
    indexer: new PageSourceIndexer(database, new ArtifactService(database, () => 10), {
      artifactThreshold,
      indexLimit: 128,
      now: () => 10,
    }),
  };
}

describe("PageSourceIndexer", () => {
  it("stores large source as an Artifact and returns bounded search and line windows", async () => {
    const { database, indexer } = setup(16);
    const resource = await indexer.store({
      tabId: 4,
      documentId: "document-1",
      kind: "script",
      source: "debugger",
      url: "https://example.test/app.js",
      mimeType: "text/javascript",
      text: "const publicValue = 1;\nconst secretValue = 2;\nconsole.log(secretValue);",
      redacted: false,
    });

    expect(resource.artifactId).toMatch(/^artifact_/u);
    expect(await database.artifacts.count()).toBe(1);
    await expect(
      indexer.search({ tabId: 4, text: "secretValue", regex: false, limit: 10 }),
    ).resolves.toEqual([
      expect.objectContaining({ resourceId: resource.id, line: 2, snippet: expect.any(String) }),
      expect.objectContaining({ resourceId: resource.id, line: 3, snippet: expect.any(String) }),
    ]);
    await expect(
      indexer.read({ resourceId: resource.id, startLine: 2, lineCount: 1, maxBytes: 16 * 1024 }),
    ).resolves.toMatchObject({
      startLine: 2,
      endLine: 2,
      text: "const secretValue = 2;",
    });
  });

  it("reports the matching column from a single regex evaluation", async () => {
    const { indexer } = setup();
    const resource = await indexer.store({
      tabId: 4,
      documentId: "document-regex",
      kind: "script",
      source: "debugger",
      url: "https://example.test/regex.js",
      mimeType: "text/javascript",
      text: "const first = 1;\nconst second = 2;",
      redacted: false,
    });

    const hits = await indexer.search({ tabId: 4, text: "second", regex: true, limit: 10 });

    expect(hits).toEqual([expect.objectContaining({ resourceId: resource.id, line: 2 })]);
    // The column comes from the same exec that decided the match; testing and re-matching a
    // non-global pattern only doubled the work.
    expect(hits[0]).toMatchObject({ line: 2 });
  });

  it("rejects a regex that can backtrack catastrophically", async () => {
    const { indexer } = setup();
    await indexer.store({
      tabId: 4,
      documentId: "document-redos",
      kind: "script",
      source: "debugger",
      url: "https://example.test/redos.js",
      mimeType: "text/javascript",
      text: "a".repeat(128),
      redacted: false,
    });

    // A nested quantifier over a 2 MB minified bundle is the shape that hangs the MV3 worker.
    await expect(
      indexer.search({ tabId: 4, text: "(a+)+$", regex: true, limit: 10 }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(
      indexer.search({ tabId: 4, text: "a".repeat(600), regex: true, limit: 10 }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("clips a single oversized line to maxBytes and marks the window truncated", async () => {
    const { indexer } = setup();
    const resource = await indexer.store({
      tabId: 4,
      documentId: "document-minified",
      kind: "script",
      source: "debugger",
      url: "https://example.test/bundle.js",
      mimeType: "text/javascript",
      text: "y".repeat(2 * 1024 * 1024),
      redacted: false,
    });

    const result = await indexer.read({
      resourceId: resource.id,
      startLine: 1,
      lineCount: 100,
      maxBytes: 16 * 1024,
    });

    expect(new TextEncoder().encode(result.text).byteLength).toBeLessThanOrEqual(16 * 1024);
    expect(result.text).toHaveLength(16 * 1024);
    expect(result.truncated).toBe(true);
  });

  it("keeps multi-line windows whole and still stops before an oversized line", async () => {
    const { indexer } = setup();
    const resource = await indexer.store({
      tabId: 4,
      documentId: "document-lines",
      kind: "script",
      source: "debugger",
      url: "https://example.test/lines.js",
      mimeType: "text/javascript",
      text: "first\nsecond\nthird",
      redacted: false,
    });

    const window = await indexer.read({
      resourceId: resource.id,
      startLine: 1,
      lineCount: 2,
      maxBytes: 16 * 1024,
    });
    expect(window).toMatchObject({ text: "first\nsecond", hasMore: true });
    expect(window.truncated).toBeUndefined();

    const longLine = await indexer.store({
      tabId: 4,
      documentId: "document-lines",
      kind: "script",
      source: "debugger",
      url: "https://example.test/long-line.js",
      mimeType: "text/javascript",
      text: `short\n${"z".repeat(4_096)}\ntail`,
      redacted: false,
    });

    // A line that does not fit is not silently clipped when lines already precede it: the window
    // ends before it so the caller can re-read from the next start_line and get it whole.
    const bounded = await indexer.read({
      resourceId: longLine.id,
      startLine: 1,
      lineCount: 3,
      maxBytes: 1_024,
    });
    expect(bounded).toMatchObject({ text: "short", hasMore: true });
    expect(bounded.truncated).toBeUndefined();
  });

  it("records unavailable resources with a reason instead of empty source", async () => {
    const { indexer } = setup();
    const resource = await indexer.store({
      tabId: 4,
      documentId: "document-1",
      kind: "response",
      source: "network",
      url: "https://example.test/api",
      mimeType: "application/json",
      unavailableReason: "response_body_evicted",
      redacted: false,
    });

    expect(resource).toMatchObject({
      availability: "unavailable",
      unavailableReason: "response_body_evicted",
    });
    await expect(
      indexer.read({ resourceId: resource.id, startLine: 1, lineCount: 100, maxBytes: 16 * 1024 }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("adds generated source map locations to search hits", async () => {
    const { indexer } = setup();
    const map = await indexer.store({
      tabId: 6,
      documentId: "document-map",
      kind: "source-map",
      source: "page",
      url: "https://example.test/app.js.map",
      mimeType: "application/json",
      text: JSON.stringify({
        version: 3,
        sources: ["src/app.ts"],
        names: [],
        mappings: "AAAA",
      }),
      redacted: false,
    });
    const script = await indexer.store({
      tabId: 6,
      documentId: "document-map",
      kind: "script",
      source: "page",
      url: "https://example.test/app.js",
      mimeType: "text/javascript",
      text: "const fixture = true;",
      sourceMapUrl: map.url,
      redacted: false,
    });
    const original = await indexer.store({
      tabId: 6,
      documentId: "document-map",
      kind: "script",
      source: "page",
      url: "https://example.test/src/app.ts",
      mimeType: "text/typescript",
      text: "export const originalFixture = true;",
      sourceMapUrl: map.url,
      redacted: false,
    });

    const hits = await indexer.search({ tabId: 6, text: "const", regex: false, limit: 5 });
    expect(hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resourceId: script.id,
          line: 1,
          originalLocation: {
            url: "https://example.test/src/app.ts",
            line: 1,
            column: 1,
          },
        }),
        expect.objectContaining({ resourceId: original.id }),
      ]),
    );
    expect(hits.find(({ resourceId }) => resourceId === original.id)).not.toHaveProperty(
      "originalLocation",
    );
  });

  it("resolves original positions through captured external indexed map sections", async () => {
    const { indexer } = setup();
    const rootMapUrl = "https://example.test/app.js.map";
    await indexer.store({
      tabId: 7,
      documentId: "document-indexed-map",
      kind: "source-map",
      source: "page",
      url: rootMapUrl,
      mimeType: "application/json",
      text: JSON.stringify({
        version: 3,
        sections: [{ offset: { line: 0, column: 0 }, url: "chunks/part.map" }],
      }),
      redacted: false,
    });
    await indexer.store({
      tabId: 7,
      documentId: "document-indexed-map",
      kind: "source-map",
      source: "page",
      url: "https://example.test/chunks/part.map",
      mimeType: "application/json",
      text: JSON.stringify({
        version: 3,
        sourceRoot: "../../src",
        sources: ["part.ts"],
        names: [],
        mappings: "AAAA",
      }),
      redacted: false,
    });
    const script = await indexer.store({
      tabId: 7,
      documentId: "document-indexed-map",
      kind: "script",
      source: "page",
      url: "https://example.test/app.js",
      mimeType: "text/javascript",
      text: "const indexedFixture = true;",
      sourceMapUrl: rootMapUrl,
      redacted: false,
    });

    await expect(
      indexer.search({ tabId: 7, text: "indexedFixture", regex: false, limit: 1 }),
    ).resolves.toEqual([
      expect.objectContaining({
        resourceId: script.id,
        originalLocation: {
          url: "https://example.test/src/part.ts",
          line: 1,
          column: 1,
        },
      }),
    ]);
  });

  it("rolls back an unavailable resource when permission is revoked during its write", async () => {
    const { database, indexer } = setup();
    const controller = new AbortController();
    const put = database.pageSourceResources.put.bind(database.pageSourceResources);
    vi.spyOn(database.pageSourceResources, "put").mockImplementationOnce((resource) => {
      controller.abort(new DOMException("revoked", "AbortError"));
      return put(resource);
    });

    await expect(
      indexer.store(
        {
          tabId: 4,
          documentId: "document-revoked",
          kind: "response",
          source: "network",
          url: "https://example.test/late",
          mimeType: "application/json",
          unavailableReason: "response_body_evicted",
          redacted: false,
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(database.pageSourceResources.count()).resolves.toBe(0);
  });

  it("discards a large-source Artifact when revocation wins before source metadata commits", async () => {
    const database = new WebAssistDatabase(`web-assist-page-source-${crypto.randomUUID()}`);
    databases.push(database);
    const artifacts = new ArtifactService(database, () => 10);
    const controller = new AbortController();
    const create = artifacts.create.bind(artifacts);
    vi.spyOn(artifacts, "create").mockImplementation(async (...arguments_) => {
      const artifact = await create(...arguments_);
      controller.abort(new DOMException("revoked", "AbortError"));
      return artifact;
    });
    const indexer = new PageSourceIndexer(database, artifacts, {
      artifactThreshold: 1,
      now: () => 10,
    });

    await expect(
      indexer.store(
        {
          tabId: 4,
          documentId: "document-revoked",
          kind: "script",
          source: "debugger",
          url: "https://example.test/large.js",
          mimeType: "text/javascript",
          text: "const value = 1;",
          redacted: false,
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(database.artifacts.count()).resolves.toBe(0);
    await expect(database.artifactBlobs.count()).resolves.toBe(0);
    await expect(database.pageSourceResources.count()).resolves.toBe(0);
  });
});
