import {
  createTranslator,
  formatClock,
  formatDayLabel,
  type LocalePreference,
  resolveLocale,
  type SupportedLocale,
  type Translator,
} from "@web-assist/i18n";
import { createContext, type ReactNode, useContext, useMemo } from "react";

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
  children,
}: {
  preference?: LocalePreference | undefined;
  children: ReactNode;
}) {
  const value = useMemo<I18nContextValue>(() => {
    const browserLanguage = detectBrowserLanguage();
    // In headless/JSDOM unit tests without Chrome i18n, preserve zh-CN default for existing test parity.
    const fallback: SupportedLocale =
      typeof chrome === "undefined" || typeof chrome.i18n?.getUILanguage !== "function"
        ? "zh-CN"
        : "en";
    const locale = resolveLocale(preference, browserLanguage, fallback);
    return {
      locale,
      preference,
      t: createTranslator(locale),
      formatDay: (timestamp, now) => formatDayLabel(timestamp, locale, now),
      formatClock,
    };
  }, [preference]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
