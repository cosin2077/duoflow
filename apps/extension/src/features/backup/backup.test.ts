import { PRODUCT_NAME } from "@duoflow/brand";
import "fake-indexeddb/auto";
import { File as NodeFile } from "node:buffer";

import {
  AgentRunSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  MemoryIdSchema,
  PageAnnotationOperationSchema,
  PageAnnotationRecordSchema,
  ResearchAnchorRecordSchema,
  RuntimePluginSchema,
  RuntimeTaskSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import Dexie from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DuoFlowDatabase,
  SubAgentRunRecordSchema,
  toolVariableRecordId,
} from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import {
  createPortableBackup,
  exportEncryptedBackup,
  exportEncryptedBackupWithKey,
} from "./export";
import {
  importEncryptedBackup,
  recoverPendingRestore,
  restorePortableBackup,
  restorePortableBackupAndSettings,
} from "./import";
import { createChromeBackupSource } from "./source";
import {
  base64ToBytes,
  bytesToBase64,
  deriveBackupKey,
  deriveBackupWrapKey,
  importBackupWrapKey,
} from "./types";

const databases: DuoFlowDatabase[] = [];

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
    siteOverrides: {
      "docs.example.com": { model: "site-model", apiKey: "site-provider-secret" },
    },
  },
  permissions: {
    remoteControl: {
      enabled: true,
      acknowledgedAt: 10,
      connectionFingerprint: "a".repeat(64),
      clientName: "Private Browser",
    },
  },
  services: {
    search: { provider: "anysearch", apiKey: "anysearch-secret", endpoint: "" },
    server: {
      url: "https://server.example/assist",
      authMode: "basic",
      username: "private-user",
      password: "server-password",
      token: "server-token",
    },
  },
});

function pageAnnotationFixture() {
  const id = createId("annotation");
  const pageKey = "https://example.test/article";
  const change = {
    itemId: "item-1",
    op: "create" as const,
    target: { kind: "text" as const, anchor: { exact: "cross-device highlight" } },
    presentation: { style: "highlight" as const, color: "yellow" as const },
  };
  const record = PageAnnotationRecordSchema.parse({
    schemaVersion: 3,
    id,
    pageKey,
    target: change.target,
    presentation: change.presentation,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    provenance: { source: "user" },
  });
  const operation = PageAnnotationOperationSchema.parse({
    schemaVersion: 3,
    operationId: "annotation-operation-1",
    requestKey: "annotation-request-1",
    requestHash: "a".repeat(64),
    ownerConvId: "conversation-1",
    pageKey,
    status: "committed",
    failureMode: "all_or_nothing",
    changes: [change],
    items: [
      {
        itemId: "item-1",
        id,
        op: "create",
        expectedRevision: 0,
        newRevision: 1,
        before: null,
        after: record,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  });
  return { record, operation };
}

describe("encrypted backup", () => {
  it("restores active monitors paused with no claim while preserving terminal evidence", async () => {
    const source = new DuoFlowDatabase(`monitor-backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`monitor-backup-dest-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const base = {
      version: 1,
      title: "价格",
      url: "https://example.test/price",
      selector: "#price",
      condition: { kind: "number", op: "gt", value: 1 },
      state: "waiting",
      revision: 1,
      createdAt: 1,
      deadlineAt: 100000,
      checks: 0,
      changeCount: 0,
      notification: "none",
      requestDigest: "a".repeat(64),
    };
    await source.runtimeTasks.put(
      RuntimeTaskSchema.parse({
        id: "monitor-active",
        action: { type: "event", event: "monitor.check" },
        schedule: { type: "interval", intervalMs: 5000 },
        enabled: true,
        nextRunAt: 5000,
        claim: { token: "old", owner: "worker", scheduledAt: 5000, claimedAt: 1, expiresAt: 10000 },
        createdAt: 1,
        updatedAt: 1,
        monitor: base,
      }),
    );
    await source.runtimeTasks.put(
      RuntimeTaskSchema.parse({
        id: "monitor-terminal",
        action: { type: "event", event: "monitor.check" },
        schedule: { type: "interval", intervalMs: 5000 },
        enabled: false,
        nextRunAt: null,
        createdAt: 1,
        updatedAt: 1,
        monitor: { ...base, state: "matched", notification: "sent" },
      }),
    );
    const backup = await createPortableBackup(source, settings);
    await restorePortableBackup(destination, backup);
    expect(await destination.runtimeTasks.get("monitor-active")).toMatchObject({
      enabled: false,
      nextRunAt: null,
      monitor: { state: "paused" },
    });
    expect((await destination.runtimeTasks.get("monitor-active"))?.claim).toBeUndefined();
    expect(await destination.runtimeTasks.get("monitor-terminal")).toMatchObject({
      enabled: false,
      monitor: { state: "matched", notification: "sent" },
    });
  });
  it("exports related records from one snapshot while another connection writes", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const writer = new DuoFlowDatabase(source.name);
    databases.push(source);
    const conversationId = createId("conversation");
    const messageId = createId("message");
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: "Snapshot",
      revision: 1,
      messageIds: [messageId],
      createdAt: 1,
      updatedAt: 1,
    });
    const message = CanonicalMessageSchema.parse({
      id: messageId,
      conversationId,
      role: "user",
      content: "Keep the reference consistent",
      createdAt: 1,
      updatedAt: 1,
    });
    await source.conversations.add(conversation);
    await source.messages.add(message);
    await writer.open();
    const readMessages = source.messages.toArray.bind(source.messages);
    let concurrentWrite: Promise<unknown> | undefined;
    const spy = vi.spyOn(source.messages, "toArray").mockImplementationOnce(() => {
      concurrentWrite = Dexie.ignoreTransaction(() => writer.messages.delete(messageId));
      return readMessages();
    });
    try {
      const payload = await createPortableBackup(source, settings, 100);
      await concurrentWrite;
      expect(payload.records.conversations).toEqual([conversation]);
      expect(payload.records.messages).toEqual([message]);
      await expect(writer.messages.get(messageId)).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
      await concurrentWrite;
      writer.close();
    }
  });

  it("rejects restore while a non-terminal Agent run is active", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const conversationId = createId("conversation");
    await destination.runs.add(
      AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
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
      message: "还有 1 个任务正在运行，请先停止后再导入备份",
    });
  });

  it("imports a backup when leftover paused and waiting_model runs have no live lease", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    // Real profiles keep rows from tabs that were closed or paused long ago; nothing will ever
    // finish them, so they must not make the backup permanently unimportable.
    for (const [index, status] of (["created", "waiting_model", "paused"] as const).entries()) {
      await destination.runs.add(
        AgentRunSchema.parse({
          id: createId("run"),
          sessionId: createId("session"),
          conversationId: createId("conversation"),
          mode: "guarded",
          status,
          ...(status === "waiting_model"
            ? {
                target: {
                  tabId: 1,
                  frameId: 0,
                  documentId: "document-1",
                  url: "https://example.test/",
                },
              }
            : {}),
          revision: 1,
          eventSequence: 1,
          createdAt: index,
          updatedAt: index,
        }),
      );
    }
    await destination.conversationLeases.put({
      conversationId: createId("conversation"),
      owner: "closed-tab",
      token: "expired",
      kind: "running",
      expiresAt: 1,
      updatedAt: 1,
    });

    const payload = await createPortableBackup(source, settings, 100);
    await expect(restorePortableBackup(destination, payload)).resolves.toBeDefined();
    await expect(destination.runs.count()).resolves.toBe(0);
    await expect(destination.conversationLeases.count()).resolves.toBe(0);
  });

  it("still refuses a restore while a paused run holds an unexpired lease", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const conversationId = createId("conversation");
    await destination.runs.add(
      AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "paused",
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await destination.conversationLeases.put({
      conversationId,
      owner: "live-worker",
      token: "token",
      kind: "running",
      expiresAt: Date.now() + 60_000,
      updatedAt: Date.now(),
    });

    const payload = await createPortableBackup(source, settings, 100);
    await expect(restorePortableBackup(destination, payload)).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
  });

  it("round-trips authenticated data without placing credentials in the envelope", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const portable = await createPortableBackup(source, settings, 100);
    expect(portable.settings.providers.siteOverrides["docs.example.com"]).toEqual({
      model: "site-model",
    });
    const payload = await createPortableBackup(source, settings, 100, {
      includeSiteApiKeys: true,
    });

    const encoded = await exportEncryptedBackup(payload, "correct horse battery staple", {
      iterations: 1_000,
    });
    const serialized = new TextDecoder().decode(encoded);
    const restored = await importEncryptedBackup(encoded, "correct horse battery staple");

    expect(serialized).not.toContain("provider-secret");
    expect(JSON.parse(serialized)).toMatchObject({
      format: "duoflow-backup",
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
    expect(restored.settings.providers.siteOverrides).toEqual({
      "docs.example.com": { model: "site-model", apiKey: "site-provider-secret" },
    });
    expect(restored.settings.services.search.apiKey).toBe("");
    expect(restored.settings.services.server).toEqual({
      url: "",
      authMode: "token",
      username: "",
      password: "",
      token: "",
    });
    expect(restored.settings.permissions.remoteControl).toEqual({
      enabled: false,
      clientName: `${PRODUCT_NAME} Browser`,
    });
    expect(JSON.stringify(restored)).not.toContain("anysearch-secret");
    expect(serialized).not.toContain("site-provider-secret");
    expect(JSON.stringify(restored)).not.toMatch(
      /Private Browser|private-user|server-password|server-token|server\.example/u,
    );
  });

  it("round-trips the conversation agent status notebook through PortableBackup", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const conversation = ConversationSchema.parse({
      id: createId("conversation"),
      title: "带状态的会话",
      messageIds: [],
      createdAt: 1,
      updatedAt: 10,
      revision: 2,
      agentStatus: {
        revision: 1,
        focus: "备份后继续",
        todo: [{ id: "todo_1", text: "恢复并核验", status: "in_progress" }],
        recent: ["已保存"],
        counters: { checks: 2 },
        updatedAt: 10,
      },
      stats: {
        turns: 4,
        totalTokens: 2_400,
        lastPromptTokens: 900,
        lastLatencyMs: 1_200,
        contextCalibrationByModel: {
          "https://provider.example/v1\nmodel-a": {
            factor: 1.5,
            estimateTokens: 600,
            promptTokens: 900,
            updatedAt: 10,
          },
        },
      },
    });
    await source.conversations.add(conversation);

    const payload = await createPortableBackup(source, settings, 100);
    expect(payload.records.conversations).toContainEqual(conversation);
    await restorePortableBackup(destination, payload);

    await expect(destination.conversations.get(conversation.id)).resolves.toEqual(conversation);
  });

  it("upgrades Portable Backup v4 without losing conversation usage calibration", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const conversation = ConversationSchema.parse({
      id: createId("conversation"),
      title: "Calibrated conversation",
      messageIds: [],
      revision: 1,
      createdAt: 1,
      updatedAt: 10,
      stats: {
        turns: 2,
        totalTokens: 1_100,
        contextCalibrationByModel: {
          "https://provider.example/v1\nmodel-a": {
            factor: 1.4,
            estimateTokens: 500,
            promptTokens: 700,
            updatedAt: 10,
          },
        },
      },
    });
    await source.conversations.add(conversation);

    const payload = await createPortableBackup(source, settings, 100);
    expect(payload.schemaVersion).toBe(8);
    expect(payload.records.conversations).toContainEqual(conversation);
    await restorePortableBackup(destination, payload);
    await expect(destination.conversations.get(conversation.id)).resolves.toEqual(conversation);
  });

  it("round-trips v3 page annotations and their operation log", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const { record, operation } = pageAnnotationFixture();
    await source.pageAnnotations.put(record);
    await source.annotationOperations.put(operation);

    const local = pageAnnotationFixture();
    await destination.pageAnnotations.put({ ...local.record, id: createId("annotation") });
    await destination.annotationOperations.put({
      ...local.operation,
      operationId: "annotation-operation-local",
    });

    const payload = await createPortableBackup(source, settings, 100);
    expect(payload.schemaVersion).toBe(8);
    expect(payload.records.pageAnnotations).toEqual([record]);
    expect(payload.records.annotationOperations).toEqual([operation]);
    await restorePortableBackup(destination, payload);

    // Restoring someone else's backup must replace the local store, never merge
    // into it: the stale records above share the page key with the incoming ones.
    await expect(destination.pageAnnotations.toArray()).resolves.toEqual([record]);
    await expect(destination.annotationOperations.toArray()).resolves.toEqual([operation]);
  });

  it("backs up and restores sub-agent transcripts and marks active work interrupted", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const ownerConversationId = createId("conversation");
    const transcriptConversationId = createId("conversation");
    await source.conversations.add(
      ConversationSchema.parse({
        id: ownerConversationId,
        title: "Parent task",
        messageIds: [],
        revision: 0,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const run = SubAgentRunRecordSchema.parse({
      id: `subagent_${crypto.randomUUID()}`,
      ownerConversationId,
      parentRunId: createId("run"),
      toolCallId: createId("tool"),
      runId: createId("run"),
      sessionId: createId("session"),
      task: "Research a source",
      status: "running",
      stopReason: "",
      summary: "Partial evidence",
      artifactRefs: [],
      messages: [
        CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId: transcriptConversationId,
          role: "assistant",
          content: "Transcript checkpoint",
          createdAt: 2,
          updatedAt: 2,
        }),
      ],
      startedAt: 2,
      updatedAt: 3,
    });
    await source.subAgentRuns.add(run);

    const payload = await createPortableBackup(source, settings, 100);
    expect(payload.schemaVersion).toBe(8);
    expect(payload.records.subAgentRuns).toEqual([{ ...run, status: "interrupted" }]);
    await restorePortableBackup(destination, payload);
    await expect(destination.subAgentRuns.get(run.id)).resolves.toEqual({
      ...run,
      status: "interrupted",
    });
  });

  it("round-trips conversation tool variables", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const conversationId = createId("conversation");
    await source.conversations.add(
      ConversationSchema.parse({
        id: conversationId,
        title: "Conversation state",
        messageIds: [],
        revision: 1,
        createdAt: 1,
        updatedAt: 10,
      }),
    );
    const variable = {
      id: toolVariableRecordId(conversationId, "cursor"),
      conversationId,
      key: "cursor",
      value: { page: 4 },
      updatedAt: 4,
    };
    await source.toolVariables.add(variable);

    const payload = await createPortableBackup(source, settings, 100);
    expect(payload.schemaVersion).toBe(8);
    expect(payload.records.toolVariables).toEqual([variable]);
    await restorePortableBackup(destination, payload);
    await expect(destination.toolVariables.toArray()).resolves.toEqual([variable]);
  });

  it("rejects a wrong passphrase without exposing cryptographic details", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const payload = await createPortableBackup(source, settings, 100);
    const encoded = await exportEncryptedBackup(payload, "correct passphrase", {
      iterations: 1_000,
    });

    await expect(importEncryptedBackup(encoded, "wrong passphrase")).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: `无法解密备份：请核对备份密码，并确认文件完整且由 ${PRODUCT_NAME} 导出。`,
    });
  });

  it("decrypts a wrap-key export with the original passphrase", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const payload = await createPortableBackup(source, settings, 100);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iterations = 1_000;
    // Mirrors what automatic backup stores: the derived key, never the passphrase.
    const raw = await deriveBackupWrapKey("long-passphrase", salt, iterations);
    const encoded = await exportEncryptedBackupWithKey(payload, await importBackupWrapKey(raw), {
      salt,
      iterations,
    });

    await expect(importEncryptedBackup(encoded, "long-passphrase")).resolves.toMatchObject({
      schemaVersion: 8,
    });
    await expect(importEncryptedBackup(encoded, "wrong-passphrase")).rejects.toMatchObject({
      message: `无法解密备份：请核对备份密码，并确认文件完整且由 ${PRODUCT_NAME} 导出。`,
    });
  });

  it("distinguishes a corrupt file from a wrong passphrase", async () => {
    await expect(
      importEncryptedBackup(new TextEncoder().encode("not a backup"), "long-passphrase"),
    ).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: `无法读取备份文件：这不是 ${PRODUCT_NAME} 备份，或文件已损坏。`,
    });
  });

  it("distinguishes an unsupported backup version from a wrong passphrase", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    databases.push(source);
    const payload = await createPortableBackup(source, settings, 100);
    const encoded = await exportEncryptedBackup(payload, "long-passphrase", { iterations: 1_000 });
    // Re-encrypt a payload the current schema rejects while keeping the envelope
    // valid, i.e. the exact "newer archive, right passphrase" situation.
    const envelope = JSON.parse(new TextDecoder().decode(encoded)) as {
      crypto: { salt: string; iv: string; iterations: number };
      ciphertext: string;
    };
    const key = await deriveBackupKey(
      "long-passphrase",
      base64ToBytes(envelope.crypto.salt) as Uint8Array<ArrayBuffer>,
      envelope.crypto.iterations,
      "encrypt",
    );
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.crypto.iv) },
      key,
      new TextEncoder().encode(JSON.stringify({ schemaVersion: 9_999, createdAt: 1 })),
    );
    const tampered = new TextEncoder().encode(
      JSON.stringify({ ...envelope, ciphertext: bytesToBase64(new Uint8Array(ciphertext)) }),
    );

    await expect(importEncryptedBackup(tampered, "long-passphrase")).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: `备份已解密，但版本或结构不受当前扩展支持：请升级 ${PRODUCT_NAME} 后重试。`,
    });
  });

  it("restores all records transactionally into an empty database", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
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
    const runId = createId("run");
    await source.conversations.add(
      ConversationSchema.parse({
        id: conversationId,
        title: "Legacy state",
        messageIds: [],
        revision: 1,
        createdAt: 1,
        updatedAt: 4,
      }),
    );
    await source.runs.add(
      AgentRunSchema.parse({
        id: runId,
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "completed",
        revision: 1,
        eventSequence: 0,
        createdAt: 1,
        updatedAt: 4,
      }),
    );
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
    await source.toolVariables.add({
      id: toolVariableRecordId(conversationId, "cursor"),
      conversationId,
      key: "cursor",
      value: { page: 4 },
      updatedAt: 4,
    });
    await source.toolVariables.add({
      id: toolVariableRecordId(conversationId, "hook-progress"),
      conversationId,
      key: "hook-progress",
      value: { page: 6 },
      updatedAt: 5,
    });
    await source.globalState.add({ key: "project", value: { name: "Web Assist" }, updatedAt: 5 });
    await source.crossPageMailbox.add({
      id: "mail_1",
      sourceRunId: "run_1",
      sourceTabId: 1,
      sourceHost: "source.example",
      targetTabId: 2,
      targetHost: "target.example",
      mode: "notify",
      payload: "anchors",
      status: "pending",
      createdAt: 6,
      updatedAt: 6,
      expiresAt: 604_800_006,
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
    await source.conversationAutomationStates.add({
      conversationId,
      frozen: true,
      stopCode: "USER_STOPPED",
      frozenAt: 9,
      updatedAt: 9,
    });
    await source.conversationDrafts.add({
      conversationId,
      text: "尚未发送的草稿",
      artifactIds: [],
      revision: 1,
      updatedAt: 10,
    });
    await source.runtimeEvents.add({
      id: "runtime-event-1",
      type: "agent.run.cancelled",
      payload: { code: "USER_STOPPED" },
      source: "workflow",
      scope: { conversationId },
      scopeKey: `conversationId=${conversationId}`,
      sequence: 1,
      createdAt: 11,
    });
    await source.pageSourceOverlays.add({
      id: "overlay-1",
      tabId: 1,
      documentId: "document-1",
      origin: "https://example.test",
      urlPattern: "https://example.test/*",
      kind: "css",
      code: "body { outline: 1px solid red; }",
      persistent: true,
      enabled: true,
      applications: [{ tabId: 1, documentId: "document-1" }],
      createdAt: 12,
      updatedAt: 12,
    });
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
      phase: "terminal",
      delivery: "finalized",
      createdAt: 1,
      updatedAt: 1,
      settledAt: 1,
    });
    await destination.modelCapabilities.add({
      key: "https://stale.example/v1:model",
      vision: "unsupported",
      updatedAt: 1,
    });
    await destination.remoteOutbox.add({
      id: "stale-remote-outbox",
      taskId: "stale-remote-task",
      executionToken: "stale-execution-token",
      sequence: 1,
      type: "completed",
      payload: {},
      createdAt: 1,
    });
    await destination.pageSourceResources.add({
      id: "stale-resource",
      tabId: 42,
      documentId: "stale-document",
      kind: "dom",
      source: "dom",
      url: "https://stale.example/",
      mimeType: "text/html",
      size: 4,
      sha256: "a".repeat(64),
      capturedAt: 1,
      availability: "available",
      redacted: false,
      truncated: false,
    });
    await destination.pageSourceIndexes.add({
      resourceId: "stale-resource",
      tabId: 42,
      documentId: "stale-document",
      text: "stale",
    });
    const payload = await createPortableBackup(source, settings, 100);
    expect(payload.schemaVersion).toBe(8);
    expect(payload.records.toolVariables).toHaveLength(2);
    expect(payload.records).not.toHaveProperty("lifecycleHookStates");

    await restorePortableBackup(destination, payload);

    await expect(destination.memories.toArray()).resolves.toEqual([
      expect.objectContaining({ content: "Remember this" }),
    ]);
    await expect(destination.researchAnchors.toArray()).resolves.toEqual([
      expect.objectContaining({ kind: "agent", conversationId }),
    ]);
    await expect(destination.toolVariables.toArray()).resolves.toEqual([
      expect.objectContaining({
        conversationId,
        key: "cursor",
        value: { page: 4 },
      }),
      expect.objectContaining({
        conversationId,
        key: "hook-progress",
        value: { page: 6 },
      }),
    ]);
    await expect(destination.globalState.toArray()).resolves.toEqual([
      expect.objectContaining({ key: "project" }),
    ]);
    await expect(destination.crossPageMailbox.toArray()).resolves.toEqual([
      expect.objectContaining({ targetHost: "target.example", status: "pending" }),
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
    await expect(destination.conversationAutomationStates.toArray()).resolves.toEqual([
      expect.objectContaining({ conversationId, frozen: true, stopCode: "USER_STOPPED" }),
    ]);
    await expect(destination.conversationDrafts.toArray()).resolves.toEqual([
      expect.objectContaining({ conversationId, text: "尚未发送的草稿" }),
    ]);
    await expect(destination.runtimeEvents.toArray()).resolves.toEqual([
      expect.objectContaining({ id: "runtime-event-1", type: "agent.run.cancelled" }),
    ]);
    await expect(destination.pageSourceOverlays.toArray()).resolves.toEqual([
      expect.objectContaining({ id: "overlay-1", persistent: true, enabled: false }),
    ]);
    await expect(destination.backgroundTabTasks.toArray()).resolves.toEqual([]);
    await expect(destination.modelCapabilities.toArray()).resolves.toEqual([]);
    await expect(destination.remoteOutbox.toArray()).resolves.toEqual([]);
    await expect(destination.pageSourceResources.toArray()).resolves.toEqual([]);
    await expect(destination.pageSourceIndexes.toArray()).resolves.toEqual([]);
  });

  it("rolls database records back when the settings commit fails", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    await source.memories.add({
      id: MemoryIdSchema.parse(`memory_${crypto.randomUUID()}`),
      scope: "global",
      content: "incoming memory",
      provenance: "user",
      createdAt: 1,
      updatedAt: 1,
    });
    await destination.memories.add({
      id: MemoryIdSchema.parse(`memory_${crypto.randomUUID()}`),
      scope: "global",
      content: "existing memory",
      provenance: "user",
      createdAt: 1,
      updatedAt: 1,
    });
    const payload = await createPortableBackup(source, settings, 100);
    const encrypted = await exportEncryptedBackup(payload, "correct horse battery staple", {
      iterations: 1_000,
    });
    let stored: Record<string, unknown> = {};
    let failNextSet = false;
    let setAttempts = 0;
    const settingsStore = new SettingsStore({
      async get() {
        return { ...stored };
      },
      async set(items) {
        setAttempts += 1;
        if (failNextSet) {
          failNextSet = false;
          throw new Error("settings quota exceeded");
        }
        stored = { ...stored, ...items };
      },
      async remove(key) {
        delete stored[key];
      },
      async setAccessLevel() {},
    });
    await settingsStore.replaceSnapshot(settings);
    failNextSet = true;
    const sourceApi = createChromeBackupSource(destination, settingsStore);

    await expect(
      sourceApi.importBackup(
        new NodeFile([encrypted], "restore.duoflow", { type: "application/json" }),
        "correct horse battery staple",
      ),
    ).rejects.toThrow("settings quota exceeded");

    await expect(destination.memories.toArray()).resolves.toEqual([
      expect.objectContaining({ content: "existing memory" }),
    ]);
    expect(setAttempts).toBe(3);
  });

  it("recovers an interrupted restore and clears stale conversation leases", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-destination-${crypto.randomUUID()}`);
    databases.push(source, destination);
    await source.memories.add({
      id: MemoryIdSchema.parse(`memory_${crypto.randomUUID()}`),
      scope: "global",
      content: "rollback memory",
      provenance: "user",
      createdAt: 1,
      updatedAt: 1,
    });
    const previous = await createPortableBackup(source, settings, 100);
    await destination.restoreSnapshots.put({
      id: "pending",
      createdAt: 200,
      payload: { settings, backup: previous },
    });
    await destination.conversationLeases.put({
      conversationId: createId("conversation"),
      owner: "stale-owner",
      token: "stale-token",
      kind: "running",
      expiresAt: 10_000,
      updatedAt: 1,
    });
    const currentSettings = {
      ...settings,
      services: {
        ...settings.services,
        server: { ...settings.services.server, url: "https://wrong.example" },
      },
    };
    let current = currentSettings;
    const settingsStore = {
      getSnapshot: async () => current,
      replaceSnapshot: async (value: typeof settings) => {
        current = value;
        return value;
      },
    };

    await expect(recoverPendingRestore(destination, settingsStore)).resolves.toBe(true);
    await expect(destination.memories.toArray()).resolves.toEqual([
      expect.objectContaining({ content: "rollback memory" }),
    ]);
    await expect(destination.conversationLeases.count()).resolves.toBe(0);
    await expect(destination.restoreSnapshots.get("pending")).resolves.toBeUndefined();
    expect(current).toEqual(settings);
  });

  it("rejects a restore from a second database connection while the persistent claim is held", async () => {
    const source = new DuoFlowDatabase(`backup-source-${crypto.randomUUID()}`);
    const name = `backup-shared-${crypto.randomUUID()}`;
    const first = new DuoFlowDatabase(name);
    const second = new DuoFlowDatabase(name);
    databases.push(source, first, second);
    const backup = await createPortableBackup(source, settings, 100);
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firstSettings = {
      getSnapshot: async () => settings,
      replaceSnapshot: async (value: typeof settings) => {
        entered = true;
        await gate;
        return value;
      },
    };
    const firstRestore = restorePortableBackupAndSettings(first, firstSettings, backup);
    while (!entered) await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(
      restorePortableBackupAndSettings(
        second,
        {
          getSnapshot: async () => settings,
          replaceSnapshot: async (value: typeof settings) => value,
        },
        backup,
      ),
    ).rejects.toMatchObject({ code: "UNCERTAIN_SIDE_EFFECT" });
    release();
    await firstRestore;
  });

  it("includes unsent draft attachment records and blobs in portable backups", async () => {
    const source = new DuoFlowDatabase(`backup-draft-src-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-draft-dst-${crypto.randomUUID()}`);
    databases.push(source, destination);
    const conversationId = createId("conversation");
    const artifactId = createId("artifact");
    const content = new Uint8Array([1, 2, 3, 4, 5]);
    const sha256 = "a".repeat(64);
    await source.conversations.add(
      ConversationSchema.parse({
        id: conversationId,
        title: "Draft conversation",
        messageIds: [],
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await source.artifacts.add({
      id: artifactId,
      sha256,
      name: "draft-note.txt",
      mimeType: "text/plain",
      size: content.byteLength,
      kind: "file",
      createdAt: 1,
    });
    await source.artifactBlobs.add({
      sha256,
      size: content.byteLength,
      blob: new Blob([content], { type: "text/plain" }),
    });
    await source.conversationDrafts.add({
      conversationId,
      text: "Unsent draft",
      artifactIds: [artifactId],
      revision: 1,
      updatedAt: 2,
    });

    const payload = await createPortableBackup(source, settings, 100);
    expect(payload.records.artifacts.map((a) => a.id)).toContain(artifactId);
    expect(payload.records.artifactBlobs.map((b) => b.sha256)).toContain(sha256);

    await restorePortableBackup(destination, payload);
    await expect(destination.artifacts.get(artifactId)).resolves.toMatchObject({
      id: artifactId,
      sha256,
    });
    const restoredBlob = await destination.artifactBlobs.get(sha256);
    expect(restoredBlob).toMatchObject({ sha256, size: content.byteLength });
  });

  it("does not leave rollback_pending or erase later data when import is rejected by an active run", async () => {
    const source = new DuoFlowDatabase(`backup-reject-src-${crypto.randomUUID()}`);
    const target = new DuoFlowDatabase(`backup-reject-dst-${crypto.randomUUID()}`);
    databases.push(source, target);
    const backup = await createPortableBackup(source, settings, 100);

    const activeConversationId = createId("conversation");
    const activeRunId = createId("run");
    await target.conversations.add(
      ConversationSchema.parse({
        id: activeConversationId,
        title: "Active run conversation",
        messageIds: [],
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await target.runs.add(
      AgentRunSchema.parse({
        id: activeRunId,
        sessionId: createId("session"),
        conversationId: activeConversationId,
        status: "running",
        mode: "guarded",
        source: "user",
        contextScope: "unbound",
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    let current = settings;
    const settingsStore = {
      getSnapshot: async () => current,
      replaceSnapshot: async (value: typeof settings) => {
        current = value;
        return value;
      },
    };

    await expect(
      restorePortableBackupAndSettings(target, settingsStore, backup),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    await expect(target.restoreSnapshots.get("pending")).resolves.toBeUndefined();

    // User creates a new conversation after the rejected import; startup recovery must not roll it back.
    const laterConversationId = createId("conversation");
    await target.conversations.add(
      ConversationSchema.parse({
        id: laterConversationId,
        title: "Created after rejected import",
        messageIds: [],
        revision: 1,
        createdAt: 2,
        updatedAt: 2,
      }),
    );
    await expect(recoverPendingRestore(target, settingsStore)).resolves.toBe(false);
    await expect(target.conversations.get(laterConversationId)).resolves.toMatchObject({
      title: "Created after rejected import",
    });
  });

  it("clears a preparing restore snapshot on startup without rolling back later conversations", async () => {
    const source = new DuoFlowDatabase(`backup-prep-src-${crypto.randomUUID()}`);
    const target = new DuoFlowDatabase(`backup-prep-dst-${crypto.randomUUID()}`);
    databases.push(source, target);
    const previousBackup = await createPortableBackup(target, settings, 100);
    await target.restoreSnapshots.add({
      id: "pending",
      createdAt: 100,
      owner: "restore_interrupted",
      phase: "preparing",
      payload: { settings, backup: previousBackup },
    });
    const laterConversationId = createId("conversation");
    await target.conversations.add(
      ConversationSchema.parse({
        id: laterConversationId,
        title: "Created after preparing crash",
        messageIds: [],
        revision: 1,
        createdAt: 200,
        updatedAt: 200,
      }),
    );
    let current = settings;
    const settingsStore = {
      getSnapshot: async () => current,
      replaceSnapshot: async (value: typeof settings) => {
        current = value;
        return value;
      },
    };

    await expect(recoverPendingRestore(target, settingsStore)).resolves.toBe(false);
    await expect(target.restoreSnapshots.get("pending")).resolves.toBeUndefined();
    await expect(target.conversations.get(laterConversationId)).resolves.toMatchObject({
      title: "Created after preparing crash",
    });
  });

  it("strips duplexModel.apiKey, preserves search routing/defaultStorageProvider, and round-trips reflectionLogs & runtimeState", async () => {
    const source = new DuoFlowDatabase(`backup-ext-src-${crypto.randomUUID()}`);
    const destination = new DuoFlowDatabase(`backup-ext-dst-${crypto.randomUUID()}`);
    databases.push(source, destination);

    const makeStorageArea = (initial: Record<string, unknown> = {}) => {
      const map = new Map<string, unknown>(Object.entries(initial));
      return {
        async get(keys: string | string[]) {
          const list = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(list.filter((k) => map.has(k)).map((k) => [k, map.get(k)]));
        },
        async set(items: Record<string, unknown>) {
          for (const [k, v] of Object.entries(items)) map.set(k, v);
        },
        async remove(keys: string | string[]) {
          for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k);
        },
      };
    };

    const richSettings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      capabilities: {
        visionStream: {
          mode: "live",
          provider: "opendive",
          instantActionEnabled: false,
          jpegQuality: 70,
          maxFps: 5,
          duplexModel: {
            enabled: true,
            source: "standalone",
            apiKey: "duplex-secret-must-strip",
            baseUrl: "https://duplex.example.test/v1",
            model: "gemini-live-1",
          },
        },
      },
      services: {
        search: {
          provider: "brave",
          apiKey: "brave-secret-must-strip",
          endpoint: "https://brave.example.test",
          fallbackEnabled: true,
          fallbackProviders: ["anysearch"],
          endpoints: { searxng: "https://searx.example.test" },
          apiKeys: { brave: "brave-secret-must-strip" },
        },
        server: {
          url: "https://srv.example.test",
          authMode: "token",
          token: "srv-secret-must-strip",
          defaultStorageProvider: "server",
        },
      },
    });

    await source.reflectionLogs.add({
      id: "reflection_test_1",
      createdAt: "2026-12-24T08:00:00.000Z",
      author: "agent",
      title: "Repeated selector miss",
      context: "Checkout flow",
      attempts: "Tried CSS selector twice",
      errors: "Element not found",
      occurrences: 2,
      source: {
        origin: "https://shop.example.test",
        conversationId: "conv_1",
        sessionId: "sess_1",
        taskCycleId: "cycle_1",
        toolCallId: "call_1",
      },
      fingerprint: "fp-1",
    });

    const sourceRuntimeStorage = makeStorageArea({
      "page-automation.rules.v1": [
        {
          schemaVersion: 1,
          id: "rule-backup-1",
          name: "Hide Banner",
          scope: { origins: ["https://shop.example.test"], paths: ["/*"] },
          triggers: ["dom_ready"],
          match: { selectors: [".banner"] },
          action: { type: "hide" },
          options: { maxMatches: 50, debounceMs: 200, oncePerDocument: false },
          enabled: true,
          revision: 1,
          createdAt: 100,
          updatedAt: 100,
        },
      ],
      "lifecycle-hooks.v1": [
        {
          schemaVersion: 1,
          id: "hook-backup-1",
          name: "Log Ready",
          scope: "global",
          triggers: ["dom_ready"],
          source: "() => document.title",
          options: { debounceMs: 200, timeoutMs: 5000, maxRunsPerDocument: 10 },
          enabled: true,
          revision: 1,
          createdAt: 100,
          updatedAt: 100,
        },
      ],
    });

    const backup = await createPortableBackup(source, richSettings, 1_000, {
      storageArea: sourceRuntimeStorage,
    });
    expect(JSON.stringify(backup)).not.toContain("duplex-secret-must-strip");
    expect(JSON.stringify(backup)).not.toContain("brave-secret-must-strip");
    expect(JSON.stringify(backup)).not.toContain("srv-secret-must-strip");
    expect(backup.settings.services.search.provider).toBe("brave");
    expect(backup.settings.services.search.fallbackEnabled).toBe(true);
    expect(backup.settings.services.search.fallbackProviders).toEqual(["anysearch"]);
    expect(backup.settings.services.search.endpoints?.searxng).toBe("https://searx.example.test");
    expect(backup.settings.services.server.defaultStorageProvider).toBe("server");
    expect(backup.records.reflectionLogs).toHaveLength(1);
    expect(backup.runtimeState?.pageAutomations).toHaveLength(1);
    expect(backup.runtimeState?.lifecycleHooks).toHaveLength(1);

    const storeData = new Map<string, unknown>();
    const destSettings = new SettingsStore({
      async get(key: string) {
        return { [key]: storeData.get(key) };
      },
      async set(items) {
        for (const [k, v] of Object.entries(items)) storeData.set(k, v);
      },
      async remove(key: string) {
        storeData.delete(key);
      },
      async setAccessLevel() {},
    });
    const destRuntimeStorage = makeStorageArea();

    await restorePortableBackupAndSettings(destination, destSettings, backup, {
      storageArea: destRuntimeStorage,
    });

    await expect(destination.reflectionLogs.get("reflection_test_1")).resolves.toMatchObject({
      title: "Repeated selector miss",
    });
    const restoredSnapshot = await destSettings.getSnapshot();
    expect(restoredSnapshot.services.search.provider).toBe("brave");
    expect(restoredSnapshot.services.search.fallbackEnabled).toBe(true);
    expect(restoredSnapshot.services.server.defaultStorageProvider).toBe("server");
    expect(
      (await destRuntimeStorage.get("page-automation.rules.v1"))["page-automation.rules.v1"],
    ).toEqual([expect.objectContaining({ id: "rule-backup-1" })]);
    expect((await destRuntimeStorage.get("lifecycle-hooks.v1"))["lifecycle-hooks.v1"]).toEqual([
      expect.objectContaining({ id: "hook-backup-1" }),
    ]);
  });
});
