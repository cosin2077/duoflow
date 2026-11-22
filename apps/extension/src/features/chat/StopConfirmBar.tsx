import { TriangleAlert } from "lucide-react";
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";

export function useStopConfirmation({
  running,
  inputRef,
  onConfirm,
}: {
  running: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onConfirm(): Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  const confirming = useRef(false);
  const cancel = useCallback(() => {
    setOpen(false);
    const input = inputRef.current;
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [inputRef]);
  useEffect(() => {
    if (open && !running) cancel();
  }, [open, running, cancel]);
  return {
    open,
    request: () => {
      if (running && !confirming.current) setOpen(true);
    },
    cancel,
    confirm: async () => {
      if (confirming.current || !running) return;
      confirming.current = true;
      // The click commits the decision. Remove the cancellable bar before awaiting storage,
      // so Escape during a slow draft write cannot appear to cancel an accepted stop.
      setOpen(false);
      try {
        await onConfirm();
        cancel();
      } finally {
        confirming.current = false;
      }
    },
  };
}

export function StopConfirmBar({
  inputRef,
  onCancel,
  onConfirm,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const bar = useManagedDialog<HTMLDivElement>(onCancel, "[data-stop-confirm]", {
    modal: false,
    trigger: inputRef.current,
  });
  useEffect(() => {
    const node = bar.current;
    if (!node) return;
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(node)) onCancel();
    };
    node.ownerDocument.addEventListener("pointerdown", outside, true);
    return () => node.ownerDocument.removeEventListener("pointerdown", outside, true);
  }, [bar, onCancel]);
  return (
    <div
      ref={bar}
      className="wa-stop-confirm"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
      <div className="wa-stop-confirm-text">
        <strong id={titleId}>{t("stopConfirm.title")}</strong>
        <span id={descriptionId}>{t("stopConfirm.description")}</span>
      </div>
      <div className="wa-stop-confirm-actions">
        <button type="button" onClick={onCancel}>
          {t("stopConfirm.continue")}
        </button>
        <button type="button" className="is-danger" data-stop-confirm onClick={onConfirm}>
          {t("stopConfirm.confirm")}
        </button>
      </div>
    </div>
  );
}
