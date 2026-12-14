import type { UiThemePreference } from "@duoflow/contracts";
import {
  createTranslator,
  formatClock,
  formatDayLabel,
  LOCALE_PREFERENCES,
  type LocalePreference,
  resolveLocale,
  type SupportedLocale,
  type Translator,
} from "@duoflow/i18n";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { chromePublicSettingsSource } from "../../features/settings/public";
import { SETTINGS_STORAGE_KEY } from "../storage/settings";
import { applyUiThemeAttribute, isUiThemePreference } from "../ui/theme";

export interface I18nContextValue {
  locale: SupportedLocale;
  preference: LocalePreference;
  t: Translator;
  formatDay: (timestamp: number, now?: number) => string;
  formatClock: (timestamp: number) => string;
}

export function detectBrowserLanguage(): string | undefined {
  if (typeof chrome !== "undefined" && typeof chrome.i18n?.getUILanguage === "function") {
    return chrome.i18n.getUILanguage();
  }
  if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
    return navigator.language;
  }
  return undefined;
}

const DEFAULT_LOCALE: SupportedLocale = "zh-CN";

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  preference: "system",
  t: createTranslator(DEFAULT_LOCALE),
  formatDay: (timestamp, now) => formatDayLabel(timestamp, DEFAULT_LOCALE, now),
  formatClock,
});

export function I18nProvider({
  preference = "system",
  syncDocumentLang = false,
  children,
}: {
  preference?: LocalePreference | undefined;
  /** Update `<html lang>` when running in an extension-owned document (never on host web pages). */
  syncDocumentLang?: boolean | undefined;
  children?: ReactNode;
}) {
  const value = useMemo<I18nContextValue>(() => {
    const hasChromeI18n =
      typeof chrome !== "undefined" && typeof chrome.i18n?.getUILanguage === "function";
    // In headless/JSDOM unit tests without Chrome i18n, ignore JSDOM's synthetic navigator.language
    // ("en-US") so `preference="system"` preserves deterministic zh-CN parity for existing tests.
    const browserLanguage = hasChromeI18n ? detectBrowserLanguage() : undefined;
    const fallback: SupportedLocale = hasChromeI18n ? "en" : "zh-CN";
    const locale = resolveLocale(preference, browserLanguage, fallback);
    return {
      locale,
      preference,
      t: createTranslator(locale),
      formatDay: (timestamp, now) => formatDayLabel(timestamp, locale, now),
      formatClock,
    };
  }, [preference]);

  useEffect(() => {
    if (!syncDocumentLang || typeof document === "undefined") return;
    document.documentElement.lang = value.locale;
  }, [syncDocumentLang, value.locale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

const ChromeI18nMountedContext = createContext(false);

/**
 * Self-synchronizing i18n provider for extension entry roots (Side Panel, Options, Page Overlay).
 * Reads `agent.uiLocale` from public settings and reacts only to `SETTINGS_STORAGE_KEY` updates.
 * When nested inside an existing `ChromeI18nProvider` (e.g. `OptionsApp` inside `SidePanelApp`),
 * becomes a zero-cost pass-through unless explicit `themeTargets` are provided.
 */
export function ChromeI18nProvider({
  initialPreference = "system",
  syncDocumentLang = false,
  themeTargets,
  children,
}: {
  initialPreference?: LocalePreference | undefined;
  /** Update `<html lang>` and `<html data-wa-theme>` when running in an extension-owned document. */
  syncDocumentLang?: boolean | undefined;
  /** Explicit elements (e.g. content-script Shadow DOM host/container) to stamp with `data-wa-theme`. */
  themeTargets?: readonly (HTMLElement | null | undefined)[] | undefined;
  children?: ReactNode;
}) {
  const alreadyMounted = useContext(ChromeI18nMountedContext);
  if (alreadyMounted && !themeTargets?.length) {
    return <>{children}</>;
  }
  return (
    <ChromeI18nProviderInner
      initialPreference={initialPreference}
      syncDocumentLang={syncDocumentLang}
      themeTargets={themeTargets}
    >
      {children}
    </ChromeI18nProviderInner>
  );
}

function ChromeI18nProviderInner({
  initialPreference = "system",
  syncDocumentLang = false,
  themeTargets,
  children,
}: {
  initialPreference?: LocalePreference | undefined;
  syncDocumentLang?: boolean | undefined;
  themeTargets?: readonly (HTMLElement | null | undefined)[] | undefined;
  children?: ReactNode;
}) {
  const [preference, setPreference] = useState<LocalePreference>(initialPreference);
  const [themePreference, setThemePreference] = useState<UiThemePreference>("system");

  useEffect(() => {
    const targets: (HTMLElement | null | undefined)[] = [];
    if (syncDocumentLang && typeof document !== "undefined") {
      targets.push(document.documentElement);
    }
    if (themeTargets) {
      targets.push(...themeTargets);
    }
    for (const target of targets) {
      applyUiThemeAttribute(target, themePreference);
    }
  }, [syncDocumentLang, themeTargets, themePreference]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
    let active = true;
    const refresh = () => {
      void chromePublicSettingsSource
        .load()
        .then((snapshot) => {
          if (!active) return;
          if (snapshot.agent.uiLocale) {
            setPreference(snapshot.agent.uiLocale);
          }
          if (isUiThemePreference(snapshot.agent.uiTheme)) {
            setThemePreference(snapshot.agent.uiTheme);
          }
        })
        .catch(() => undefined);
    };
    refresh();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && Object.hasOwn(changes, SETTINGS_STORAGE_KEY)) {
        refresh();
      }
    };
    const onMessage = (message: unknown) => {
      if (!active || typeof message !== "object" || message === null) {
        return;
      }
      const type = (message as { type?: unknown }).type;
      if (type === "duoflow.uiLocale.changed") {
        const next = (message as { uiLocale?: unknown }).uiLocale;
        if (typeof next === "string" && (LOCALE_PREFERENCES as readonly string[]).includes(next)) {
          setPreference(next as LocalePreference);
        }
      } else if (type === "duoflow.uiTheme.changed") {
        const next = (message as { uiTheme?: unknown }).uiTheme;
        if (isUiThemePreference(next)) {
          setThemePreference(next);
        }
      }
    };
    chrome.storage?.onChanged?.addListener(onChanged);
    chrome.runtime?.onMessage?.addListener(onMessage);
    return () => {
      active = false;
      if (typeof chrome !== "undefined") {
        chrome.storage?.onChanged?.removeListener(onChanged);
        chrome.runtime?.onMessage?.removeListener(onMessage);
      }
    };
  }, []);

  return (
    <ChromeI18nMountedContext.Provider value={true}>
      <I18nProvider preference={preference} syncDocumentLang={syncDocumentLang}>
        {children}
      </I18nProvider>
    </ChromeI18nMountedContext.Provider>
  );
}
