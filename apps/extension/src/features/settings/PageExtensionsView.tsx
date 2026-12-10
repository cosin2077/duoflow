import type { PermissionDomain } from "@duoflow/contracts";
import { Puzzle } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { PermissionSwitch } from "./PermissionsView";
import type { PermissionAvailability } from "./permission-state";
import { SettingsSection } from "./SettingsDesign";

export function PageExtensionsView({
  permission,
  availability,
  onChange,
}: {
  permission: PermissionDomain;
  availability: PermissionAvailability["pageExtensions"];
  onChange(enabled: boolean): void;
}) {
  const { t } = useI18n();
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="page-extensions-title"
      data-settings-section="page-extensions"
      title={t("settings.pageExtensions.title")}
      heading={
        <header className="wa-section-heading">
          <Puzzle aria-hidden="true" />
          <h2 id="page-extensions-title">{t("settings.pageExtensions.title")}</h2>
        </header>
      }
    >
      <PermissionSwitch
        label={t("settings.pageExtensions.title")}
        description={t("settings.pageExtensions.desc")}
        permission={permission}
        availability={
          availability.available
            ? availability
            : {
                available: false,
                reason: availability.reason || t("settings.permissions.runJsDefaultReason"),
              }
        }
        showLabel={false}
        onChange={onChange}
      />
    </SettingsSection>
  );
}
