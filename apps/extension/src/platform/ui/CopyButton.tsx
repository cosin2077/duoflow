import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/I18nContext";

export type CopyStatus = "idle" | "copied" | "failed";

export async function copyPlainText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below when Clipboard API is blocked in an extension or iframe context.
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.append(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

export function useCopyToClipboard(resetMs = 1500) {
  const [status, setStatus] = useState<CopyStatus>("idle");
  const timerRef = useRef<number | undefined>(undefined);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      const ok = await copyPlainText(text);
      if (unmountedRef.current) return ok;
      setStatus(ok ? "copied" : "failed");
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = undefined;
        if (!unmountedRef.current) setStatus("idle");
      }, resetMs);
      return ok;
    },
    [resetMs],
  );

  return { status, copied: status === "copied", failed: status === "failed", copy };
}

export function CopyButton({
  text,
  label,
  copiedLabel,
  failedLabel,
  iconSize = 14,
  showLabel = false,
  className,
  onCopied,
}: {
  text: string;
  label?: string;
  copiedLabel?: string;
  failedLabel?: string;
  iconSize?: 12 | 14 | 16;
  showLabel?: boolean;
  className?: string;
  onCopied?: (ok: boolean) => void;
}) {
  const { t } = useI18n();
  const { status, copied, copy } = useCopyToClipboard();
  const idleText = label ?? t("ui.copy.copy");
  const doneText = copiedLabel ?? t("ui.copy.copied");
  const failText = failedLabel ?? t("ui.copy.failed");
  const currentLabel = status === "copied" ? doneText : status === "failed" ? failText : idleText;

  return (
    <button
      type="button"
      className={className ?? (showLabel ? "wa-ui-btn is-sm is-ghost" : "wa-ui-icon-btn is-sm")}
      aria-label={currentLabel}
      data-tip={showLabel ? undefined : currentLabel}
      onClick={() => {
        void copy(text).then((ok) => onCopied?.(ok));
      }}
    >
      {copied ? (
        <Check size={iconSize} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Copy size={iconSize} strokeWidth={1.75} aria-hidden="true" />
      )}
      {showLabel ? <span>{currentLabel}</span> : null}
    </button>
  );
}
