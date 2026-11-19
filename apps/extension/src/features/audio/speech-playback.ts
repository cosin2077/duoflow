export type SpeechPlaybackHandlers = {
  onStart(): void;
  onEnd(): void;
  onError(error: unknown): void;
};

export type SpeechPlayback = {
  pause(): void;
  resume(): void;
  stop(): void;
};

const NO_PROGRESS_TIMEOUT_MS = 120_000;

export function startSpeechPlayback(
  text: string,
  handlers: SpeechPlaybackHandlers,
  signal: AbortSignal,
): SpeechPlayback {
  const speech = globalThis.speechSynthesis;
  let utterance: SpeechSynthesisUtterance | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let paused = false;

  const clearWatchdog = () => clearTimeout(watchdog);
  const release = (cancelSpeech: boolean) => {
    const current = utterance;
    if (!current) return;
    utterance = undefined;
    clearWatchdog();
    signal.removeEventListener("abort", stop);
    current.onstart = null;
    current.onboundary = null;
    current.onend = null;
    current.onerror = null;
    if (cancelSpeech) speech.cancel();
    // Chrome keeps the engine paused after cancel(). Restore it for the next utterance.
    if (paused) {
      paused = false;
      speech.resume();
    }
  };

  function stop() {
    release(true);
  }

  const fail = (error: unknown) => {
    release(true);
    handlers.onError(error);
  };

  const armWatchdog = () => {
    clearWatchdog();
    if (paused || !utterance) return;
    // Reset on progress so a long read isn't treated as a stalled engine.
    watchdog = setTimeout(
      () => fail(new Error("Speech playback made no progress for 120 seconds")),
      NO_PROGRESS_TIMEOUT_MS,
    );
  };

  const handle: SpeechPlayback = {
    pause() {
      if (!utterance || paused) return;
      paused = true;
      clearWatchdog();
      speech.pause();
    },
    resume() {
      if (!utterance || !paused) return;
      paused = false;
      speech.resume();
      armWatchdog();
    },
    stop,
  };

  if (signal.aborted) return handle;
  try {
    if (!speech || typeof SpeechSynthesisUtterance !== "function") {
      throw new Error("Browser speech synthesis is unavailable");
    }
    utterance = new SpeechSynthesisUtterance(text);
    utterance.onstart = handlers.onStart;
    utterance.onboundary = armWatchdog;
    utterance.onend = () => {
      release(false);
      handlers.onEnd();
    };
    utterance.onerror = () => fail(new Error("Browser speech synthesis failed"));
    signal.addEventListener("abort", stop, { once: true });
    armWatchdog();
    speech.speak(utterance);
  } catch (error) {
    fail(error);
  }

  return handle;
}
