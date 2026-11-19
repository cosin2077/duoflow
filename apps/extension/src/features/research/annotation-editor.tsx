import type { AnnotationColor } from "@web-assist/contracts";
import { useState } from "react";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import type { ResearchPopoverPosition } from "./floating-position";
import { ResearchCardHeader, useResearchCardPosition } from "./research-card";

const swatches: { color: AnnotationColor; label: string }[] = [
  { color: "yellow", label: "黄色批注" },
  { color: "pink", label: "粉色批注" },
  { color: "blue", label: "蓝色批注" },
  { color: "green", label: "绿色批注" },
];

export function AnnotationEditor({
  text,
  position,
  anchorRange,
  initialColor = "yellow",
  initialNote = "",
  requireNote = false,
  onSave,
  onCancel,
}: {
  text: string;
  position: ResearchPopoverPosition;
  anchorRange?: Range;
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
  const cardStyle = useResearchCardPosition(dialogRef, position, anchorRange);
  const confirmRef = useManagedDialog<HTMLDivElement>(
    () => setConfirmDiscard(false),
    "[data-discard-cancel]",
    { enabled: confirmDiscard },
  );
  return (
    <div
      ref={dialogRef}
      className="wa-research-card wa-annotation-editor"
      role="dialog"
      aria-modal="true"
      aria-label="编辑批注"
      style={cardStyle}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <ResearchCardHeader
        title={initialNote ? "编辑注释" : "添加注释"}
        closeLabel="关闭批注"
        onClose={requestCancel}
      />
      <p className="wa-annotation-excerpt" title={text}>
        {text}
      </p>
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
      <div className="wa-annotation-actions">
        <button type="button" aria-label="取消批注" disabled={saving} onClick={requestCancel}>
          取消
        </button>
        <button
          type="button"
          aria-label="保存批注"
          className="is-primary"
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
          {saving ? "保存中…" : "保存"}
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
