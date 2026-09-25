import type { AnnotationColor } from "@web-assist/contracts";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import type { ResearchPopoverPosition } from "./floating-position";

const swatches: { color: AnnotationColor; label: string }[] = [
  { color: "yellow", label: "黄色批注" },
  { color: "pink", label: "粉色批注" },
  { color: "red", label: "红色批注" },
  { color: "blue", label: "蓝色批注" },
  { color: "green", label: "绿色批注" },
];

export function AnnotationEditor({
  text,
  position,
  initialColor = "yellow",
  initialNote = "",
  requireNote = false,
  onSave,
  onCancel,
}: {
  text: string;
  position: ResearchPopoverPosition;
  initialColor?: AnnotationColor;
  initialNote?: string;
  requireNote?: boolean;
  onSave(value: { color: AnnotationColor; note?: string }): void;
  onCancel(): void;
}) {
  const [color, setColor] = useState<AnnotationColor>(initialColor);
  const [note, setNote] = useState(initialNote);
  const [noteError, setNoteError] = useState<string>();
  const dialogRef = useManagedDialog<HTMLDivElement>(onCancel, "textarea");
  return (
    <div
      ref={dialogRef}
      className={`wa-annotation-editor is-${position.placement}`}
      role="dialog"
      aria-modal="true"
      aria-label="编辑批注"
      style={{ left: position.x, top: position.y }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <p title={text}>{text}</p>
      <div className="wa-annotation-swatches" role="radiogroup" aria-label="批注颜色">
        {swatches.map((swatch) => (
          <input
            key={swatch.color}
            type="radio"
            name="annotation-color"
            aria-label={swatch.label}
            checked={color === swatch.color}
            className={`wa-swatch wa-swatch-${swatch.color}`}
            onChange={() => setColor(swatch.color)}
          />
        ))}
      </div>
      <label>
        <span className="wa-sr-only">批注备注</span>
        <textarea
          aria-label="批注备注"
          rows={2}
          value={note}
          placeholder="备注（可选）"
          onChange={(event) => {
            setNote(event.currentTarget.value);
            setNoteError(undefined);
          }}
        />
      </label>
      {noteError ? <p role="alert">{noteError}</p> : null}
      <div className="wa-annotation-actions">
        <button type="button" aria-label="取消批注" title="取消" onClick={onCancel}>
          <X aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label="保存批注"
          title="保存"
          onClick={() => {
            if (requireNote && !note.trim()) {
              setNoteError("注释内容不能为空");
              return;
            }
            onSave({ color, ...(note.trim() ? { note: note.trim() } : {}) });
          }}
        >
          <Check aria-hidden="true" size={16} />
        </button>
      </div>
    </div>
  );
}
