import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Select } from "../../platform/ui/Select";
import { SettingsField } from "./SettingsDesign";

export function HistoryDisplayField({
  value,
  onChange,
  advanced = false,
}: {
  value: AgentBehaviorSettings["historyDisplayMode"];
  onChange(value: AgentBehaviorSettings["historyDisplayMode"]): void;
  advanced?: boolean;
}) {
  const { t } = useI18n();
  const label = t("settings.historyDisplay.label");
  return (
    <SettingsField
      label={label}
      id="wa-history-display"
      optionsTag="label"
      optionsClassName="wa-field"
      advanced={advanced}
      help={<>{t("settings.historyDisplay.help")}</>}
    >
      <Select
        id="wa-history-display"
        aria-label={label}
        value={value}
        onChange={(next) => onChange(next as AgentBehaviorSettings["historyDisplayMode"])}
      >
        <option value="context">{t("settings.historyDisplay.context")}</option>
        <option value="full">{t("settings.historyDisplay.full")}</option>
      </Select>
    </SettingsField>
  );
}

export function RunningSendModeField({
  value,
  onChange,
  advanced = false,
}: {
  value: AgentBehaviorSettings["runningSendMode"];
  onChange(value: AgentBehaviorSettings["runningSendMode"]): void;
  advanced?: boolean;
}) {
  const { t } = useI18n();
  const label = t("settings.runningSend.label");
  return (
    <SettingsField
      label={label}
      id="wa-running-send-mode"
      optionsTag="label"
      optionsClassName="wa-field"
      advanced={advanced}
      help={<>{t("settings.runningSend.help")}</>}
    >
      <Select
        id="wa-running-send-mode"
        aria-label={label}
        value={value}
        onChange={(next) => onChange(next as AgentBehaviorSettings["runningSendMode"])}
      >
        <option value="queue">{t("settings.runningSend.queue")}</option>
        <option value="steer">{t("settings.runningSend.steer")}</option>
      </Select>
    </SettingsField>
  );
}
