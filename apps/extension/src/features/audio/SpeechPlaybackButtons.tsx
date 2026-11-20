import { LoaderCircle, Pause, Play, Square, X } from "lucide-react";
import { useRef } from "react";
import type { SpeechPhase } from "./use-speech-playback";

const playbackButtons = {
  loading: { label: "取消朗读", hint: "正在准备朗读，点击取消", Icon: LoaderCircle },
  playing: { label: "暂停朗读", hint: "暂停朗读", Icon: Pause },
  "playing-stop-only": { label: "停止朗读", hint: "停止朗读", Icon: Square },
  paused: { label: "继续朗读", hint: "继续朗读", Icon: Play },
};

export function SpeechPlaybackButtons({
  phase,
  errorMessage,
  onToggle,
  onStop,
  idleLabel = "朗读这条消息",
}: {
  phase: SpeechPhase | undefined;
  errorMessage?: string | undefined;
  onToggle(): void;
  onStop(): void;
  idleLabel?: string;
}) {
  const primaryButton = useRef<HTMLButtonElement>(null);
  const stopOnly = phase === "playing-stop-only";
  const primary =
    phase && phase !== "error"
      ? playbackButtons[phase]
      : { label: idleLabel, hint: "朗读", Icon: Play };
  return (
    <>
      <button
        ref={primaryButton}
        className="wa-message-speak"
        type="button"
        aria-label={primary.label}
        data-speech-phase={stopOnly ? "playing" : phase}
        data-tip={primary.hint}
        onClick={stopOnly ? onStop : onToggle}
      >
        <primary.Icon aria-hidden="true" size={14} />
      </button>
      {phase === "playing" || phase === "paused" ? (
        <button
          className="wa-message-speak"
          type="button"
          aria-label="停止朗读"
          data-tip="停止朗读"
          onClick={() => {
            onStop();
            primaryButton.current?.focus({ preventScroll: true });
          }}
        >
          <Square aria-hidden="true" size={13} />
        </button>
      ) : null}
      {phase === "error" ? (
        <>
          <span className="wa-speech-error" role="status">
            {errorMessage || "朗读失败，请重试"}
          </span>
          <button
            className="wa-message-speak wa-speech-dismiss"
            type="button"
            aria-label="关闭朗读提示"
            data-tip="关闭"
            onClick={onStop}
          >
            <X aria-hidden="true" size={13} />
          </button>
        </>
      ) : null}
    </>
  );
}
