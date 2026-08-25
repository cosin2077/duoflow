import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { parseServerLoadResult } from "./source";

describe("Server settings source", () => {
  it("validates a restored settings snapshot before exposing it to the UI", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: false },
    });

    expect(parseServerLoadResult({ found: true, settings })).toEqual({ found: true, settings });
    expect(() =>
      parseServerLoadResult({ found: true, settings: { providers: "invalid" } }),
    ).toThrow();
  });

  it("does not accept a found response without settings", () => {
    expect(() => parseServerLoadResult({ found: true })).toThrow("缺少设置");
    expect(parseServerLoadResult({ found: false })).toEqual({ found: false });
  });
});
