import { SettingsView } from "../features/settings/SettingsView";
import type { SettingsSource } from "../features/settings/source";

export function OptionsApp({
  settingsSource,
  surface = "options",
}: {
  settingsSource?: SettingsSource;
  surface?: "options" | "sidepanel";
}) {
  return (
    <SettingsView surface={surface} {...(settingsSource === undefined ? {} : { settingsSource })} />
  );
}
