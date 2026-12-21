import type { DragEventHandler } from "react";
import { useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

function carriesFiles(types: readonly string[] | DOMStringList): boolean {
  return Array.from(types).includes("Files");
}

function attachmentErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return fallback;
}

export function useAttachmentDrop({
  onFiles,
  onFeedback,
}: {
  onFiles(files: File[]): Promise<void> | void;
  onFeedback(message?: string): void;
}) {
  const { t } = useI18n();
  const dragDepth = useRef(0);
  const [pending, setPending] = useState(0);
  const [dragging, setDragging] = useState(false);

  const onDragEnter: DragEventHandler<HTMLElement> = (event) => {
    if (!carriesFiles(event.dataTransfer.types)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragOver: DragEventHandler<HTMLElement> = (event) => {
    if (!carriesFiles(event.dataTransfer.types)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave: DragEventHandler<HTMLElement> = (event) => {
    if (!carriesFiles(event.dataTransfer.types)) return;
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop: DragEventHandler<HTMLElement> = (event) => {
    if (!carriesFiles(event.dataTransfer.types)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const selected = Array.from(event.dataTransfer.files);
    if (selected.length === 0) return;
    onFeedback();
    setPending((count) => count + 1);
    void Promise.resolve()
      .then(() => onFiles(selected))
      .catch((error: unknown) =>
        onFeedback(attachmentErrorMessage(error, t("composer.attachError"))),
      )
      .finally(() => setPending((count) => count - 1));
  };

  return {
    pending,
    dragging,
    handlers: { onDragEnter, onDragOver, onDragLeave, onDrop },
  };
}

export function AttachmentDropOverlay() {
  const { t } = useI18n();
  return (
    <div
      className="wa-attachment-drop-overlay"
      role="status"
      aria-label={t("attachments.dropAria")}
    >
      <strong>{t("attachments.dropTitle")}</strong>
      <span>{t("attachments.dropHint")}</span>
    </div>
  );
}
