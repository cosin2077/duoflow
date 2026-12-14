import { PRODUCT_NAME } from "@duoflow/brand";
import type { UiThemePreference } from "@duoflow/contracts";
import { Monitor, Moon, Sun, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { applyUiThemeAttribute, broadcastUiThemeChange } from "../../platform/ui/theme";

function webAssistLogoUrl(): string {
  return typeof chrome !== "undefined" && chrome.runtime?.getURL
    ? chrome.runtime.getURL("icons/duoflow-logo.png")
    : "/icons/duoflow-logo.png";
}

type OptionsThemePreference = "light" | "dark" | null;

function toOptionsTheme(value: UiThemePreference): OptionsThemePreference {
  return value === "light" || value === "dark" ? value : null;
}

function toUiTheme(value: OptionsThemePreference): UiThemePreference {
  return value ?? "system";
}

function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
}

function useOptionsTheme(
  controlledTheme?: UiThemePreference,
  onThemeChange?: (theme: UiThemePreference) => void,
) {
  const [preference, setPreference] = useState<OptionsThemePreference>(() =>
    controlledTheme !== undefined ? toOptionsTheme(controlledTheme) : null,
  );
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (controlledTheme === undefined) return;
    setPreference(toOptionsTheme(controlledTheme));
  }, [controlledTheme]);

  useEffect(() => {
    if (controlledTheme === undefined) return;
    applyUiThemeAttribute(document.documentElement, toUiTheme(preference));
  }, [controlledTheme, preference]);

  useEffect(() => {
    const query = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const cycle = useCallback(() => {
    const next: OptionsThemePreference =
      preference === null ? "light" : preference === "light" ? "dark" : null;
    setPreference(next);
    const nextUiTheme = toUiTheme(next);
    applyUiThemeAttribute(document.documentElement, nextUiTheme);
    broadcastUiThemeChange(nextUiTheme);
    onThemeChange?.(nextUiTheme);
  }, [preference, onThemeChange]);

  return { preference, resolved: preference ?? (systemDark ? "dark" : "light"), cycle };
}

export function SettingsHeader({
  version,
  onClose,
  surface = "options",
  saveStatus,
  theme,
  onThemeChange,
}: {
  version: string;
  onClose?: (() => void) | undefined;
  surface?: "options" | "sidepanel" | undefined;
  saveStatus?: ReactNode;
  theme?: UiThemePreference | undefined;
  onThemeChange?: ((theme: UiThemePreference) => void) | undefined;
}) {
  if (surface === "sidepanel") return null;
  return (
    <header className="wa-settings-header wa-opt-header">
      <ReferenceHeaderContent
        version={version}
        saveStatus={saveStatus}
        onClose={onClose}
        theme={theme}
        onThemeChange={onThemeChange}
      />
    </header>
  );
}

function ReferenceHeaderContent({
  version,
  saveStatus,
  onClose,
  theme: controlledTheme,
  onThemeChange,
}: {
  version: string;
  saveStatus?: ReactNode;
  onClose?: (() => void) | undefined;
  theme?: UiThemePreference | undefined;
  onThemeChange?: ((theme: UiThemePreference) => void) | undefined;
}) {
  const { t } = useI18n();
  const theme = useOptionsTheme(controlledTheme, onThemeChange);
  const ThemeIcon = theme.preference === null ? Monitor : theme.preference === "dark" ? Moon : Sun;
  const themeAriaLabel =
    theme.preference === null
      ? t("settings.theme.switchToLight")
      : theme.preference === "light"
        ? t("settings.theme.switchToDark")
        : t("settings.theme.switchToSystem");
  const themeTitle =
    theme.preference === null
      ? t("settings.theme.system")
      : theme.preference === "light"
        ? t("settings.theme.light")
        : t("settings.theme.dark");
  return (
    <div className="wa-opt-header-inner">
      <div className="wa-opt-brand">
        <span className="wa-opt-brand-mark" aria-hidden="true">
          <img src={webAssistLogoUrl()} alt="" width={32} height={32} draggable={false} />
        </span>
        <span className="wa-opt-title">
          {PRODUCT_NAME}
          <span className="wa-opt-title-suffix">{t("settings.centerSuffix")}</span>
        </span>
        <span className="wa-opt-version-pill">Options v{version}</span>
      </div>
      <div className="wa-opt-header-actions">
        {saveStatus === undefined ? null : <div className="wa-opt-header-status">{saveStatus}</div>}
        <button
          type="button"
          className="wa-opt-theme-toggle"
          aria-label={themeAriaLabel}
          title={themeTitle}
          onClick={theme.cycle}
        >
          <ThemeIcon size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-opt-close"
          aria-label={t("settings.close")}
          onClick={onClose ?? (() => window.close())}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
