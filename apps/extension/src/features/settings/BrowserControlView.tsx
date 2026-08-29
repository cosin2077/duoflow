import type { PermissionDomain } from "@web-assist/contracts";
import { PanelsTopLeft } from "lucide-react";

import { PermissionSwitch } from "./PermissionsView";
import type { PermissionAvailability } from "./permission-state";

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
    <section
      className="wa-settings-section"
      aria-labelledby="browser-control-title"
      data-settings-section="browser-control"
    >
      <header className="wa-section-heading">
        <PanelsTopLeft aria-hidden="true" />
        <h2 id="browser-control-title">浏览器控制</h2>
      </header>
      <PermissionSwitch
        label="浏览器控制"
        description="可读取和修改浏览器标签页、分组与窗口状态。"
        permission={permission}
        availability={availability}
        onChange={onChange}
      />
    </section>
  );
}
