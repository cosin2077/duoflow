import {
  DEFAULT_STARTER_TEMPLATES,
  type StarterTemplate,
  StarterTemplatesSchema,
} from "@web-assist/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { starterTemplateVisual } from "../chat/starter-template-visual";
import {
  SettingsButton,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
  SettingsSubHeader,
} from "./SettingsDesign";

type DraftTemplate = StarterTemplate & { id: number };

export function StarterTemplatesSettings({
  templates,
  onSave,
}: {
  templates: readonly StarterTemplate[];
  onSave(value: StarterTemplate[]): Promise<void>;
}) {
  const [draft, setDraft] = useState<DraftTemplate[]>(() =>
    templates.map((template, id) => ({ ...template, id })),
  );
  const [selected, setSelected] = useState<number>();
  const [nextId, setNextId] = useState(templates.length);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const update = (id: number, key: keyof StarterTemplate, value: string) => {
    setDraft((current) =>
      current.map((item) => (item.id === id ? { ...item, [key]: value } : item)),
    );
    setError(undefined);
  };
  const persist = (value: DraftTemplate[]) => {
    const result = StarterTemplatesSchema.safeParse(
      value.map(({ label, prompt }) => ({ label, prompt })),
    );
    if (!result.success) {
      setError("请填写模板名称和提示词；名称最多 24 字，提示词最多 4000 字。");
      return;
    }
    setSaving(true);
    setError(undefined);
    void onSave(result.data)
      .then(() => {
        setDraft(value);
        setSelected(undefined);
      })
      .catch(() => setError("保存失败，修改仍保留，请重试。"))
      .finally(() => setSaving(false));
  };
  const selectedItem = draft.find((item) => item.id === selected);
  return (
    <SettingsGroup title="首屏预设模板" section="starter-templates" note={undefined}>
      {selectedItem ? (
        <div className="wa-starter-settings-editor">
          <SettingsSubHeader title="编辑模板" onBack={() => setSelected(undefined)} />
          <SettingsInput
            id="wa-starter-template-name"
            label="模板名称"
            required
            maxLength={24}
            value={selectedItem.label}
            onChange={(value) => update(selectedItem.id, "label", value)}
          />
          <SettingsInput
            id="wa-starter-template-prompt"
            label="模板提示词"
            multiline
            required
            maxLength={4000}
            value={selectedItem.prompt}
            onChange={(value) => update(selectedItem.id, "prompt", value)}
          />
          <div className="wa-starter-settings-actions">
            <SettingsButton
              type="button"
              variant="danger"
              aria-label={`删除模板 ${draft.indexOf(selectedItem) + 1}`}
              onClick={() => {
                persist(draft.filter((item) => item.id !== selectedItem.id));
              }}
            >
              <Trash2 size={15} aria-hidden="true" /> 删除模板
            </SettingsButton>
            <SettingsButton type="button" onClick={() => setSelected(undefined)} disabled={saving}>
              取消
            </SettingsButton>
            <SettingsButton
              type="button"
              variant="primary"
              disabled={saving}
              onClick={() => persist(draft)}
            >
              {saving ? "保存中…" : "保存"}
            </SettingsButton>
          </div>
          {error ? (
            <p className="wa-starter-settings-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="wa-starter-settings-list">
          {draft.map((template, index) => (
            <SettingsRow
              key={template.id}
              title={template.label || `模板 ${index + 1}`}
              accessibleName={
                starterTemplateVisual(template.label, template.prompt, index).accessibleName
              }
              onClick={() => setSelected(template.id)}
            />
          ))}
          <div className="wa-starter-settings-actions">
            <SettingsButton
              type="button"
              className="wa-starter-add"
              variant="default"
              disabled={draft.length >= 12}
              onClick={() => {
                const id = nextId;
                setNextId((value) => value + 1);
                setDraft((current) => [...current, { id, label: "", prompt: "" }]);
                setSelected(id);
              }}
            >
              <Plus size={16} aria-hidden="true" /> 添加模板
            </SettingsButton>
            <SettingsButton
              type="button"
              onClick={() => {
                const restored = DEFAULT_STARTER_TEMPLATES.map((template, id) => ({
                  ...template,
                  id: nextId + id,
                }));
                setNextId((value) => value + restored.length);
                setDraft(restored);
                persist(restored);
              }}
            >
              恢复默认
            </SettingsButton>
          </div>
          {error ? (
            <p className="wa-starter-settings-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </SettingsGroup>
  );
}
