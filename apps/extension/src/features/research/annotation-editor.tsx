import type { AnnotationColor } from "@duoflow/contracts";
import type { StaticMessageKey } from "@duoflow/i18n";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import type { ResearchPopoverPosition } from "./floating-position";
import { ResearchCardHeader, useResearchCardPosition } from "./research-card";

const swatches: { color: AnnotationColor; labelKey: StaticMessageKey }[] = [
  { color: "yellow", labelKey: "annotation.colorYellow" },
  { color: "green", labelKey: "annotation.colorGreen" },
  { color: "blue", labelKey: "annotation.colorBlue" },
  { color: "pink", labelKey: "annotation.colorPink" },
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
  const { t } = useI18n();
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
  const dialogRef = useManagedDialog<HTMLDivElement>(requestCancel, "textarea", {
    enabled: !confirmDiscard,
  });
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
      aria-label={t("annotation.editorAria")}
      style={cardStyle}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        className="wa-annotation-editor-body"
        aria-hidden={confirmDiscard || undefined}
        inert={confirmDiscard || undefined}
      >
        <ResearchCardHeader
          title={initialNote ? t("annotation.editTitle") : t("annotation.addTitle")}
          closeLabel={t("annotation.closeAria")}
          onClose={requestCancel}
        />
        <p className="wa-annotation-excerpt" title={text}>
          {text}
        </p>
        <label>
          <span className="wa-sr-only">{t("annotation.noteLabel")}</span>
          <textarea
            aria-label={t("annotation.noteLabel")}
            rows={2}
            value={note}
            disabled={saving}
            placeholder={
              requireNote
                ? t("annotation.notePlaceholderRequired")
                : t("annotation.notePlaceholderOptional")
            }
            onChange={(event) => {
              setNote(event.currentTarget.value);
              setNoteError(undefined);
            }}
          />
        </label>
        {noteError ? <p role="alert">{noteError}</p> : null}
        <div
          className="wa-annotation-swatches"
          role="radiogroup"
          aria-label={t("annotation.colorGroupAria")}
        >
          {swatches.map((swatch) => (
            <input
              key={swatch.color}
              type="radio"
              name="annotation-color"
              aria-label={t(swatch.labelKey)}
              checked={color === swatch.color}
              disabled={saving}
              className={`wa-swatch wa-swatch-${swatch.color}`}
              onChange={() => setColor(swatch.color)}
            />
          ))}
        </div>
        <div className="wa-annotation-actions">
          <button
            type="button"
            aria-label={t("annotation.cancelAria")}
            disabled={saving}
            onClick={requestCancel}
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            aria-label={t("annotation.saveAria")}
            className="is-primary"
            disabled={saving}
            onClick={() => {
              if (requireNote && !note.trim()) {
                setNoteError(t("annotation.noteRequiredError"));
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
