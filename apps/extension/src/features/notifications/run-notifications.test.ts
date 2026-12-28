import { PRODUCT_NAME } from "@duoflow/brand";
import "fake-indexeddb/auto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type AgentRun, AgentRunSchema, createId, type RunEventType } from "@duoflow/contracts";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";

import {
  connectRunNotifications,
  RunNotificationService,
  runIdFromNotification,
} from "./run-notifications";

function run(status: AgentRun["status"], overrides: Partial<AgentRun> = {}): AgentRun {
  const now = Date.now();
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    target: {
      tabId: 7,
      windowId: 3,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/private/path?token=secret",
    },
    revision: 1,
    eventSequence: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

function harness(
  input: {
    viewedConversations?: readonly string[];
    desktop?: boolean;
    storedTitle?: boolean;
    title?: string;
  } = {},
) {
  const setBadgeText = vi.fn(async (_details: { text: string }) => undefined);
  const setBadgeBackgroundColor = vi.fn(async (_details: { color: string }) => undefined);
  const setTitle = vi.fn(async (_details: { title: string }) => undefined);
  const setIcon = vi.fn(async (_details: { path: Record<number, string> }) => undefined);
  const create = vi.fn(async (_notificationId: string, _options: unknown) => "created");
  const service = new RunNotificationService({
    action: { setBadgeText, setBadgeBackgroundColor, setTitle, setIcon },
    notifications: { create },
    runtime: { getURL: (path) => `chrome-extension://test/${path}` },
    ...(input.storedTitle ? {} : { conversationTitle: async () => input.title ?? "资料整理" }),
    settings: async () => ({ desktopNotifications: input.desktop ?? true }),
    isTargetConversationVisible: async (run) =>
      input.viewedConversations?.includes(run.conversationId) ?? false,
  });
  return { service, setBadgeText, setBadgeBackgroundColor, setTitle, setIcon, create };
}

describe("RunNotificationService", () => {
  it("uses the saved conversation title and only the target hostname in completion notifications", async () => {
    const active = run("waiting_model");
    const database = new DuoFlowDatabase();
    try {
      await database.conversations.put({
        id: active.conversationId,
        title: "核对浏览器文档",
        messageIds: [],
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      });
      const { service, create } = harness({ storedTitle: true });
      await service.hydrate([active]);
      await service.handleSnapshot({ ...active, status: "completed", revision: 2 });
      expect(create).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          title: `${PRODUCT_NAME} 任务已完成`,
          message: "核对浏览器文档 · example.test",
        }),
      );
    } finally {
      await database.conversations.delete(active.conversationId);
      database.close();
    }
  });

  it("uses the packaged 128px brand icon for desktop notifications", async () => {
    const { service, create } = harness();
    const active = run("waiting_model");
    await service.hydrate([active]);
    await service.handleSnapshot({ ...active, status: "completed", revision: 2 });
    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        type: "basic",
        iconUrl: "chrome-extension://test/icons/icon-128.png",
      }),
    );
  });

  it("ships the 128px icon the notification path points at", async () => {
    // vitest rewrites import.meta.url to the jsdom origin, so locate the packaged asset from the
    // working directory: the suite runs either from apps/extension or from the workspace root.
    const candidates = ["public/icons/icon-128.png", "apps/extension/public/icons/icon-128.png"];
    const iconPath = candidates
      .map((candidate) => resolve(process.cwd(), candidate))
      .find(existsSync);
    if (!iconPath) throw new Error("packaged icon-128.png is missing");
    const raw = await readFile(iconPath);
    const png = PNG.sync.read(raw);
    expect([png.width, png.height]).toEqual([128, 128]);
  });

  it("falls back to a readable name when the conversation is unnamed", async () => {
    const { service, create } = harness({ title: "   " });
    const active = run("waiting_model");
    await service.hydrate([active]);
    await service.handleSnapshot({ ...active, status: "completed", revision: 2 });
    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ message: "未命名会话 · example.test" }),
    );
  });

  it("attributes unbound runs as 自由对话 instead of mislabeling them as 浏览器任务", async () => {
    const unboundRun = run("waiting_model", {
      source: "user",
      contextScope: "unbound",
      target: undefined,
    });
    const pageRunWithoutUrl = run("created", {
      source: "user",
      contextScope: "page",
      target: undefined,
    });
    const { service, create } = harness({ title: "语音问答" });

    await service.hydrate([unboundRun, pageRunWithoutUrl]);
    await service.handleSnapshot({ ...unboundRun, status: "failed", revision: 2 });
    await service.handleSnapshot({ ...pageRunWithoutUrl, status: "failed", revision: 2 });

    expect(create).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      expect.objectContaining({ message: "语音问答 · 纯对话" }),
    );
    expect(create).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.objectContaining({ message: "语音问答 · 浏览器任务" }),
    );
  });
  it("replays a recovery event already reflected in the hydrated snapshot", async () => {
    const { service, create } = harness();
    const recovered = run("running", { revision: 2 });
    let listener: ((run: AgentRun, eventType: "runtime_recovered") => void) | undefined;

    await connectRunNotifications(service, {
      async listRuns() {
        queueMicrotask(() => listener?.(recovered, "runtime_recovered"));
        return [recovered];
      },
      subscribeSnapshots(next) {
        listener = next;
        return () => undefined;
      },
    });

    expect(create).toHaveBeenCalledWith(
      expect.stringContaining(":running:2"),
      expect.objectContaining({ title: `${PRODUCT_NAME} 任务已恢复` }),
    );
  });

  it("preserves a buffered recovery notification when hydration reads a newer revision", async () => {
    const { service, create, setBadgeText } = harness();
    const recovered = run("running", { revision: 2 });
    const latest = { ...recovered, status: "waiting_model" as const, revision: 3 };
    let listener: ((run: AgentRun, eventType: RunEventType) => void) | undefined;

    await connectRunNotifications(service, {
      async listRuns() {
        queueMicrotask(() => {
          listener?.(recovered, "runtime_recovered");
          listener?.(latest, "model_requested");
        });
        return [latest];
      },
      subscribeSnapshots(next) {
        listener = next;
        return () => undefined;
      },
    });

    expect(create).toHaveBeenCalledWith(
      expect.stringContaining(":running:2"),
      expect.objectContaining({ title: `${PRODUCT_NAME} 任务已恢复` }),
    );
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "1" });
  });

  it("does not lose a recovery transition while persisted runs are hydrating", async () => {
    const { service, create } = harness();
    const waiting = run("waiting_model");
    const recovered = { ...waiting, status: "running" as const, revision: 2 };
    let listener: ((run: AgentRun, eventType: "runtime_recovered") => void) | undefined;

    await connectRunNotifications(service, {
      async listRuns() {
        queueMicrotask(() => listener?.(recovered, "runtime_recovered"));
        return [waiting];
      },
      subscribeSnapshots(next) {
        listener = next;
        return () => undefined;
      },
    });

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: `${PRODUCT_NAME} 任务已恢复` }),
    );
  });

  it("hydrates existing runs without replaying historical notifications", async () => {
    const { service, create, setBadgeText } = harness();
    await service.hydrate([run("completed"), run("waiting_model")]);

    expect(create).not.toHaveBeenCalled();
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "1" });
  });

  it("shows active counts and gives uncertain work badge precedence", async () => {
    const { service, setBadgeText, setBadgeBackgroundColor, setTitle } = harness();
    const first = run("waiting_model");
    const second = run("waiting_tool");
    await service.hydrate([first, second]);
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "2" });

    await service.handleSnapshot({ ...second, status: "uncertain", revision: 2 });

    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
    expect(setBadgeBackgroundColor).toHaveBeenLastCalledWith({ color: "#dc2626" });
    expect(setTitle).toHaveBeenLastCalledWith({
      title: `${PRODUCT_NAME}：有任务需要确认（资料整理）· 点击打开查看`,
    });
  });

  it("shows the highest-priority active phase in the Chrome action title", async () => {
    const { service, setTitle } = harness();
    await service.hydrate([
      run("running", {
        activity: { phase: "streaming", detail: "生成回复", startedAt: 1 },
      }),
      run("waiting_tool", {
        activity: { phase: "approval", detail: "private tool arguments", startedAt: 1 },
      }),
    ]);

    expect(setTitle).toHaveBeenLastCalledWith({
      title: `${PRODUCT_NAME}：2 个任务运行中 · 等待授权`,
    });
    expect(setTitle.mock.calls.at(-1)?.[0]?.title).not.toContain("private tool arguments");
  });

  it("keeps failed work visible on the action badge", async () => {
    const { service, setBadgeText, setBadgeBackgroundColor, setTitle } = harness();
    const active = run("waiting_model");
    await service.hydrate([active]);

    await service.handleSnapshot({ ...active, status: "failed", revision: 2 });

    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
    expect(setBadgeBackgroundColor).toHaveBeenLastCalledWith({ color: "#dc2626" });
    expect(setTitle).toHaveBeenLastCalledWith({
      title: `${PRODUCT_NAME}：有任务失败（资料整理）· 点击打开查看`,
    });
  });

  it("suppresses completion only when its conversation is visibly open", async () => {
    const active = run("waiting_model");
    const { service, create } = harness({ viewedConversations: [active.conversationId] });
    await service.hydrate([active]);

    await service.handleSnapshot({ ...active, status: "completed", revision: 2 });
    expect(create).not.toHaveBeenCalled();

    const hidden = run("waiting_model");
    await service.hydrate([hidden]);
    await service.handleSnapshot({ ...hidden, status: "completed", revision: 2 });
    expect(create).toHaveBeenCalledTimes(1);

    const failed = run("waiting_tool");
    await service.hydrate([failed]);
    await service.handleSnapshot({ ...failed, status: "failed", revision: 2 });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]?.[1]).toMatchObject({
      type: "basic",
      title: `${PRODUCT_NAME} 任务失败`,
      message: "资料整理 · example.test",
    });
    expect(JSON.stringify(create.mock.calls[0]?.[1])).not.toContain("private/path");
    expect(JSON.stringify(create.mock.calls[0]?.[1])).not.toContain("secret");
  });

  it("notifies when a paused run resumes in the background", async () => {
    const { service, create } = harness();
    const paused = run("paused");
    await service.hydrate([paused]);

    await service.handleSnapshot({ ...paused, status: "running", revision: 2 });

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: `${PRODUCT_NAME} 任务已恢复` }),
    );
  });

  it("notifies when the service worker recovers an interrupted model request", async () => {
    const { service, create } = harness();
    const waiting = run("waiting_model");
    await service.hydrate([waiting]);

    await service.handleSnapshot(
      { ...waiting, status: "running", revision: 2 },
      "runtime_recovered",
    );

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: `${PRODUCT_NAME} 任务已恢复` }),
    );
  });

  it("notifies when worker recovery keeps an already-running status", async () => {
    const { service, create } = harness();
    const running = run("running");
    await service.hydrate([running]);

    await service.handleSnapshot({ ...running, revision: 2 }, "runtime_recovered");

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: `${PRODUCT_NAME} 任务已恢复` }),
    );
  });

  it("respects the desktop notification setting and de-duplicates a revision", async () => {
    const { service, create } = harness({ desktop: false });
    const active = run("waiting_model");
    await service.hydrate([active]);
    const completed = { ...active, status: "completed" as const, revision: 2 };

    await service.handleSnapshot(completed);
    await service.handleSnapshot(completed);

    expect(create).not.toHaveBeenCalled();
  });

  it("retries a failed creation with a degraded, non-alerting option", async () => {
    const { service, create } = harness();
    const active = run("waiting_model");
    await service.hydrate([active]);
    const completed = { ...active, status: "completed" as const, revision: 2 };
    create.mockRejectedValueOnce(new Error("notification unavailable"));

    await service.handleSnapshot(completed);

    expect(create).toHaveBeenCalledTimes(2);
    // The retry must differ from the request that just failed, or it can only fail again.
    expect(create.mock.calls[0]?.[1]).toMatchObject({ priority: 0 });
    expect(create.mock.calls[1]?.[1]).toMatchObject({ priority: 0 });
    const failed = { ...active, status: "failed" as const, revision: 3 };
    create.mockRejectedValueOnce(new Error("notification unavailable"));
    await service.handleSnapshot(failed);
    expect(create.mock.calls[2]?.[1]).toMatchObject({ priority: 2 });
    expect(create.mock.calls[3]?.[1]).toMatchObject({ priority: 0 });
  });

  it("keeps the applied run state when the notification cannot be created at all", async () => {
    const { service, setBadgeText, create } = harness();
    const active = run("waiting_model");
    await service.hydrate([active]);
    create.mockRejectedValue(new Error("notification unavailable"));

    await expect(
      service.handleSnapshot({ ...active, status: "failed", revision: 2 }),
    ).resolves.toBeUndefined();
    // The badge reflects the failure even though no OS notification exists.
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
  });

  it("keeps the snapshot subscription alive when a drained notification fails", async () => {
    const { service, create, setBadgeText } = harness();
    create.mockRejectedValue(new Error("notification unavailable"));
    const waiting = run("waiting_model");
    const completed = { ...waiting, status: "completed" as const, revision: 2 };
    let listener: ((run: AgentRun, eventType: RunEventType) => void) | undefined;
    const unsubscribe = vi.fn();

    await expect(
      connectRunNotifications(service, {
        async listRuns() {
          // The run finishes while hydration is still reading, so the event is drained.
          queueMicrotask(() => listener?.(completed, "model_completed"));
          return [waiting];
        },
        subscribeSnapshots(next) {
          listener = next;
          return unsubscribe;
        },
      }),
    ).resolves.toBe(unsubscribe);
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "" });
  });

  it("prunes notification dedupe state for runs it no longer tracks", async () => {
    const { service, create } = harness();
    const first = run("waiting_model");
    await service.hydrate([first]);
    await service.handleSnapshot({ ...first, status: "completed", revision: 2 });
    expect(create).toHaveBeenCalledTimes(1);

    // A later hydration that no longer lists the run must drop its dedupe keys, otherwise the
    // worker accumulates one entry per run for its whole lifetime.
    await service.hydrate([]);
    await service.hydrate([{ ...first, status: "waiting_model", revision: 1 }]);
    await service.handleSnapshot({ ...first, status: "completed", revision: 2 });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("encodes only the run identifier in notification IDs", () => {
    const current = run("failed");
    const notificationId = RunNotificationService.notificationId(current);

    expect(runIdFromNotification(notificationId)).toBe(current.id);
    expect(notificationId).not.toContain("example.test");
  });

  it("clears the failure alert badge when a newer run in the same conversation completes", async () => {
    const { service, setBadgeText } = harness();
    const failedRun = run("failed", { createdAt: 1_000, updatedAt: 1_000 });
    await service.hydrate([failedRun]);
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });

    const retriedRun = run("completed", {
      conversationId: failedRun.conversationId,
      createdAt: 2_000,
      updatedAt: 2_000,
    });
    await service.handleSnapshot(retriedRun, "completed");
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "" });
  });

  it("sends a desktop notification and approval chime when a run enters approval phase", async () => {
    const playSound = vi.fn(async () => undefined);
    const create = vi.fn(async (id: string, _options?: unknown) => id);
    const service = new RunNotificationService({
      action: {
        setBadgeText: vi.fn(async () => undefined),
        setBadgeBackgroundColor: vi.fn(async () => undefined),
        setTitle: vi.fn(async () => undefined),
      },
      notifications: { create },
      runtime: { getURL: (path) => `chrome-extension://test/${path}` },
      settings: async () => ({
        desktopNotifications: true,
        notificationSound: "background_only",
        uiLocale: "zh-CN",
      }),
      isTargetConversationVisible: async () => false,
      conversationTitle: async () => "长任务",
      playSound,
    });
    const base = run("waiting_tool", {
      revision: 1,
      activity: { phase: "tool", detail: "click_element", startedAt: 1_000 },
    });
    await service.hydrate([base]);

    await service.handleSnapshot({
      ...base,
      revision: 2,
      activity: { phase: "approval", detail: "run_js", startedAt: 2_000 },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[1]).toMatchObject({
      title: expect.stringContaining("需要你的审批"),
      message: expect.stringContaining("run_js"),
      priority: 2,
    });
    expect(playSound).toHaveBeenCalledWith("approval");

    // Duplicate snapshot in the same approval phase does not re-notify.
    await service.handleSnapshot({
      ...base,
      revision: 3,
      activity: { phase: "approval", detail: "run_js", startedAt: 2_000 },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(playSound).toHaveBeenCalledTimes(1);
  });

  it("respects notificationSound modes (background_only, always, off) across active and background tabs", async () => {
    const runScenario = async (mode: "off" | "background_only" | "always", visible: boolean) => {
      const playSound = vi.fn(async () => undefined);
      const create = vi.fn(async (id: string) => id);
      const service = new RunNotificationService({
        action: {
          setBadgeText: vi.fn(async () => undefined),
          setBadgeBackgroundColor: vi.fn(async () => undefined),
          setTitle: vi.fn(async () => undefined),
        },
        notifications: { create },
        runtime: { getURL: (path) => `chrome-extension://test/${path}` },
        settings: async () => ({
          desktopNotifications: true,
          notificationSound: mode,
          uiLocale: "zh-CN",
        }),
        isTargetConversationVisible: async () => visible,
        conversationTitle: async () => "后台任务",
        playSound,
      });
      const current = run("running", { revision: 1 });
      await service.hydrate([current]);
      await service.handleSnapshot({ ...current, status: "completed", revision: 2 });
      return { create, playSound };
    };

    const bgAway = await runScenario("background_only", false);
    expect(bgAway.create).toHaveBeenCalledTimes(1);
    expect(bgAway.playSound).toHaveBeenCalledWith("completed");

    const bgVisible = await runScenario("background_only", true);
    expect(bgVisible.create).not.toHaveBeenCalled();
    expect(bgVisible.playSound).not.toHaveBeenCalled();

    const alwaysVisible = await runScenario("always", true);
    expect(alwaysVisible.create).not.toHaveBeenCalled();
    expect(alwaysVisible.playSound).toHaveBeenCalledWith("completed");

    const offAway = await runScenario("off", false);
    expect(offAway.create).toHaveBeenCalledTimes(1);
    expect(offAway.playSound).not.toHaveBeenCalled();
  });

  it("switches to grayscale icon, OFF badge, and paused title when DuoFlow is disabled even with historical failed runs", async () => {
    const { service, setBadgeText, setBadgeBackgroundColor, setTitle, setIcon } = harness();
    await service.hydrate([run("failed", { revision: 2 })]);
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });

    await service.setExtensionEnabled(false);
    expect(setIcon).toHaveBeenLastCalledWith({
      path: expect.objectContaining({ 16: "icons/icon-16-off.png", 128: "icons/icon-128-off.png" }),
    });
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "OFF" });
    expect(setBadgeBackgroundColor).toHaveBeenLastCalledWith({ color: "#64748b" });
    expect(setTitle).toHaveBeenLastCalledWith({ title: `${PRODUCT_NAME}（已暂停）` });

    await service.setExtensionEnabled(true);
    expect(setIcon).toHaveBeenLastCalledWith({
      path: expect.objectContaining({ 16: "icons/icon-16.png", 128: "icons/icon-128.png" }),
    });
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
    expect(setTitle).toHaveBeenLastCalledWith({
      title: `${PRODUCT_NAME}：有任务失败（资料整理）· 点击打开查看`,
    });
  });

  it("clears the ! badge when acknowledged by run, conversation view, or dismiss-all and re-alerts on a newer failure", async () => {
    let persisted: Record<string, string> = {};
    const onAttentionChange = vi.fn();
    const setBadgeText = vi.fn(async (_details: { text: string }) => undefined);
    const setBadgeBackgroundColor = vi.fn(async (_details: { color: string }) => undefined);
    const setTitle = vi.fn(async (_details: { title: string }) => undefined);
    const service = new RunNotificationService({
      action: { setBadgeText, setBadgeBackgroundColor, setTitle },
      notifications: { create: vi.fn(async () => "created") },
      runtime: { getURL: (path) => `chrome-extension://test/${path}` },
      conversationTitle: async (entry) =>
        entry.status === "uncertain" ? "提交申请确认" : "检查费用减免",
      settings: async () => ({ desktopNotifications: false }),
      isTargetConversationVisible: async () => false,
      attentionStorage: {
        get: async () => ({ ...persisted }),
        set: async (next) => {
          persisted = { ...next };
        },
      },
      onAttentionChange,
    });

    const failedRun = run("failed", { revision: 2 });
    const uncertainRun = run("uncertain", { revision: 1 });
    await service.hydrate([failedRun, uncertainRun]);

    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
    expect(setTitle).toHaveBeenLastCalledWith({
      title: `${PRODUCT_NAME}：2 个任务需要查看（提交申请确认 等）· 点击打开`,
    });
    const items = await service.listAttentionItems();
    expect(items.map((item) => item.runId)).toEqual([uncertainRun.id, failedRun.id]);

    // Opening the failed conversation auto-acknowledges its alert while keeping uncertain visible.
    expect(await service.acknowledgeConversations([failedRun.conversationId])).toBe(true);
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
    expect(await service.listAttentionItems()).toHaveLength(1);

    // Dismissing the remaining uncertain run clears the ! badge completely.
    await service.acknowledgeRun(uncertainRun.id);
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    expect(setTitle).toHaveBeenLastCalledWith({ title: PRODUCT_NAME });
    expect(onAttentionChange).toHaveBeenLastCalledWith([]);

    // Re-hydrating preserves persisted acknowledgments across worker restarts.
    await service.hydrate([failedRun, uncertainRun]);
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "" });

    // A brand-new failure in the same conversation triggers ! again.
    const newerFailure = run("failed", {
      conversationId: failedRun.conversationId,
      createdAt: failedRun.createdAt + 1000,
      updatedAt: failedRun.updatedAt + 1000,
      revision: 1,
    });
    await service.handleSnapshot(newerFailure);
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });

    // Dismiss all clears it again.
    await service.acknowledgeAll();
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "" });
  });

  it("does not keep stale (>24h) historical failed runs pinned on the ! badge", async () => {
    const now = 1_800_000_000_000;
    const setBadgeText = vi.fn(async (_details: { text: string }) => undefined);
    const service = new RunNotificationService({
      action: {
        setBadgeText,
        setBadgeBackgroundColor: vi.fn(async () => undefined),
        setTitle: vi.fn(async () => undefined),
      },
      notifications: { create: vi.fn(async () => "created") },
      runtime: { getURL: (path) => `chrome-extension://test/${path}` },
      conversationTitle: async () => "三天前的任务",
      settings: async () => ({ desktopNotifications: false }),
      isTargetConversationVisible: async () => false,
      now: () => now,
    });

    const oldFailed = run("failed", {
      createdAt: now - 48 * 60 * 60 * 1000,
      updatedAt: now - 48 * 60 * 60 * 1000,
    });
    await service.hydrate([oldFailed]);

    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    expect(await service.listAttentionItems()).toEqual([]);
  });
});
