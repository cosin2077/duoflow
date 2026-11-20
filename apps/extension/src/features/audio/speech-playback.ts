export type SpeechPlaybackHandlers = {
  onStart(canPause?: boolean): void;
  onPauseChange(paused: boolean): void;
  onPauseUnavailable(): void;
  onEnd(): void;
  onError(error: unknown): void;
};

export type SpeechPlayback = {
  pause(): void;
  resume(): void;
  stop(): void;
};

const NO_PROGRESS_TIMEOUT_MS = 120_000;
const PAUSE_CONFIRM_TIMEOUT_MS = 600;

export function startSpeechPlayback(
  text: string,
  handlers: SpeechPlaybackHandlers,
  signal: AbortSignal,
): SpeechPlayback {
  const speech = globalThis.speechSynthesis;
  let utterance: SpeechSynthesisUtterance | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let paused = false;
  let canPause = true;
  let pauseConfirmation: ReturnType<typeof setTimeout> | undefined;

  const clearWatchdog = () => clearTimeout(watchdog);
  const clearPauseConfirmation = () => {
    clearTimeout(pauseConfirmation);
    pauseConfirmation = undefined;
  };
  const release = (cancelSpeech: boolean) => {
    const current = utterance;
    if (!current) return;
    utterance = undefined;
    clearWatchdog();
    clearPauseConfirmation();
    signal.removeEventListener("abort", stop);
    current.onstart = null;
    current.onboundary = null;
    current.onpause = null;
    current.onresume = null;
    current.onend = null;
    current.onerror = null;
    if (cancelSpeech) speech.cancel();
    // Chrome keeps the engine paused after cancel(). Restore it for the next utterance.
    if (paused || speech.paused) {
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

  const confirmPaused = (next: boolean) => {
    if (!utterance || next === paused) return;
    clearPauseConfirmation();
    paused = next;
    if (paused) clearWatchdog();
    else armWatchdog();
    handlers.onPauseChange(paused);
  };

  const requestPaused = (next: boolean) => {
    if (!utterance || !canPause || next === paused || pauseConfirmation !== undefined) return;
    const engineWasPaused = speech.paused;
    const checkEngine = () => {
      if (speech.paused !== next || engineWasPaused === next) return false;
      confirmPaused(next);
      return true;
    };
    pauseConfirmation = setTimeout(() => {
      pauseConfirmation = undefined;
      if (!checkEngine() && next) {
        canPause = false;
        handlers.onPauseUnavailable();
      }
    }, PAUSE_CONFIRM_TIMEOUT_MS);
    if (next) speech.pause();
    else speech.resume();
    checkEngine();
  };

  const handle: SpeechPlayback = {
    pause: () => requestPaused(true),
    resume: () => requestPaused(false),
    stop,
  };

  if (signal.aborted) return handle;
  try {
    if (!speech || typeof SpeechSynthesisUtterance !== "function") {
      throw new Error("Browser speech synthesis is unavailable");
    }
    utterance = new SpeechSynthesisUtterance(text);
    utterance.onstart = () => {
      const voices = speech.getVoices();
      // Chromium can play remote voices that ignore pause(). Keep the stop
      // control available, and verify pause on engines whose voice is unknown.
      canPause = voices.length === 0 || voices.some((voice) => voice.localService);
      handlers.onStart(canPause);
    };
    utterance.onpause = () => {
      if (canPause) confirmPaused(true);
      else speech.resume();
    };
    utterance.onresume = () => confirmPaused(false);
    utterance.onboundary = armWatchdog;
    utterance.onend = () => {
      release(false);
      handlers.onEnd();
    };
    utterance.onerror = (event) => {
      const code = event?.error;
      const noVoices = (speech.getVoices?.() ?? []).length === 0;
      const voiceUnavailable =
        code === "voice-unavailable" ||
        code === "language-unavailable" ||
        (noVoices && code !== "not-allowed" && code !== "interrupted" && code !== "canceled");
      fail(
        new Error(
          voiceUnavailable
            ? "朗读失败，请重试（未检测到可用浏览器语音）"
            : "Browser speech synthesis failed",
        ),
      );
    };
    signal.addEventListener("abort", stop, { once: true });
    armWatchdog();
    speech.speak(utterance);
  } catch (error) {
    fail(error);
  }

  return handle;
}
