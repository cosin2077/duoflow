import { TriangleAlert } from "lucide-react";
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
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
        <strong id={titleId}>停止当前任务？</strong>
        <span id={descriptionId}>已生成的内容会保留</span>
      </div>
      <div className="wa-stop-confirm-actions">
        <button type="button" onClick={onCancel}>
          继续运行
        </button>
        <button type="button" className="is-danger" data-stop-confirm onClick={onConfirm}>
          确认停止
        </button>
      </div>
    </div>
  );
}
