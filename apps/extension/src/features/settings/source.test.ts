import { describe, expect, it } from "vitest";

import { chromeSettingsSource } from "./source";

describe("chromeSettingsSource", () => {
  it("treats settings subscriptions as unavailable outside Chrome extension contexts", () => {
    expect(() => {
      const unsubscribe = chromeSettingsSource.subscribe?.(() => undefined);
      unsubscribe?.();
    }).not.toThrow();
  });
});
