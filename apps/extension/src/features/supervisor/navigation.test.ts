import "fake-indexeddb/auto";

import { type AgentRun, AgentRunSchema, createId } from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import {
  DocumentRegistry,
  registerContentDocument,
  registerHistoryDocument,
} from "./document-registry";
import { NavigationService, type TabsAdapter } from "./navigation";
import { AgentSupervisor } from "./supervisor";

const databases: DuoFlowDatabase[] = [];

function createDatabase() {
  const database = new DuoFlowDatabase(`web-assist-navigation-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function runningRun(): AgentRun {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: "running",
    target: {
      tabId: 5,
      frameId: 0,
      documentId: "old-document",
      url: "https://origin.example/start",
      navigationEpoch: 1,
    },
    revision: 1,
    eventSequence: 0,
    createdAt: 10,
    updatedAt: 10,
  });
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("NavigationService", () => {
  it("persists back intent before propagating a Chrome history rejection", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.add(run);
    const supervisor = await AgentSupervisor.open(database);
    const tabs: TabsAdapter = {
      async update() {
        throw new Error("not used");
      },
      async create() {
        throw new Error("not used");
      },
      async goBack() {
        throw new Error("No back history");
      },
    };
    const service = new NavigationService(supervisor, new DocumentRegistry(), tabs);

    await expect(service.goBack(run.id)).rejects.toThrow("No back history");
    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({ status: "waiting_document" });
    const events = await database.runEvents.where("runId").equals(run.id).sortBy("sequence");
    expect(events).toEqual([
      expect.objectContaining({
        type: "document_waiting",
        payload: expect.objectContaining({ history: "back", stage: "navigation_prepare" }),
      }),
    ]);
  });

  it("binds a document once when the tool wait and content registration finish together", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.add(run);
    const supervisor = await AgentSupervisor.open(database);
    const documents = new DocumentRegistry();
    const tabs = { update: vi.fn(async () => undefined), create: vi.fn(), goBack: vi.fn() };
    const resumeNavigation = vi.fn(async () => true);
    const service = new NavigationService(supervisor, documents, tabs, {
      prepareNavigation: async () => undefined,
      resumeNavigation,
    });
    await service.navigateRun(run.id, "https://replacement.example/next");
    const binding = {
      tabId: 5,
      frameId: 0,
      documentId: "replacement-document",
      url: "https://replacement.example/next",
      navigationEpoch: 1,
      registeredAt: 20,
    };
    documents.register(binding);

    await Promise.all([service.waitForDocument(run.id), service.rebindWaitingDocument(binding)]);

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "running",
      target: { documentId: binding.documentId },
    });
    const received: string[] = [];
    await supervisor.subscribe(run.id, 0, (event) => received.push(event.type));
    expect(received.filter((type) => type === "document_bound")).toHaveLength(1);
    expect(resumeNavigation).toHaveBeenCalledOnce();
  });

  it("does not revive a run stopped while a document registration is being bound", async () => {
    const database = createDatabase();
    const run = AgentRunSchema.parse({
      ...runningRun(),
      status: "waiting_document",
      target: { tabId: 5, frameId: 0, url: "https://replacement.example/", navigationEpoch: 1 },
    });
    await database.runs.add(run);
    const supervisor = await AgentSupervisor.open(database);
    const navigation = new NavigationService(supervisor, new DocumentRegistry());
    const binding = {
      tabId: 5,
      frameId: 0,
      documentId: "new-document",
      url: "https://replacement.example/",
      navigationEpoch: 2,
      registeredAt: 20,
    };

    await Promise.all([
      navigation.rebindRunTarget(run.id, binding),
      supervisor.transition(run.id, "aborted", { code: "USER_STOPPED" }),
    ]);

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({ status: "aborted" });
  });

  it("ignores a delayed document from an older navigation epoch", async () => {
    const database = createDatabase();
    const run = AgentRunSchema.parse({
      ...runningRun(),
      status: "waiting_document",
      target: { tabId: 5, frameId: 0, url: "https://latest.example/", navigationEpoch: 3 },
    });
    await database.runs.add(run);
    const supervisor = await AgentSupervisor.open(database);
    const navigation = new NavigationService(supervisor, new DocumentRegistry());

    await navigation.rebindRunTarget(run.id, {
      tabId: 5,
      frameId: 0,
      documentId: "old-document",
      url: "https://old.example/",
      navigationEpoch: 2,
      registeredAt: 20,
    });

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "waiting_document",
      eventSequence: 0,
      target: { url: "https://latest.example/", navigationEpoch: 3 },
    });
  });

  it("keeps the executor's document ID instead of Chrome's unrelated sender ID", () => {
    const documents = new DocumentRegistry();

    registerContentDocument(
      documents,
      {
        tabId: 3,
        frameId: 0,
        chromeDocumentId: "chrome-document-id",
        url: "https://example.test/",
      },
      { documentId: "duoflow-document-id", url: "https://example.test/" },
      10,
    );

    expect(documents.get(3)).toMatchObject({
      documentId: "duoflow-document-id",
      registeredAt: 10,
    });
  });
  it("registers an SPA history URL on the existing executor document", () => {
    const documents = new DocumentRegistry();
    registerContentDocument(
      documents,
      {
        tabId: 5,
        frameId: 0,
        chromeDocumentId: "chrome-document-id",
        url: "https://origin.example/start",
      },
      { documentId: "old-document", url: "https://origin.example/start" },
      10,
    );
    const updated = registerHistoryDocument(documents, {
      tabId: 5,
      frameId: 0,
      chromeDocumentId: "chrome-document-id",
      url: "https://origin.example/spa-next",
      registeredAt: 20,
    });

    expect(updated).toMatchObject({
      tabId: 5,
      frameId: 0,
      documentId: "old-document",
      chromeDocumentId: "chrome-document-id",
      url: "https://origin.example/spa-next",
      navigationEpoch: 2,
      registeredAt: 20,
    });
    expect(documents.get(5)).toEqual(updated);
  });
  it("ignores a delayed history event from a replaced Chrome document", () => {
    const documents = new DocumentRegistry();
    registerContentDocument(
      documents,
      {
        tabId: 5,
        frameId: 0,
        chromeDocumentId: "current-chrome-document",
        url: "https://origin.example/current",
      },
      { documentId: "current-executor-document", url: "https://origin.example/current" },
      10,
    );

    const updated = registerHistoryDocument(documents, {
      tabId: 5,
      frameId: 0,
      chromeDocumentId: "replaced-chrome-document",
      url: "https://origin.example/stale-history",
      registeredAt: 20,
    });

    expect(updated).toBeUndefined();
    expect(documents.get(5)).toMatchObject({
      documentId: "current-executor-document",
      chromeDocumentId: "current-chrome-document",
      url: "https://origin.example/current",
      navigationEpoch: 1,
    });
  });
  it("ignores an older history event from the current Chrome document", () => {
    const documents = new DocumentRegistry();
    registerContentDocument(
      documents,
      {
        tabId: 5,
        frameId: 0,
        chromeDocumentId: "chrome-document-id",
        url: "https://origin.example/latest",
      },
      { documentId: "executor-document", url: "https://origin.example/latest" },
      30,
    );

    const updated = registerHistoryDocument(documents, {
      tabId: 5,
      frameId: 0,
      chromeDocumentId: "chrome-document-id",
      url: "https://origin.example/stale",
      registeredAt: 20,
    });

    expect(updated).toBeUndefined();
    expect(documents.get(5)).toMatchObject({
      documentId: "executor-document",
      chromeDocumentId: "chrome-document-id",
      url: "https://origin.example/latest",
      navigationEpoch: 1,
      registeredAt: 30,
    });
  });
  it("advances the epoch for a newer same-URL history state update", () => {
    const documents = new DocumentRegistry();
    registerContentDocument(
      documents,
      {
        tabId: 5,
        frameId: 0,
        chromeDocumentId: "chrome-document-id",
        url: "https://origin.example/same-url",
      },
      { documentId: "executor-document", url: "https://origin.example/same-url" },
      10,
    );

    const updated = registerHistoryDocument(documents, {
      tabId: 5,
      frameId: 0,
      chromeDocumentId: "chrome-document-id",
      url: "https://origin.example/same-url",
      registeredAt: 20,
    });

    expect(updated).toMatchObject({
      documentId: "executor-document",
      chromeDocumentId: "chrome-document-id",
      url: "https://origin.example/same-url",
      navigationEpoch: 2,
      registeredAt: 20,
    });
  });
  it("rebinds an active run when the user refreshes its tab", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);
    const navigation = new NavigationService(supervisor, new DocumentRegistry());

    await navigation.rebindActiveDocument({
      tabId: 5,
      frameId: 0,
      documentId: "document-after-refresh",
      url: "https://origin.example/start",
      navigationEpoch: 2,
      registeredAt: 20,
    });

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "running",
      target: { documentId: "document-after-refresh", navigationEpoch: 2 },
    });
  });
  it("rebinds an active run when SPA history changes the URL in the same document", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);
    const navigation = new NavigationService(supervisor, new DocumentRegistry());

    await navigation.rebindActiveDocument({
      tabId: 5,
      frameId: 0,
      documentId: "old-document",
      chromeDocumentId: "chrome-document-id",
      url: "https://origin.example/spa-next",
      navigationEpoch: 2,
      registeredAt: 20,
    });

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "running",
      target: {
        documentId: "old-document",
        url: "https://origin.example/spa-next",
        navigationEpoch: 2,
      },
    });
  });
  it("recovers the content document before applying SPA history after worker restart", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);
    const documents = new DocumentRegistry();
    const navigation = new NavigationService(supervisor, documents);
    const result = await navigation.rebindHistoryDocument(
      {
        tabId: 5,
        frameId: 0,
        chromeDocumentId: "chrome-document-id",
        url: "https://origin.example/spa-after-restart",
        registeredAt: 20,
      },
      async () =>
        registerContentDocument(
          documents,
          {
            tabId: 5,
            frameId: 0,
            chromeDocumentId: "chrome-document-id",
            url: "https://origin.example/spa-after-restart",
          },
          {
            documentId: "recovered-executor-document",
            url: "https://origin.example/start",
          },
          20,
        ),
    );

    expect(result).toMatchObject({
      binding: {
        documentId: "recovered-executor-document",
        chromeDocumentId: "chrome-document-id",
        url: "https://origin.example/spa-after-restart",
        navigationEpoch: 1,
      },
      waitingRuns: [],
    });
    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      target: {
        documentId: "recovered-executor-document",
        url: "https://origin.example/spa-after-restart",
        navigationEpoch: 1,
      },
    });
  });
  it("returns recovered runs that were waiting for a document across worker restart", async () => {
    const database = createDatabase();
    const waiting = AgentRunSchema.parse({
      ...runningRun(),
      status: "waiting_document",
      target: {
        tabId: 5,
        frameId: 0,
        url: "https://origin.example/next",
        navigationEpoch: 1,
      },
    });
    await database.runs.put(waiting);
    const supervisor = await AgentSupervisor.open(database);
    const navigation = new NavigationService(supervisor, new DocumentRegistry());

    const recovered = await navigation.rebindWaitingDocument({
      tabId: 5,
      frameId: 0,
      documentId: "document-next",
      url: "https://origin.example/next",
      navigationEpoch: 2,
      registeredAt: 20,
    });

    expect(recovered.map(({ id }) => id)).toEqual([waiting.id]);
    await expect(supervisor.getRun(waiting.id)).resolves.toMatchObject({
      status: "running",
      target: { documentId: "document-next" },
    });
  });
  it("persists document-waiting intent before navigating and binds the replacement", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const registry = new DocumentRegistry();
    registry.registerNew({
      tabId: 5,
      frameId: 0,
      documentId: "old-document",
      url: "https://origin.example/start",
      registeredAt: 10,
    });
    const tabs: TabsAdapter = {
      async update(tabId, properties) {
        expect(tabId).toBe(5);
        expect(properties).toEqual({ url: "https://other.example/next" });
        const persisted = await database.runs.get(run.id);
        expect(persisted).toMatchObject({ status: "waiting_document" });
        expect(persisted?.target).not.toHaveProperty("documentId");
      },
      async create() {
        throw new Error("not used");
      },
      async goBack() {
        throw new Error("not used");
      },
    };
    const supervisor = await AgentSupervisor.open(database);
    const service = new NavigationService(supervisor, registry, tabs);

    const waiting = await service.navigateRun(run.id, "https://other.example/next");
    expect(waiting.status).toBe("waiting_document");
    const replacement = registry.registerNew({
      tabId: 5,
      frameId: 0,
      documentId: "new-document",
      url: "https://other.example/next",
      registeredAt: 20,
    });

    await expect(service.waitForDocument(run.id)).resolves.toMatchObject(replacement);
    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "running",
      target: { tabId: 5, documentId: "new-document", navigationEpoch: 2 },
    });
  });

  it("authorizes a Remote navigation before tab update and resumes after document binding", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const registry = new DocumentRegistry();
    registry.registerNew({
      tabId: 5,
      frameId: 0,
      documentId: "old-document",
      url: "https://origin.example/start",
      registeredAt: 10,
    });
    const events: string[] = [];
    const service = new NavigationService(
      await AgentSupervisor.open(database),
      registry,
      {
        async update() {
          events.push("tab-update");
        },
        async create() {
          throw new Error("not used");
        },
        async goBack() {
          throw new Error("not used");
        },
      },
      {
        async prepareNavigation(_runId, url) {
          expect(url).toBe("https://next.example/path");
          events.push("server-permit");
        },
        async resumeNavigation(_runId, binding) {
          expect(binding.documentId).toBe("new-document");
          events.push("server-resume");
          return true;
        },
      },
    );

    await service.navigateRun(run.id, "https://next.example/path");
    const binding = registry.registerNew({
      tabId: 5,
      frameId: 0,
      documentId: "new-document",
      url: "https://next.example/path",
      registeredAt: 20,
    });
    await service.rebindWaitingDocument(binding);

    expect(events).toEqual(["server-permit", "tab-update", "server-resume"]);
  });

  it("fails a tab navigation closed when the Remote permit cannot be persisted", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const update = vi.fn(async () => undefined);
    const service = new NavigationService(
      await AgentSupervisor.open(database),
      new DocumentRegistry(),
      {
        update,
        async create() {
          throw new Error("not used");
        },
        async goBack() {
          throw new Error("not used");
        },
      },
      {
        async prepareNavigation() {
          throw new Error("Server denied navigation");
        },
        async resumeNavigation() {
          return false;
        },
      },
    );

    await expect(service.navigateRun(run.id, "https://next.example/")).rejects.toThrow(
      "Server denied navigation",
    );
    expect(update).not.toHaveBeenCalled();
    await expect(database.runs.get(run.id)).resolves.toMatchObject({ status: "running" });
  });

  it("keeps a safe diagnostic event when Chrome rejects navigation", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);
    const service = new NavigationService(supervisor, new DocumentRegistry(), {
      async update() {
        throw new Error("navigation rejected");
      },
      async create() {
        throw new Error("not used");
      },
      async goBack() {
        throw new Error("not used");
      },
    });

    await expect(service.navigateRun(run.id, "https://secret.example/next")).rejects.toThrow(
      "navigation rejected",
    );
    const events = await database.runEvents.where("runId").equals(run.id).sortBy("sequence");
    expect(events).toEqual([
      expect.objectContaining({
        type: "document_waiting",
        payload: {
          tabId: 5,
          navigationEpoch: 0,
          stage: "navigation_prepare",
        },
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("secret.example");
  });

  it("persists intent before creating a tab and records the returned tab ID", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const registry = new DocumentRegistry();
    const tabs: TabsAdapter = {
      async update() {
        throw new Error("not used");
      },
      async create(properties) {
        expect(properties).toEqual({ url: "https://new.example/", active: true });
        await expect(database.runs.get(run.id)).resolves.toMatchObject({
          status: "waiting_document",
          eventSequence: 1,
        });
        return { id: 12 };
      },
      async goBack() {
        throw new Error("not used");
      },
    };
    const supervisor = await AgentSupervisor.open(database);
    const service = new NavigationService(supervisor, registry, tabs);

    const waiting = await service.openRunTab(run.id, "https://new.example/");

    expect(waiting).toMatchObject({
      status: "waiting_document",
      eventSequence: 2,
      target: { tabId: 12, url: "https://new.example/", navigationEpoch: 0 },
    });
    await expect(
      database.runEvents.where("runId").equals(run.id).sortBy("sequence"),
    ).resolves.toEqual([
      expect.objectContaining({ sequence: 1, type: "document_waiting" }),
      expect.objectContaining({ sequence: 2, type: "tab_opened", payload: { tabId: 12 } }),
    ]);
  });

  it("aborts a pending document wait", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);
    const registry = new DocumentRegistry();
    const service = new NavigationService(supervisor, registry, {
      async update() {},
      async create() {
        return { id: 1 };
      },
      async goBack() {},
    });
    await service.navigateRun(run.id, "https://origin.example/next");
    const controller = new AbortController();
    const waiting = service.waitForDocument(run.id, controller.signal);

    controller.abort();

    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  });

  it("ignores subframe registrations while waiting for top-frame navigation", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const registry = new DocumentRegistry();
    registry.registerNew({
      tabId: 5,
      frameId: 0,
      documentId: "old-top-document",
      url: "https://origin.example/start",
      registeredAt: 10,
    });
    const supervisor = await AgentSupervisor.open(database);
    const service = new NavigationService(supervisor, registry, {
      async update() {},
      async create() {
        return { id: 1 };
      },
      async goBack() {},
    });

    await service.navigateRun(run.id, "https://other.example/next");
    const waiting = service.waitForDocument(run.id);

    // An embedded iframe registers on the same tab with a higher navigationEpoch;
    // it must NOT prematurely resolve top-frame waitForDocument.
    registry.registerNew({
      tabId: 5,
      frameId: 42,
      documentId: "ad-iframe-document",
      url: "https://ads.example/frame",
      registeredAt: 15,
    });

    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({ status: "waiting_document" });

    const topReplacement = registry.registerNew({
      tabId: 5,
      frameId: 0,
      documentId: "new-top-document",
      url: "https://other.example/next",
      registeredAt: 20,
    });

    await expect(waiting).resolves.toMatchObject(topReplacement);
    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "running",
      target: { tabId: 5, frameId: 0, documentId: "new-top-document" },
    });
  });

  it("restores the prior document target when waitForDocument aborts so tool_committed can recover", async () => {
    const database = createDatabase();
    const run = runningRun();
    await database.runs.put(run);
    const registry = new DocumentRegistry();
    registry.registerNew({
      tabId: 5,
      frameId: 0,
      documentId: "prior-document",
      url: "https://origin.example/start",
      registeredAt: 10,
    });
    const supervisor = await AgentSupervisor.open(database);
    const service = new NavigationService(supervisor, registry, {
      async update() {},
      async create() {
        return { id: 1 };
      },
      async goBack() {},
    });

    await service.navigateRun(run.id, "https://slow.example/hang");
    const controller = new AbortController();
    const waiting = service.waitForDocument(run.id, controller.signal);
    controller.abort();

    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "running",
      target: { tabId: 5, frameId: 0, documentId: "prior-document" },
    });
  });
});
