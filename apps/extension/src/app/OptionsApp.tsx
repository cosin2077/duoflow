import { PRODUCT_NAME } from "@duoflow/brand";
import { useEffect } from "react";
import type { ServerSource } from "../features/server/source";
import type { SettingsContext } from "../features/settings/contracts";
import { SettingsView } from "../features/settings/SettingsView";
import type { SettingsSource } from "../features/settings/source";
import { chromeExtensionSource } from "../features/shell/source";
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

const focusSections: Partial<
  Record<OptionsFocus, { initialCategory: string; initialSection?: string }>
> = {
  model: { initialCategory: "model", initialSection: "provider" },
  agent: { initialCategory: "agent", initialSection: "capabilities" },
  commands: { initialCategory: "extensions", initialSection: "slash-commands" },
  "starter-templates": { initialCategory: "extensions", initialSection: "starter-templates" },
  general: { initialCategory: "services", initialSection: "extension-state" },
  "page-source": { initialCategory: "extensions", initialSection: "page-source-control" },
  trajectory: { initialCategory: "interaction", initialSection: "trajectory" },
};

export function OptionsApp({
  settingsSource,
  serverSource,
  surface = "options",
  desktopOptionsLayout = surface === "options",
  onClose,
  onAskAgentConfig,
  focus,
}: {
  settingsSource?: SettingsSource;
  serverSource?: ServerSource;
  surface?: "options" | "sidepanel";
  desktopOptionsLayout?: boolean;
  onClose?: () => void;
  onAskAgentConfig?: (prompt: string) => void;
  focus?: "model" | "page-source";
}) {
  const params =
    typeof window === "undefined" ? undefined : new URLSearchParams(window.location.search);
  const requestedFocus = focus ?? params?.get("focus");
  const section =
    requestedFocus && Object.hasOwn(focusSections, requestedFocus)
      ? focusSections[requestedFocus as OptionsFocus]
      : undefined;
  const initialSiteContext =
    surface === "options" ? readSiteContext(params?.get("siteOrigin")) : undefined;
  const trajectoryConversationId = params?.get("conversationId") ?? undefined;
  return (
    <ChromeI18nProvider syncDocumentLang>
      {surface === "options" ? <OptionsTitleSync /> : null}
      <SettingsView
        surface={surface}
        desktopOptionsLayout={desktopOptionsLayout}
        {...(surface === "sidepanel" && typeof chrome !== "undefined"
          ? {
              onOpenFullSettings: (destination: OptionsFocus) =>
                chromeExtensionSource.openSettings({ focus: destination, siteScope: true }),
            }
          : {})}
        {...section}
        {...(initialSiteContext === undefined ? {} : { initialSiteContext })}
        {...(requestedFocus === "trajectory"
          ? {
              initialTrajectoryManagerOpen: true,
              ...(trajectoryConversationId === undefined
                ? {}
                : { initialTrajectoryConversationId: trajectoryConversationId }),
            }
          : {})}
        {...(requestedFocus === "custom-tools"
          ? { initialCategory: "extensions", initialExtensionSection: "tools" as const }
          : {})}
        {...(onClose === undefined ? {} : { onClose })}
        {...(onAskAgentConfig === undefined ? {} : { onAskAgentConfig })}
        {...(settingsSource === undefined ? {} : { settingsSource })}
        {...(serverSource === undefined ? {} : { serverSource })}
      />
    </ChromeI18nProvider>
  );
}
