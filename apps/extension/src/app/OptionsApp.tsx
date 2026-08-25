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
  return (
    <SettingsView
      surface={surface}
      {...(onClose === undefined ? {} : { onClose })}
      {...(settingsSource === undefined ? {} : { settingsSource })}
      {...(serverSource === undefined ? {} : { serverSource })}
    />
  );
}
