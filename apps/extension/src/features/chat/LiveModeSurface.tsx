import {
  ArrowUp,
  Eye,
  LoaderCircle,
  Mic,
  MicOff,
  Radio,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { ManualLiveStateSnapshot } from "../vision-stream/manual-live-session";

function formatPageLabel(pageTitle?: string, pageUrl?: string): string {
  if (pageTitle?.trim()) return pageTitle.trim();
  if (!pageUrl) return "";
  try {
    return new URL(pageUrl).hostname || pageUrl;
  } catch {
    return pageUrl;
  }
}

export function LiveStageCard({
  liveState,
  framePreviewUrl,
  micEnabled,
}: {
  liveState: ManualLiveStateSnapshot;
  framePreviewUrl?: string | undefined;
  micEnabled: boolean;
}) {
  const { t } = useI18n();
  const connecting = liveState.status === "connecting";
  const stopping = liveState.status === "stopping";
  const modelName = liveState.model || "gemini-live-1";
  const isDuplex = liveState.isDuplex === true || modelName.includes("duplex");
  const pageLabel = formatPageLabel(liveState.pageTitle, liveState.pageUrl);

  return (
    <section
      className="wa-live-stage"
      aria-label={t("live.stageAria")}
      data-live-status={liveState.status}
    >
      <div className="wa-live-stage-card">
        <div className="wa-live-stage-head">
          <span
            className={`wa-live-stage-pill${connecting || stopping ? " is-connecting" : ""}`}
            role="status"
          >
            {connecting || stopping ? (
              <LoaderCircle size={13} className="wa-spin" aria-hidden="true" />
            ) : (
              <span className="wa-live-pulse-dot" aria-hidden="true" />
            )}
            <span>
              {connecting
                ? t("live.stageConnecting")
                : stopping
                  ? t("live.stageStopping")
                  : t("live.stageWatching")}
            </span>
          </span>
          <span className="wa-live-model-badge" title={modelName}>
            {modelName}
          </span>
        </div>

        {framePreviewUrl ? (
          <div className="wa-live-preview-wrap">
            <img className="wa-live-preview-img" src={framePreviewUrl} alt={t("live.previewAlt")} />
            <div className="wa-live-preview-overlay">
              <span className="wa-live-preview-tag">
                <Eye size={11} aria-hidden="true" />
                <span>{t("live.framesBadge", { count: liveState.framesSent })}</span>
              </span>
              <span className="wa-live-preview-tag">
                <ShieldCheck size={11} aria-hidden="true" />
                <span>{t("live.maskedBadge")}</span>
              </span>
            </div>
          </div>
        ) : (
          <div className="wa-live-preview-placeholder">
            <div className="wa-live-orb" aria-hidden="true">
              <Radio size={20} />
            </div>
            <div className="wa-live-preview-meta">
              {pageLabel ? <strong className="wa-live-page-title">{pageLabel}</strong> : null}
              <span>
                {liveState.framesSent > 0
                  ? t("live.framesBadge", { count: liveState.framesSent })
                  : connecting
                    ? t("live.connectingSub")
                    : t("live.waitingFrame")}
              </span>
            </div>
          </div>
        )}

        <p className="wa-live-stage-hint">
          {isDuplex
            ? micEnabled
              ? t("live.duplexHintMicOn")
              : t("live.duplexHintMicOff")
            : micEnabled
              ? t("live.live1HintMicOn")
              : t("live.live1HintMicOff")}
        </p>
      </div>
    </section>
  );
}

export function LiveTurnStreamFooter({
  liveState,
  pendingCommittedText,
}: {
  liveState: ManualLiveStateSnapshot;
  pendingCommittedText?: string | undefined;
}) {
  const { t } = useI18n();
  const userSpeech = liveState.liveUserTranscript?.trim() ?? "";
  const streamingText = liveState.streamingText?.trim() ?? "";
  const heldText = !streamingText ? (pendingCommittedText?.trim() ?? "") : "";
  const displayText = streamingText || heldText;
  const responding = liveState.turnPhase === "responding";
  const runningTool = liveState.turnPhase === "tool";

  if (!userSpeech && !displayText && !responding && !runningTool) {
    return null;
  }

  return (
    <div className="wa-live-stream-stack" role="status" aria-live="polite">
      {userSpeech ? (
        <div className="wa-live-stream-user">
          <Mic size={12} aria-hidden="true" />
          <span>{userSpeech}</span>
        </div>
      ) : null}
      {displayText ? (
        <div className="wa-live-stream-assistant">
          <p className="wa-live-stream-text">{displayText}</p>
        </div>
      ) : responding ? (
        <div className="wa-live-stream-thinking">
          <LoaderCircle size={13} className="wa-spin" aria-hidden="true" />
          <span>{t("live.responding")}</span>
        </div>
      ) : runningTool ? (
        <div className="wa-live-stream-thinking">
          <LoaderCircle size={13} className="wa-spin" aria-hidden="true" />
          <span>{t("live.toolRunning")}</span>
        </div>
      ) : null}
    </div>
  );
}

export function LiveComposerDock({
  liveState,
  micEnabled,
  micBusy,
  micLevel,
  micError,
  speakerMuted,
  sendingText,
  onSendText,
  onToggleMic,
  onToggleSpeaker,
  onStopLive,
  onDismissMicError,
  onRequestMicPermission,
}: {
  liveState: ManualLiveStateSnapshot;
  micEnabled: boolean;
  micBusy: boolean;
  micLevel: number;
  micError?: string | undefined;
  speakerMuted: boolean;
  sendingText: boolean;
  onSendText(text: string): Promise<boolean>;
  onToggleMic(): void;
  onToggleSpeaker(): void;
  onStopLive(): void;
  onDismissMicError(): void;
  onRequestMicPermission?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const connecting = liveState.status === "connecting";
  const stopping = liveState.status === "stopping";
  const active = liveState.status === "active";
  const modelName = liveState.model || "gemini-live-1";
  const isDuplex = liveState.isDuplex === true || modelName.includes("duplex");
  const supportsText = !isDuplex;
  const pageLabel = formatPageLabel(liveState.pageTitle, liveState.pageUrl);
  const canSend = active && supportsText && !sendingText && text.trim().length > 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    // Re-measure whenever controlled text changes (including reset after send).
    void text;
    el.style.height = "auto";
    el.style.height = `${Math.min(112, Math.max(36, el.scrollHeight))}px`;
  }, [text]);

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if (!trimmed || !canSend) return;
    const ok = await onSendText(trimmed);
    if (ok) {
      setText("");
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <section
      className="wa-live-dock"
      aria-label={t("live.dockAria")}
      data-live-status={liveState.status}
    >
      <div className="wa-live-dock-head">
        <span className="wa-live-dock-target" title={pageLabel || liveState.pageUrl || ""}>
          <span
            className={`wa-live-pulse-dot${connecting || stopping ? " is-connecting" : ""}`}
            aria-hidden="true"
          />
          <span className="wa-live-dock-page">
            {connecting ? t("live.barConnecting") : pageLabel || t("live.stageWatching")}
          </span>
        </span>
        <span className="wa-live-dock-meta">
          {liveState.framesSent > 0 ? (
            <span className="wa-live-dock-frames">
              {t("live.framesShort", { count: liveState.framesSent })}
            </span>
          ) : null}
          <span className="wa-live-model-badge is-compact" title={modelName}>
            {modelName}
          </span>
        </span>
      </div>

      {micError ? (
        <div className="wa-live-mic-error" role="alert">
          <span className="wa-live-mic-error-text">{micError}</span>
          <span className="wa-live-mic-error-actions">
            {onRequestMicPermission ? (
              <button
                type="button"
                className="wa-live-mic-error-grant"
                onClick={onRequestMicPermission}
              >
                {t("live.micPermissionGrantAction")}
              </button>
            ) : null}
            <button
              type="button"
              className="wa-live-mic-error-close"
              onClick={onDismissMicError}
              aria-label={t("common.close")}
            >
              ×
            </button>
          </span>
        </div>
      ) : null}

      {supportsText ? (
        <div className="wa-live-dock-input-row">
          <textarea
            ref={textareaRef}
            className="wa-live-dock-textarea"
            role="combobox"
            aria-expanded="false"
            aria-label={t("live.inputAria")}
            rows={1}
            value={text}
            disabled={!active || sendingText}
            placeholder={
              connecting
                ? t("live.placeholderConnecting")
                : micEnabled
                  ? t("live.placeholderActiveMicOn")
                  : t("live.dockPlaceholder")
            }
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
          <button
            type="button"
            className="wa-live-dock-send"
            aria-label={t("chat.send")}
            disabled={!canSend}
            onClick={() => void handleSubmit()}
          >
            {sendingText ? (
              <LoaderCircle size={15} className="wa-spin" aria-hidden="true" />
            ) : (
              <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
            )}
          </button>
        </div>
      ) : (
        <div className="wa-live-duplex-banner" role="status">
          <Radio size={14} aria-hidden="true" />
          <span>{micEnabled ? t("live.duplexDockListening") : t("live.duplexDockMuted")}</span>
        </div>
      )}

      <div className="wa-live-dock-controls">
        <button
          type="button"
          className={`wa-live-ctrl-btn${micEnabled ? " is-mic-on" : ""}`}
          style={
            micEnabled
              ? ({
                  "--wa-mic-level": Math.max(0.15, Math.min(1, micLevel)).toFixed(2),
                } as React.CSSProperties)
              : undefined
          }
          aria-pressed={micEnabled}
          aria-label={micEnabled ? t("live.micAriaOff") : t("live.micAriaOn")}
          title={micEnabled ? t("live.micAriaOff") : t("live.micAriaOn")}
          disabled={!active || micBusy || stopping}
          onClick={onToggleMic}
        >
          {micBusy ? (
            <LoaderCircle size={14} className="wa-spin" aria-hidden="true" />
          ) : micEnabled ? (
            <Mic size={14} aria-hidden="true" />
          ) : (
            <MicOff size={14} aria-hidden="true" />
          )}
          <span>{micEnabled ? t("live.micOn") : t("live.micOff")}</span>
        </button>

        <button
          type="button"
          className={`wa-live-ctrl-btn${speakerMuted ? " is-muted" : ""}`}
          aria-pressed={!speakerMuted}
          aria-label={speakerMuted ? t("live.speakerAriaUnmute") : t("live.speakerAriaMute")}
          title={speakerMuted ? t("live.speakerAriaUnmute") : t("live.speakerAriaMute")}
          disabled={stopping}
          onClick={onToggleSpeaker}
        >
          {speakerMuted ? (
            <VolumeX size={14} aria-hidden="true" />
          ) : (
            <Volume2 size={14} aria-hidden="true" />
          )}
          <span>{speakerMuted ? t("live.speakerMuted") : t("live.speakerOn")}</span>
        </button>

        <span className="wa-live-dock-spacer" aria-hidden="true" />

        <button type="button" className="wa-live-end-btn" disabled={stopping} onClick={onStopLive}>
          {stopping ? (
            <LoaderCircle size={13} className="wa-spin" aria-hidden="true" />
          ) : (
            <Square size={11} fill="currentColor" aria-hidden="true" />
          )}
          <span>{t("live.endButton")}</span>
        </button>
      </div>
    </section>
  );
}
