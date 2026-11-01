import type { AnnotationColor, AnnotationRecord } from "@web-assist/contracts";
import { Save, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Select } from "../../platform/ui/Select";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";

// "red" 从 V3 存储里就没有槽位，选中它只会被写入端拒绝；不在这里暴露一个永远用不了的颜色。
const colors: AnnotationColor[] = ["yellow", "pink", "blue", "green"];

export function AnnotationManager({
  annotations,
  initialAnnotationId,
  onUpdate,
  onDelete,
  onClose,
}: {
  annotations: readonly AnnotationRecord[];
  initialAnnotationId?: AnnotationRecord["id"];
  onUpdate(id: AnnotationRecord["id"], input: { color: AnnotationColor; note?: string }): void;
  onDelete(id: AnnotationRecord["id"]): void;
  onClose(): void;
}) {
  const initialAnnotation = annotations.find(({ id }) => id === initialAnnotationId);
  const [editing, setEditing] = useState<AnnotationRecord | undefined>(initialAnnotation);
  const [color, setColor] = useState<AnnotationColor>(initialAnnotation?.color ?? "yellow");
  const [note, setNote] = useState(initialAnnotation?.note ?? "");
  const dialogRef = useManagedDialog<HTMLElement>(onClose, '[aria-label="关闭批注管理"]');
  return (
    <section
      ref={dialogRef}
      className="wa-annotation-manager"
      role="dialog"
      aria-modal="true"
      aria-label="管理批注"
    >
      <header>
        <strong>页面批注</strong>
        <button type="button" aria-label="关闭批注管理" onClick={onClose}>
          <X aria-hidden="true" size={16} />
        </button>
      </header>
      {annotations.length === 0 ? <p>当前页面暂无批注</p> : null}
      <ol>
        {annotations.map((annotation) => (
          <li key={annotation.id}>
            <button
              type="button"
              className="wa-annotation-summary"
              onClick={() => {
                setEditing(annotation);
                setColor(annotation.color);
                setNote(annotation.note ?? "");
              }}
            >
              <span className={`wa-annotation-dot is-${annotation.color}`} />
              <span>{annotation.anchor.exact}</span>
              <small>{annotation.note || "无备注"}</small>
            </button>
            <button
              type="button"
              aria-label={`删除批注 ${annotation.anchor.exact}`}
              onClick={() => onDelete(annotation.id)}
            >
              <Trash2 aria-hidden="true" size={14} />
            </button>
          </li>
        ))}
      </ol>
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onUpdate(editing.id, { color, ...(note.trim() ? { note: note.trim() } : {}) });
            setEditing(undefined);
          }}
        >
          <label htmlFor="wa-annotation-color">
            颜色
            <Select
              id="wa-annotation-color"
              aria-label="编辑批注颜色"
              value={color}
              onChange={(value) => setColor(value as AnnotationColor)}
            >
              {colors.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </Select>
          </label>
          <label>
            备注
            <textarea
              aria-label="编辑批注备注"
              value={note}
              onChange={(event) => setNote(event.currentTarget.value)}
            />
          </label>
          <button type="submit">
            <Save aria-hidden="true" size={14} />
            保存批注修改
          </button>
        </form>
      ) : null}
    </section>
  );
}
