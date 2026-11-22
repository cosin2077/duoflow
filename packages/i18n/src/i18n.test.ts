import { describe, expect, it } from "vitest";
import {
  createTranslator,
  formatClock,
  formatDayLabel,
  MESSAGE_CATALOGS,
  resolveLocale,
  SUPPORTED_LOCALES,
} from "./index";

describe("@web-assist/i18n", () => {
  it("resolves explicit preferences and browser language fallbacks", () => {
    expect(resolveLocale("zh-CN", "en-US")).toBe("zh-CN");
    expect(resolveLocale("en", "zh-CN")).toBe("en");
    expect(resolveLocale("system", "zh-TW")).toBe("zh-CN");
    expect(resolveLocale("system", "en-GB")).toBe("en");
    expect(resolveLocale("system", "fr-FR")).toBe("en");
    expect(resolveLocale(undefined, undefined)).toBe("en");
  });

  it("interpolates named placeholders cleanly across locales", () => {
    const tZh = createTranslator("zh-CN");
    const tEn = createTranslator("en");
    expect(tZh("notifications.completed", { product: "Web Assist" })).toBe("Web Assist 任务已完成");
    expect(tEn("notifications.completed", { product: "Web Assist" })).toBe(
      "Web Assist task completed",
    );
  });

  it("keeps exact key and placeholder parity across every supported locale", () => {
    const baseKeys = Object.keys(MESSAGE_CATALOGS["zh-CN"]).sort();
    const extractPlaceholders = (text: string) =>
      [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = MESSAGE_CATALOGS[locale];
      expect(Object.keys(catalog).sort()).toEqual(baseKeys);
      for (const key of baseKeys) {
        const baseValue =
          MESSAGE_CATALOGS["zh-CN"][key as keyof (typeof MESSAGE_CATALOGS)["zh-CN"]];
        const value = catalog[key as keyof typeof catalog];
        expect(value.trim().length, `${locale}:${key} must be non-empty`).toBeGreaterThan(0);
        expect(extractPlaceholders(value), `${locale}:${key} placeholder mismatch`).toEqual(
          extractPlaceholders(baseValue),
        );
      }
    }
  });

  it("formats day labels and clocks in both zh-CN and en", () => {
    const now = new Date(2026, 9, 16, 18, 0).getTime();
    expect(formatClock(new Date(2026, 9, 16, 9, 5).getTime())).toBe("09:05");
    expect(formatDayLabel(new Date(2026, 9, 16, 9, 5).getTime(), "zh-CN", now)).toBe(
      "今天 · 2026年10月16日",
    );
    expect(formatDayLabel(new Date(2026, 9, 16, 9, 5).getTime(), "en", now)).toBe(
      "Today · Oct 16, 2026",
    );
    expect(formatDayLabel(new Date(2026, 9, 15, 23, 1).getTime(), "en", now)).toBe(
      "Yesterday · Oct 15, 2026",
    );
  });
});
