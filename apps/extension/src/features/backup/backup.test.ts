import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  createId,
  MemoryIdSchema,
  ResearchAnchorRecordSchema,
  RuntimePluginSchema,
  RuntimeTaskSchema,
  SettingsSnapshotSchema,
  StoredSkillSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { createPortableBackup, exportEncryptedBackup } from "./export";
import { importEncryptedBackup, restorePortableBackup } from "./import";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

const settings = SettingsSnapshotSchema.parse({
  providers: {
    profiles: [
      {
        id: "primary",
        name: "Primary",
        kind: "openai-compatible",
        baseUrl: "https://provider.example/v1",
        model: "agent-model",
        apiKey: "provider-secret",
      },
    ],
    activeProfileId: "primary",
  },
  enhancedControl: { enabled: false },
  services: { search: { apiKey: "anysearch-secret" } },
});

describe("encrypted backup", () => {
  it("rejects restore while a non-terminal Agent run is active", async () => {
    const source = new WebAssistDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new WebAssistDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const conversationId = createId("conversation");
    await destination.runs.add(
      AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "autonomous",
        status: "running",
        target: {
          tabId: 1,
          frameId: 0,
          documentId: "document-1",
          url: "https://example.test/",
        },
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );

    const payload = await createPortableBackup(source, settings, 100);

    await expect(restorePortableBackup(destination, payload)).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: "Cannot restore backup while an Agent run is active",
    });
  });

  it("round-trips authenticated data without placing credentials in the envelope", async () => {
    const source = new WebAssistDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const payload = await createPortableBackup(source, settings, 100);

    const encoded = await exportEncryptedBackup(payload, "correct horse battery staple", {
      iterations: 1_000,
    });
    const serialized = new TextDecoder().decode(encoded);
    const restored = await importEncryptedBackup(encoded, "correct horse battery staple");

    expect(serialized).not.toContain("provider-secret");
    expect(JSON.parse(serialized)).toMatchObject({
      format: "web-assist-backup",
      version: 1,
      crypto: {
        cipher: "AES-256-GCM",
        kdf: "PBKDF2-SHA-256",
        iterations: 1_000,
      },
    });
    expect(restored.settings.providers.profiles).toEqual([
      expect.not.objectContaining({ apiKey: expect.anything() }),
    ]);
    expect(restored.settings.services.search.apiKey).toBe("");
    expect(JSON.stringify(restored)).not.toContain("anysearch-secret");
  });

  it("rejects a wrong passphrase without exposing cryptographic details", async () => {
    const source = new WebAssistDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const payload = await createPortableBackup(source, settings, 100);
    const encoded = await exportEncryptedBackup(payload, "correct passphrase", {
      iterations: 1_000,
    });

    await expect(importEncryptedBackup(encoded, "wrong passphrase")).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: "Backup passphrase is incorrect or the file is corrupted",
    });
  });

  it("restores all records transactionally into an empty database", async () => {
    const source = new WebAssistDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new WebAssistDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    await source.memories.add({
      id: MemoryIdSchema.parse(`memory_${crypto.randomUUID()}`),
      scope: "global",
      content: "Remember this",
      provenance: "user",
      createdAt: 1,
      updatedAt: 1,
    });
    const conversationId = createId("conversation");
    await source.researchAnchors.add(
      ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        kind: "agent",
        pageKey: "https://example.test/article",
        anchor: { exact: "evidence", prefix: "", suffix: "", start: 0, end: 8 },
        conversationId,
        createdAt: 2,
        updatedAt: 2,
      }),
    );
    await source.skills.add(
      StoredSkillSchema.parse({
        id: "global:extract_article",
        name: "extract_article",
        description: "Extract an article",
        implementation: "async () => ({ ok: true })",
        parameters: { type: "object", properties: {} },
        scope: "global",
        createdAt: 3,
        updatedAt: 3,
      }),
    );
    await source.toolVariables.add({
      id: "run_1:cursor",
      runId: "run_1",
      key: "cursor",
      value: { page: 4 },
      updatedAt: 4,
    });
    await source.globalState.add({ key: "project", value: { name: "Web Assist" }, updatedAt: 5 });
    await source.crossPageMailbox.add({
      id: "mail_1",
      channel: "research",
      runId: "run_1",
      payload: { topic: "anchors" },
      status: "pending",
      createdAt: 6,
    });
    await source.queuedInstructions.add({
      id: createId("queue"),
      conversationId,
      content: "Continue the research",
      artifactIds: [],
      position: 0,
      createdAt: 7,
      updatedAt: 7,
    });
    await source.runtimeTasks.add(
      RuntimeTaskSchema.parse({
        id: "scheduled-research",
        pluginId: "research-plugin",
        conversationId,
        schedule: { type: "interval", intervalMs: 60_000 },
        action: { type: "agent", instruction: "检查新证据", trigger: "queue" },
        misfire: "coalesce",
        enabled: true,
        nextRunAt: 60_000,
        failureCount: 0,
        createdAt: 8,
        updatedAt: 8,
      }),
    );
    await source.runtimePlugins.add(
      RuntimePluginSchema.parse({
        id: "research-plugin",
        name: "Research Plugin",
        subscriptions: [],
        taskIds: ["scheduled-research"],
        createdAt: 8,
        updatedAt: 8,
      }),
    );
    await destination.backgroundTabTasks.add({
      id: "background-tab-task:stale",
      sourceRunId: createId("run"),
      childRunId: createId("run"),
      outcomeMessageId: createId("message"),
      tabId: 42,
      url: "https://stale.example/task",
      closeOnDone: true,
      instruction: "stale transient task",
      status: "completed",
      delivery: "finalized",
      createdAt: 1,
      updatedAt: 1,
      settledAt: 1,
    });
    const payload = await createPortableBackup(source, settings, 100);

    await restorePortableBackup(destination, payload);

    await expect(destination.memories.toArray()).resolves.toEqual([
      expect.objectContaining({ content: "Remember this" }),
    ]);
    await expect(destination.researchAnchors.toArray()).resolves.toEqual([
      expect.objectContaining({ kind: "agent", conversationId }),
    ]);
    await expect(destination.skills.toArray()).resolves.toEqual([
      expect.objectContaining({ name: "extract_article" }),
    ]);
    await expect(destination.toolVariables.toArray()).resolves.toEqual([
      expect.objectContaining({ key: "cursor", value: { page: 4 } }),
    ]);
    await expect(destination.globalState.toArray()).resolves.toEqual([
      expect.objectContaining({ key: "project" }),
    ]);
    await expect(destination.crossPageMailbox.toArray()).resolves.toEqual([
      expect.objectContaining({ channel: "research", status: "pending" }),
    ]);
    await expect(destination.queuedInstructions.toArray()).resolves.toEqual([
      expect.objectContaining({ content: "Continue the research" }),
    ]);
    await expect(destination.runtimeTasks.toArray()).resolves.toEqual([
      expect.objectContaining({ id: "scheduled-research", nextRunAt: 60_000 }),
    ]);
    await expect(destination.runtimePlugins.toArray()).resolves.toEqual([
      expect.objectContaining({ id: "research-plugin" }),
    ]);
    await expect(destination.backgroundTabTasks.toArray()).resolves.toEqual([]);
  });
});
