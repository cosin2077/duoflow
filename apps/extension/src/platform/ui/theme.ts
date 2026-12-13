import type { UiThemePreference } from "@duoflow/contracts";

export const UI_THEME_ATTRIBUTE = "data-wa-theme";
export const UI_THEME_PREFERENCES = ["system", "light", "dark"] as const;

export function isUiThemePreference(value: unknown): value is UiThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

export function applyUiThemeAttribute(
  target: HTMLElement | null | undefined,
  theme: UiThemePreference,
): void {
  if (!target) return;
  if (theme === "light" || theme === "dark") {
    target.setAttribute(UI_THEME_ATTRIBUTE, theme);
  } else {
    target.removeAttribute(UI_THEME_ATTRIBUTE);
  }
}

export function broadcastUiThemeChange(theme: UiThemePreference): void {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
  try {
    void Promise.resolve(
      chrome.runtime.sendMessage({ type: "duoflow.uiTheme.changed", uiTheme: theme }),
    ).catch(() => undefined);
  } catch {
    // Ignore when no runtime listener is attached (e.g. standalone tests).
  }
}
