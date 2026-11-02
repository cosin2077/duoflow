import { afterEach, describe, expect, it, vi } from "vitest";

import { browserSpeech, TtsService } from "./tts";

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

  it("prefers Server TTS in auto mode", async () => {
    const companion = {
      health: vi.fn(async () => ({ capabilities: { tts: 1 } })),
      call: vi.fn(async () => ({ spoken: true })),
    };
    const browser = { speak: vi.fn(async () => undefined) };
    const server = { speak: vi.fn(async () => undefined) };
    const tts = new TtsService(companion, browser, server);

    await tts.speak("server", { mode: "auto", voice: "Edge", rate: 220 });

    expect(server.speak).toHaveBeenCalledWith("server", { voice: "Edge", rate: 220 });
    expect(companion.health).not.toHaveBeenCalled();
    expect(browser.speak).not.toHaveBeenCalled();
  });

  it("falls back through Companion and then browser when Server fails in auto mode", async () => {
    const companion = {
      health: vi.fn(async () => {
        throw new Error("host unavailable");
      }),
      call: vi.fn(),
    };
    const browser = { speak: vi.fn(async () => undefined) };
    const server = { speak: vi.fn(async () => Promise.reject(new Error("server unavailable"))) };
    const tts = new TtsService(companion, browser, server);

    await tts.speak("fallback", { mode: "auto" });

    expect(companion.health).toHaveBeenCalledOnce();
    expect(browser.speak).toHaveBeenCalledWith("fallback", {});
  });

  it("does not fall back when Server mode was explicitly selected", async () => {
    const browser = { speak: vi.fn(async () => undefined) };
    const server = { speak: vi.fn(async () => Promise.reject(new Error("server unavailable"))) };
    const tts = new TtsService(
      {
        health: vi.fn(async () => ({ capabilities: { tts: 1 } })),
        call: vi.fn(),
      },
      browser,
      server,
    );

    await expect(tts.speak("required", { mode: "server" })).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
    expect(browser.speak).not.toHaveBeenCalled();
  });

  it("reports an explicit Server mode error when no Server source is configured", async () => {
    const tts = new TtsService(
      {
        health: vi.fn(async () => ({ capabilities: { tts: 1 } })),
        call: vi.fn(),
      },
      { speak: vi.fn() },
    );

    await expect(tts.speak("required", { mode: "server" })).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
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

  describe("browserSpeech", () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    class StubUtterance {
      rate = 1;
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(readonly text: string) {}
    }

    function stubSynthesis() {
      const cancel = vi.fn();
      const utterances: StubUtterance[] = [];
      vi.stubGlobal("speechSynthesis", {
        getVoices: () => [],
        speak: (utterance: StubUtterance) => utterances.push(utterance),
        cancel,
      });
      vi.stubGlobal("SpeechSynthesisUtterance", StubUtterance);
      return { cancel, utterances };
    }

    it("rejects instead of hanging when the engine never reports completion", async () => {
      vi.useFakeTimers();
      const { cancel } = stubSynthesis();
      // 先挂上断言再推进时间，避免拒绝在无人监听时抛出。
      const rejected = expect(browserSpeech.speak("hello", {})).rejects.toThrow(
        "Browser speech synthesis timed out",
      );

      await vi.advanceTimersByTimeAsync(120_000);

      await rejected;
      // 超时兜底要顺手取消引擎状态，否则后续朗读都会被卡住。
      expect(cancel).toHaveBeenCalled();
    });

    it("resolves on end and clears the timeout", async () => {
      vi.useFakeTimers();
      const { utterances } = stubSynthesis();
      const settled = expect(browserSpeech.speak("hello", {})).resolves.toBeUndefined();

      utterances[0]?.onend?.();
      await settled;
      // 定时器已清理：再推进时间不会产生多余的拒绝。
      await vi.advanceTimersByTimeAsync(120_000);
    });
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
