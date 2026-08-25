import type {
  AgentBehaviorSettings,
  CapabilitySettings,
  EnhancedControlSettings,
} from "@web-assist/contracts";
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
  const className = risk ? "wa-switch-line is-risk" : "wa-switch-line";
  return (
    <label className={className}>
      <span>
        <strong>{label}</strong>
        {description ? <small>{description}</small> : null}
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
  agent,
  onCapabilitiesChange,
  onRunJsChange,
  onAgentChange,
}: {
  capabilities: CapabilitySettings;
  enhancedControl: EnhancedControlSettings;
  agent: AgentBehaviorSettings;
  onCapabilitiesChange(settings: CapabilitySettings): void;
  onRunJsChange(enabled: boolean): void;
  onAgentChange(settings: AgentBehaviorSettings): void;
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
        description="add_element / remove_element / set_style / inject_css / create_ui"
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
      <details className="wa-capability-advanced">
        <summary>Agent 自动化与通知</summary>
        <CapabilitySwitch
          label="显示用量总览"
          description="输入框上方展示轮次、上下文、累计 token 与单轮耗时"
          checked={capabilities.showUsageStats}
          onChange={(showUsageStats) => onCapabilitiesChange({ ...capabilities, showUsageStats })}
        />
        <CapabilitySwitch
          label="自动恢复中断任务"
          description="页面刷新、导航或 Service Worker 重启后恢复可继续的运行"
          checked={agent.resumeInterruptedRuns}
          onChange={(resumeInterruptedRuns) => onAgentChange({ ...agent, resumeInterruptedRuns })}
        />
        <CapabilitySwitch
          label="启用 Auto Steering"
          description="由判断模型检查任务是否过早停止，并在上限内自动继续"
          checked={agent.autoSteering}
          risk
          onChange={(autoSteering) => onAgentChange({ ...agent, autoSteering })}
        />
        <CapabilitySwitch
          label="失败后自动反思"
          description="对非瞬时失败蒸馏可复用经验并写入站点或全局长期记忆"
          checked={agent.reasoningBankEnabled}
          onChange={(reasoningBankEnabled) => onAgentChange({ ...agent, reasoningBankEnabled })}
        />
        <CapabilitySwitch
          label="桌面运行通知"
          description="任务完成、失败、状态不确定与恢复时发送浏览器通知"
          checked={agent.desktopNotifications}
          onChange={(desktopNotifications) => onAgentChange({ ...agent, desktopNotifications })}
        />
        <CapabilitySwitch
          label="允许页面 Runtime Plugin"
          description="允许当前网页注册会自动排队、启动或转向 Agent 的声明式订阅"
          checked={capabilities.pageRuntimePluginsEnabled}
          risk
          onChange={(pageRuntimePluginsEnabled) =>
            onCapabilitiesChange({ ...capabilities, pageRuntimePluginsEnabled })
          }
        />
      </details>
    </section>
  );
}
