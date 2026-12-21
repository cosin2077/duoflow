import {
  DEFAULT_STARTER_TEMPLATES,
  type StarterTemplate,
  StarterTemplatesSchema,
} from "@duoflow/contracts";
import { ArrowLeft, GripVertical, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { AlertDialog } from "../../platform/ui";
import { useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import {
  type EditableStarterTemplate,
  fromEditableStarterTemplate,
  starterTemplateVisual,
  toEditableStarterTemplate,
} from "./starter-template-visual";

type DraftTemplate = EditableStarterTemplate & { id: number };

export function StarterTemplatesDialog({
  templates,
  onSave,
  onClose,
}: {
  templates: readonly StarterTemplate[];
  onSave(templates: StarterTemplate[]): Promise<void>;
  onClose(): void;
}) {
  const { t } = useI18n();
  const root = useUiRoot();
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const dialog = useManagedDialog<HTMLFormElement>(onClose, "[data-starter-first]", {
    enabled: !confirmResetOpen,
  });
  const nextId = useRef(templates.length);
  const nameInput = useRef<HTMLInputElement>(null);
  const rows = useRef(new Map<number, HTMLButtonElement>());
  const returnFocusId = useRef<number | undefined>(undefined);
  const dragging = useRef<
    | {
        id: number;
        pointerId: number;
        startX: number;
        startY: number;
        active: boolean;
      }
    | undefined
  >(undefined);
  const [draft, setDraft] = useState<DraftTemplate[]>(() =>
    templates.map((item, id) => ({ ...toEditableStarterTemplate(item, id, t), id })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedId, setSelectedId] = useState<number>();
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (selectedId !== undefined) nameInput.current?.focus({ preventScroll: true });
    else if (returnFocusId.current !== undefined) {
      (rows.current.get(returnFocusId.current) ?? rows.current.values().next().value)?.focus({
        preventScroll: true,
      });
      returnFocusId.current = undefined;
    }
  }, [selectedId]);

  const update = (index: number, key: keyof StarterTemplate, value: string) => {
    setDraft((current) =>
      current.map((item, i) => (i === index ? { ...item, [key]: value } : item)),
    );
    setError(undefined);
  };

  const moveTemplate = (id: number, offset: number) => {
    const from = draft.findIndex((item) => item.id === id);
    const item = draft[from];
    const to = Math.max(0, Math.min(draft.length - 1, from + offset));
    if (!item || from === to) return;
    setAnnouncement(
      t("starter.dialog.movedAnnouncement", {
        name: item.label || t("starter.dialog.unnamed"),
        position: to + 1,
      }),
    );
    setDraft((current) => {
      const currentFrom = current.findIndex((entry) => entry.id === id);
      const currentTo = Math.max(0, Math.min(current.length - 1, currentFrom + offset));
      if (currentFrom < 0 || currentFrom === currentTo) return current;
      const next = [...current];
      const [moving] = next.splice(currentFrom, 1);
      if (!moving) return current;
      next.splice(currentTo, 0, moving);
      return next;
    });
  };

  const reorderBefore = (id: number, targetId: number) => {
    if (id === targetId) return;
    const from = draft.findIndex((item) => item.id === id);
    const target = draft.findIndex((item) => item.id === targetId);
    const item = draft[from];
    if (!item || target < 0) return;
    const destination = Math.min(draft.length - 1, target);
    setAnnouncement(
      t("starter.dialog.movedAnnouncement", {
        name: item.label || t("starter.dialog.unnamed"),
        position: destination + 1,
      }),
    );
    setDraft((current) => {
      const currentFrom = current.findIndex((entry) => entry.id === id);
      const currentTarget = current.findIndex((entry) => entry.id === targetId);
      if (currentFrom < 0 || currentTarget < 0) return current;
      const next = [...current];
      const [moving] = next.splice(currentFrom, 1);
      if (!moving) return current;
      next.splice(Math.min(next.length, currentTarget), 0, moving);
      return next;
    });
  };

  return createPortal(
    <div className="wa-confirm-backdrop wa-starter-backdrop" role="presentation">
      <form
        ref={dialog}
        className="wa-starter-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("starter.settings.title")}
        onPointerMove={(event) => {
          const moving = dragging.current;
          if (!moving || moving.pointerId !== event.pointerId || (event.buttons & 1) === 0) return;
          if (!moving.active) {
            moving.active =
              Math.hypot(event.clientX - moving.startX, event.clientY - moving.startY) >= 6;
            if (!moving.active) return;
          }
          const rootNode = event.currentTarget.getRootNode();
          const hit =
            rootNode instanceof ShadowRoot
              ? rootNode.elementFromPoint(event.clientX, event.clientY)
              : event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY);
          const target = hit?.closest<HTMLElement>(".wa-starter-item");
          const targetIdValue = target?.dataset.templateId;
          const targetId = Number(targetIdValue);
          if (targetIdValue !== undefined && Number.isFinite(targetId) && targetId !== moving.id) {
            reorderBefore(moving.id, targetId);
          }
        }}
        onPointerUp={() => {
          dragging.current = undefined;
        }}
        onPointerCancel={() => {
          dragging.current = undefined;
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (saving) return;
          if (draft.some((item) => item.prompt.length > 4000)) {
            setError(t("starter.dialog.promptTooLong"));
            return;
          }
          const result = StarterTemplatesSchema.safeParse(draft.map(fromEditableStarterTemplate));
          if (!result.success) {
            setError(t("starter.dialog.validationError"));
            return;
          }
          setSaving(true);
          setError(undefined);
          void onSave(result.data)
            .then(onClose)
            .catch(() => {
              setError(t("starter.dialog.saveError"));
            })
            .finally(() => setSaving(false));
        }}
      >
        {selectedId === undefined ? (
          <>
            <header className="wa-starter-header">
              <div className="wa-starter-heading-copy">
                <div className="wa-starter-title-line">
                  <h2 data-starter-first="" tabIndex={-1}>
                    {t("starter.settings.title")}
                  </h2>
                  <span className="wa-starter-count">
                    {draft.length}/12
                    <span className="wa-sr-only">{t("starter.dialog.countUnit")}</span>
                  </span>
                </div>
                <p>{t("starter.dialog.subtitle")}</p>
              </div>
              <button
                type="button"
                className="wa-starter-icon-button wa-starter-close"
                aria-label={t("starter.dialog.closeAria")}
                onClick={onClose}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            <ul className="wa-starter-list" aria-label={t("starter.dialog.listAria")}>
              {draft.map((item, index) => {
                const canonical = fromEditableStarterTemplate(item);
                const visual = starterTemplateVisual(canonical.label, canonical.prompt, index, t);
                const displayName = item.label || t("starter.dialog.unnamed");
                return (
                  <li key={item.id} className="wa-starter-item" data-template-id={item.id}>
                    <button
                      ref={(element) => {
                        if (element) rows.current.set(item.id, element);
                        else rows.current.delete(item.id);
                      }}
                      type="button"
                      className="wa-starter-row"
                      aria-label={visual.accessibleName}
                      onClick={() => {
                        returnFocusId.current = item.id;
                        setSelectedId(item.id);
                      }}
                    >
                      <span className="wa-starter-row-copy">
                        <span className="wa-starter-name">{displayName}</span>
                        <span className="wa-starter-preview">{item.prompt}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wa-starter-icon-button wa-starter-grip"
                      aria-label={t("starter.dialog.reorderAria", { name: displayName })}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        event.stopPropagation();
                        dragging.current = {
                          id: item.id,
                          pointerId: event.pointerId,
                          startX: event.clientX,
                          startY: event.clientY,
                          active: false,
                        };
                        event.currentTarget.setPointerCapture(event.pointerId);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "ArrowUp") {
                          event.preventDefault();
                          moveTemplate(item.id, -1);
                        } else if (event.key === "ArrowDown") {
                          event.preventDefault();
                          moveTemplate(item.id, 1);
                        }
                      }}
                    >
                      <GripVertical size={10} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="wa-starter-icon-button wa-starter-edit"
                      aria-label={t("starter.dialog.editAria", { name: displayName })}
                      onClick={() => {
                        returnFocusId.current = item.id;
                        setSelectedId(item.id);
                      }}
                    >
                      <Pencil size={15} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
              <li>
                <button
                  type="button"
                  className="wa-starter-add"
                  disabled={draft.length >= 12}
                  onClick={() => {
                    const id = nextId.current++;
                    setDraft((current) => [...current, { label: "", prompt: "", id }]);
                    returnFocusId.current = id;
                    setSelectedId(id);
                  }}
                >
                  <span className="wa-starter-add-icon">
                    <Plus size={15} aria-hidden="true" />
                  </span>
                  {t("starter.settings.add")}
                </button>
              </li>
            </ul>
          </>
        ) : (
          <>
            <header className="wa-starter-header is-editing">
              <button
                type="button"
                className="wa-starter-icon-button wa-starter-back"
                aria-label={t("starter.dialog.backAria")}
                onClick={() => setSelectedId(undefined)}
              >
                <ArrowLeft size={18} aria-hidden="true" />
              </button>
              <h2>{t("starter.settings.editTitle")}</h2>
              <button
                type="button"
                className="wa-starter-icon-button wa-starter-close"
                aria-label={t("starter.dialog.closeAria")}
                onClick={onClose}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            {draft.map((item, index) =>
              item.id === selectedId ? (
                <div className="wa-starter-editor" key={item.id}>
                  <label className="wa-starter-field">
                    <span className="wa-starter-field-label">
                      <span>{t("starter.dialog.nameShort")}</span>
                      <span className="wa-starter-character-count">{item.label.length}/24</span>
                    </span>
                    <input
                      ref={nameInput}
                      data-starter-first=""
                      required
                      maxLength={24}
                      value={item.label}
                      onChange={(event) => update(index, "label", event.currentTarget.value)}
                    />
                  </label>
                  <label className="wa-starter-field">
                    <span className="wa-starter-field-label">
                      <span>{t("starter.dialog.promptShort")}</span>
                      <span className="wa-starter-character-count">{item.prompt.length}/4000</span>
                    </span>
                    <textarea
                      required
                      maxLength={4000}
                      value={item.prompt}
                      onChange={(event) => update(index, "prompt", event.currentTarget.value)}
                    />
                    <span className="wa-starter-hint">{t("starter.dialog.promptHint")}</span>
                  </label>
                </div>
              ) : null,
            )}
          </>
        )}
        {error ? (
          <p className="wa-starter-error" role="alert">
            {error}
          </p>
        ) : null}
        <footer
          className={`wa-starter-dialog-footer${selectedId === undefined ? "" : " is-editing"}`}
        >
          {selectedId === undefined ? (
            <div className="wa-starter-secondary-actions">
              <button
                type="button"
                className="wa-starter-ghost"
                onClick={() => {
                  const serialized = draft.map(fromEditableStarterTemplate);
                  const isAlreadyDefault =
                    serialized.length === DEFAULT_STARTER_TEMPLATES.length &&
                    serialized.every(
                      (item, idx) =>
                        item.label === DEFAULT_STARTER_TEMPLATES[idx]?.label &&
                        item.prompt === DEFAULT_STARTER_TEMPLATES[idx]?.prompt,
                    );
                  if (isAlreadyDefault) {
                    setAnnouncement(t("starter.dialog.alreadyDefault"));
                    return;
                  }
                  setConfirmResetOpen(true);
                }}
              >
                <RotateCcw size={15} aria-hidden="true" /> {t("starter.settings.restoreDefault")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="wa-starter-ghost wa-starter-delete"
              aria-label={t("starter.dialog.deleteItemAria", {
                name:
                  draft.find((item) => item.id === selectedId)?.label ||
                  t("starter.dialog.unnamed"),
              })}
              onClick={() => {
                setDraft((current) => current.filter((item) => item.id !== selectedId));
                setSelectedId(undefined);
              }}
            >
              <Trash2 size={15} aria-hidden="true" /> {t("starter.settings.delete")}
            </button>
          )}
          <div className="wa-starter-primary-actions">
            <button
              type="button"
              className="wa-starter-secondary"
              disabled={saving}
              onClick={onClose}
            >
              {t("common.cancel")}
            </button>
            {selectedId === undefined ? (
              // Distinct keys stop React reusing the 完成 node as a submit button mid-click.
              <button key="save" type="submit" className="wa-starter-primary" disabled={saving}>
                {saving ? t("common.saving") : t("common.save")}
              </button>
            ) : (
              <button
                key="done"
                type="button"
                className="wa-starter-primary"
                onClick={() => setSelectedId(undefined)}
              >
                {t("starter.dialog.done")}
              </button>
            )}
          </div>
        </footer>
        <span className="wa-sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </span>
      </form>
      <AlertDialog
        open={confirmResetOpen}
        title={t("chat.starterResetConfirmTitle")}
        description={t("chat.starterResetConfirmDesc")}
        confirmLabel={t("chat.starterResetConfirmSubmit")}
        tone="danger"
        onCancel={() => setConfirmResetOpen(false)}
        onConfirm={() => {
          setConfirmResetOpen(false);
          setDraft(
            DEFAULT_STARTER_TEMPLATES.map((item, idx) => ({
              ...toEditableStarterTemplate(item, idx, t),
              id: nextId.current++,
            })),
          );
          setAnnouncement(t("starter.dialog.restored"));
        }}
      />
    </div>,
    root.getOverlayContainer(),
  );
}
