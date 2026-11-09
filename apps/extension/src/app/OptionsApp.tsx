import type { ServerSource } from "../features/server/source";
import { SettingsView } from "../features/settings/SettingsView";
import type { SettingsSource } from "../features/settings/source";

export function OptionsApp({
  settingsSource,
  serverSource,
  surface = "options",
  desktopOptionsLayout = surface === "options",
  onClose,
  focus,
}: {
  settingsSource?: SettingsSource;
  serverSource?: ServerSource;
  surface?: "options" | "sidepanel";
  desktopOptionsLayout?: boolean;
  onClose?: () => void;
  focus?: "model" | "page-source";
}) {
  const options =
    typeof window === "undefined" ? undefined : new URLSearchParams(window.location.search);
  const focusCustomTools = options?.get("focus") === "custom-tools";
  const focusTrajectory = options?.get("focus") === "trajectory";
  const trajectoryConversationId = options?.get("conversationId") ?? undefined;
  return (
    <SettingsView
      surface={surface}
      desktopOptionsLayout={desktopOptionsLayout}
      {...(surface === "sidepanel" && typeof chrome !== "undefined"
        ? {
            onOpenFullSettings: () =>
              chrome.tabs
                .create({
                  url: `${chrome.runtime.getURL("options.html")}?focus=${focus ?? "model"}`,
                  active: true,
                })
                .then(() => undefined),
          }
        : {})}
      {...(focus === "page-source" || options?.get("focus") === "page-source"
        ? {
            initialCategory: "extensions",
            initialSection: "page-source-control",
          }
        : focus === "model" || options?.get("focus") === "model"
          ? {
              initialCategory: "model",
              initialSection: "provider",
            }
          : {})}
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
