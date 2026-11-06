import "fake-indexeddb/auto";
import { createId, type MonitorObservation } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { RuntimeTaskRepository } from "../../platform/storage/repositories";
import { PageMonitorService } from "./monitor";
import { evaluateMonitorCondition } from "./monitor-condition";

const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});
const url = "https://monitor.test/path?x=1#target";
function setup() {
  let now = 10000;
  let text = "100";
  const database = new WebAssistDatabase(`monitor-${crypto.randomUUID()}`);
  databases.push(database);
  const observation = (): MonitorObservation => ({
    at: now,
    url,
    valid: true,
    exists: true,
    visible: true,
    clickable: false,
    text,
  });
  const observe = vi.fn(async () => observation());
  const notify = vi.fn(async () => {});
  const service = new PageMonitorService({ database, now: () => now, observe, notify });
  const repository = new RuntimeTaskRepository(database, () => now);
  const context = { site: url, conversationId: createId("conversation") };
  const create = async (condition = { kind: "delta", op: "gte", value: 10 }) =>
    (await service.execute(
      {
        action: "create",
        title: "条件",
        selector: "#value",
        condition,
        intervalMs: 5000,
        timeoutMs: 10000000,
      },
      context,
      "call",
    )) as { monitor: { id: string; revision: number } };
  const check = async (id: string) => {
    const current = await repository.get(id);
    if (!current || current.nextRunAt === null) return;
    now = Math.max(now, current.nextRunAt);
    const task = await repository.claimDue(id, "worker", current.nextRunAt, 30000);
    if (task) await service.tick(task, new AbortController().signal);
  };
  return {
    database,
    service,
    repository,
    observe,
    notify,
    context,
    create,
    check,
    observation,
    setText: (value: string) => {
      text = value;
    },
    setNow: (value: number) => {
      now = value;
    },
  };
}
describe("persistent page monitor", () => {
  it("waits 250 checks without models or notifications and preserves its original baseline", async () => {
    const h = setup();
    const { monitor } = await h.create();
    for (let index = 0; index < 250; index++) await h.check(monitor.id);
    const task = await h.repository.get(monitor.id);
    expect(task?.monitor).toMatchObject({
      checks: 250,
      state: "waiting",
      baseline: { text: "100" },
    });
    expect(h.notify).not.toHaveBeenCalled();
    h.setText("110");
    await h.check(monitor.id);
    await vi.waitFor(() => expect(h.notify).toHaveBeenCalledOnce());
    expect((await h.repository.get(monitor.id))?.monitor).toMatchObject({
      state: "matched",
      evidence: { text: "110" },
    });
    await h.check(monitor.id);
    expect(h.notify).toHaveBeenCalledOnce();
  });
  it("rejects navigation during quota transaction before persisting a stale baseline", async () => {
    const h = setup();
    let current = true;
    const original = h.database.runtimeTasks.toArray.bind(h.database.runtimeTasks);
    vi.spyOn(h.database.runtimeTasks, "toArray").mockImplementationOnce(() =>
      original().then((rows) => {
        current = false;
        return rows;
      }),
    );
    const service = new PageMonitorService({
      database: h.database,
      now: () => 10000,
      observe: h.observe,
      isObservationCurrent: () => current,
    });
    await expect(
      service.execute(
        {
          action: "create",
          title: "test",
          selector: "#price",
          condition: { kind: "number", op: "gt", value: 1 },
        },
        h.context,
        "stale-call",
      ),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(await h.repository.list()).toHaveLength(0);
  });
  it("deduplicates concurrent requests, rejects changed replay and stale revisions", async () => {
    const h = setup();
    const [one, two] = await Promise.all([h.create(), h.create()]);
    expect(one.monitor.id).toBe(two.monitor.id);
    expect(one.monitor).toMatchObject({ enabled: true });
    expect(await h.repository.list()).toHaveLength(1);
    await expect(h.create({ kind: "delta", op: "gt", value: 12 })).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    await h.service.execute(
      { action: "pause", id: one.monitor.id, expectedRevision: 1 },
      h.context,
      "ui",
    );
    await expect(
      h.service.execute(
        { action: "resume", id: one.monitor.id, expectedRevision: 1 },
        h.context,
        "ui",
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  });
  it("never commits an old observation after cancellation, lease expiry or navigation", async () => {
    const h = setup();
    const { monitor } = await h.create();
    const task = await h.repository.claimDue(monitor.id, "worker", 10000, 30000);
    if (!task) throw new Error("claim missing");
    let release!: (value: MonitorObservation) => void;
    h.observe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = h.service.tick(task, new AbortController().signal);
    await h.service.execute(
      { action: "cancel", id: monitor.id, expectedRevision: 1 },
      h.context,
      "ui",
    );
    release({ ...h.observation(), text: "200" });
    await expect(pending).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect((await h.repository.get(monitor.id))?.monitor?.state).toBe("cancelled");
    expect(h.notify).not.toHaveBeenCalled();
  });
  it("keeps a missing-page monitor active and resumes against the fresh document at the same URL", async () => {
    const h = setup();
    const { monitor } = await h.create();
    let now = 10_000;
    let documentId: string | undefined;
    const observedDocuments = new WeakMap<MonitorObservation, string>();
    const observe = async (observedUrl: string): Promise<MonitorObservation | undefined> => {
      if (!documentId) return undefined;
      const result: MonitorObservation = {
        ...h.observation(),
        at: now,
        url: observedUrl,
        text: documentId === "document-before-close" ? "100" : "110",
      };
      observedDocuments.set(result, documentId);
      return result;
    };
    const service = new PageMonitorService({
      database: h.database,
      now: () => now,
      observe,
      isObservationCurrent: (observation) => observedDocuments.get(observation) === documentId,
    });

    const first = await h.repository.get(monitor.id);
    if (!first?.nextRunAt) throw new Error("initial monitor schedule missing");
    const missedPage = await h.repository.claimDue(monitor.id, "worker-before-close", now, 30_000);
    if (!missedPage) throw new Error("initial monitor claim missing");
    await service.tick(missedPage, new AbortController().signal);
    await expect(h.repository.get(monitor.id)).resolves.toMatchObject({
      enabled: true,
      nextRunAt: now + 5_000,
      monitor: { state: "blocked", checks: 0, baseline: { text: "100" } },
    });

    documentId = "document-after-reopen";
    now += 5_000;
    h.setNow(now);
    const reopened = await h.repository.get(monitor.id);
    if (!reopened?.nextRunAt) throw new Error("reopened monitor schedule missing");
    const resumed = await h.repository.claimDue(monitor.id, "worker-after-reopen", now, 30_000);
    if (!resumed) throw new Error("reopened monitor claim missing");
    await service.tick(resumed, new AbortController().signal);

    await expect(h.repository.get(monitor.id)).resolves.toMatchObject({
      enabled: false,
      nextRunAt: null,
      monitor: {
        state: "matched",
        evidence: { text: "110", url },
        baseline: { text: "100" },
      },
    });
  });
  it("preserves matched evidence when native notification display is unconfirmed", async () => {
    const h = setup();
    const { monitor } = await h.create();
    const service = new PageMonitorService({
      database: h.database,
      observe: h.observe,
      now: () => 20000,
      notify: async () => ({ deliveryConfirmed: false }),
    });
    h.setText("110");
    const current = await h.repository.get(monitor.id);
    if (!current?.nextRunAt) throw new Error("monitor not scheduled");
    h.setNow(current.nextRunAt);
    const task = await h.repository.claimDue(monitor.id, "worker", current.nextRunAt, 30000);
    if (!task) throw new Error("monitor not claimed");
    await service.tick(task, new AbortController().signal);
    await vi.waitFor(async () =>
      expect((await h.repository.get(monitor.id))?.monitor).toMatchObject({
        state: "matched",
        notification: "uncertain",
        evidence: { text: "110" },
      }),
    );
  });

  it("marks expiry without observing a page and never loses match evidence after notification failure", async () => {
    const h = setup();
    const { monitor } = await h.create();
    h.setNow(20000000);
    await h.check(monitor.id);
    expect((await h.repository.get(monitor.id))?.monitor?.state).toBe("expired");
    expect(h.observe).toHaveBeenCalledOnce();
    const h2 = setup();
    const created = await h2.create();
    h2.notify.mockRejectedValueOnce(new Error("denied"));
    h2.setText("200");
    await h2.check(created.monitor.id);
    await vi.waitFor(async () =>
      expect((await h2.repository.get(created.monitor.id))?.monitor?.notification).toBe("failed"),
    );
    expect((await h2.repository.get(created.monitor.id))?.monitor?.state).toBe("matched");
  });
  it("compares exact decimal delta and percent, rejecting ambiguous and zero baselines", () => {
    const h = setup();
    const base = { ...h.observation(), text: "0.1" };
    const current = { ...base, text: "0.3" };
    expect(evaluateMonitorCondition({ kind: "delta", op: "eq", value: "0.2" }, current, base)).toBe(
      true,
    );
    expect(evaluateMonitorCondition({ kind: "percent", op: "eq", value: 200 }, current, base)).toBe(
      true,
    );
    expect(
      evaluateMonitorCondition({ kind: "percent", op: "eq", value: 200 }, current, {
        ...base,
        text: "0",
      }),
    ).toBeUndefined();
    expect(
      evaluateMonitorCondition(
        { kind: "number", op: "gt", value: 2 },
        { ...base, text: "1 and 3" },
      ),
    ).toBeUndefined();
  });
});
