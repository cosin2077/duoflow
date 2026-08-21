import "fake-indexeddb/auto";

import { type AgentRun, AgentRunSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { DocumentRegistry, registerContentDocument } from "./document-registry";
import { NavigationService, type TabsAdapter } from "./navigation";
import { AgentSupervisor } from "./supervisor";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-navigation-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function runningRun(): AgentRun {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "autonomous",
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
      { documentId: "web-assist-document-id", url: "https://example.test/" },
      10,
    );

    expect(documents.get(3)).toMatchObject({
      documentId: "web-assist-document-id",
      registeredAt: 10,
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
});
