import { CheckCircle2, ExternalLink, LoaderCircle, Mic, Settings, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

export const MIC_PERMISSION_GRANTED_MESSAGE = "duoflow.mic.permission.granted";

export type MicFailureKind =
  | "blocked_browser"
  | "blocked_system"
  | "dismissed"
  | "not_found"
  | "device_busy"
  | "unsupported"
  | "unknown";

type GrantPhase = "checking" | "ready" | "requesting" | "granted" | "error";

export async function queryMicrophonePermissionState(): Promise<PermissionState | "unknown"> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) {
    return "unknown";
  }
  try {
    const status = await navigator.permissions.query({
      name: "microphone" as PermissionName,
    });
    return status.state;
  } catch {
    return "unknown";
  }
}

export function classifyMicrophoneError(
  cause: unknown,
  permissionState: PermissionState | "unknown",
): { kind: MicFailureKind; rawMessage: string } {
  const errName = cause instanceof Error ? cause.name : "";
  const rawMessage = cause instanceof Error ? cause.message : String(cause);
  const combined = `${errName} ${rawMessage}`.toLowerCase();

  if (/notfounderror|devicesnotfound|requested device not found|no.*microphone/iu.test(combined)) {
    return { kind: "not_found", rawMessage };
  }
  if (/notreadableerror|trackstarterror|could not start audio|device in use/iu.test(combined)) {
    return { kind: "device_busy", rawMessage };
  }
  if (
    /denied by system|system permission|os permission/iu.test(combined) ||
    (permissionState === "granted" && /notallowed|permission|denied/iu.test(combined))
  ) {
    return { kind: "blocked_system", rawMessage };
  }
  if (permissionState === "denied") {
    return { kind: "blocked_browser", rawMessage };
  }
  if (/dismissed/iu.test(combined)) {
    return { kind: "dismissed", rawMessage };
  }
  if (/notallowed|permission|denied/iu.test(combined)) {
    return { kind: "blocked_browser", rawMessage };
  }
  return { kind: "unknown", rawMessage };
}

export function buildExtensionMicSettingsUrl(): string {
  const extensionId = typeof chrome !== "undefined" && chrome.runtime?.id ? chrome.runtime.id : "";
  if (extensionId) {
    return `chrome://settings/content/siteDetails?site=${encodeURIComponent(
      `chrome-extension://${extensionId}`,
    )}`;
  }
  return "chrome://settings/content/microphone";
}

export function MicPermissionView() {
  const { t } = useI18n();
  const [phase, setPhase] = useState<GrantPhase>("checking");
  const [failureKind, setFailureKind] = useState<MicFailureKind | undefined>();
  const [rawError, setRawError] = useState<string | undefined>();
  const requestingRef = useRef(false);

  const notifyGrantedAndClose = useCallback(() => {
    setPhase("granted");
    setFailureKind(undefined);
    setRawError(undefined);
    if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
      void chrome.runtime
        .sendMessage({ type: MIC_PERMISSION_GRANTED_MESSAGE })
        .catch(() => undefined);
    }
    window.setTimeout(() => {
      window.close();
    }, 360);
  }, []);

  const requestPermission = useCallback(async () => {
    if (requestingRef.current) return;
    requestingRef.current = true;
    setPhase("requesting");
    setFailureKind(undefined);
    setRawError(undefined);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setPhase("error");
        setFailureKind("unsupported");
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) {
        track.stop();
      }
      notifyGrantedAndClose();
    } catch (cause) {
      const latestPerm = await queryMicrophonePermissionState();
      const classified = classifyMicrophoneError(cause, latestPerm);
      setPhase("error");
      setFailureKind(classified.kind);
      setRawError(classified.rawMessage);
    } finally {
      requestingRef.current = false;
    }
  }, [notifyGrantedAndClose]);

  const syncPermissionState = useCallback(async () => {
    if (requestingRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhase("error");
      setFailureKind("unsupported");
      return;
    }
    const state = await queryMicrophonePermissionState();
    if (state === "granted") {
      await requestPermission();
      return;
    }
    if (state === "denied") {
      setPhase("error");
      setFailureKind("blocked_browser");
      setRawError(undefined);
      return;
    }
    setPhase("ready");
    setFailureKind(undefined);
    setRawError(undefined);
  }, [requestPermission]);

  useEffect(() => {
    let active = true;
    let statusObj: PermissionStatus | undefined;

    const handleChange = () => {
      if (!active) return;
      void syncPermissionState();
    };

    void (async () => {
      if (typeof navigator !== "undefined" && navigator.permissions?.query) {
        try {
          statusObj = await navigator.permissions.query({
            name: "microphone" as PermissionName,
          });
          if (!active) return;
          statusObj.addEventListener("change", handleChange);
        } catch {
          // Permissions API unsupported; fall back to ready state.
        }
      }
      if (active) {
        await syncPermissionState();
      }
    })();

    const handleReturnFocus = () => {
      if (document.visibilityState === "visible") {
        void syncPermissionState();
      }
    };
    window.addEventListener("focus", handleReturnFocus);
    document.addEventListener("visibilitychange", handleReturnFocus);

    return () => {
      active = false;
      statusObj?.removeEventListener("change", handleChange);
      window.removeEventListener("focus", handleReturnFocus);
      document.removeEventListener("visibilitychange", handleReturnFocus);
    };
  }, [syncPermissionState]);

  const openChromeSiteSettings = useCallback(() => {
    const settingsUrl = buildExtensionMicSettingsUrl();
    if (typeof chrome !== "undefined" && chrome.tabs?.create) {
      void chrome.tabs.create({ url: settingsUrl, active: true }).catch(() => {
        void chrome.tabs
          ?.create?.({ url: "chrome://settings/content/microphone", active: true })
          .catch(() => undefined);
      });
    }
  }, []);

  const descriptionText = (() => {
    if (phase === "checking") return t("live.micPermissionChecking");
    if (phase === "granted") return t("live.micPermissionGrantedReturning");
    if (phase === "ready" || phase === "requesting") return t("live.micPermissionWindowDesc");
    switch (failureKind) {
      case "blocked_browser":
        return t("live.micPermissionBlockedInChrome");
      case "blocked_system":
        return t("live.micPermissionBlockedBySystem");
      case "dismissed":
        return t("live.micPermissionDismissed");
      case "not_found":
        return t("live.micPermissionNotFound");
      case "device_busy":
        return t("live.micPermissionDeviceBusy");
      case "unsupported":
        return t("live.micPermissionUnsupported");
      default:
        return rawError || t("live.micPermissionDenied");
    }
  })();

  const isError = phase === "error";
  const isBusy = phase === "checking" || phase === "requesting";
  const isBrowserBlocked = isError && failureKind === "blocked_browser";
  const canOpenSettings = typeof chrome !== "undefined" && Boolean(chrome.tabs?.create);

  return (
    <main className="wa-mic-perm-shell">
      <section className="wa-mic-perm-card" aria-live="polite">
        <div
          className={`wa-mic-perm-icon${
            phase === "granted" ? " is-granted" : isError ? " is-denied" : ""
          }`}
          aria-hidden="true"
        >
          {isBusy ? (
            <LoaderCircle size={22} className="wa-spin" />
          ) : phase === "granted" ? (
            <CheckCircle2 size={22} />
          ) : isError ? (
            <ShieldAlert size={22} />
          ) : (
            <Mic size={22} />
          )}
        </div>
        <h1 className="wa-mic-perm-title">{t("live.micPermissionWindowTitle")}</h1>
        <p className="wa-mic-perm-desc">{descriptionText}</p>
        <div className="wa-mic-perm-actions">
          {phase !== "granted" ? (
            isBrowserBlocked && canOpenSettings ? (
              <>
                <button
                  type="button"
                  className="wa-mic-perm-primary"
                  onClick={openChromeSiteSettings}
                >
                  <Settings size={14} aria-hidden="true" />
                  <span>{t("live.micPermissionOpenSiteSettings")}</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="wa-mic-perm-secondary"
                  onClick={() => void requestPermission()}
                >
                  <Mic size={14} aria-hidden="true" />
                  <span>{t("live.micPermissionRetry")}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="wa-mic-perm-primary"
                disabled={isBusy || failureKind === "unsupported"}
                onClick={() => void requestPermission()}
              >
                <Mic size={14} aria-hidden="true" />
                <span>{t("live.micPermissionRetry")}</span>
              </button>
            )
          ) : null}
          <button type="button" className="wa-mic-perm-secondary" onClick={() => window.close()}>
            {t("common.close")}
          </button>
        </div>
      </section>
    </main>
  );
}
