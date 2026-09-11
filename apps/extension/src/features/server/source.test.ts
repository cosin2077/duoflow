import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { parseServerLoadResult, parseServerStatusResult, parseServerTtsResult } from "./source";

describe("Server settings source", () => {
  it("validates a restored settings snapshot before exposing it to the UI", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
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

  it("validates the connection status and keeps tool diagnostics controlled", () => {
    const health = { ok: true as const, version: "0.12.0", capabilities: [] };
    expect(
      parseServerStatusResult({
        health: { ok: true, version: "0.12.0", capabilities: ["vps"] },
        toolCount: 6,
        toolDiagnostics: [{ code: "unsupported_tool", toolName: "server_shell" }],
        generation: 3,
      }),
    ).toEqual({
      health: { ok: true, version: "0.12.0", capabilities: ["vps"] },
      toolCount: 6,
      toolDiagnostics: [{ code: "unsupported_tool", toolName: "server_shell" }],
      generation: 3,
    });
    expect(() =>
      parseServerStatusResult({
        health,
        toolCount: 6,
        toolDiagnostics: [{ code: "unsupported_tool", message: "server secret" }],
        generation: 3,
      }),
    ).toThrow();
  });

  it("accepts only audio data URLs from the background TTS route", () => {
    expect(parseServerTtsResult({ dataUrl: "data:audio/mpeg;base64,AA==" })).toBe(
      "data:audio/mpeg;base64,AA==",
    );
    expect(() => parseServerTtsResult({ dataUrl: "https://server.example/audio.mp3" })).toThrow(
      "未返回音频",
    );
    expect(() => parseServerTtsResult({})).toThrow("未返回音频");
  });
});
