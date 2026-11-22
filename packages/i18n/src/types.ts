export const SUPPORTED_LOCALES = ["zh-CN", "en"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_PREFERENCES = ["system", ...SUPPORTED_LOCALES] as const;
export type LocalePreference = (typeof LOCALE_PREFERENCES)[number];

export interface LocaleMeta {
  code: SupportedLocale;
  /** Native language name shown in the language picker regardless of current UI locale. */
  nativeLabel: string;
  /** BCP-47 tag passed to Intl formatters. */
  intlLocale: string;
  /** Intl dateStyle used for history day headers (`long` => 2026年10月16日, `medium` => Oct 16, 2026). */
  dayDateStyle: "long" | "medium";
  /** Lowercase language tag prefixes matched against browser UI language (checked in order). */
  matchPrefixes: readonly string[];
}

export const LOCALE_METADATA: Record<SupportedLocale, LocaleMeta> = {
  "zh-CN": {
    code: "zh-CN",
    nativeLabel: "简体中文",
    intlLocale: "zh-CN",
    dayDateStyle: "long",
    matchPrefixes: ["zh"],
  },
  en: {
    code: "en",
    nativeLabel: "English",
    intlLocale: "en-US",
    dayDateStyle: "medium",
    matchPrefixes: ["en"],
  },
};
