import { CheckCircle2, LoaderCircle, Mic, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

export const MIC_PERMISSION_GRANTED_MESSAGE = "duoflow.mic.permission.granted";

type GrantPhase = "requesting" | "granted" | "denied";

export function MicPermissionView() {
  const { t } = useI18n();
  const [phase, setPhase] = useState<GrantPhase>("requesting");
  const [errorDetail, setErrorDetail] = useState<string | undefined>();

  const requestPermission = useCallback(async () => {
    setPhase("requesting");
    setErrorDetail(undefined);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(t("live.micPermissionUnsupported"));
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) {
        track.stop();
      }
      setPhase("granted");
      if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
        void chrome.runtime
          .sendMessage({ type: MIC_PERMISSION_GRANTED_MESSAGE })
          .catch(() => undefined);
      }
      window.setTimeout(() => {
        window.close();
      }, 320);
    } catch (cause) {
      setPhase("denied");
      const raw = cause instanceof Error ? cause.message : String(cause);
      setErrorDetail(
        /denied|notallowed|dismissed|permission/iu.test(raw) ? t("live.micPermissionDenied") : raw,
      );
    }
  }, [t]);

  useEffect(() => {
    void requestPermission();
  }, [requestPermission]);

  return (
    <main className="wa-mic-perm-shell">
      <section className="wa-mic-perm-card" aria-live="polite">
        <div
          className={`wa-mic-perm-icon${
            phase === "granted" ? " is-granted" : phase === "denied" ? " is-denied" : ""
          }`}
          aria-hidden="true"
        >
          {phase === "requesting" ? (
            <LoaderCircle size={22} className="wa-spin" />
          ) : phase === "granted" ? (
            <CheckCircle2 size={22} />
          ) : (
            <ShieldAlert size={22} />
          )}
        </div>
        <h1 className="wa-mic-perm-title">{t("live.micPermissionWindowTitle")}</h1>
        <p className="wa-mic-perm-desc">
          {phase === "granted"
            ? t("live.micPermissionGrantedReturning")
            : phase === "denied"
              ? (errorDetail ?? t("live.micPermissionDenied"))
              : t("live.micPermissionWindowDesc")}
        </p>
        <div className="wa-mic-perm-actions">
          {phase !== "granted" ? (
            <button
              type="button"
              className="wa-mic-perm-primary"
              disabled={phase === "requesting"}
              onClick={() => void requestPermission()}
            >
              <Mic size={14} aria-hidden="true" />
              <span>{t("live.micPermissionRetry")}</span>
            </button>
          ) : null}
          <button type="button" className="wa-mic-perm-secondary" onClick={() => window.close()}>
            {t("common.close")}
          </button>
        </div>
      </section>
    </main>
  );
}
