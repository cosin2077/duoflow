import type { PermissionDomain } from "@web-assist/contracts";
import { PanelsTopLeft } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { PermissionSwitch } from "./PermissionsView";
import type { PermissionAvailability } from "./permission-state";
import { SettingsSection } from "./SettingsDesign";

export function BrowserControlView({
  permission,
  availability,
  onChange,
}: {
  permission: PermissionDomain;
  availability: PermissionAvailability["browserControl"];
  onChange(enabled: boolean): void;
}) {
  const { t } = useI18n();
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="browser-control-title"
      data-settings-section="browser-control"
      title={t("settings.browserControl.title")}
      heading={
        <header className="wa-section-heading">
          <PanelsTopLeft aria-hidden="true" />
          <h2 id="browser-control-title">{t("settings.browserControl.title")}</h2>
        </header>
      }
    >
      <PermissionSwitch
        label={t("settings.browserControl.title")}
        description={t("settings.browserControl.desc")}
        permission={permission}
        availability={availability}
        showLabel={false}
        onChange={onChange}
      />
    </SettingsSection>
  );
}
