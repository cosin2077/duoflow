import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type SpeechPlayback,
  type SpeechPlaybackHandlers,
  startSpeechPlayback,
} from "./speech-playback";

export type SpeechPlaybackStarter = typeof startSpeechPlayback;
export type SpeechPhase = "loading" | "playing" | "playing-stop-only" | "paused" | "error";

interface PlaybackState {
  id: string;
  phase: SpeechPhase;
  errorMessage?: string | undefined;
}

interface ActiveSpeech {
  id: string;
  phase: Exclude<SpeechPhase, "error">;
  abort: AbortController;
  playback?: SpeechPlayback;
}

export function useSpeechPlayback({
  enabled,
  scope,
  start = startSpeechPlayback,
}: {
  enabled: boolean;
  scope: string;
  start?: SpeechPlaybackStarter | undefined;
}) {
  const active = useRef<ActiveSpeech | undefined>(undefined);
  const [state, setState] = useState<PlaybackState>();

  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    request?.abort.abort();
    request?.playback?.stop();
  }, []);
  const stop = useCallback(() => {
    cancel();
    setState(undefined);
  }, [cancel]);

  // Closing or replacing the calling surface invalidates both media and pending synthesis.
  // biome-ignore lint/correctness/useExhaustiveDependencies: These inputs define when an existing playback must stop.
  useLayoutEffect(() => {
    stop();
    return cancel;
  }, [cancel, stop, enabled, scope, start]);
  useEffect(() => {
    window.addEventListener("pagehide", stop);
    return () => window.removeEventListener("pagehide", stop);
  }, [stop]);

  useEffect(() => {
    if (state?.phase !== "error") return;
    const timer = setTimeout(
      () => setState((latest) => (latest === state ? undefined : latest)),
      8000,
    );
    return () => clearTimeout(timer);
  }, [state]);

  const play = (id: string, text: string) => {
    if (!enabled || !text.trim()) return;
    cancel();
    const request: ActiveSpeech = { id, phase: "loading", abort: new AbortController() };
    active.current = request;
    setState({ id, phase: "loading" });
    const handlers: SpeechPlaybackHandlers = {
      onStart: (canPause = true) => {
        if (active.current !== request || request.phase !== "loading") return;
        request.phase = canPause ? "playing" : "playing-stop-only";
        setState({ id, phase: request.phase });
      },
      onPauseChange: (paused) => {
        if (active.current !== request || request.phase !== (paused ? "playing" : "paused")) {
          return;
        }
        request.phase = paused ? "paused" : "playing";
        setState({ id, phase: request.phase });
      },
      onPauseUnavailable: () => {
        if (active.current !== request || request.phase !== "playing") return;
        request.phase = "playing-stop-only";
        setState({ id, phase: request.phase });
      },
      onEnd: () => {
        if (active.current === request) stop();
      },
      onError: (error) => {
        if (active.current !== request) return;
        cancel();
        const detail =
          error instanceof Error && error.message.includes("未检测到可用浏览器语音")
            ? error.message
            : undefined;
        setState({ id, phase: "error", ...(detail ? { errorMessage: detail } : {}) });
      },
    };
    try {
      const playback = start(text, handlers, request.abort.signal);
      if (active.current === request) request.playback = playback;
      else playback.stop();
    } catch (error) {
      handlers.onError(error);
    }
  };

  const toggle = (id: string, text: string) => {
    const request = active.current;
    if (!request || request.id !== id) {
      play(id, text);
      return;
    }
    if (request.phase === "loading" || request.phase === "playing-stop-only") {
      stop();
      return;
    }
    const playback = request.playback;
    if (!playback) return;
    if (request.phase === "playing") playback.pause();
    else playback.resume();
  };

  return { state, play, toggle, stop };
}

export type SpeechPlaybackController = ReturnType<typeof useSpeechPlayback>;
