import { en } from "./locales/en";
import { type MessageCatalog, type MessageKey, zhCN } from "./locales/zh-CN";
import {
  LOCALE_METADATA,
  LOCALE_PREFERENCES,
  type LocaleMeta,
  type LocalePreference,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "./types";

export {
  LOCALE_METADATA,
  LOCALE_PREFERENCES,
  type LocaleMeta,
  type LocalePreference,
  type MessageCatalog,
  type MessageKey,
  SUPPORTED_LOCALES,
  type SupportedLocale,
};

export const MESSAGE_CATALOGS: Record<SupportedLocale, MessageCatalog> = {
  "zh-CN": zhCN,
  en,
};

export type TranslationParams = Record<string, string | number>;

/**
 * Resolves a user locale preference (`system | zh-CN | en`) and browser UI language
 * into a concrete supported locale. Unknown languages fall back to `"en"`.
 */
export function resolveLocale(
  preference: LocalePreference | undefined,
  browserLanguage?: string,
  fallback: SupportedLocale = "en",
): SupportedLocale {
  if (preference && preference !== "system") {
    return preference;
  }
  const normalized = (browserLanguage ?? "").trim().toLowerCase();
  if (normalized.startsWith("zh")) return "zh-CN";
  if (normalized.startsWith("en")) return "en";
  return fallback;
}

export function translate(
  locale: SupportedLocale,
  key: MessageKey,
  params?: TranslationParams,
): string {
  const template = MESSAGE_CATALOGS[locale][key] ?? MESSAGE_CATALOGS["zh-CN"][key];
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

export type Translator = (key: MessageKey, params?: TranslationParams) => string;

export function createTranslator(locale: SupportedLocale): Translator {
  return (key, params) => translate(locale, key, params);
}

const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatDayLabel(
  timestamp: number,
  locale: SupportedLocale = "zh-CN",
  now = Date.now(),
): string {
  const date = new Date(timestamp);
  const day =
    locale === "zh-CN"
      ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
      : new Intl.DateTimeFormat("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        }).format(date);
  if (date.toDateString() === new Date(now).toDateString()) {
    return translate(locale, "history.today", { date: day });
  }
  if (date.toDateString() === new Date(now - 86_400_000).toDateString()) {
    return translate(locale, "history.yesterday", { date: day });
  }
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  weekStart.setHours(0, 0, 0, 0);
  if (date.getTime() >= weekStart.getTime()) {
    const weekday =
      locale === "zh-CN" ? (ZH_WEEKDAYS[date.getDay()] ?? "") : (EN_WEEKDAYS[date.getDay()] ?? "");
    return translate(locale, "history.weekday", { weekday, date: day });
  }
  return day;
}
