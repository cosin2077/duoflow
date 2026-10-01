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
  const options =
    typeof window === "undefined" ? undefined : new URLSearchParams(window.location.search);
  const focusCustomTools = options?.get("focus") === "custom-tools";
  const focusTrajectory = options?.get("focus") === "trajectory";
  const trajectoryConversationId = options?.get("conversationId") ?? undefined;
  return (
    <SettingsView
      surface={surface}
      {...(focusTrajectory
        ? {
            initialCategory: "interaction" as const,
            initialSection: "trajectory" as const,
            initialTrajectoryManagerOpen: true,
            ...(trajectoryConversationId === undefined
              ? {}
              : { initialTrajectoryConversationId: trajectoryConversationId }),
          }
        : {})}
      {...(focusCustomTools
        ? { initialCategory: "extensions" as const, initialExtensionSection: "tools" as const }
        : {})}
      {...(onClose === undefined ? {} : { onClose })}
      {...(settingsSource === undefined ? {} : { settingsSource })}
      {...(serverSource === undefined ? {} : { serverSource })}
    />
  );
}
