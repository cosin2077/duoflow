import "fake-indexeddb/auto";

import type { RuntimeLifecycleEventType } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { RuntimeEventBus } from "./event-bus";

const databases: WebAssistDatabase[] = [];

function setup(retainPerScope?: number) {
  const database = new WebAssistDatabase(`web-assist-runtime-events-${crypto.randomUUID()}`);
  databases.push(database);
  return {
    database,
    bus: new RuntimeEventBus(
      database,
      () => 10_000,
      retainPerScope === undefined ? {} : { retainPerScope },
    ),
  };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("RuntimeEventBus", () => {
  it("persists a scoped event before notifying subscribers", async () => {
    const { bus, database } = setup();
    const listener = vi.fn(async (event) => {
      expect(await database.runtimeEvents.get(event.id)).toEqual(event);
    });
    bus.subscribe("agent.run.started", listener);

    const event = await bus.emit(
      "agent.run.started",
      { runId: "run-1" },
      { source: "workflow", scope: { runId: "run-1", tabId: 4 } },
    );

    expect(event).toMatchObject({
      type: "agent.run.started",
      source: "workflow",
      scope: { runId: "run-1", tabId: 4 },
      scopeKey: "runId=run-1&tabId=4",
      sequence: 1,
    });
    expect(listener).toHaveBeenCalledOnce();
  });

  it("replays committed events after worker reconstruction and advances scope sequence", async () => {
    const { bus, database } = setup();
    await bus.emit("tool.started", { name: "click" }, { source: "tools", scope: { runId: "r1" } });
    const first = await bus.emit(
      "tool.completed",
      { name: "click" },
      { source: "tools", scope: { runId: "r1" } },
    );

    const reconstructed = new RuntimeEventBus(database, () => 20_000);
    const third = await reconstructed.emit(
      "agent.run.completed",
      { runId: "r1" },
      { source: "workflow", scope: { runId: "r1" } },
    );

    await expect(
      reconstructed.replay({ scope: { runId: "r1" }, afterSequence: 1 }),
    ).resolves.toEqual([first, third]);
    expect(third.sequence).toBe(3);
  });

  it("returns the committed event for a duplicate correlation and type", async () => {
    const { bus, database } = setup();
    const listener = vi.fn();
    bus.subscribe("server.task.received", listener);
    const options = {
      source: "server",
      scope: { conversationId: "c1" },
      correlationId: "remote-1",
    };

    const [first, duplicate] = await Promise.all([
      bus.emit("server.task.received", { taskId: "remote-1" }, options),
      bus.emit("server.task.received", { taskId: "changed" }, options),
    ]);

    expect(duplicate).toEqual(first);
    expect(await database.runtimeEvents.count()).toBe(1);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("allocates the next sequence from a counter row instead of scanning the scope", async () => {
    const { bus, database } = setup();
    await bus.emit("tool.started", { name: "click" }, { source: "tools", scope: { runId: "r1" } });
    const second = await bus.emit(
      "tool.completed",
      { name: "click" },
      { source: "tools", scope: { runId: "r1" } },
    );

    const counter = await database.globalState.get("runtime-events:sequence:runId=r1");
    expect(counter?.value).toBe(2);
    expect(second.sequence).toBe(2);
  });

  it("seeds the sequence counter from rows written by an older build", async () => {
    const { bus, database } = setup();
    await database.runtimeEvents.add({
      id: "legacy-event",
      type: "tool.started",
      payload: { name: "click" },
      source: "tools",
      scope: { runId: "r1" },
      scopeKey: "runId=r1",
      sequence: 7,
      createdAt: 1,
    });

    const event = await bus.emit(
      "tool.completed",
      { name: "click" },
      { source: "tools", scope: { runId: "r1" } },
    );

    expect(event.sequence).toBe(8);
  });

  it("trims a scope to the retention limit without touching other scopes", async () => {
    const { bus, database } = setup(3);
    for (let index = 0; index < 6; index += 1) {
      await bus.emit("tool.started", { index }, { source: "tools", scope: { runId: "r1" } });
    }
    await bus.emit("tool.started", { index: 0 }, { source: "tools", scope: { runId: "r2" } });

    const retained = await database.runtimeEvents
      .where("scopeKey")
      .equals("runId=r1")
      .sortBy("sequence");
    expect(retained.map((event) => event.sequence)).toEqual([4, 5, 6]);
    expect(await database.runtimeEvents.where("scopeKey").equals("runId=r2").count()).toBe(1);
    const next = await bus.emit(
      "tool.started",
      { index: 7 },
      { source: "tools", scope: { runId: "r1" } },
    );
    expect(next.sequence).toBe(7);
  });

  it("rejects unknown lifecycle events and conflicting payload scope", async () => {
    const { bus } = setup();

    await expect(
      bus.emit("agent.unknown" as RuntimeLifecycleEventType, {}, { source: "test", scope: {} }),
    ).rejects.toThrow();
    await expect(
      bus.emit(
        "agent.run.started",
        { runId: "payload-run" },
        { source: "test", scope: { runId: "scope-run" } },
      ),
    ).rejects.toThrow("scope conflicts");
  });
});
