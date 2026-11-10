import type { AnnotationColor } from "@web-assist/contracts";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import type { ResearchPopoverPosition } from "./floating-position";

const swatches: { color: AnnotationColor; label: string }[] = [
  { color: "yellow", label: "黄色批注" },
  { color: "pink", label: "粉色批注" },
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
  onSave(value: { color: AnnotationColor; note?: string }): void | Promise<void>;
  onCancel(): void;
}) {
  const [color, setColor] = useState<AnnotationColor>(initialColor);
  const [note, setNote] = useState(initialNote);
  const [noteError, setNoteError] = useState<string>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const requestCancel = () => {
    if (saving) return;
    if (note !== initialNote || color !== initialColor) {
      setConfirmDiscard(true);
      return;
    }
    onCancel();
  };
  const dialogRef = useManagedDialog<HTMLDivElement>(requestCancel, "textarea");
  const confirmRef = useManagedDialog<HTMLDivElement>(
    () => setConfirmDiscard(false),
    "[data-discard-cancel]",
    { enabled: confirmDiscard },
  );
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
            disabled={saving}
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
          disabled={saving}
          placeholder={requireNote ? "请输入注释" : "备注（可选）"}
          onChange={(event) => {
            setNote(event.currentTarget.value);
            setNoteError(undefined);
          }}
        />
      </label>
      {noteError ? <p role="alert">{noteError}</p> : null}
      <div className="wa-annotation-actions">
        <button
          type="button"
          aria-label="取消批注"
          data-tip="取消"
          disabled={saving}
          onClick={requestCancel}
        >
          <X aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label="保存批注"
          data-tip={saving ? "保存中" : "保存"}
          disabled={saving}
          onClick={() => {
            if (requireNote && !note.trim()) {
              setNoteError("注释内容不能为空");
              return;
            }
            setSaving(true);
            void Promise.resolve()
              .then(() => onSave({ color, ...(note.trim() ? { note: note.trim() } : {}) }))
              .catch(() => undefined)
              .finally(() => setSaving(false));
          }}
        >
          {saving ? "保存中…" : <Check aria-hidden="true" size={16} />}
        </button>
      </div>
      {confirmDiscard ? (
        <div className="wa-annotation-discard-backdrop" role="presentation">
          <div
            ref={confirmRef}
            className="wa-annotation-discard-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-label="放弃注释修改"
            aria-describedby="wa-annotation-discard-message"
          >
            <p id="wa-annotation-discard-message">放弃尚未保存的注释修改？</p>
            <div className="wa-annotation-discard-actions">
              <button type="button" data-discard-cancel onClick={() => setConfirmDiscard(false)}>
                继续编辑
              </button>
              <button type="button" className="is-danger" onClick={onCancel}>
                放弃修改
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
