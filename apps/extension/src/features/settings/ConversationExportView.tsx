import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { Download } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Select } from "../../platform/ui/Select";
import { RunningSendModeField } from "./ChatPreferenceFields";
import { SettingsField, SettingsSection } from "./SettingsDesign";

export function ConversationExportView({
  agent,
  onAgentChange,
}: {
  agent: AgentBehaviorSettings;
  onAgentChange(next: AgentBehaviorSettings): void;
}) {
  const { t } = useI18n();
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="conversation-export-title"
      data-settings-section="conversation-export"
      data-settings-category="interaction"
      title={t("settings.export.title")}
      heading={
        <header className="wa-section-heading">
          <Download aria-hidden="true" />
          <h2 id="conversation-export-title">{t("settings.export.title")}</h2>
        </header>
      }
    >
      <RunningSendModeField
        value={agent.runningSendMode}
        onChange={(runningSendMode) => onAgentChange({ ...agent, runningSendMode })}
      />
      <SettingsField
        label={t("settings.export.format")}
        id="wa-export-format"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
        help={<>{t("settings.export.formatHelp")}</>}
      >
        <Select
          id="wa-export-format"
          aria-label={t("settings.export.formatAria")}
          value={agent.conversationExportFormat}
          onChange={(value) =>
            onAgentChange({
              ...agent,
              conversationExportFormat: value as AgentBehaviorSettings["conversationExportFormat"],
            })
          }
        >
          <option value="json">JSON</option>
          <option value="markdown">Markdown</option>
          <option value="html">HTML</option>
        </Select>
      </SettingsField>
      <label className="wa-check-line" data-settings-level="advanced">
        <input
          type="checkbox"
          checked={agent.conversationExportIncludeExecution}
          onChange={(event) =>
            onAgentChange({
              ...agent,
              conversationExportIncludeExecution: event.currentTarget.checked,
            })
          }
        />
        <span>
          {t("settings.export.includeExecution")}
          <small>{t("settings.export.includeExecutionHelp")}</small>
        </span>
      </label>
      <label className="wa-check-line" data-settings-level="advanced">
        <input
          type="checkbox"
          checked={agent.conversationExportIncludeAttachments}
          onChange={(event) =>
            onAgentChange({
              ...agent,
              conversationExportIncludeAttachments: event.currentTarget.checked,
            })
          }
        />
        <span>
          {t("settings.export.includeAttachments")}
          <small>{t("settings.export.includeAttachmentsHelp")}</small>
        </span>
      </label>
    </SettingsSection>
  );
}
