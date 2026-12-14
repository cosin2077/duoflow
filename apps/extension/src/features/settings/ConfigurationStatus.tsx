import type { SettingsSnapshot } from "@duoflow/contracts";
import { Box, Cloud, Server } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { findActiveProvider } from "./model";

export function ConfigurationStatus({
  settings,
  loaded = true,
  onNavigate,
}: {
  settings: SettingsSnapshot;
  loaded?: boolean;
  /** Options only: the cards are shortcuts into the matching category. */
  onNavigate?(category: string): void;
}) {
  const { t } = useI18n();
  const provider = findActiveProvider(settings);
  const companion = settings.permissions.companion.enabled;
  const server = Boolean(settings.services.server.url);
  const drive = Boolean(settings.services.drive.clientId);
  const card = (options: {
    key: string;
    title: string;
    value: string;
    icon: "cube" | "server" | "cloud";
    ready: boolean;
    category: string;
  }) => {
    const content = (
      <>
        <span className="wa-status-icon" aria-hidden="true">
          {options.icon === "cube" ? (
            <Box size={16} strokeWidth={1.75} aria-hidden="true" />
          ) : options.icon === "server" ? (
            <Server size={16} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Cloud size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
        </span>
        <span className="wa-status-copy">
          <strong>{options.title}</strong>
          <small>{options.value}</small>
        </span>
      </>
    );
    return onNavigate ? (
      <button
        key={options.key}
        type="button"
        className={`wa-status-card${options.ready ? " is-ready" : ""}`}
        aria-label={t("settings.status.goTo", { title: options.title, value: options.value })}
        onClick={() => onNavigate?.(options.category)}
      >
        {content}
      </button>
    ) : (
      <div key={options.key} className={options.ready ? "is-ready" : undefined}>
        {content}
      </div>
    );
  };
  return (
    <section
      className="wa-settings-section wa-status-section"
      aria-labelledby="configuration-status-title"
      data-settings-section="status"
    >
      <h2 id="configuration-status-title">{t("settings.status.title")}</h2>
      <div className="wa-status-grid">
        {card({
          key: "model",
          title: t("settings.status.model"),
          value: !loaded
            ? t("settings.status.loading")
            : provider
              ? t("settings.status.configuredWith", { name: provider.name })
              : t("settings.summaryUnconfigured"),
          icon: "cube",
          ready: Boolean(provider),
          category: "model",
        })}
        {card({
          key: "services",
          title: t("settings.status.services"),
          value: !loaded
            ? t("settings.status.loading")
            : server
              ? "HTTP Server"
              : companion
                ? "Native Companion"
                : t("settings.status.optionalDisabled"),
          icon: "server",
          ready: server || companion,
          category: "integrations",
        })}
        {card({
          key: "drive",
          title: "Google Drive",
          value: drive ? t("settings.status.configured") : t("settings.status.driveNeedServer"),
          icon: "cloud",
          ready: drive,
          category: "integrations",
        })}
      </div>
    </section>
  );
}
