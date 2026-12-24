import { PRODUCT_NAME } from "@duoflow/brand";
import {
  DEFAULT_EXCLUDED_SITE_PATTERNS,
  type NotificationSoundMode,
  normalizeExcludedSitePattern,
  type SettingsSnapshot,
  type UiLocalePreference,
} from "@duoflow/contracts";
import { LOCALE_METADATA, SUPPORTED_LOCALES } from "@duoflow/i18n";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Select } from "../../platform/ui/Select";
import { playNotificationChime } from "../notifications/notification-sound";
import { SettingsField, SettingsRow, SettingsSwitchRow } from "./SettingsDesign";

export function GeneralPreferenceSwitches({
  settings,
  settingsLoaded,
  onSaveChatPreference,
}: {
  settings: SettingsSnapshot;
  settingsLoaded: boolean;
  onSaveChatPreference(patch: Partial<SettingsSnapshot["agent"]>): void;
}) {
  const { t } = useI18n();
  return (
    <>
      <SettingsRow
        title={t("settings.language.label")}
        description={t("settings.language.description")}
      >
        <Select
          id="wa-ui-locale"
          aria-label={t("settings.language.label")}
          className="wa-set-select"
          value={settings.agent.uiLocale}
          disabled={!settingsLoaded}
          onChange={(value) => onSaveChatPreference({ uiLocale: value as UiLocalePreference })}
          options={[
            { value: "system", label: t("settings.language.system") },
            ...SUPPORTED_LOCALES.map((code) => ({
              value: code,
              label: LOCALE_METADATA[code].nativeLabel,
            })),
          ]}
        />
      </SettingsRow>
      <SettingsRow
        title={t("settings.general.appearance")}
        description={t("settings.general.appearanceHint")}
      >
        <Select
          id="wa-ui-theme"
          aria-label={t("settings.general.appearance")}
          className="wa-set-select"
          value={settings.agent.uiTheme}
          disabled={!settingsLoaded}
          onChange={(value) =>
            onSaveChatPreference({
              uiTheme: value as SettingsSnapshot["agent"]["uiTheme"],
            })
          }
          options={[
            { value: "system", label: t("settings.theme.system") },
            { value: "light", label: t("settings.theme.light") },
            { value: "dark", label: t("settings.theme.dark") },
          ]}
        />
      </SettingsRow>
      <SettingsSwitchRow
        id="wa-desktop-notifications"
        label={t("settings.general.desktopNotifications")}
        description={t("settings.general.desktopNotificationsDesc")}
        checked={settings.agent.desktopNotifications}
        disabled={!settingsLoaded}
        onChange={(desktopNotifications) => onSaveChatPreference({ desktopNotifications })}
      />
      <SettingsRow
        title={t("settings.general.notificationSound")}
        description={t("settings.general.notificationSoundDesc")}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <Select
            id="wa-notification-sound"
            aria-label={t("settings.general.notificationSound")}
            value={settings.agent.notificationSound}
            disabled={!settingsLoaded}
            onChange={(value) =>
              onSaveChatPreference({ notificationSound: value as NotificationSoundMode })
            }
            options={[
              { value: "off", label: t("settings.general.notificationSoundOff") },
              {
                value: "background_only",
                label: t("settings.general.notificationSoundBackground"),
              },
              { value: "always", label: t("settings.general.notificationSoundAlways") },
            ]}
          />
          <button
            type="button"
            className="wa-btn wa-btn-secondary wa-btn-sm"
            style={{ whiteSpace: "nowrap", flexShrink: 0 }}
            disabled={!settingsLoaded || settings.agent.notificationSound === "off"}
            onClick={() => void playNotificationChime("completed")}
          >
            {t("settings.general.notificationSoundTest")}
          </button>
        </div>
      </SettingsRow>
      <SettingsSwitchRow
        id="wa-auto-tab-group"
        label={t("settings.general.autoTabGroup")}
        description={t("settings.general.autoTabGroupDesc", { product: PRODUCT_NAME })}
        checked={settings.agent.autoTabGroup}
        disabled={!settingsLoaded}
        onChange={(autoTabGroup) => onSaveChatPreference({ autoTabGroup })}
      />
      <SettingsSwitchRow
        id="wa-extension-enabled"
        label={t("settings.general.enableProduct", { product: PRODUCT_NAME })}
        description={
          settings.agent.extensionEnabled
            ? t("settings.general.enableProductOn")
            : t("settings.general.enableProductOff")
        }
        checked={settings.agent.extensionEnabled}
        disabled={!settingsLoaded}
        onChange={(extensionEnabled) => onSaveChatPreference({ extensionEnabled })}
      />
      <SettingsSwitchRow
        label={t("settings.general.fab")}
        description={
          settings.agent.extensionEnabled
            ? t("settings.general.fabDesc")
            : t("settings.general.fabDescPaused", { product: PRODUCT_NAME })
        }
        checked={settings.agent.extensionEnabled && settings.agent.fabEnabled}
        disabled={!settingsLoaded || !settings.agent.extensionEnabled}
        onChange={(fabEnabled) => onSaveChatPreference({ fabEnabled })}
      />
      <SettingsSwitchRow
        id="wa-selection-toolbar-enabled"
        label={t("settings.general.selectionToolbar")}
        description={
          settings.agent.extensionEnabled
            ? t("settings.general.selectionToolbarDesc")
            : t("settings.general.fabDescPaused", { product: PRODUCT_NAME })
        }
        checked={settings.agent.extensionEnabled && settings.agent.selectionToolbarEnabled}
        disabled={!settingsLoaded || !settings.agent.extensionEnabled}
        onChange={(selectionToolbarEnabled) => onSaveChatPreference({ selectionToolbarEnabled })}
      />
    </>
  );
}

export function PageContextAndExclusionSettings({
  settings,
  settingsLoaded,
  isZh,
  onSaveChatPreference,
}: {
  settings: SettingsSnapshot;
  settingsLoaded: boolean;
  isZh: boolean;
  onSaveChatPreference(patch: Partial<SettingsSnapshot["agent"]>): void;
}) {
  const { t } = useI18n();
  const [excludedSiteInput, setExcludedSiteInput] = useState("");
  const addExcludedSite = () => {
    const normalized = normalizeExcludedSitePattern(excludedSiteInput);
    if (!normalized) return;
    if (!settings.agent.excludedSitePatterns.includes(normalized)) {
      onSaveChatPreference({
        excludedSitePatterns: [...settings.agent.excludedSitePatterns, normalized],
      });
    }
    setExcludedSiteInput("");
  };
  return (
    <>
      <SettingsSwitchRow
        label={t("settings.general.attachPage")}
        description={t("settings.general.attachPageDesc")}
        checked={settings.agent.attachActivePageByDefault}
        disabled={!settingsLoaded}
        onChange={(attachActivePageByDefault) =>
          onSaveChatPreference({ attachActivePageByDefault })
        }
      />
      <SettingsSwitchRow
        advanced
        label={
          isZh
            ? "捕获页面接口正文（Hook fetch / XHR）"
            : "Capture page fetch / XHR bodies (MAIN-world hook)"
        }
        description={
          isZh
            ? "默认关闭（平时不劫持网页原生 fetch/XHR，仅由后台按需观察非排除站点的 HTTP 摘要）。开启后可让 network_log 读取接口请求与响应正文（自动跳过下方排除名单，刷新页面后生效）。"
            : "Off by default (keeps host-page fetch/XHR untouched during normal browsing). Turn on when you want network_log to inspect fetch/XHR request and response bodies (excluded sites are always skipped; reload page to apply)."
        }
        checked={settings.agent.pageNetworkHookEnabled}
        disabled={!settingsLoaded}
        onChange={(pageNetworkHookEnabled) => onSaveChatPreference({ pageNetworkHookEnabled })}
      />
      <SettingsField
        id="wa-excluded-site-input"
        label={
          isZh ? "敏感网站排除名单（不注入页面脚本）" : "Excluded sites (no page script injection)"
        }
        help={
          isZh
            ? "命中名单的域名不会注入悬浮球、内容脚本或网络/控制台钩子。支持精确域名（example.com）或通配子域（*.example.com）。"
            : "Matching domains receive no FAB, content scripts, or MAIN-world hooks. Supports exact hosts (example.com) or wildcard subdomains (*.example.com)."
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", width: "100%" }}>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <input
              id="wa-excluded-site-input"
              type="text"
              className="wa-input"
              style={{ flex: "1 1 180px", minWidth: "160px" }}
              value={excludedSiteInput}
              disabled={!settingsLoaded}
              placeholder={isZh ? "如 *.bank.com 或 exam.example.com" : "e.g. *.bank.com"}
              onChange={(event) => setExcludedSiteInput(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addExcludedSite();
              }}
            />
            <button
              type="button"
              className="wa-btn wa-btn-secondary"
              disabled={!settingsLoaded || !normalizeExcludedSitePattern(excludedSiteInput)}
              onClick={addExcludedSite}
            >
              {isZh ? "添加" : "Add"}
            </button>
            <button
              type="button"
              className="wa-btn wa-btn-ghost"
              disabled={!settingsLoaded}
              onClick={() =>
                onSaveChatPreference({
                  excludedSitePatterns: [...DEFAULT_EXCLUDED_SITE_PATTERNS],
                })
              }
            >
              {isZh ? "恢复默认" : "Reset defaults"}
            </button>
          </div>
          {settings.agent.excludedSitePatterns.length > 0 ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {settings.agent.excludedSitePatterns.map((pattern) => (
                <span
                  key={pattern}
                  className="wa-status-pill"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    fontFamily: "var(--wa-font-mono)",
                  }}
                >
                  <span>{pattern}</span>
                  <button
                    type="button"
                    aria-label={isZh ? `移除 ${pattern}` : `Remove ${pattern}`}
                    disabled={!settingsLoaded}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "inherit",
                      cursor: "pointer",
                      padding: "0 2px",
                      lineHeight: 1,
                    }}
                    onClick={() =>
                      onSaveChatPreference({
                        excludedSitePatterns: settings.agent.excludedSitePatterns.filter(
                          (item) => item !== pattern,
                        ),
                      })
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <span style={{ fontSize: "12px", color: "var(--wa-ink-soft)" }}>
              {isZh ? "当前未配置排除站点。" : "No excluded sites configured."}
            </span>
          )}
        </div>
      </SettingsField>
    </>
  );
}
