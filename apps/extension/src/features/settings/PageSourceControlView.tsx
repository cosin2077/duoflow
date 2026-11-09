import type { PermissionDomain } from "@web-assist/contracts";
import { Code2 } from "lucide-react";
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
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="page-source-control-title"
      data-settings-section="page-source-control"
      title="页面源码"
      heading={
        <header className="wa-section-heading">
          <Code2 aria-hidden="true" />
          <h2 id="page-source-control-title">页面源码</h2>
        </header>
      }
    >
      <PermissionSwitch
        label="页面源码"
        description="允许采集、搜索和按行读取当前页面及网络资源源码，并通过 CSS Overlay 修改已授权页面；JavaScript Overlay 还需增强页面控制权限。"
        permission={permission}
        availability={availability}
        showLabel={false}
        onChange={onChange}
      />
    </SettingsSection>
  );
}
