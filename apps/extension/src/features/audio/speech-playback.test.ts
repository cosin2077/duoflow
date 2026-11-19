import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  tts: undefined as undefined | ((input: { text: string }) => Promise<string>),
}));

vi.mock("../server/source", () => ({
  chromeServerSource: {
    get tts() {
      return server.tts;
    },
  },
}));

const { startSpeechPlayback } = await import("./speech-playback");

function handlers() {
  return {
    onStart: vi.fn(),
    onEnd: vi.fn(),
    onError: vi.fn(),
  };
}

class StubUtterance {
  rate = 1;
  voice: unknown = null;
  onstart: (() => void) | null = null;
  onboundary: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly text: string) {}
}

function stubSynthesis() {
  const speak = vi.fn();
  const cancel = vi.fn();
  const pause = vi.fn();
  const resume = vi.fn();
  vi.stubGlobal("speechSynthesis", { getVoices: () => [], speak, cancel, pause, resume });
  vi.stubGlobal("SpeechSynthesisUtterance", StubUtterance);
  return { speak, cancel, pause, resume };
}

function lastUtterance(speak: ReturnType<typeof vi.fn>) {
  return speak.mock.calls.at(-1)?.[0] as StubUtterance | undefined;
}

const audio = {
  instances: [] as StubAudio[],
  playImpl: (_media: StubAudio): Promise<void> => Promise.resolve(),
};

class StubAudio {
  src: string;
  paused = false;
  error: unknown = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeupdate: (() => void) | null = null;
  constructor(src: string) {
    this.src = src;
    audio.instances.push(this);
  }
  play() {
    return audio.playImpl(this);
  }
  pause() {
    this.paused = true;
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
}

beforeEach(() => {
  audio.instances = [];
  audio.playImpl = () => Promise.resolve();
  server.tts = undefined;
  vi.stubGlobal("Audio", StubAudio);
  vi.stubGlobal("speechSynthesis", undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("startSpeechPlayback", () => {
  it("starts browser speech for ordinary pages without touching the Server", () => {
    const synthesis = stubSynthesis();
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal);

    expect(synthesis.speak).toHaveBeenCalledOnce();
    // 入队不等于开播：onStart 只在引擎真的给出 start 事件时才触发。
    expect(callback.onStart).not.toHaveBeenCalled();
    lastUtterance(synthesis.speak)?.onstart?.();
    expect(callback.onStart).toHaveBeenCalledOnce();
    expect(callback.onEnd).not.toHaveBeenCalled();
    expect(server.tts).toBeUndefined();
  });

  it("plays the Server MP3 when preferServer is set", async () => {
    const synthesis = stubSynthesis();
    const tts = vi.fn(async () => "data:audio/mpeg;base64,AA");
    server.tts = tts;
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal, { preferServer: true });

    expect(callback.onStart).not.toHaveBeenCalled();
    await flush();

    expect(tts).toHaveBeenCalledWith({ text: "hello" });
    expect(synthesis.speak).not.toHaveBeenCalled();
    expect(audio.instances).toHaveLength(1);
    expect(audio.instances[0]?.src).toBe("data:audio/mpeg;base64,AA");
    expect(callback.onStart).toHaveBeenCalledOnce();

    audio.instances[0]?.onended?.();
    expect(callback.onEnd).toHaveBeenCalledOnce();
  });

  it("falls back to browser speech when the Server call fails", async () => {
    const synthesis = stubSynthesis();
    server.tts = vi.fn(async () => {
      throw new Error("server down");
    });
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal, { preferServer: true });
    await flush();

    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(callback.onStart).not.toHaveBeenCalled();
    lastUtterance(synthesis.speak)?.onstart?.();
    expect(callback.onStart).toHaveBeenCalledOnce();
    expect(callback.onError).not.toHaveBeenCalled();
  });

  it("falls back to browser speech when Audio.play rejects before playback starts", async () => {
    const synthesis = stubSynthesis();
    server.tts = vi.fn(async () => "data:audio/mpeg;base64,AA");
    audio.playImpl = () => Promise.reject(new Error("autoplay blocked"));
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal, { preferServer: true });
    await flush();

    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(audio.instances).toHaveLength(1);
    expect(audio.instances[0]?.src).toBe("");
    expect(callback.onError).not.toHaveBeenCalled();
    expect(callback.onStart).not.toHaveBeenCalled();
  });

  it("falls back exactly once when the media errors before play() settles", async () => {
    const synthesis = stubSynthesis();
    server.tts = vi.fn(async () => "data:audio/mpeg;base64,AA");
    audio.playImpl = (media) => {
      // 源错误先到：play() 随后也会拒绝。
      media.error = new Error("src not supported");
      media.onerror?.();
      return Promise.reject(new Error("play rejected"));
    };
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal, { preferServer: true });
    await flush();

    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(callback.onError).not.toHaveBeenCalled();
  });

  it("reports audio errors that happen after playback started", async () => {
    stubSynthesis();
    server.tts = vi.fn(async () => "data:audio/mpeg;base64,AA");
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal, { preferServer: true });
    await flush();

    const media = audio.instances[0];
    const failure = new Error("decode failed");
    if (media) {
      media.error = failure;
      media.onerror?.();
    }

    expect(callback.onError).toHaveBeenCalledWith(failure);
    expect(callback.onEnd).not.toHaveBeenCalled();
    expect(media?.src).toBe("");
  });

  it("pauses and resumes the same utterance", () => {
    const synthesis = stubSynthesis();
    const callback = handlers();

    const playback = startSpeechPlayback("hello", callback, new AbortController().signal);
    const utterance = lastUtterance(synthesis.speak);

    playback.pause();
    expect(synthesis.pause).toHaveBeenCalledOnce();

    playback.resume();
    expect(synthesis.resume).toHaveBeenCalledOnce();

    utterance?.onstart?.();
    utterance?.onend?.();
    expect(callback.onStart).toHaveBeenCalledOnce();
    expect(callback.onEnd).toHaveBeenCalledOnce();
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

  it("aborts cleanly without calling back and ignores a late Server result", async () => {
    const synthesis = stubSynthesis();
    let resolveTts: ((value: string) => void) | undefined;
    server.tts = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveTts = resolve;
        }),
    );
    const callback = handlers();
    const controller = new AbortController();

    startSpeechPlayback("hello", callback, controller.signal, { preferServer: true });
    controller.abort();
    resolveTts?.("data:audio/mpeg;base64,AA");
    await flush();

    expect(audio.instances).toHaveLength(0);
    expect(synthesis.speak).not.toHaveBeenCalled();
    expect(callback.onStart).not.toHaveBeenCalled();
    expect(callback.onEnd).not.toHaveBeenCalled();
    expect(callback.onError).not.toHaveBeenCalled();
  });

  it("stops media, events and timers without a callback", async () => {
    vi.useFakeTimers();
    stubSynthesis();
    server.tts = vi.fn(async () => "data:audio/mpeg;base64,AA");
    const callback = handlers();

    const playback = startSpeechPlayback("hello", callback, new AbortController().signal, {
      preferServer: true,
    });
    await vi.advanceTimersByTimeAsync(0);

    const media = audio.instances[0];
    playback.stop();
    await vi.advanceTimersByTimeAsync(200_000);

    expect(media?.src).toBe("");
    expect(media?.paused).toBe(true);
    expect(media?.onended).toBeNull();
    expect(media?.onerror).toBeNull();
    expect(callback.onError).not.toHaveBeenCalled();
    expect(callback.onEnd).not.toHaveBeenCalled();
  });

  it("fails fast when the browser has no speech engine", () => {
    const callback = handlers();

    startSpeechPlayback("hello", callback, new AbortController().signal);

    expect(callback.onError).toHaveBeenCalledOnce();
    expect(callback.onStart).not.toHaveBeenCalled();
  });
});
