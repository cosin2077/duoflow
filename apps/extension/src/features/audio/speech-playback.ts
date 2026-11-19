import { chromeServerSource } from "../server/source";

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

export type SpeechPlaybackOptions = { preferServer?: boolean };

// 引擎可能被外部 cancel() 或静默卡死，onend/onerror 都不会触发；固定总时长会把
// 正常长文朗读误杀，所以只在「完全没有动静」时兜底，每次进度事件都重置。
const NO_PROGRESS_TIMEOUT_MS = 120_000;

function getSynthesis(): SpeechSynthesis | undefined {
  return typeof globalThis.speechSynthesis === "undefined" ? undefined : globalThis.speechSynthesis;
}

function getUtteranceCtor(): typeof SpeechSynthesisUtterance | undefined {
  return typeof globalThis.SpeechSynthesisUtterance === "undefined"
    ? undefined
    : globalThis.SpeechSynthesisUtterance;
}

/**
 * 朗读一段文本，同步返回可暂停/继续/停止的句柄，实际播放异步协商。
 *
 * - `preferServer` 为 true 时先尝试 Server 的 MP3，播放起不来（取音频或
 *   Audio.play 失败）再回退浏览器朗读；播放开始后的音频错误直接报 onError。
 * - 普通页面（false/缺省）直接走浏览器朗读，不触碰 Companion。
 * - stop()/Abort 只做清理，不回调 onEnd/onError：终止是调用方的意图。
 */
export function startSpeechPlayback(
  text: string,
  handlers: SpeechPlaybackHandlers,
  signal: AbortSignal,
  options: SpeechPlaybackOptions = {},
): SpeechPlayback {
  let stopped = false;
  let finished = false;
  let started = false;
  let paused = false;
  let resumeAttempt = 0;
  let enginePaused = false;
  let fellBack = false;
  let audio: HTMLAudioElement | undefined;
  let utterance: SpeechSynthesisUtterance | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let detachAudio: (() => void) | undefined;

  const clearWatchdog = () => {
    if (watchdog !== undefined) {
      clearTimeout(watchdog);
      watchdog = undefined;
    }
  };

  const release = (cancelSpeech: boolean) => {
    clearWatchdog();
    detachAudio?.();
    detachAudio = undefined;
    if (audio) {
      const media = audio;
      audio = undefined;
      media.pause();
      // 断掉媒体源，避免后台继续解码或占用音频通道。
      media.removeAttribute("src");
    }
    const hadUtterance = utterance !== undefined;
    if (utterance) {
      const current = utterance;
      utterance = undefined;
      current.onstart = null;
      current.onboundary = null;
      current.onend = null;
      current.onerror = null;
    }
    if (cancelSpeech) {
      const speech = getSynthesis();
      if (speech && (hadUtterance || enginePaused)) {
        speech.cancel();
        // Chrome 的 cancel() 不会清掉 pause() 留下的 paused 位：暂停中停止后
        // 不显式 resume()，之后所有 speak() 都会静默排队不播。
        if (enginePaused) {
          enginePaused = false;
          speech.resume();
        }
      }
    }
    signal.removeEventListener("abort", onAbort);
  };

  const notifyStart = () => {
    if (started || finished || stopped) return;
    started = true;
    handlers.onStart();
  };

  const end = () => {
    if (finished || stopped) return;
    finished = true;
    release(false);
    handlers.onEnd();
  };

  const fail = (error: unknown) => {
    if (finished || stopped) return;
    finished = true;
    release(true);
    handlers.onError(error);
  };

  const armWatchdog = () => {
    clearWatchdog();
    // 暂停期间停表：继续播放时再重新计时。
    if (finished || stopped || paused) return;
    watchdog = setTimeout(() => {
      watchdog = undefined;
      fail(new Error("Speech playback made no progress for 120 seconds"));
    }, NO_PROGRESS_TIMEOUT_MS);
  };

  const startBrowser = () => {
    if (finished || stopped) return;
    const speech = getSynthesis();
    const Utterance = getUtteranceCtor();
    if (!speech || !Utterance) {
      fail(new Error("Browser speech synthesis is unavailable"));
      return;
    }
    let next: SpeechSynthesisUtterance;
    try {
      next = new Utterance(text);
    } catch (error) {
      fail(error);
      return;
    }
    utterance = next;
    // onStart 只在真正开播时触发：speak() 返回只代表入队，引擎可能排在前一段之后。
    next.onstart = () => notifyStart();
    next.onboundary = () => armWatchdog();
    next.onend = () => end();
    next.onerror = () => fail(new Error("Browser speech synthesis failed"));
    // 看门狗从入队起计，避免引擎连 start 都不给时永远挂着。
    armWatchdog();
    try {
      speech.speak(next);
    } catch (error) {
      fail(error);
      return;
    }
    if (paused) {
      speech.pause();
      enginePaused = true;
    }
  };

  const playAudio = async (dataUrl: string) => {
    if (finished || stopped) return;
    if (typeof globalThis.Audio === "undefined") {
      startBrowser();
      return;
    }
    let media: HTMLAudioElement;
    try {
      media = new Audio(dataUrl);
    } catch {
      startBrowser();
      return;
    }
    audio = media;
    let playbackStarted = false;
    const fallBack = () => {
      // 播放尚未开始时的失败只回退一次：回退后媒体自身的迟到错误不再上报。
      if (stopped || finished || fellBack) return;
      fellBack = true;
      if (audio === media) audio = undefined;
      detachAudio?.();
      detachAudio = undefined;
      media.pause();
      media.removeAttribute("src");
      startBrowser();
    };
    // 事件先于 play() 挂上：源/解码错误可能早于 play() 的拒绝到达。
    media.onended = () => {
      if (playbackStarted) end();
    };
    media.onerror = () => {
      if (playbackStarted) fail(media.error ?? new Error("Audio playback failed"));
      else fallBack();
    };
    media.ontimeupdate = () => {
      if (playbackStarted) armWatchdog();
    };
    detachAudio = () => {
      media.onended = null;
      media.onerror = null;
      media.ontimeupdate = null;
    };
    armWatchdog();
    try {
      await media.play();
    } catch {
      // play() 拒绝可能是由上面的 onerror 触发的，回退只发生一次。
      if (!playbackStarted) fallBack();
      return;
    }
    // 迟到的成功不能在被回退/终止后接着播或再报 start。
    if (stopped || finished || audio !== media) return;
    playbackStarted = true;
    notifyStart();
    if (paused) media.pause();
    else armWatchdog();
  };

  const startServer = () => {
    const tts = chromeServerSource.tts;
    if (!tts) {
      startBrowser();
      return;
    }
    void (async () => {
      let dataUrl: string;
      try {
        dataUrl = await tts({ text });
      } catch {
        if (stopped || finished) return;
        startBrowser();
        return;
      }
      // 迟到的 Server 结果不能在被终止后开始播放。
      if (stopped || finished) return;
      await playAudio(dataUrl);
    })();
  };

  function onAbort() {
    if (finished || stopped) return;
    stopped = true;
    release(true);
  }

  if (signal.aborted) stopped = true;
  else signal.addEventListener("abort", onAbort, { once: true });

  const handle: SpeechPlayback = {
    pause() {
      if (finished || stopped || paused) return;
      paused = true;
      resumeAttempt++;
      clearWatchdog();
      if (audio) {
        audio.pause();
      } else if (utterance) {
        getSynthesis()?.pause();
        enginePaused = true;
      }
    },
    resume() {
      if (finished || stopped || !paused) return;
      paused = false;
      if (audio) {
        const media = audio;
        if (media.paused) {
          const attempt = ++resumeAttempt;
          try {
            void media.play().catch((error: unknown) => {
              if (resumeAttempt === attempt) fail(error);
            });
          } catch (error) {
            fail(error);
            return;
          }
        }
        armWatchdog();
        return;
      }
      if (utterance) {
        if (enginePaused) {
          enginePaused = false;
          getSynthesis()?.resume();
        }
        armWatchdog();
      }
    },
    stop() {
      if (finished || stopped) return;
      stopped = true;
      release(true);
    },
  };

  if (!stopped) {
    if (options.preferServer === true) startServer();
    else startBrowser();
  }

  return handle;
}
