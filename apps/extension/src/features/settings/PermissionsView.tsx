import type { CapabilitySettings, EnhancedControlSettings } from "@web-assist/contracts";
import { Puzzle } from "lucide-react";

function CapabilitySwitch({
  label,
  description,
  checked,
  risk,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  risk?: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <label className={risk ? "wa-switch-line is-risk" : "wa-switch-line"}>
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </label>
  );
}

export function PermissionsView({
  capabilities,
  enhancedControl,
  onCapabilitiesChange,
  onRunJsChange,
}: {
  capabilities: CapabilitySettings;
  enhancedControl: EnhancedControlSettings;
  onCapabilitiesChange(settings: CapabilitySettings): void;
  onRunJsChange(enabled: boolean): void;
}) {
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="capabilities-title"
      data-settings-section="capabilities"
    >
      <header className="wa-section-heading">
        <Puzzle aria-hidden="true" />
        <h2 id="capabilities-title">能力开关</h2>
      </header>
      <CapabilitySwitch
        label="启用 DOM 编辑工具组"
        description="add_element / remove_element / set_style / inject_css"
        checked={capabilities.domToolsEnabled}
        onChange={(domToolsEnabled) => onCapabilitiesChange({ ...capabilities, domToolsEnabled })}
      />
      <CapabilitySwitch
        label="启用 run_js 工具"
        description="允许 Agent 通过 Chrome User Scripts 执行页面脚本"
        checked={capabilities.runJsEnabled && enhancedControl.enabled}
        risk
        onChange={onRunJsChange}
      />
      <CapabilitySwitch
        label="显示用量总览"
        description="在输入框上方显示轮次、上下文、累计 token 与单轮耗时"
        checked={capabilities.showUsageStats}
        onChange={(showUsageStats) => onCapabilitiesChange({ ...capabilities, showUsageStats })}
      />
    </section>
  );
}
