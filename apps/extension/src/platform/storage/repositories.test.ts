import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  ProviderProfileSchema,
  RuntimeTaskSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { type StoredArtifact, WebAssistDatabase } from "./database";
import {
  ArtifactRepository,
  ConversationRepository,
  RunRepository,
  RuntimeTaskRepository,
} from "./repositories";
import { SettingsStore, type TrustedStorageArea } from "./settings";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-repository-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function makeRun(updatedAt: number) {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "autonomous",
    status: "paused",
    revision: 1,
    eventSequence: 1,
    createdAt: updatedAt,
    updatedAt,
  });
}

function createStorageArea(initial: Record<string, unknown> = {}): TrustedStorageArea & {
  accessLevels: chrome.storage.AccessLevel[];
  values: Record<string, unknown>;
} {
  const values = { ...initial };
  const accessLevels: chrome.storage.AccessLevel[] = [];

  return {
    accessLevels,
    values,
    async get(key) {
      return key in values ? { [key]: values[key] } : {};
    },
    async set(items) {
      Object.assign(values, items);
    },
    async remove(key) {
      delete values[key];
    },
    async setAccessLevel({ accessLevel }) {
      accessLevels.push(accessLevel);
    },
  };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("storage repositories", () => {
  it("claims a due runtime task once inside an IndexedDB transaction", async () => {
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => 10_000);
    const task = RuntimeTaskSchema.parse({
      id: "task-due",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.put(task);

    const first = await repository.claimDue("task-due", "owner-a", 10_000, 5_000);
    const second = await repository.claimDue("task-due", "owner-b", 10_000, 5_000);

    expect(first?.claim?.owner).toBe("owner-a");
    expect(second).toBeUndefined();
  });

  it("creates an explicit runtime task atomically instead of replacing an existing task", async () => {
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => 10_000);
    const original = RuntimeTaskSchema.parse({
      id: "task-stable",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.add(original);

    await expect(
      repository.add({
        ...original,
        action: { type: "event", event: "document.changed" },
      }),
    ).rejects.toThrow();
    await expect(repository.get(original.id)).resolves.toEqual(original);
  });

  it("renews only the current runtime task claim", async () => {
    let now = 10_000;
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => now);
    const task = RuntimeTaskSchema.parse({
      id: "task-renew",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.put(task);
    const claimed = await repository.claimDue(task.id, "owner-a", 10_000, 1_000);
    now = 10_500;

    await expect(repository.renewClaim(task.id, "stale-token", 2_000)).resolves.toBe(false);
    await expect(repository.renewClaim(task.id, claimed?.claim?.token ?? "", 2_000)).resolves.toBe(
      true,
    );
    await expect(repository.get(task.id)).resolves.toMatchObject({
      claim: { owner: "owner-a", expiresAt: 12_500 },
    });
  });

  it("reclaims a task after an expired claim and rejects stale completion", async () => {
    let now = 10_000;
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database, () => now);
    const task = RuntimeTaskSchema.parse({
      id: "task-recover",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 10_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    await repository.put(task);
    const first = await repository.claimDue("task-recover", "owner-a", 10_000, 1_000);
    now = 12_000;
    const recovered = await repository.claimDue("task-recover", "owner-b", 10_000, 1_000);

    expect(recovered?.claim?.owner).toBe("owner-b");
    await expect(
      repository.complete("task-recover", first?.claim?.token ?? "", { lastStatus: "completed" }),
    ).resolves.toBe(false);
    await expect(
      repository.complete("task-recover", recovered?.claim?.token ?? "", {
        lastStatus: "completed",
        nextRunAt: null,
        enabled: false,
      }),
    ).resolves.toBe(true);
  });

  it("includes terminal runtime tasks without a next run in diagnostics", async () => {
    const database = createDatabase();
    const repository = new RuntimeTaskRepository(database);
    const terminal = RuntimeTaskSchema.parse({
      id: "task-terminal",
      pluginId: "system",
      schedule: { type: "once", runAt: 10_000 },
      action: { type: "event", event: "document.ready" },
      misfire: "coalesce",
      enabled: false,
      nextRunAt: null,
      failureCount: 0,
      lastStatus: "completed",
      createdAt: 1,
      updatedAt: 20,
    });
    const pending = RuntimeTaskSchema.parse({
      ...terminal,
      id: "task-pending",
      enabled: true,
      nextRunAt: 30_000,
      lastStatus: "pending",
      updatedAt: 10,
    });
    await database.runtimeTasks.bulkPut([terminal, pending]);

    await expect(repository.list()).resolves.toEqual([terminal, pending]);
  });

  it("lists runs from most recently updated to oldest", async () => {
    const repository = new RunRepository(createDatabase());
    const older = makeRun(10);
    const newer = makeRun(20);

    await repository.save(older);
    await repository.save(newer);

    expect((await repository.list()).map((run) => run.id)).toEqual([newer.id, older.id]);
  });

  it("rejects invalid run snapshots before they reach IndexedDB", async () => {
    const database = createDatabase();
    const repository = new RunRepository(database);

    await expect(repository.save({ ...makeRun(10), status: "unknown" })).rejects.toThrow();
    expect(await database.runs.count()).toBe(0);
  });

  it("saves a conversation and its messages as one aggregate", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversationId = createId("conversation");
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Inspect this page",
      createdAt: 10,
      updatedAt: 10,
    });
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Page inspection",
      messageIds: [message.id],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });

    await repository.save(conversation, [message]);

    await expect(repository.get(conversation.id)).resolves.toEqual({
      conversation,
      messages: [message],
    });
  });

  it("does not save a conversation containing a foreign message", async () => {
    const database = createDatabase();
    const repository = new ConversationRepository(database);
    const conversation = ConversationSchema.parse({
      id: createId("conversation"),
      title: "Page inspection",
      messageIds: [createId("message")],
      createdAt: 10,
      updatedAt: 10,
      revision: 1,
    });
    const message = CanonicalMessageSchema.parse({
      id: conversation.messageIds[0],
      conversationId: createId("conversation"),
      role: "user",
      content: "Inspect this page",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(repository.save(conversation, [message])).rejects.toThrow(
      "Conversation message does not match its aggregate",
    );
    expect(await database.conversations.count()).toBe(0);
    expect(await database.messages.count()).toBe(0);
  });

  it("deduplicates artifact blobs by SHA-256", async () => {
    const database = createDatabase();
    const repository = new ArtifactRepository(database);
    const first: StoredArtifact = {
      id: ArtifactIdSchema.parse(createId("artifact")),
      kind: "file",
      mimeType: "text/plain",
      name: "first.txt",
      size: 4,
      sha256: "a".repeat(64),
      createdAt: 10,
    };
    const duplicate: StoredArtifact = {
      ...first,
      id: ArtifactIdSchema.parse(createId("artifact")),
      name: "duplicate.txt",
      createdAt: 20,
    };

    const blob = { sha256: first.sha256, size: first.size, blob: new Blob(["same"]) };

    expect(await repository.put(first, blob)).toEqual(first);
    expect(await repository.put(duplicate, blob)).toMatchObject({
      id: duplicate.id,
      name: duplicate.name,
      sha256: first.sha256,
    });
    expect(await database.artifacts.count()).toBe(2);
    expect(await database.artifactBlobs.count()).toBe(1);
  });
});

describe("SettingsStore", () => {
  const SettingsSchema = z
    .object({
      enabled: z.boolean(),
      apiKey: z.string().min(1),
    })
    .strict();

  it("restricts storage access to trusted extension contexts", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);

    await settings.restrictToTrustedContexts();

    expect(storage.accessLevels).toEqual(["TRUSTED_CONTEXTS"]);
  });

  it("validates settings when writing and reading", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);

    await settings.set("provider", SettingsSchema, { enabled: true, apiKey: "secret" });
    await expect(settings.get("provider", SettingsSchema)).resolves.toEqual({
      enabled: true,
      apiKey: "secret",
    });

    storage.values.provider = { enabled: "yes", apiKey: "secret" };
    await expect(settings.get("provider", SettingsSchema)).rejects.toThrow();
  });

  it("removes settings without exposing another key", async () => {
    const storage = createStorageArea({ provider: { enabled: true }, unrelated: "keep" });
    const settings = new SettingsStore(storage);

    await settings.remove("provider");

    expect(storage.values).toEqual({ unrelated: "keep" });
  });

  it("preserves a stored API key when a provider update leaves it blank", async () => {
    const storage = createStorageArea();
    const settings = new SettingsStore(storage);
    const profile = ProviderProfileSchema.parse({
      id: "primary",
      name: "主模型",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "agent-model",
      apiKey: "stored-secret",
    });
    await settings.saveProviderProfile(profile);

    await settings.saveProviderProfile({
      id: profile.id,
      name: "更新后的模型",
      kind: profile.kind,
      baseUrl: profile.baseUrl,
      model: profile.model,
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: {
        activeProfileId: "primary",
        profiles: [{ id: "primary", name: "更新后的模型", apiKey: "stored-secret" }],
      },
      enhancedControl: { enabled: false },
    });
  });

  it("does not enable Enhanced Page Control without a recorded acknowledgement", async () => {
    const settings = new SettingsStore(createStorageArea());

    await expect(settings.saveEnhancedControl({ enabled: true })).rejects.toThrow(
      "Enhanced Page Control requires a recorded acknowledgement",
    );
  });

  it("does not persist Enhanced Page Control when Chrome User Scripts are unavailable", async () => {
    const storage = createStorageArea();
    const verifyUserScripts = vi.fn(async () => {
      throw new Error("Developer mode toggle is disabled");
    });
    const settings = new SettingsStore(storage, verifyUserScripts);

    await expect(
      settings.saveEnhancedControl({ enabled: true, acknowledgedAt: 10 }),
    ).rejects.toThrow("Chrome User Scripts must be enabled for Web Assist");
    await expect(settings.getSnapshot()).resolves.toMatchObject({
      enhancedControl: { enabled: false },
    });
    expect(verifyUserScripts).toHaveBeenCalledOnce();
  });

  it("replaces the complete trusted settings snapshot during backup restore", async () => {
    const settings = new SettingsStore(createStorageArea());
    await settings.saveProviderProfile({
      id: "old",
      name: "Old",
      kind: "openai-compatible",
      baseUrl: "https://old.example/v1",
      model: "old-model",
    });

    await settings.replaceSnapshot({
      providers: {
        profiles: [
          {
            id: "restored",
            name: "Restored",
            kind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            model: "restored-model",
          },
        ],
        activeProfileId: "restored",
      },
      enhancedControl: { enabled: false },
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: { profiles: [{ id: "restored" }], activeProfileId: "restored" },
    });
  });

  it("keeps local provider credentials when restoring the same provider", async () => {
    const settings = new SettingsStore(createStorageArea());
    await settings.saveProviderProfile({
      id: "primary",
      name: "Before restore",
      kind: "openai-compatible",
      baseUrl: "https://before.example/v1",
      model: "before-model",
      apiKey: "local-api-key",
      customHeaders: { "X-Local-Auth": "local-header-secret" },
    });

    await settings.replaceSnapshot({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "Restored",
            kind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            model: "restored-model",
          },
        ],
        activeProfileId: "primary",
      },
      enhancedControl: { enabled: false },
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "Restored",
            apiKey: "local-api-key",
            customHeaders: { "X-Local-Auth": "local-header-secret" },
          },
        ],
      },
    });
  });

  it("saves product setting domains atomically and exposes only public status", async () => {
    const settings = new SettingsStore(createStorageArea());
    await settings.saveProviderProfile({
      id: "primary",
      name: "主模型",
      kind: "openai-compatible",
      baseUrl: "https://provider.example/v1",
      model: "agent-model",
      apiKey: "private-key",
    });

    await settings.saveDomain("shortcuts", {
      panel: "ctrl+shift+x",
      translate: "alt+a",
      highlight: "alt+y",
      note: "ctrl+n",
      screenshot: "alt+s",
      screenshotMode: "page",
      hostSelectionBySite: { "reader.example": true },
      highlightEngine: "highlight",
      highlightColor: "green",
      noteColor: "pink",
    });

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      shortcuts: {
        panel: "ctrl+shift+x",
        hostSelectionBySite: { "reader.example": true },
      },
      capabilities: { domToolsEnabled: true },
    });
    const status = await settings.getPublicStatus();
    expect(status).toEqual({
      providerConfigured: true,
      providerName: "主模型",
      enhancedControlEnabled: false,
      companionEnabled: false,
      driveConfigured: false,
    });
    expect(JSON.stringify(status)).not.toContain("private-key");
  });

  it("serializes concurrent snapshot updates without losing another settings domain", async () => {
    const settings = new SettingsStore(createStorageArea());

    await Promise.all([
      settings.saveDomain("capabilities", {
        domToolsEnabled: false,
        runJsEnabled: false,
        showUsageStats: true,
        pageRuntimePluginsEnabled: false,
      }),
      settings.saveDomain("shortcuts", {
        panel: "ctrl+shift+x",
        translate: "alt+a",
        highlight: "alt+y",
        note: "ctrl+n",
        screenshot: "alt+s",
        screenshotMode: "page",
        hostSelectionBySite: { "reader.example": true },
        highlightEngine: "highlight",
        highlightColor: "green",
        noteColor: "pink",
      }),
    ]);

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      capabilities: { domToolsEnabled: false, showUsageStats: true },
      shortcuts: { panel: "ctrl+shift+x", highlightColor: "green" },
    });
  });

  it("keeps invocation order when an older enhanced-control validation is slow", async () => {
    let finishVerification: () => void = () => undefined;
    const verification = new Promise<void>((resolve) => {
      finishVerification = resolve;
    });
    const settings = new SettingsStore(createStorageArea(), () => verification);

    const enable = settings.saveEnhancedControl({ enabled: true, acknowledgedAt: 10 });
    const disable = settings.saveEnhancedControl({ enabled: false });
    finishVerification();
    await Promise.all([enable, disable]);

    await expect(settings.getSnapshot()).resolves.toMatchObject({
      enhancedControl: { enabled: false },
    });
  });
});
