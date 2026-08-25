import { createId, RunIdSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { createSidePanelIntentSource, SIDE_PANEL_INTENT_STORAGE_KEY } from "./side-panel-intent";

function harness() {
  const values: Record<string, unknown> = {};
  let publish: (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
    areaName: string,
  ) => void = () => undefined;
  const storage = {
    get: vi.fn(async (key: string) => ({ [key]: values[key] })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) values[key] = value;
    }),
    remove: vi.fn(async (key: string) => {
      delete values[key];
    }),
  };
  const changes = {
    addListener(listener: typeof publish) {
      publish = listener;
    },
    removeListener: vi.fn(),
  };
  return {
    values,
    storage,
    changes,
    publish: (...args: Parameters<typeof publish>) => publish(...args),
  };
}

describe("side-panel-intent", () => {
  it("writes and consumes a validated one-shot intent", async () => {
    const test = harness();
    const source = createSidePanelIntentSource(test.storage, test.changes);
    const intent = { view: "runs" as const, runId: RunIdSchema.parse(createId("run")) };

    await source.write(intent);
    await expect(source.consume()).resolves.toEqual(intent);
    expect(test.storage.remove).toHaveBeenCalledWith(SIDE_PANEL_INTENT_STORAGE_KEY);
  });

  it("ignores malformed values and publishes valid session-storage changes", async () => {
    const test = harness();
    const source = createSidePanelIntentSource(test.storage, test.changes);
    const listener = vi.fn();
    const unsubscribe = source.subscribe(listener);

    test.publish({ [SIDE_PANEL_INTENT_STORAGE_KEY]: { newValue: { view: "unknown" } } }, "session");
    test.publish(
      { [SIDE_PANEL_INTENT_STORAGE_KEY]: { newValue: { view: "settings" } } },
      "session",
    );

    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith({ view: "settings" });
    unsubscribe();
    expect(test.changes.removeListener).toHaveBeenCalledOnce();
  });
});
