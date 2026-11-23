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

type ExtractPlaceholderNames<S extends string> = S extends `${string}{${infer Param}}${infer Rest}`
  ? Param | ExtractPlaceholderNames<Rest>
  : never;

export type StaticMessageKey = {
  [K in MessageKey]: [ExtractPlaceholderNames<(typeof zhCN)[K]>] extends [never] ? K : never;
}[MessageKey];

export type ParameterizedMessageKey = Exclude<MessageKey, StaticMessageKey>;

export type TranslationParams<K extends MessageKey = MessageKey> = [
  ExtractPlaceholderNames<(typeof zhCN)[K]>,
] extends [never]
  ? Record<never, never>
  : Record<ExtractPlaceholderNames<(typeof zhCN)[K]>, string | number>;

type TranslateArgs<K extends MessageKey> = [ExtractPlaceholderNames<(typeof zhCN)[K]>] extends [
  never,
]
  ? []
  : [params: Record<ExtractPlaceholderNames<(typeof zhCN)[K]>, string | number>];

/**
 * Resolves a user locale preference (`system | zh-CN | en | ...`) and browser UI language
 * into a concrete supported locale using `LOCALE_METADATA[code].matchPrefixes`.
 * Unknown languages fall back to `"en"`.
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
  if (normalized) {
    for (const code of SUPPORTED_LOCALES) {
      const prefixes = LOCALE_METADATA[code].matchPrefixes;
      if (prefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}-`))) {
        return code;
      }
    }
  }
  return fallback;
}

export function translate<K extends MessageKey>(
  locale: SupportedLocale,
  key: K,
  ...args: TranslateArgs<K>
): string {
  const template = MESSAGE_CATALOGS[locale][key] ?? MESSAGE_CATALOGS["zh-CN"][key];
  const params = args[0] as Record<string, string | number> | undefined;
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

export type Translator = <K extends MessageKey>(key: K, ...args: TranslateArgs<K>) => string;
export type TranslateFn = Translator;
export type LocaleCode = SupportedLocale;

export function createTranslator(locale: SupportedLocale): Translator {
  return (key, ...args) => translate(locale, key, ...args);
}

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
  const meta = LOCALE_METADATA[locale];
  const day = new Intl.DateTimeFormat(meta.intlLocale, {
    dateStyle: meta.dayDateStyle,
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
    const weekday = new Intl.DateTimeFormat(meta.intlLocale, { weekday: "short" }).format(date);
    return translate(locale, "history.weekday", { weekday, date: day });
  }
  return day;
}
