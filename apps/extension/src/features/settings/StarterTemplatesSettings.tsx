import {
  DEFAULT_STARTER_TEMPLATES,
  type StarterTemplate,
  StarterTemplatesSchema,
} from "@duoflow/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import {
  type EditableStarterTemplate,
  fromEditableStarterTemplate,
  starterTemplateVisual,
  toEditableStarterTemplate,
} from "../chat/starter-template-visual";
import {
  SettingsButton,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
  SettingsSubHeader,
} from "./SettingsDesign";

type DraftTemplate = EditableStarterTemplate & { id: number };

export function StarterTemplatesSettings({
  templates,
  onSave,
}: {
  templates: readonly StarterTemplate[];
  onSave(value: StarterTemplate[]): Promise<void>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<DraftTemplate[]>(() =>
    templates.map((template, id) => ({ ...toEditableStarterTemplate(template, id, t), id })),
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
    const result = StarterTemplatesSchema.safeParse(value.map(fromEditableStarterTemplate));
    if (!result.success) {
      setError(t("starter.settings.validationError"));
      return;
    }
    setSaving(true);
    setError(undefined);
    void onSave(result.data)
      .then(() => {
        setDraft(value);
        setSelected(undefined);
      })
      .catch(() => setError(t("starter.settings.saveError")))
      .finally(() => setSaving(false));
  };
  const selectedItem = draft.find((item) => item.id === selected);
  return (
    <SettingsGroup title={t("starter.settings.title")} section="starter-templates" note={undefined}>
      {selectedItem ? (
        <div className="wa-starter-settings-editor">
          <SettingsSubHeader
            title={t("starter.settings.editTitle")}
            onBack={() => setSelected(undefined)}
          />
          <SettingsInput
            id="wa-starter-template-name"
            label={t("starter.settings.nameLabel")}
            required
            maxLength={24}
            value={selectedItem.label}
            onChange={(value) => update(selectedItem.id, "label", value)}
          />
          <SettingsInput
            id="wa-starter-template-prompt"
            label={t("starter.settings.promptLabel")}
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
              aria-label={t("starter.settings.deleteAria", {
                index: draft.indexOf(selectedItem) + 1,
              })}
              onClick={() => {
                persist(draft.filter((item) => item.id !== selectedItem.id));
              }}
            >
              <Trash2 size={15} aria-hidden="true" /> {t("starter.settings.delete")}
            </SettingsButton>
            <SettingsButton type="button" onClick={() => setSelected(undefined)} disabled={saving}>
              {t("common.cancel")}
            </SettingsButton>
            <SettingsButton
              type="button"
              variant="primary"
              disabled={saving}
              onClick={() => persist(draft)}
            >
              {saving ? t("common.saving") : t("common.save")}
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
          {draft.map((template, index) => {
            const canonical = fromEditableStarterTemplate(template);
            const visual = starterTemplateVisual(canonical.label, canonical.prompt, index, t);
            return (
              <SettingsRow
                key={template.id}
                title={visual.displayLabel || t("starter.settings.untitled", { index: index + 1 })}
                accessibleName={visual.accessibleName}
                onClick={() => setSelected(template.id)}
              />
            );
          })}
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
              <Plus size={16} aria-hidden="true" /> {t("starter.settings.add")}
            </SettingsButton>
            <SettingsButton
              type="button"
              onClick={() => {
                const restored = DEFAULT_STARTER_TEMPLATES.map((template, id) => ({
                  ...toEditableStarterTemplate(template, id, t),
                  id: nextId + id,
                }));
                setNextId((value) => value + restored.length);
                setDraft(restored);
                persist(restored);
              }}
            >
              {t("starter.settings.restoreDefault")}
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
