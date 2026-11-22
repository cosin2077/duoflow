export const SUPPORTED_LOCALES = ["zh-CN", "en"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_PREFERENCES = ["system", ...SUPPORTED_LOCALES] as const;
export type LocalePreference = (typeof LOCALE_PREFERENCES)[number];

export interface LocaleMeta {
  code: SupportedLocale;
  /** Native language name shown in the language picker regardless of current UI locale. */
  nativeLabel: string;
}

export const LOCALE_METADATA: Record<SupportedLocale, LocaleMeta> = {
  "zh-CN": { code: "zh-CN", nativeLabel: "简体中文" },
  en: { code: "en", nativeLabel: "English" },
};
