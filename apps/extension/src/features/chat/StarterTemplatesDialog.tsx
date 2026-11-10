import {
  DEFAULT_STARTER_TEMPLATES,
  type StarterTemplate,
  StarterTemplatesSchema,
} from "@web-assist/contracts";
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { starterTemplateVisual } from "./starter-template-visual";

export function StarterTemplatesDialog({
  templates,
  onSave,
  onClose,
}: {
  templates: readonly StarterTemplate[];
  onSave(templates: StarterTemplate[]): Promise<void>;
  onClose(): void;
}) {
  const root = useUiRoot();
  const dialog = useManagedDialog<HTMLFormElement>(onClose, "[data-starter-first]");
  const nextId = useRef(templates.length);
  const [draft, setDraft] = useState(() => templates.map((item, id) => ({ ...item, id })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedId, setSelectedId] = useState<number | undefined>();
  const update = (index: number, key: keyof StarterTemplate, value: string) => {
    setDraft((current) =>
      current.map((item, i) => (i === index ? { ...item, [key]: value } : item)),
    );
    setError(undefined);
  };
  return createPortal(
    <div className="wa-confirm-backdrop wa-starter-backdrop" role="presentation">
      <form
        ref={dialog}
        className="wa-starter-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="首屏预设模板"
        onSubmit={(event) => {
          event.preventDefault();
          if (saving) return;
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
            <h2>首屏预设模板</h2>
            <p>所有网站共享，点击模板会直接发送提示词。</p>
            <ul className="wa-starter-list" aria-label="首屏预设模板列表">
              {draft.map((item, index) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="wa-starter-row"
                    aria-label={
                      starterTemplateVisual(item.label, item.prompt, index).accessibleName
                    }
                    onClick={() => setSelectedId(item.id)}
                  >
                    <span>{item.label || "未命名模板"}</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <p aria-live="polite">{draft.length} / 12 个模板</p>
          </>
        ) : (
          <>
            <button
              type="button"
              className="wa-starter-back"
              onClick={() => setSelectedId(undefined)}
            >
              <ChevronLeft size={16} aria-hidden="true" /> 首屏预设模板
            </button>
            {draft.map((item, index) =>
              item.id === selectedId ? (
                <div className="wa-starter-editor" key={item.id}>
                  <label>
                    名称
                    <input
                      data-starter-first=""
                      required
                      maxLength={24}
                      value={item.label}
                      onChange={(event) => update(index, "label", event.currentTarget.value)}
                    />
                  </label>
                  <label>
                    提示词
                    <textarea
                      required
                      maxLength={4000}
                      value={item.prompt}
                      onChange={(event) => update(index, "prompt", event.currentTarget.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="wa-starter-delete"
                    aria-label={`删除模板 ${index + 1}`}
                    onClick={() => {
                      setDraft((current) => current.filter((entry) => entry.id !== item.id));
                      setSelectedId(undefined);
                    }}
                  >
                    <Trash2 size={15} aria-hidden="true" /> 删除模板
                  </button>
                </div>
              ) : null,
            )}
          </>
        )}
        {error ? <p role="alert">{error}</p> : null}
        <div className="wa-starter-dialog-footer">
          {selectedId === undefined ? (
            <div className="wa-starter-secondary-actions">
              <button
                type="button"
                data-starter-first={draft.length === 0 ? "" : undefined}
                disabled={draft.length >= 12}
                onClick={() => {
                  const id = nextId.current++;
                  setDraft((current) => [...current, { label: "", prompt: "", id }]);
                  setSelectedId(id);
                }}
              >
                <Plus size={16} aria-hidden="true" /> 添加模板
              </button>
              <button
                type="button"
                onClick={() =>
                  setDraft(
                    DEFAULT_STARTER_TEMPLATES.map((item) => ({ ...item, id: nextId.current++ })),
                  )
                }
              >
                恢复默认
              </button>
            </div>
          ) : null}
          <div className="wa-starter-primary-actions">
            <button type="button" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button type="submit" disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      </form>
    </div>,
    root.getOverlayContainer(),
  );
}
