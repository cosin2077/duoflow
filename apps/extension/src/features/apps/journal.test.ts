import type { AppsStorageArea } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { AppsOperationJournal } from "./journal";
import type { AppsOperationRecord } from "./registry";

function storage(values = new Map<string, unknown>()): AppsStorageArea {
  return {
    async get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    async set(key, value) {
      values.set(key, structuredClone(value));
    },
    async remove(key) {
      values.delete(key);
    },
    async keys(prefix) {
      return [...values.keys()].filter((key) => key.startsWith(prefix));
    },
  };
}

function record(overrides: Partial<AppsOperationRecord> = {}): AppsOperationRecord {
  return {
    id: "operation-1",
    connectionId: "drive-1",
    connectionEpoch: "epoch-1",
    operationName: "google-drive.files.list",
    ownerId: "owner-1",
    state: "prepared",
    dispatched: false,
    createdAt: 1,
    updatedAt: 1,
    reconcileData: { pageToken: "a" },
    result: null,
    ...overrides,
  };
}

describe("AppsOperationJournal", () => {
  it("persists lifecycle transitions and returns defensive copies", async () => {
    const journal = new AppsOperationJournal(storage(), "owner-1", { now: () => 10 });
    await journal.begin(record());
    await journal.mark("operation-1", { state: "running", dispatched: true });
    await journal.mark("operation-1", { state: "needs_verification" });
    const loaded = await journal.get("operation-1");
    expect(loaded).toMatchObject({ state: "needs_verification", dispatched: true });
    if (!loaded) throw new Error("operation was not persisted");
    (loaded.reconcileData as Record<string, unknown>).pageToken = "mutated";
    expect((await journal.get("operation-1"))?.reconcileData).toEqual({ pageToken: "a" });
  });

  it("rejects invalid transitions, sensitive fields and duplicate ids", async () => {
    const journal = new AppsOperationJournal(storage(), "owner-1");
    await journal.begin(record());
    await expect(journal.begin(record())).rejects.toMatchObject({ code: "duplicate_operation" });
    await expect(journal.mark("operation-1", { state: "succeeded" })).rejects.toMatchObject({
      code: "invalid_transition",
    });
    await expect(
      journal.begin(record({ id: "secret", reconcileData: { refresh_token: "sentinel" } })),
    ).rejects.toMatchObject({ code: "sensitive_data" });
  });

  it("prunes terminal records before enforcing the journal cap", async () => {
    const journal = new AppsOperationJournal(storage(), "owner-1", {
      now: () => 8 * 24 * 60 * 60 * 1_000,
    });
    for (let index = 0; index < 200; index += 1) {
      await journal.begin(
        record({
          id: `operation-${index}`,
          state: "succeeded",
          updatedAt: 1,
          result: { ok: true },
        }),
      );
    }
    await journal.begin(record({ id: "operation-new" }));
    expect(await journal.get("operation-0")).toBeNull();
    expect(await journal.get("operation-new")).toMatchObject({ state: "prepared" });
  });
});
