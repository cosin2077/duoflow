import type { ServerSource } from "../features/server/source";
import { SettingsView } from "../features/settings/SettingsView";
import type { SettingsSource } from "../features/settings/source";

export function OptionsApp({
  settingsSource,
  serverSource,
  surface = "options",
  onClose,
}: {
  settingsSource?: SettingsSource;
  serverSource?: ServerSource;
  surface?: "options" | "sidepanel";
  onClose?: () => void;
}) {
  const focusCustomTools =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("focus") === "custom-tools";
  return (
    <SettingsView
      surface={surface}
      {...(focusCustomTools
        ? { initialCategory: "extensions" as const, initialExtensionSection: "tools" as const }
        : {})}
      {...(onClose === undefined ? {} : { onClose })}
      {...(settingsSource === undefined ? {} : { settingsSource })}
      {...(serverSource === undefined ? {} : { serverSource })}
    />
  );
}
