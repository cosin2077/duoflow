import type { SettingsSnapshot } from "@web-assist/contracts";
import { useI18n } from "../../platform/i18n/I18nContext";
import { AboutView } from "./AboutView";
import { findActiveProvider } from "./model";
import { SettingsGroup, SettingsRow } from "./SettingsDesign";

function Keys({ value }: { value: string }) {
  return (
    <span className="wa-set-keys">
      {value.split("+").map((key) => (
        <kbd key={key}>{key.toLowerCase() === "alt" ? "Alt" : key.toUpperCase()}</kbd>
      ))}
    </span>
  );
}

export function SettingsOverview({
  settings,
  loaded,
  version,
  runtimeLabel,
  onNavigate,
}: {
  settings: SettingsSnapshot;
  loaded: boolean;
  version: string;
  runtimeLabel: string;
  onNavigate(category: string): void;
}) {
  const { t } = useI18n();
  const provider = findActiveProvider(settings);
  const protocol =
    provider?.kind === "anthropic"
      ? "Anthropic"
      : provider?.kind === "gemini"
        ? "Gemini"
        : t("settings.protocol.openaiCompatible");
  return (
    <div className="wa-set-page" data-settings-section="status">
      <SettingsGroup title={t("settings.status.title")} id="configuration-status-title">
        <SettingsRow
          title={t("settings.status.model")}
          description={
            !loaded
              ? t("common.loading")
              : provider
                ? `${t("settings.field.configured")} · ${protocol}`
                : t("settings.field.notConfigured")
          }
          success={Boolean(provider)}
          onClick={() => onNavigate("model")}
        >
          <span className="wa-set-row-value">
            {provider?.model ?? t("settings.field.notConfigured")}
          </span>
        </SettingsRow>
        <SettingsRow
          title={t("settings.status.service")}
          description="HTTP Server / Native Companion"
          onClick={() => onNavigate("services")}
        >
          <span className="wa-set-row-value">
            {settings.services.server.url
              ? "HTTP Server"
              : settings.permissions.companion.enabled
                ? "Native Companion"
                : t("settings.overview.optional")}
          </span>
        </SettingsRow>
        <SettingsRow
          title="Google Drive"
          description={t("settings.status.driveNeedServer")}
          onClick={() => onNavigate("services")}
        >
          <span className="wa-set-row-value">
            {settings.services.drive.clientId
              ? t("settings.field.configured")
              : t("settings.field.notConfigured")}
          </span>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("settings.overview.shortcuts")}>
        <SettingsRow
          title={t("settings.overview.togglePanel")}
          onClick={() => onNavigate("interaction")}
        >
          <Keys value={settings.shortcuts.panel} />
        </SettingsRow>
        <SettingsRow
          title={t("settings.shortcuts.screenshotSuffix")}
          onClick={() => onNavigate("interaction")}
        >
          <Keys value={settings.shortcuts.screenshot} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("settings.overview.execution")}>
        <SettingsRow title={t("settings.permissions.execMode")} onClick={() => onNavigate("agent")}>
          <span className="wa-set-row-value">
            {settings.agent.executionMode === "guarded"
              ? t("permission.guarded")
              : settings.agent.executionMode === "read_only"
                ? t("permission.readOnly")
                : t("permission.autonomous")}
          </span>
        </SettingsRow>
        <SettingsRow
          title={t("settings.overview.scheduledTasks")}
          onClick={() => onNavigate("tasks")}
        >
          <span className="wa-set-row-value">{runtimeLabel}</span>
        </SettingsRow>
      </SettingsGroup>
      <AboutView version={version} />
    </div>
  );
}
