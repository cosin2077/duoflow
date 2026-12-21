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
import { starterTemplateVisual } from "./starter-template-visual";

type DraftTemplate = StarterTemplate & { id: number };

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
    templates.map((item, id) => ({ ...item, id })),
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
    setAnnouncement(`${item.label || "未命名模板"}，已移至第 ${to + 1} 位`);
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
    setAnnouncement(`${item.label || "未命名模板"}，已移至第 ${destination + 1} 位`);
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
        aria-label="首屏预设模板"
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
            setError("每条提示词最多 4000 字，请先缩短超出的内容。");
            return;
          }
          const result = StarterTemplatesSchema.safeParse(
            draft.map(({ label, prompt }) => ({ label, prompt })),
          );
          if (!result.success) {
            setError("请填写每个模板的名称和提示词，名称最多 24 字，提示词最多 4000 字。");
            return;
          }
          setSaving(true);
          setError(undefined);
          void onSave(result.data)
            .then(onClose)
            .catch(() => {
              setError("保存失败，修改仍保留在这里，请重试。");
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
                    首屏预设模板
                  </h2>
                  <span className="wa-starter-count">
                    {draft.length}/12
                    <span className="wa-sr-only"> 个模板</span>
                  </span>
                </div>
                <p>所有网站共享，点击模板会直接发送提示词。</p>
              </div>
              <button
                type="button"
                className="wa-starter-icon-button wa-starter-close"
                aria-label="关闭模板管理"
                onClick={onClose}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            <ul className="wa-starter-list" aria-label="首屏预设模板列表">
              {draft.map((item, index) => {
                const visual = starterTemplateVisual(item.label, item.prompt, index);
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
                        <span className="wa-starter-name">{item.label || "未命名模板"}</span>
                        <span className="wa-starter-preview">{item.prompt}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wa-starter-icon-button wa-starter-grip"
                      aria-label={`调整 ${item.label || "未命名模板"} 顺序，使用上下方向键移动`}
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
                      aria-label={`编辑模板 ${item.label || "未命名模板"}`}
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
                  添加模板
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
                aria-label="返回模板列表"
                onClick={() => setSelectedId(undefined)}
              >
                <ArrowLeft size={18} aria-hidden="true" />
              </button>
              <h2>编辑模板</h2>
              <button
                type="button"
                className="wa-starter-icon-button wa-starter-close"
                aria-label="关闭模板管理"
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
                      <span>名称</span>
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
                      <span>提示词</span>
                      <span className="wa-starter-character-count">{item.prompt.length}/4000</span>
                    </span>
                    <textarea
                      required
                      maxLength={4000}
                      value={item.prompt}
                      onChange={(event) => update(index, "prompt", event.currentTarget.value)}
                    />
                    <span className="wa-starter-hint">
                      点击模板时，这段提示词会直接发送给 Agent。
                    </span>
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
                  const isAlreadyDefault =
                    draft.length === DEFAULT_STARTER_TEMPLATES.length &&
                    draft.every(
                      (item, idx) =>
                        item.label === DEFAULT_STARTER_TEMPLATES[idx]?.label &&
                        item.prompt === DEFAULT_STARTER_TEMPLATES[idx]?.prompt,
                    );
                  if (isAlreadyDefault) {
                    setAnnouncement("当前已是默认模板");
                    return;
                  }
                  setConfirmResetOpen(true);
                }}
              >
                <RotateCcw size={15} aria-hidden="true" /> 恢复默认
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="wa-starter-ghost wa-starter-delete"
              aria-label={`删除模板 ${draft.find((item) => item.id === selectedId)?.label || "未命名模板"}`}
              onClick={() => {
                setDraft((current) => current.filter((item) => item.id !== selectedId));
                setSelectedId(undefined);
              }}
            >
              <Trash2 size={15} aria-hidden="true" /> 删除模板
            </button>
          )}
          <div className="wa-starter-primary-actions">
            <button
              type="button"
              className="wa-starter-secondary"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </button>
            {selectedId === undefined ? (
              // Distinct keys stop React reusing the 完成 node as a submit button mid-click.
              <button key="save" type="submit" className="wa-starter-primary" disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </button>
            ) : (
              <button
                key="done"
                type="button"
                className="wa-starter-primary"
                onClick={() => setSelectedId(undefined)}
              >
                完成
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
          setDraft(DEFAULT_STARTER_TEMPLATES.map((item) => ({ ...item, id: nextId.current++ })));
          setAnnouncement("已恢复默认模板");
        }}
      />
    </div>,
    root.getOverlayContainer(),
  );
}
