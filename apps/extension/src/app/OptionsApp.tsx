import { PRODUCT_NAME } from "@duoflow/brand";
import { useEffect } from "react";
import type { GitHubSyncSource } from "../features/github-sync/source";
import type { ServerSource } from "../features/server/source";
import type { SettingsContext } from "../features/settings/contracts";
import { SettingsView } from "../features/settings/SettingsView";
import { resolveOptionsFocus } from "../features/settings/settings-registry";
import type { SettingsSource } from "../features/settings/source";
import { chromeExtensionSource } from "../features/shell/source";
import { MicPermissionView } from "../features/vision-stream/MicPermissionView";
import { ChromeI18nProvider, useI18n } from "../platform/i18n/I18nContext";
import type { OptionsFocus } from "../platform/messaging/background-handler";

function OptionsTitleSync() {
  const { t } = useI18n();
  useEffect(() => {
    document.title = t("pageTitle.options", { product: PRODUCT_NAME });
  }, [t]);
  return null;
}

function readSiteContext(origin: string | null | undefined): SettingsContext | undefined {
  if (!origin) return;
  try {
    const url = new URL(origin);
    if ((url.protocol === "https:" || url.protocol === "http:") && url.origin === origin) {
      return { siteKey: url.host, siteOrigin: url.origin };
    }
  } catch {
    // An invalid deep link falls back to the standard settings context.
  }
}

export function OptionsApp({
  settingsSource,
  serverSource,
  githubSyncSource,
  surface = "options",
  onClose,
  onAskAgentConfig,
  focus,
}: {
  settingsSource?: SettingsSource;
  serverSource?: ServerSource;
  githubSyncSource?: GitHubSyncSource;
  surface?: "options" | "sidepanel";
  onClose?: () => void;
  onAskAgentConfig?: (prompt: string) => void;
  focus?: "model" | "page-source";
}) {
  const params =
    typeof window === "undefined" ? undefined : new URLSearchParams(window.location.search);
  const micPermissionMode = surface === "options" && params?.get("micPermission") === "1";
  if (micPermissionMode) {
    return (
      <ChromeI18nProvider syncDocumentLang>
        <OptionsTitleSync />
        <MicPermissionView />
      </ChromeI18nProvider>
    );
  }
  const requestedFocus = focus ?? params?.get("focus");
  const focusTarget = resolveOptionsFocus(requestedFocus);
  const initialSiteContext =
    surface === "options" ? readSiteContext(params?.get("siteOrigin")) : undefined;
  const trajectoryConversationId = params?.get("conversationId") ?? undefined;
  return (
    <ChromeI18nProvider syncDocumentLang>
      {surface === "options" ? <OptionsTitleSync /> : null}
      <SettingsView
        surface={surface}
        {...(surface === "sidepanel" && typeof chrome !== "undefined"
          ? {
              onOpenFullSettings: (destination: OptionsFocus) =>
                chromeExtensionSource.openSettings({ focus: destination, siteScope: true }),
            }
          : {})}
        {...focusTarget}
        {...(initialSiteContext === undefined ? {} : { initialSiteContext })}
        {...(requestedFocus === "trajectory" && trajectoryConversationId !== undefined
          ? { initialTrajectoryConversationId: trajectoryConversationId }
          : {})}
        {...(onClose === undefined ? {} : { onClose })}
        {...(onAskAgentConfig === undefined ? {} : { onAskAgentConfig })}
        {...(settingsSource === undefined ? {} : { settingsSource })}
        {...(serverSource === undefined ? {} : { serverSource })}
        {...(githubSyncSource === undefined ? {} : { githubSyncSource })}
      />
    </ChromeI18nProvider>
  );
}
