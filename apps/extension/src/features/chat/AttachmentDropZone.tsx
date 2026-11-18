import type { DragEventHandler } from "react";
import { useRef, useState } from "react";

function carriesFiles(types: readonly string[] | DOMStringList): boolean {
  return Array.from(types).includes("Files");
}

function attachmentErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "无法添加附件";
}

export function useAttachmentDrop({
  onFiles,
  onFeedback,
}: {
  onFiles(files: File[]): Promise<void> | void;
  onFeedback(message?: string): void;
}) {
  const dragDepth = useRef(0);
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
    void Promise.resolve()
      .then(() => onFiles(selected))
      .catch((error: unknown) => onFeedback(attachmentErrorMessage(error)));
  };

  return {
    dragging,
    handlers: { onDragEnter, onDragOver, onDragLeave, onDrop },
  };
}

export function AttachmentDropOverlay() {
  return (
    <div className="wa-attachment-drop-overlay" role="status" aria-label="拖放附件">
      <strong>松开以添加附件</strong>
      <span>任意文件 · 最多 20 个 · 单个不超过 30 MiB · 总计不超过 50 MiB</span>
    </div>
  );
}
