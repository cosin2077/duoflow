import "fake-indexeddb/auto";
import { createId } from "@duoflow/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { RpcRouter } from "../../platform/messaging/router";
import { DuoFlowDatabase } from "../../platform/storage/database";
import type { DocumentBinding } from "../supervisor/document-registry";
import { PageAnnotationRenderer } from "./annotation-renderer";
import {
  type AnnotationChangeMessage,
  createAnnotationChangeHandler,
  notifyAnnotationChange,
} from "./annotation-sync";
import { PageAnnotationRepository, PageAnnotationService } from "./annotation-v3";
import { registerResearchRoutes } from "./routes";

const databases: DuoFlowDatabase[] = [];
const renderers: PageAnnotationRenderer[] = [];
afterEach(async () => {
  for (const renderer of renderers.splice(0)) renderer.clear();
  for (const database of databases.splice(0)) await database.delete();
  document.body.replaceChildren();
});

it("notifies only the current top documents matching the normalized page", async () => {
  const binding = (tabId: number, url: string, frameId = 0): DocumentBinding => ({
    tabId,
    frameId,
    url,
    documentId: `document-${tabId}`,
    chromeDocumentId: `chrome-${tabId}`,
    navigationEpoch: 1,
    registeredAt: 1,
  });
  const first = binding(1, "https://example.test/review#one");
  const second = binding(2, "https://example.test/review#two");
  const send = vi.fn(
    async (_binding: DocumentBinding, _message: AnnotationChangeMessage) => undefined,
  );
  await notifyAnnotationChange(
    "https://example.test/review#changed",
    [
      first,
      second,
      binding(3, "https://other.test/review"),
      binding(4, "https://example.test/elsewhere"),
      binding(5, first.url, 1),
    ],
    send,
  );
  expect(send.mock.calls).toEqual([
    [
      first,
      {
        type: "duoflow.annotations.changed",
        documentId: first.documentId,
        pageKey: "https://example.test/review",
      },
    ],
    [
      second,
      {
        type: "duoflow.annotations.changed",
        documentId: second.documentId,
        pageKey: "https://example.test/review",
      },
    ],
  ]);
});

it("does not reconcile the originating document during an in-place annotation update", async () => {
  const binding = (tabId: number): DocumentBinding => ({
    tabId,
    frameId: 0,
    url: "https://example.test/review",
    documentId: `document-${tabId}`,
    chromeDocumentId: `chrome-${tabId}`,
    navigationEpoch: 1,
    registeredAt: 1,
  });
  const origin = binding(1);
  const other = binding(2);
  const send = vi.fn(
    async (_binding: DocumentBinding, _message: AnnotationChangeMessage) => undefined,
  );

  await notifyAnnotationChange(origin.url, [origin, other], send, origin.documentId);

  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]?.[0]).toBe(other);
});

it("rejects stale-document and unrelated-page notifications before reloading records", async () => {
  const reconcile = vi.fn(async () => undefined);
  let currentUrl = "https://example.test/review#section";
  const handler = createAnnotationChangeHandler("current-doc", () => currentUrl, reconcile);
  const valid = {
    type: "duoflow.annotations.changed",
    documentId: "current-doc",
    pageKey: "https://example.test/review",
  };
  handler(null);
  handler({ ...valid, documentId: "old-doc" });
  handler({ ...valid, pageKey: "https://other.test/review" });
  handler({ ...valid, type: "other-event" });
  expect(reconcile).not.toHaveBeenCalled();
  handler(valid);
  expect(reconcile).toHaveBeenCalledExactlyOnceWith(currentUrl);
  currentUrl = "https://example.test/next";
  handler(valid);
  expect(reconcile).toHaveBeenCalledTimes(1);
});

it("does not report a committed mutation as failed when a recipient tab closes", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await expect(
      notifyAnnotationChange(
        "https://example.test/review",
        [
          {
            tabId: 1,
            frameId: 0,
            url: "https://example.test/review",
            documentId: "closed-doc",
            navigationEpoch: 1,
            registeredAt: 1,
          },
        ],
        async () => {
          throw new Error("Tab closed");
        },
      ),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

it("reconciles a restored V3 highlight after deleting its workbench projection", async () => {
  const database = new DuoFlowDatabase(`annotation-sync-${crypto.randomUUID()}`);
  databases.push(database);
  document.body.innerHTML = "<p>A saved passage for this review.</p>";
  const pageUrl = "https://example.test/review#first";
  const service = new PageAnnotationService(new PageAnnotationRepository(database));
  const renderer = new PageAnnotationRenderer(undefined, document, false);
  renderers.push(renderer);
  const router = registerResearchRoutes(
    new RpcRouter(),
    database,
    Date.now,
    undefined,
    undefined,
    async (url) => renderer.render((await service.list({ pageUrl: url })).items, document.body),
  );
  const dispatch = (method: string, params: unknown) =>
    router.dispatch({
      version: 1,
      id: createId("request"),
      method,
      params,
    });
  const created = await dispatch("research.annotation.create", {
    pageUrl,
    color: "yellow",
    anchor: {
      exact: "A saved passage for this review.",
      prefix: "",
      suffix: "",
      start: 0,
      end: 32,
    },
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("Unable to create test annotation");
  const id = (created.value as { id: string }).id;
  // This is the independent content renderer's state after a page reload.
  renderer.render((await service.list({ pageUrl })).items, document.body);
  expect(document.querySelectorAll("[data-duoflow-annotation-v3]")).toHaveLength(1);

  const updated = await dispatch("research.annotation.update", { id, pageUrl, color: "blue" });
  expect(updated.ok).toBe(true);
  expect(
    (document.querySelector("[data-duoflow-annotation-v3]") as HTMLElement).style.backgroundColor,
  ).not.toBe("rgb(246, 201, 69)");

  const deleted = await dispatch("research.annotation.delete", {
    id,
    pageUrl: "https://example.test/review#second",
  });
  expect(deleted.ok).toBe(true);
  expect((await service.list({ pageUrl })).items).toHaveLength(0);
  expect(document.querySelectorAll("[data-duoflow-annotation-v3]")).toHaveLength(0);
  expect(document.querySelector("p")?.textContent).toBe("A saved passage for this review.");
});

it("publishes user V3 batch changes and undo after storage commits", async () => {
  const database = new DuoFlowDatabase(`annotation-undo-sync-${crypto.randomUUID()}`);
  databases.push(database);
  const url = "https://example.test/undo";
  const observed: number[] = [];
  const service = new PageAnnotationService(new PageAnnotationRepository(database));
  const router = registerResearchRoutes(
    new RpcRouter(),
    database,
    Date.now,
    undefined,
    undefined,
    async (pageUrl) => {
      observed.push((await service.list({ pageUrl })).items.length);
    },
  );
  const dispatch = (request: unknown) =>
    router.dispatch({
      version: 1,
      id: createId("request"),
      method: "research.annotation.v3.manage",
      params: { pageUrl: url, ownerConvId: "page-ui", request },
    });
  const created = await dispatch({
    action: "apply_batch",
    requestKey: "create-test-annotation",
    changes: [
      {
        op: "create",
        itemId: "item",
        target: { kind: "text", anchor: { exact: "passage" } },
        presentation: { style: "highlight", color: "yellow" },
      },
    ],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("Unable to create test annotation");
  expect(observed).toEqual([1]);
  const operationId = (created.value as { operationId: string }).operationId;
  expect((await dispatch({ action: "undo", operationId })).ok).toBe(true);
  expect(observed).toEqual([1, 0]);
});

it("broadcasts page change notifications when research anchors are created, updated, or deleted", async () => {
  const database = new DuoFlowDatabase(`research-anchor-sync-${crypto.randomUUID()}`);
  databases.push(database);
  const pageUrl = "https://example.test/parametric-memory";
  const notifiedUrls: string[] = [];
  const router = registerResearchRoutes(
    new RpcRouter(),
    database,
    Date.now,
    undefined,
    undefined,
    async (changedUrl) => {
      notifiedUrls.push(changedUrl);
    },
  );
  const dispatch = (method: string, params: unknown) =>
    router.dispatch({ version: 1, id: createId("request"), method, params });

  const created = await dispatch("research.anchor.create", {
    kind: "translation",
    pageUrl,
    anchor: { exact: "Parametric", prefix: "", suffix: " Memory", start: 0, end: 10 },
    content: "参数化",
    translation: "参数化",
    model: "test-model",
    targetLanguage: "zh-CN",
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("Unable to create research anchor");
  const id = (created.value as { id: string }).id;

  const updated = await dispatch("research.anchor.update-translation", {
    id,
    pageUrl,
    content: "参数化记忆",
    model: "test-model",
  });
  expect(updated.ok).toBe(true);

  const deleted = await dispatch("research.anchor.delete", { id, pageUrl });
  expect(deleted.ok).toBe(true);
  expect(notifiedUrls).toEqual([pageUrl, pageUrl, pageUrl]);
});
