import type { StaticMessageKey } from "@web-assist/i18n";
import { LoaderCircle, Pause, Play, Square, X } from "lucide-react";
import { useRef } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { SpeechPhase } from "./use-speech-playback";

const playbackButtons: Record<
  "loading" | "playing" | "playing-stop-only" | "paused",
  { labelKey: StaticMessageKey; hintKey: StaticMessageKey; Icon: typeof Play }
> = {
  loading: { labelKey: "speech.cancel", hintKey: "speech.loadingHint", Icon: LoaderCircle },
  playing: { labelKey: "speech.pause", hintKey: "speech.pause", Icon: Pause },
  "playing-stop-only": { labelKey: "speech.stop", hintKey: "speech.stop", Icon: Square },
  paused: { labelKey: "speech.resume", hintKey: "speech.resume", Icon: Play },
};

export function SpeechPlaybackButtons({
  phase,
  errorMessage,
  onToggle,
  onStop,
  idleLabel,
}: {
  phase: SpeechPhase | undefined;
  errorMessage?: string | undefined;
  onToggle(): void;
  onStop(): void;
  idleLabel?: string;
}) {
  const { t } = useI18n();
  const primaryButton = useRef<HTMLButtonElement>(null);
  const stopOnly = phase === "playing-stop-only";
  const primary =
    phase && phase !== "error"
      ? {
          label: t(playbackButtons[phase].labelKey),
          hint: t(playbackButtons[phase].hintKey),
          Icon: playbackButtons[phase].Icon,
        }
      : { label: idleLabel ?? t("speech.idleLabel"), hint: t("speech.idleHint"), Icon: Play };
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
          aria-label={t("speech.stop")}
          data-tip={t("speech.stop")}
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
            {errorMessage || t("speech.failed")}
          </span>
          <button
            className="wa-message-speak wa-speech-dismiss"
            type="button"
            aria-label={t("speech.dismissAria")}
            data-tip={t("common.close")}
            onClick={onStop}
          >
            <X aria-hidden="true" size={13} />
          </button>
        </>
      ) : null}
    </>
  );
}
