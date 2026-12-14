import { X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useI18n } from "../i18n/I18nContext";
import { IconButton } from "./Button";

export type NoticeTone = "neutral" | "info" | "success" | "warning" | "danger";

const DEFAULT_AUTO_DISMISS_MS = 8_000;

export interface InlineNoticeState {
  text: string;
  scope?: string;
}

export function useInlineNotice(scope?: string) {
  const [notice, setNotice] = useState<InlineNoticeState | null>(null);
  const show = useCallback(
    (text: string) => {
      setNotice(scope === undefined ? { text } : { text, scope });
    },
    [scope],
  );
  const clear = useCallback(() => setNotice(null), []);
  const visible =
    notice && (notice.scope === undefined || notice.scope === scope) ? notice.text : "";
  return { notice: visible, show, clear };
}

export function Notice({
  tone = "neutral",
  role,
  dismissible = false,
  autoDismissMs,
  onDismiss,
  actions,
  className,
  children,
}: {
  tone?: NoticeTone;
  role?: "status" | "alert";
  dismissible?: boolean;
  autoDismissMs?: number | undefined;
  onDismiss?: (() => void) | undefined;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!onDismiss || !autoDismissMs || autoDismissMs <= 0 || paused) return;
    const timer = window.setTimeout(onDismiss, autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [autoDismissMs, onDismiss, paused]);

  const resolvedRole = role ?? (tone === "danger" || tone === "warning" ? "alert" : "status");
  const classes = ["wa-ui-notice", tone !== "neutral" ? `is-${tone}` : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: pointer/focus pause auto-dismiss timer without turning the live notice into a button.
    <div
      className={classes}
      role={resolvedRole}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="wa-ui-notice-body">{children}</div>
      {actions || (dismissible && onDismiss) ? (
        <div className="wa-ui-notice-actions">
          {actions}
          {dismissible && onDismiss ? (
            <IconButton size="sm" aria-label={t("ui.toast.close")} onClick={onDismiss}>
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const INLINE_NOTICE_AUTO_DISMISS_MS = DEFAULT_AUTO_DISMISS_MS;
