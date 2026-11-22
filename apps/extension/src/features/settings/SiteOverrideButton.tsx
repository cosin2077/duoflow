import { type MouseEvent, type PointerEvent, useEffect, useRef } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useSettingsDesign } from "./SettingsDesign";

export function SiteOverrideButton({
  active,
  disabled = false,
  label,
  scopeKey,
  shifted = false,
  onActivationStart,
  onActivationCancel,
  onClick,
}: {
  active: boolean;
  disabled?: boolean;
  label: string;
  scopeKey?: string;
  shifted?: boolean;
  onActivationStart?(): void;
  onActivationCancel?(): void;
  onClick(): void;
}) {
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
  const releaseCleanupRef = useRef<(() => void) | undefined>(undefined);
  const cancelTimerRef = useRef<number | undefined>(undefined);
  const clearReleaseListeners = () => {
    releaseCleanupRef.current?.();
    releaseCleanupRef.current = undefined;
  };
  const clearCancelTimer = () => {
    if (cancelTimerRef.current === undefined) return;
    window.clearTimeout(cancelTimerRef.current);
    cancelTimerRef.current = undefined;
  };
  useEffect(() => () => {
    clearReleaseListeners();
    clearCancelTimer();
  });
  const beginActivation = (event: PointerEvent | MouseEvent) => {
    if (event.button > 0) return;
    if (event.type === "mousedown" && releaseCleanupRef.current !== undefined) {
      event.preventDefault();
      return;
    }
    clearReleaseListeners();
    clearCancelTimer();
    onActivationStart?.();
    const releaseEvents =
      event.type === "pointerdown" ? ["pointerup", "pointercancel"] : ["mouseup"];
    const finish = () => {
      clearReleaseListeners();
      cancelTimerRef.current = window.setTimeout(() => {
        cancelTimerRef.current = undefined;
        onActivationCancel?.();
      }, 0);
    };
    for (const type of releaseEvents) document.addEventListener(type, finish, true);
    releaseCleanupRef.current = () => {
      for (const type of releaseEvents) document.removeEventListener(type, finish, true);
    };
    event.preventDefault();
  };
  return (
    <button
      type="button"
      className={`wa-site-toggle${active ? " is-active" : ""}${shifted ? " is-shifted" : ""}`}
      data-site-key={scopeKey}
      aria-label={t("settings.siteOverride.aria", { label })}
      aria-pressed={active}
      disabled={disabled}
      data-tip={
        sidepanel
          ? undefined
          : active
            ? t("settings.siteOverride.activeTip")
            : t("settings.siteOverride.inactiveTip")
      }
      onPointerDown={beginActivation}
      onMouseDown={beginActivation}
      onClick={() => {
        clearReleaseListeners();
        clearCancelTimer();
        onClick();
      }}
    >
      {sidepanel ? (
        <span className="wa-set-scope-label">{t("settings.siteOverride.short")}</span>
      ) : (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
          <circle cx="12" cy="10" r="3" />
        </svg>
      )}
    </button>
  );
}
