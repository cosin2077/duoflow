import "fake-indexeddb/auto";

import {
  ConversationSchema,
  createId,
  PageAnnotationRecordSchema,
  ResearchAnchorRecordSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { PageAnnotationRepository, PageAnnotationService } from "../research/annotation-v3";
import { ToolRegistry } from "../tools/registry";
import { registerAgentLibraryTool } from "./library-tools";

const databases: WebAssistDatabase[] = [];
const pageUrl = "https://example.test/article";

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-library-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function conversation(overrides: Record<string, unknown> = {}) {
  return ConversationSchema.parse({
    id: createId("conversation"),
    title: "Saved conversation",
    siteOrigin: "https://example.test",
    messageIds: [],
    createdAt: 1,
    updatedAt: 2,
    revision: 1,
    ...overrides,
  });
}

function anchorRecord(conversationId: string, overrides: Record<string, unknown> = {}) {
  return ResearchAnchorRecordSchema.parse({
    id: createId("research"),
    pageKey: pageUrl,
    anchor: { exact: "target", prefix: "before", suffix: "after", start: 6, end: 12 },
    kind: "agent",
    conversationId,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  });
}

type LibraryOverrides = Omit<
  Partial<Parameters<typeof registerAgentLibraryTool>[1]>,
  "database" | "pageAnnotations"
>;

function setup(database: WebAssistDatabase, overrides: LibraryOverrides = {}) {
  const registry = new ToolRegistry();
  const service = new PageAnnotationService(new PageAnnotationRepository(database));
  registerAgentLibraryTool(registry, {
    ...overrides,
    database,
    pageAnnotations: service,
  });
  return { registry, service };
}

function call(registry: ToolRegistry, args: Record<string, unknown>) {
  const definition = registry.get("manage_agent_library")?.definition;
  if (!definition) throw new Error("Missing manage_agent_library");
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: definition.name,
    arguments: args,
    capability: definition.capability,
    definitionDigest: "0".repeat(64),
    status: "dispatched",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
}

async function execute(
  registry: ToolRegistry,
  args: Record<string, unknown>,
  options: { approvalGranted?: boolean; url?: string } = {},
) {
  const registered = registry.get("manage_agent_library");
  if (!registered) throw new Error("Missing manage_agent_library");
  const result = await registered.execute(call(registry, args), {
    site: options.url ?? pageUrl,
    target: { tabId: 1, frameId: 0, url: options.url ?? pageUrl },
    conversationId: createId("conversation"),
    ...(options.approvalGranted === undefined ? {} : { approvalGranted: options.approvalGranted }),
  });
  return JSON.parse(result.observation) as Record<string, unknown>;
}

async function createAnnotation(service: PageAnnotationService, url = pageUrl) {
  const result = await service.applyBatch({
    changes: [
      {
        itemId: `create-${crypto.randomUUID()}`,
        op: "create",
        target: { kind: "text", anchor: { exact: "target" } },
        presentation: { style: "highlight", color: "yellow" },
        purpose: "research",
      },
    ],
    requestKey: crypto.randomUUID(),
    context: { pageUrl: url, ownerConvId: createId("conversation"), source: "agent" },
  });
  const id = result.items[0]?.id;
  if (!id) throw new Error("Annotation was not created");
  return PageAnnotationRecordSchema.parse(await service.get(id, url));
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("manage_agent_library", () => {
  it("paginates conversations and isolates page/site clips to the current origin", async () => {
    const database = createDatabase();
    const conversations = [
      conversation({ title: "A" }),
      conversation({ title: "B" }),
      conversation({
        title: "Other site",
        siteOrigin: "https://other.test",
      }),
      conversation({ title: "Temporary", ephemeralTask: true }),
    ];
    await database.conversations.bulkPut(conversations);
    const annotations = new PageAnnotationService(new PageAnnotationRepository(database));
    await createAnnotation(annotations);
    await createAnnotation(annotations, "https://example.test/other");
    await createAnnotation(annotations, "https://other.test/article");
    const { registry } = setup(database);

    const first = await execute(registry, { action: "list", resource: "conversation", limit: 1 });
    const second = await execute(registry, {
      action: "list",
      resource: "conversation",
      limit: 1,
      cursor: first.nextCursor,
    });
    const clips = await execute(registry, { action: "list", resource: "clip", scope: "site" });
    const pageClips = await execute(registry, { action: "list", resource: "clip" });

    expect(first.items).toHaveLength(1);
    expect(second.items).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.total).toBe(2);
    expect(clips.items).toHaveLength(2);
    expect(pageClips.items).toHaveLength(1);
  });

  it("requires confirmation and approval, detects stale revisions, and makes annotation deletion idempotent", async () => {
    const database = createDatabase();
    const { registry, service } = setup(database);
    const record = await createAnnotation(service);

    const confirmation = await execute(registry, {
      action: "delete",
      ref: `annotation:${record.id}`,
      resource: "clip",
      expectedRevision: 1,
    });
    expect(confirmation).toMatchObject({ needsConfirmation: true, code: "confirmation_required" });
    await expect(
      execute(registry, {
        action: "delete",
        ref: `annotation:${record.id}`,
        resource: "clip",
        expectedRevision: 1,
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await expect(
      execute(
        registry,
        {
          action: "delete",
          ref: `annotation:${record.id}`,
          resource: "clip",
          expectedRevision: 2,
          confirmed: true,
        },
        { approvalGranted: true },
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });

    const deleted = await execute(
      registry,
      {
        action: "delete",
        ref: `annotation:${record.id}`,
        resource: "clip",
        expectedRevision: 1,
        confirmed: true,
      },
      { approvalGranted: true },
    );
    const replayed = await execute(
      registry,
      {
        action: "delete",
        ref: `annotation:${record.id}`,
        resource: "clip",
        expectedRevision: 1,
        confirmed: true,
      },
      { approvalGranted: true },
    );

    expect(deleted.storage).toBe("deleted");
    expect(replayed.storage).toBe("already_deleted");
  });

  it("deletes an orphaned Agent anchor at revision zero and reports linked conversation revision", async () => {
    const database = createDatabase();
    const linked = conversation({ revision: 7 });
    const orphanId = createId("conversation");
    const linkedAnchor = anchorRecord(linked.id);
    const orphanAnchor = anchorRecord(orphanId);
    await database.conversations.put(linked);
    await database.researchAnchors.bulkPut([linkedAnchor, orphanAnchor]);
    const { registry } = setup(database);

    const list = await execute(registry, { action: "list", resource: "clip", scope: "site" });
    const linkedItem = (list.items as Array<Record<string, unknown>>).find(
      (item) => item.ref === `anchor:${linkedAnchor.id}`,
    );
    const orphanItem = (list.items as Array<Record<string, unknown>>).find(
      (item) => item.ref === `anchor:${orphanAnchor.id}`,
    );
    expect(linkedItem?.revision).toBe(7);
    expect(orphanItem?.revision).toBe(0);

    const deleted = await execute(
      registry,
      {
        action: "delete",
        ref: `anchor:${orphanAnchor.id}`,
        resource: "clip",
        expectedRevision: 0,
        confirmed: true,
      },
      { approvalGranted: true },
    );
    expect(deleted).toMatchObject({ storage: "deleted", orphan: true });
    await expect(database.researchAnchors.get(orphanAnchor.id)).resolves.toBeUndefined();
  });

  it("only refreshes the matching page and opens another same-origin page for reveal", async () => {
    const database = createDatabase();
    const renderAnnotations = vi.fn(async () => ({ rendered: true }));
    const openSourcePage = vi.fn(async () => undefined);
    const { registry, service } = setup(database, { renderAnnotations, openSourcePage });
    const current = await createAnnotation(service);
    const otherPage = await createAnnotation(service, "https://example.test/other");

    const currentReveal = await execute(registry, {
      action: "reveal",
      ref: `annotation:${current.id}`,
      resource: "clip",
    });
    const otherReveal = await execute(registry, {
      action: "reveal",
      ref: `annotation:${otherPage.id}`,
      resource: "clip",
    });
    const deletedOtherPage = await execute(
      registry,
      {
        action: "delete",
        ref: `annotation:${otherPage.id}`,
        resource: "clip",
        expectedRevision: 1,
        confirmed: true,
      },
      { approvalGranted: true },
    );

    expect(currentReveal.status).toBe("revealed");
    expect(renderAnnotations).toHaveBeenCalledTimes(1);
    expect(renderAnnotations).toHaveBeenCalledWith(
      { tabId: 1, frameId: 0, url: pageUrl },
      expect.objectContaining({ action: "reveal", id: current.id }),
    );
    expect(otherReveal.status).toBe("source_page_opened");
    expect(openSourcePage).toHaveBeenCalledWith("https://example.test/other");
    expect(deletedOtherPage.storage).toBe("deleted");
    expect(renderAnnotations).toHaveBeenCalledTimes(1);
  });

  it("reveals an Inline Agent anchor in an already open source document", async () => {
    const database = createDatabase();
    const sendPageCommand = vi.fn(async () => ({ revealed: true }));
    const conversationId = createId("conversation");
    await database.conversations.put(conversation({ id: conversationId }));
    const record = anchorRecord(conversationId);
    await database.researchAnchors.put(record);
    const { registry } = setup(database, {
      listPageTargets: () => [
        { tabId: 2, frameId: 0, url: pageUrl, documentId: "source-document" },
      ],
      sendPageCommand,
    });

    const result = await execute(registry, {
      action: "reveal",
      ref: `anchor:${record.id}`,
      resource: "clip",
    });

    expect(result).toMatchObject({ status: "revealed" });
    expect(sendPageCommand).toHaveBeenCalledWith(
      { tabId: 2, frameId: 0, url: pageUrl, documentId: "source-document" },
      { type: "revealResearchAnchor", id: record.id },
    );
  });
});
