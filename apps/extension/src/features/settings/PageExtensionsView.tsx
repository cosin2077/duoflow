import type { PermissionDomain } from "@web-assist/contracts";
import { Puzzle } from "lucide-react";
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
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="page-extensions-title"
      data-settings-section="page-extensions"
      title="页面扩展"
      heading={
        <header className="wa-section-heading">
          <Puzzle aria-hidden="true" />
          <h2 id="page-extensions-title">页面扩展</h2>
        </header>
      }
    >
      <PermissionSwitch
        label="页面扩展"
        description="允许当前网页注册 Page Tool 与 Runtime Plugin；每次执行仍校验文档身份。"
        permission={permission}
        availability={availability}
        showLabel={false}
        onChange={onChange}
      />
    </SettingsSection>
  );
}
