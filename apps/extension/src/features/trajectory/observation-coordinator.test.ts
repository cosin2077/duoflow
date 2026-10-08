import "fake-indexeddb/auto";
import { AgentRunSchema, createId, SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ObservationCoordinator } from "./observation-coordinator";
import { TrajectoryRecorder } from "./recorder";

const resources: Array<{ recorder: TrajectoryRecorder; database: WebAssistDatabase }> = [];
afterEach(async () => {
  for (const r of resources.splice(0)) {
    await r.recorder.dispose();
    await r.database.delete();
  }
});
function setup() {
  const database = new WebAssistDatabase(`observation-${crypto.randomUUID()}`);
  const recorder = new TrajectoryRecorder(
    database,
    SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      agent: { trajectoryEnabled: true },
    }),
  );
  resources.push({ recorder, database });
  const target = {
    tabId: 1,
    frameId: 0,
    documentId: "doc",
    chromeDocumentId: "chrome-doc",
    url: "https://page.test",
  };
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    status: "running",
    mode: "guarded",
    source: "user",
    target,
    createdAt: 1,
    updatedAt: 1,
    revision: 0,
    eventSequence: 0,
  });
  recorder.startRun({ run, messages: [] });
  const send = vi.fn(async () => ({ configured: true }));
  const coordinator = new ObservationCoordinator(recorder, send, async () => true);
  const row = {
    owner: { runId: run.id, foreground: true, callId: "tool-call" },
    category: "network",
    observedAt: 10,
    source: "page",
    data: { protocol: "fetch", url: "https://page.test/data", phase: "response", status: 200 },
  };
  const packet = { documentId: "doc", batchId: "batch1", rows: [row] };
  const sender = { tab: { id: 1 }, frameId: 0, documentId: "chrome-doc" };
  return { database, recorder, coordinator, packet, sender, run, target, send };
}
describe("recording ownership boundary", () => {
  it("does not send a visibility result arriving after setup timed out", async () => {
    const h = setup();
    await h.recorder.flush();
    const visibility = Promise.withResolvers<boolean>();
    const coordinator = new ObservationCoordinator(h.recorder, h.send, () => visibility.promise);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const starting = coordinator.toolStart(h.run.id, "late", h.target);
      await vi.advanceTimersByTimeAsync(1000);
      await starting;
      visibility.resolve(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(h.send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      visibility.resolve(false);
    }
    await h.recorder.flush();
    expect((await h.database.trajectoryTraces.toArray())[0]?.failureReasons).toContain(
      "page_observer_unavailable",
    );
  });
  it("marks the removed owner incomplete when its final flush fails", async () => {
    const h = setup();
    const coordinator = new ObservationCoordinator(
      h.recorder,
      async () => {
        throw Error("final flush unavailable");
      },
      async () => true,
    );
    await coordinator.stop(h.run.id);
    await h.recorder.flush();
    expect((await h.database.trajectoryTraces.toArray())[0]?.failureReasons).toContain(
      "page_observer_unavailable",
    );
  });

  it("contains visibility failures so setup and teardown cannot block business execution", async () => {
    const h = setup();
    const coordinator = new ObservationCoordinator(h.recorder, h.send, async () => {
      throw Error("visibility store unavailable");
    });
    await expect(coordinator.toolStart(h.run.id, "call", h.target)).resolves.toBeUndefined();
    await expect(coordinator.toolEnd(h.run.id)).resolves.toBeUndefined();
    await h.recorder.flush();
    expect((await h.database.trajectoryTraces.toArray())[0]?.failureReasons).toContain(
      "page_observer_unavailable",
    );
  });

  it("accepts only the current physical frame and live full owner, deduplicates batches", async () => {
    const h = setup();
    for (const [sender, current] of [
      [{ ...h.sender, tab: { id: 2 } }, "chrome-doc"],
      [{ ...h.sender, frameId: 1 }, "chrome-doc"],
      [h.sender, "replacement-doc"],
    ] as const)
      expect(await h.coordinator.accept(h.packet, sender, current)).toEqual({ accepted: 0 });
    expect(await h.coordinator.accept(h.packet, h.sender, "chrome-doc")).toEqual({ accepted: 1 });
    expect(await h.coordinator.accept(h.packet, h.sender, "chrome-doc")).toEqual({ accepted: 1 });
    await h.recorder.flush();
    expect(
      (await h.database.trajectoryEvents.toArray()).filter((e) => e.type === "browser.network"),
    ).toHaveLength(1);
    h.recorder.endRun(h.run.id);
    expect(
      await h.coordinator.accept({ ...h.packet, batchId: "late" }, h.sender, "chrome-doc"),
    ).toEqual({ accepted: 0 });
  });
  it("persists declared byte counters and canonical error metadata once through the physical-frame boundary", async () => {
    const h = setup();
    const row = h.packet.rows[0];
    if (!row) throw Error("missing fixture");
    const packet = {
      ...h.packet,
      rows: [
        {
          ...row,
          data: {
            ...row.data,
            phase: "error",
            requestBytes: 7,
            responseBytes: 10,
            durationMs: 25,
            error: "TypeError",
          },
        },
      ],
    };
    await expect(h.coordinator.accept(packet, h.sender, "chrome-doc")).resolves.toEqual({
      accepted: 1,
    });
    await expect(h.coordinator.accept(packet, h.sender, "chrome-doc")).resolves.toEqual({
      accepted: 1,
    });
    await h.recorder.flush();
    const events = (await h.database.trajectoryEvents.toArray()).filter(
      (event) => event.type === "browser.network",
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      requestBytes: 7,
      responseBytes: 10,
      durationMs: 25,
      error: "TypeError",
      callId: "tool-call",
    });
  });

  it.each([
    { requestBytes: -1 },
    { responseBytes: 1.5 },
    { responseBytes: Number.MAX_SAFE_INTEGER + 1 },
    { error: "fixture-private-error-name" },
  ])("rejects unsafe network metadata %j before recording", async (extra) => {
    const h = setup();
    const row = h.packet.rows[0];
    if (!row) throw Error("missing fixture");
    await expect(
      h.coordinator.accept(
        { ...h.packet, rows: [{ ...row, data: { ...row.data, ...extra } }] },
        h.sender,
        "chrome-doc",
      ),
    ).rejects.toThrow();
    await h.recorder.flush();
    expect(
      (await h.database.trajectoryEvents.toArray()).some(
        (event) => event.type === "browser.network",
      ),
    ).toBe(false);
  });

  it("persists connection identity, midstream state and bidirectional activity counters", async () => {
    const h = setup();
    const row = h.packet.rows[0];
    if (!row) throw Error("missing fixture");
    const data = {
      protocol: "ws",
      phase: "activity",
      url: "wss://page.test/stream",
      networkId: "connection",
      observedMidstream: true,
      firstAt: 10,
      incoming: 2,
      outgoing: 1,
      incomingChars: 7,
      outgoingChars: 4,
    };
    expect(
      await h.coordinator.accept({ ...h.packet, rows: [{ ...row, data }] }, h.sender, "chrome-doc"),
    ).toEqual({ accepted: 1 });
    await h.recorder.flush();
    expect(
      (await h.database.trajectoryEvents.toArray()).find(
        (event) => event.type === "browser.network",
      )?.data,
    ).toMatchObject(data);
  });

  it("rejects header/body fields rather than archiving them through an observation packet", async () => {
    const h = setup();
    const row = h.packet.rows[0];
    if (!row) throw Error("missing fixture");
    await expect(
      h.coordinator.accept(
        {
          ...h.packet,
          rows: [
            {
              ...row,
              data: { ...row.data, headers: { authorization: "private" }, body: "private" },
            },
          ],
        },
        h.sender,
        "chrome-doc",
      ),
    ).rejects.toThrow();
    await h.recorder.flush();
    expect(
      (await h.database.trajectoryEvents.toArray()).some((e) => e.type === "browser.network"),
    ).toBe(false);
  });
  it("records an observer gap while letting business execution continue when configure fails", async () => {
    const h = setup();
    const coordinator = new ObservationCoordinator(
      h.recorder,
      async () => {
        throw Error("fixture disconnected");
      },
      async () => true,
    );
    await expect(coordinator.toolStart(h.run.id, "call", h.target)).resolves.toBeUndefined();
    await h.recorder.flush();
    const traces = await h.database.trajectoryTraces.toArray();
    expect(traces[0]?.failureReasons).toContain("page_observer_unavailable");
  });
});
