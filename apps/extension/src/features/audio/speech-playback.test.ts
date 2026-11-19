import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startSpeechPlayback } from "./speech-playback";

function handlers() {
  return {
    onStart: vi.fn(),
    onPauseChange: vi.fn(),
    onPauseUnavailable: vi.fn(),
    onEnd: vi.fn(),
    onError: vi.fn(),
  };
}

class StubUtterance {
  rate = 1;
  voice: unknown = null;
  onstart: (() => void) | null = null;
  onboundary: (() => void) | null = null;
  onpause: (() => void) | null = null;
  onresume: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly text: string) {}
}

function stubSynthesis({
  changesPausedState = true,
  voices = [],
}: {
  changesPausedState?: boolean;
  voices?: { localService: boolean }[];
} = {}) {
  let paused = false;
  const speak = vi.fn();
  const cancel = vi.fn();
  const pause = vi.fn(() => {
    if (changesPausedState) paused = true;
  });
  const resume = vi.fn(() => {
    if (changesPausedState) paused = false;
  });
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => voices,
    get paused() {
      return paused;
    },
    speak,
    cancel,
    pause,
    resume,
  });
  vi.stubGlobal("SpeechSynthesisUtterance", StubUtterance);
  return { speak, cancel, pause, resume };
}

function lastUtterance(speak: ReturnType<typeof vi.fn>) {
  return speak.mock.calls.at(-1)?.[0] as StubUtterance | undefined;
}

beforeEach(() => {
  vi.stubGlobal("speechSynthesis", undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("startSpeechPlayback", () => {
  it("reports playback only once the browser starts speaking", () => {
    const synthesis = stubSynthesis();
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal);

    expect(synthesis.speak).toHaveBeenCalledOnce();
    // 入队不等于开播：onStart 只在引擎真的给出 start 事件时才触发。
    expect(callback.onStart).not.toHaveBeenCalled();
    lastUtterance(synthesis.speak)?.onstart?.();
    expect(callback.onStart).toHaveBeenCalledOnce();
    expect(callback.onEnd).not.toHaveBeenCalled();
  });

  it("pauses and resumes the same utterance", () => {
    const synthesis = stubSynthesis();
    const callback = handlers();

    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    const utterance = lastUtterance(synthesis.speak);

    playback.pause();
    expect(synthesis.pause).toHaveBeenCalledOnce();
    expect(callback.onPauseChange).toHaveBeenNthCalledWith(1, true);

    playback.resume();
    expect(synthesis.resume).toHaveBeenCalledOnce();
    expect(callback.onPauseChange).toHaveBeenNthCalledWith(2, false);

    utterance?.onstart?.();
    utterance?.onend?.();
    expect(callback.onStart).toHaveBeenCalledOnce();
    expect(callback.onEnd).toHaveBeenCalledOnce();
  });

  it("waits for delayed pause and resume events when the engine does not update immediately", () => {
    const synthesis = stubSynthesis({ changesPausedState: false });
    const callback = handlers();
    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    const utterance = lastUtterance(synthesis.speak);
    utterance?.onstart?.();

    playback.pause();
    expect(callback.onPauseChange).not.toHaveBeenCalled();
    utterance?.onpause?.();
    expect(callback.onPauseChange).toHaveBeenNthCalledWith(1, true);
    playback.resume();
    expect(callback.onPauseChange).toHaveBeenCalledTimes(1);
    utterance?.onresume?.();
    expect(callback.onPauseChange).toHaveBeenNthCalledWith(2, false);
    playback.stop();
  });

  it("offers stop without pause for browsers with only remote voices", () => {
    const synthesis = stubSynthesis({ voices: [{ localService: false }] });
    const callback = handlers();
    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    lastUtterance(synthesis.speak)?.onstart?.();

    expect(callback.onStart).toHaveBeenCalledWith(false);
    playback.pause();
    expect(synthesis.pause).not.toHaveBeenCalled();
    playback.stop();
    expect(synthesis.cancel).toHaveBeenCalledOnce();
  });

  it("keeps the watchdog running and falls back to stop when the engine ignores pause", async () => {
    vi.useFakeTimers();
    const synthesis = stubSynthesis({ changesPausedState: false });
    const callback = handlers();
    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    lastUtterance(synthesis.speak)?.onstart?.();

    playback.pause();
    await vi.advanceTimersByTimeAsync(600);
    expect(callback.onPauseUnavailable).toHaveBeenCalledOnce();
    expect(callback.onPauseChange).not.toHaveBeenCalled();
    playback.pause();
    expect(synthesis.pause).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(120_000);
    expect(callback.onError).toHaveBeenCalledOnce();
  });

  it("resumes the engine after stopping a paused utterance", () => {
    const synthesis = stubSynthesis();
    const callback = handlers();

    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    playback.pause();
    playback.stop();

    // cancel() 不重置 paused 位，必须显式恢复，否则后续朗读全程静默。
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    expect(synthesis.resume).toHaveBeenCalledOnce();
    expect(callback.onEnd).not.toHaveBeenCalled();
    expect(callback.onError).not.toHaveBeenCalled();
  });

  it("does not touch the engine pause state for an utterance that was never paused", () => {
    const synthesis = stubSynthesis();
    const callback = handlers();

    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    playback.stop();

    expect(synthesis.cancel).toHaveBeenCalledOnce();
    expect(synthesis.resume).not.toHaveBeenCalled();
  });

  it("keeps the no-progress watchdog running but stops its clock while paused", async () => {
    vi.useFakeTimers();
    const synthesis = stubSynthesis();
    const callback = handlers();

    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    const utterance = lastUtterance(synthesis.speak);

    // 引擎连 start 都不给时也要有兜底，计时从入队开始。
    await vi.advanceTimersByTimeAsync(119_000);
    expect(callback.onError).not.toHaveBeenCalled();

    playback.pause();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(callback.onError).not.toHaveBeenCalled();

    playback.resume();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(callback.onError).not.toHaveBeenCalled();
    // 进度事件重置计时，长文朗读不会被固定总时长误杀。
    utterance?.onboundary?.();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(callback.onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(callback.onError).toHaveBeenCalledOnce();
    expect(callback.onEnd).not.toHaveBeenCalled();
  });

  it("removes engine callbacks and cancels a queued utterance on abort", () => {
    const synthesis = stubSynthesis();
    const callback = handlers();
    const controller = new AbortController();

    startSpeechPlayback("hello", callback, controller.signal);
    const utterance = lastUtterance(synthesis.speak);
    controller.abort();

    expect(synthesis.cancel).toHaveBeenCalledOnce();
    expect(utterance?.onstart).toBeNull();
    expect(utterance?.onend).toBeNull();
    expect(utterance?.onerror).toBeNull();
    expect(callback.onStart).not.toHaveBeenCalled();
    expect(callback.onEnd).not.toHaveBeenCalled();
    expect(callback.onError).not.toHaveBeenCalled();
  });

  it("fails fast when the browser has no speech engine", () => {
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal);

    expect(callback.onError).toHaveBeenCalledOnce();
    expect(callback.onStart).not.toHaveBeenCalled();
  });
});
