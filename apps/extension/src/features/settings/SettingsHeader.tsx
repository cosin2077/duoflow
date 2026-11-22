import { PRODUCT_NAME } from "@web-assist/brand";
import { Monitor, Moon, Sun } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { WebAssistIcon } from "../chat/WebAssistIcon";

function webAssistLogoUrl(): string {
  return typeof chrome !== "undefined" && chrome.runtime?.getURL
    ? chrome.runtime.getURL("icons/web-assist-logo.png")
    : "/icons/web-assist-logo.png";
}

type OptionsThemePreference = "light" | "dark" | null;
const OPTIONS_THEME_STORAGE_KEY = "wa:options-theme";
const OPTIONS_THEME_ATTRIBUTE = "data-wa-opt-theme";

function readStoredTheme(): OptionsThemePreference {
  try {
    const stored = globalThis.localStorage?.getItem(OPTIONS_THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : null;
  } catch {
    return null;
  }
}

function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
}

function useOptionsTheme() {
  const [preference, setPreference] = useState<OptionsThemePreference>(readStoredTheme);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    const root = document.documentElement;
    if (preference === null) root.removeAttribute(OPTIONS_THEME_ATTRIBUTE);
    else root.setAttribute(OPTIONS_THEME_ATTRIBUTE, preference);
    return () => root.removeAttribute(OPTIONS_THEME_ATTRIBUTE);
  }, [preference]);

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
    try {
      if (next === null) globalThis.localStorage?.removeItem(OPTIONS_THEME_STORAGE_KEY);
      else globalThis.localStorage?.setItem(OPTIONS_THEME_STORAGE_KEY, next);
    } catch {
      /* 存储不可用时仅本页生效 */
    }
  }, [preference]);

  return { preference, resolved: preference ?? (systemDark ? "dark" : "light"), cycle };
}

export function SettingsHeader({
  version,
  onClose,
  surface = "options",
  saveStatus,
  reference = false,
}: {
  version: string;
  onClose?: (() => void) | undefined;
  surface?: "options" | "sidepanel" | undefined;
  saveStatus?: ReactNode;
  /** Options 参考稿顶栏：品牌标题 + 版本胶囊 + 状态胶囊 + 明暗切换。 */
  reference?: boolean | undefined;
}) {
  const { t } = useI18n();
  if (surface === "sidepanel") return null;
  if (reference) {
    return (
      <header className="wa-settings-header wa-opt-header">
        <ReferenceHeaderContent version={version} saveStatus={saveStatus} onClose={onClose} />
      </header>
    );
  }
  return (
    <header className="wa-settings-header">
      {
        <>
          <div className="wa-brand-mark" aria-hidden="true">
            <img src={webAssistLogoUrl()} alt="" width={128} height={128} draggable={false} />
          </div>
          <h1>{PRODUCT_NAME}</h1>
        </>
      }
      <span className="wa-settings-page-name">{t("nav.settings")}</span>
      <span className="wa-version">v{version}</span>
      {saveStatus}
      <button
        type="button"
        className="wa-icon-command"
        aria-label={t("settings.closeSettings")}
        onClick={onClose ?? (() => window.close())}
      >
        <WebAssistIcon name="x" aria-hidden="true" />
      </button>
    </header>
  );
}

function ReferenceHeaderContent({
  version,
  saveStatus,
  onClose,
}: {
  version: string;
  saveStatus?: ReactNode;
  onClose?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const theme = useOptionsTheme();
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
          <WebAssistIcon name="x" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
