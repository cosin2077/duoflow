import type { PermissionDomain } from "@web-assist/contracts";
import { Code2 } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { PermissionSwitch } from "./PermissionsView";
import type { PermissionAvailability } from "./permission-state";
import { SettingsSection } from "./SettingsDesign";

export function PageSourceControlView({
  permission,
  availability,
  onChange,
}: {
  permission: PermissionDomain;
  availability: PermissionAvailability["pageSource"];
  onChange(enabled: boolean): void;
}) {
  const { t } = useI18n();
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="page-source-control-title"
      data-settings-section="page-source-control"
      title={t("settings.pageSource.title")}
      heading={
        <header className="wa-section-heading">
          <Code2 aria-hidden="true" />
          <h2 id="page-source-control-title">{t("settings.pageSource.title")}</h2>
        </header>
      }
    >
      <PermissionSwitch
        label={t("settings.pageSource.title")}
        description={t("settings.pageSource.desc")}
        permission={permission}
        availability={availability}
        showLabel={false}
        onChange={onChange}
      />
    </SettingsSection>
  );
}
