import { LoaderCircle, Pause, Play, Square } from "lucide-react";
import { useRef } from "react";
import type { SpeechPhase } from "./use-speech-playback";

export function SpeechPlaybackButtons({
  phase,
  onToggle,
  onStop,
  idleLabel = "朗读这条消息",
}: {
  phase: SpeechPhase | undefined;
  onToggle(): void;
  onStop(): void;
  idleLabel?: string;
}) {
  const primaryButton = useRef<HTMLButtonElement>(null);
  const primary =
    phase === "loading"
      ? { label: "取消朗读", hint: "正在准备朗读，点击取消", Icon: LoaderCircle }
      : phase === "playing"
        ? { label: "暂停朗读", hint: "暂停朗读", Icon: Pause }
        : phase === "paused"
          ? { label: "继续朗读", hint: "继续朗读", Icon: Play }
          : { label: idleLabel, hint: "朗读", Icon: Play };
  return (
    <>
      <button
        ref={primaryButton}
        className="wa-message-speak"
        type="button"
        aria-label={primary.label}
        data-speech-phase={phase}
        data-tip={primary.hint}
        onClick={onToggle}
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
        <span className="wa-speech-error" role="status">
          朗读失败，请重试
        </span>
      ) : null}
    </>
  );
}
