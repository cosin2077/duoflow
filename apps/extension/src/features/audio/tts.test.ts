import { describe, expect, it, vi } from "vitest";

import { TtsService } from "./tts";

describe("TtsService", () => {
  it("uses Companion TTS when the capability is available", async () => {
    const companion = {
      health: vi.fn(async () => ({ capabilities: { tts: 1 } })),
      call: vi.fn(async () => ({ spoken: true })),
    };
    const browser = { speak: vi.fn(async () => undefined) };
    const tts = new TtsService(companion, browser);

    await tts.speak("你好", { mode: "auto", voice: "Ting-Ting", rate: 180 });

    expect(companion.call).toHaveBeenCalledWith("tts.speak", {
      text: "你好",
      voice: "Ting-Ting",
      rate: 180,
    });
    expect(browser.speak).not.toHaveBeenCalled();
  });

  it("falls back to browser speech when Companion is unavailable in auto mode", async () => {
    const companion = {
      health: vi.fn(async () => {
        throw new Error("missing host");
      }),
      call: vi.fn(),
    };
    const browser = { speak: vi.fn(async () => undefined) };
    const tts = new TtsService(companion, browser);

    await tts.speak("fallback", { mode: "auto", rate: 150 });

    expect(browser.speak).toHaveBeenCalledWith("fallback", { rate: 150 });
  });

  it("does not silently fall back when Companion mode was explicitly selected", async () => {
    const tts = new TtsService(
      {
        health: vi.fn(async () => {
          throw new Error("missing host");
        }),
        call: vi.fn(),
      },
      { speak: vi.fn() },
    );

    await expect(tts.speak("required", { mode: "companion" })).rejects.toMatchObject({
      code: "COMPANION_UNAVAILABLE",
    });
  });
});
