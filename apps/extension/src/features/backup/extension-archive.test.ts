import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  RuntimeTaskSchema,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { createExtensionArchive, restoreExtensionArchive } from "./extension-archive";

const databases: WebAssistDatabase[] = [];
const settings = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("extension archive", () => {
  it("derives site attachment and task counts from portable records", async () => {
    const database = new WebAssistDatabase(`archive-${crypto.randomUUID()}`);
    databases.push(database);
    const conversationId = createId("conversation");
    const messageId = createId("message");
    const artifactId = createId("artifact");
    await database.conversations.add(
      ConversationSchema.parse({
        id: conversationId,
        title: "Site archive",
        messageIds: [messageId],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
    );
    await database.messages.add(
      CanonicalMessageSchema.parse({
        id: messageId,
        conversationId,
        role: "user",
        content: "with attachment",
        artifactIds: [artifactId],
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await database.runs.add(
      AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "completed",
        target: {
          tabId: 1,
          frameId: 0,
          documentId: "document-1",
          url: "https://archive.example/article",
        },
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await database.runtimeTasks.add(
      RuntimeTaskSchema.parse({
        id: "archive-task",
        conversationId,
        schedule: { type: "once", runAt: 10 },
        action: { type: "agent", instruction: "archive" },
        nextRunAt: 10,
        createdAt: 1,
        updatedAt: 1,
      }),
    );

    const bundle = await createExtensionArchive(database, settings, {
      id: `device_${"c".repeat(32)}`,
      name: "Fixture",
    });

    expect(bundle.manifest.sites).toContainEqual(
      expect.objectContaining({
        origin: "https://archive.example",
        counts: expect.objectContaining({ attachments: 1, tasks: 1 }),
      }),
    );
  });

  it("publishes complete global records and per-origin history with verified chunks", async () => {
    const database = new WebAssistDatabase(`archive-${crypto.randomUUID()}`);
    databases.push(database);
    await database.conversations.add(
      ConversationSchema.parse({
        id: createId("conversation"),
        title: "Archive",
        messageIds: [],
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
      }),
    );
    const bundle = await createExtensionArchive(
      database,
      settings,
      { id: `device_${"a".repeat(32)}`, name: "Fixture" },
      100,
    );
    expect(bundle.manifest.sites).toHaveLength(0);
    expect(bundle.manifest.coverage).toEqual({
      knownOrigins: [],
      missingOrigins: [],
      limitations: [],
    });
    expect(bundle.chunks.size).toBeGreaterThan(0);
    await expect(
      restoreExtensionArchive(
        database,
        {
          getSnapshot: async () => settings,
          replaceSnapshot: async (value) => value,
        },
        bundle,
      ),
    ).resolves.toBeUndefined();
    await expect(database.conversations.toArray()).resolves.toEqual([
      expect.objectContaining({ title: "Archive" }),
    ]);
  });

  it("rejects a bundle whose referenced chunk is missing", async () => {
    const database = new WebAssistDatabase(`archive-${crypto.randomUUID()}`);
    databases.push(database);
    const bundle = await createExtensionArchive(database, settings, {
      id: `device_${"b".repeat(32)}`,
      name: "Fixture",
    });
    bundle.chunks.clear();
    await expect(
      restoreExtensionArchive(
        database,
        {
          getSnapshot: async () => settings,
          replaceSnapshot: async (value) => value,
        },
        bundle,
      ),
    ).rejects.toThrow();
  });
});
