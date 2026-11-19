import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { type SpeechPlaybackStarter, useSpeechPlayback } from "./use-speech-playback";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup() {
  const start = vi.fn<SpeechPlaybackStarter>(() => ({
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
  }));
  const hook = renderHook((props) => useSpeechPlayback({ ...props, start }), {
    initialProps: { enabled: true, scope: "conversation-1" },
  });
  const request = (index: number) => {
    const call = start.mock.calls[index];
    const playback = start.mock.results[index]?.value;
    if (!call || !playback) throw new Error("Playback didn't start");
    return { handlers: call[1], signal: call[2], playback };
  };
  return { ...hook, request, start };
}

it("cancels preparation and ignores callbacks that arrive after cancellation", () => {
  const { result, request } = setup();
  act(() => result.current.toggle("reply-1", "first reply"));
  const first = request(0);
  expect(result.current.state).toEqual({ id: "reply-1", phase: "loading" });

  act(() => result.current.toggle("reply-1", "first reply"));
  expect(first.signal.aborted).toBe(true);
  expect(first.playback.stop).toHaveBeenCalledOnce();
  act(() => {
    first.handlers.onStart();
    first.handlers.onError(new Error());
  });
  expect(result.current.state).toBeUndefined();
});

it("pauses and continues using the same player and stops it when another reply starts", () => {
  const { result, request, start } = setup();
  act(() => result.current.toggle("reply-1", "first reply"));
  const first = request(0);
  act(() => first.handlers.onStart());
  act(() => result.current.toggle("reply-1", "first reply"));
  expect(first.playback.pause).toHaveBeenCalledOnce();
  expect(result.current.state?.phase).toBe("playing");
  act(() => first.handlers.onPauseChange(true));
  expect(result.current.state?.phase).toBe("paused");
  act(() => result.current.toggle("reply-1", "first reply"));
  expect(first.playback.resume).toHaveBeenCalledOnce();
  expect(result.current.state?.phase).toBe("paused");
  act(() => first.handlers.onPauseChange(false));
  expect(result.current.state?.phase).toBe("playing");
  expect(start).toHaveBeenCalledOnce();

  act(() => result.current.toggle("reply-2", "second reply"));
  expect(first.signal.aborted).toBe(true);
  expect(first.playback.stop).toHaveBeenCalledOnce();
  const second = request(1);
  act(() => first.handlers.onEnd());
  expect(result.current.state).toEqual({ id: "reply-2", phase: "loading" });
  act(() => second.handlers.onStart());
  act(() => second.handlers.onEnd());
  expect(result.current.state).toBeUndefined();
});

it("offers a stop action after the engine declines to pause", () => {
  const { result, request } = setup();
  act(() => result.current.play("reply", "reply text"));
  const first = request(0);
  act(() => first.handlers.onStart());
  act(() => result.current.toggle("reply", "reply text"));
  act(() => first.handlers.onPauseUnavailable());
  expect(result.current.state?.phase).toBe("playing-stop-only");

  act(() => result.current.toggle("reply", "reply text"));
  expect(first.playback.stop).toHaveBeenCalledOnce();
  expect(result.current.state).toBeUndefined();
});

it("stops on conversation changes or when the originating view closes", () => {
  const { result, rerender, request, start } = setup();
  act(() => result.current.toggle("reply-1", "first reply"));
  const first = request(0);
  rerender({ enabled: true, scope: "conversation-2" });
  expect(first.signal.aborted).toBe(true);
  expect(result.current.state).toBeUndefined();

  act(() => result.current.toggle("reply-2", "second reply"));
  const second = request(1);
  act(() => second.handlers.onStart());
  rerender({ enabled: false, scope: "conversation-2" });
  expect(second.signal.aborted).toBe(true);
  expect(result.current.state).toBeUndefined();
  act(() => result.current.toggle("reply-2", "second reply"));
  expect(start).toHaveBeenCalledTimes(2);
});

it("clears a failed playback notice and allows the same reply to be retried", () => {
  vi.useFakeTimers();
  const { result, request, start } = setup();
  act(() => result.current.toggle("reply", "reply text"));
  act(() => request(0).handlers.onError(new Error("engine detail")));
  expect(result.current.state).toEqual({ id: "reply", phase: "error" });
  act(() => result.current.toggle("reply", "reply text"));
  expect(start).toHaveBeenCalledTimes(2);
  act(() => request(1).handlers.onError(new Error("engine detail")));
  act(() => vi.advanceTimersByTime(8000));
  expect(result.current.state).toBeUndefined();
});
