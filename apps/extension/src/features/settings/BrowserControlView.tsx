import type { PermissionDomain } from "@web-assist/contracts";
import { PanelsTopLeft } from "lucide-react";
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
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="browser-control-title"
      data-settings-section="browser-control"
      title="浏览器控制"
      heading={
        <header className="wa-section-heading">
          <PanelsTopLeft aria-hidden="true" />
          <h2 id="browser-control-title">浏览器控制</h2>
        </header>
      }
    >
      <PermissionSwitch
        label="浏览器控制"
        description="可读取和修改浏览器标签页、分组与窗口状态。任务替你点击网页时需要 Chrome 调试权限：浏览器顶部会出现黄色提示条，任务结束或空闲约 30 秒后自动消失。"
        permission={permission}
        availability={availability}
        showLabel={false}
        onChange={onChange}
      />
    </SettingsSection>
  );
}
