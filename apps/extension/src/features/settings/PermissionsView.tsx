import type {
  AgentBehaviorSettings,
  CapabilitySettings,
  PermissionDomain,
  PermissionSettings,
} from "@web-assist/contracts";
import { Puzzle } from "lucide-react";

import type { PermissionAvailability, PermissionName } from "./permission-state";
import { useDebouncedCommit } from "./use-debounced-commit";

export function PermissionSwitch({
  label,
  description,
  permission,
  availability,
  onChange,
}: {
  label: string;
  description: string;
  permission: PermissionDomain;
  availability: PermissionAvailability[PermissionName];
  onChange(enabled: boolean): void;
}) {
  return (
    <div className="wa-switch-line is-risk">
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
        {!availability.available && availability.reason ? (
          <small>{availability.reason}</small>
        ) : null}
        {permission.acknowledgedAt !== undefined ? (
          <small>已确认于 {new Date(permission.acknowledgedAt).toLocaleString("zh-CN")}</small>
        ) : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-checked={permission.enabled}
        checked={permission.enabled}
        disabled={!availability.available}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </div>
  );
}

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
  permissions,
  permissionAvailability,
  agent,
  onCapabilitiesChange,
  onPermissionChange,
  onRemoteClientNameChange,
  onAgentChange,
}: {
  capabilities: CapabilitySettings;
  permissions: PermissionSettings;
  permissionAvailability: PermissionAvailability;
  agent: AgentBehaviorSettings;
  onCapabilitiesChange(settings: CapabilitySettings): void;
  onPermissionChange(name: PermissionName, enabled: boolean): void;
  onRemoteClientNameChange(clientName: string): void;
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
      <PermissionSwitch
        label="远程控制"
        description="允许来自已配置远程端的任务请求本地浏览器操作。"
        permission={permissions.remoteControl}
        availability={permissionAvailability.remoteControl}
        onChange={(enabled) => onPermissionChange("remoteControl", enabled)}
      />
      <RemoteClientNameField
        value={permissions.remoteControl.clientName}
        onSave={onRemoteClientNameChange}
      />
      <PermissionSwitch
        label="增强页面控制"
        description="允许 Agent 通过 Chrome User Scripts 执行页面脚本。"
        permission={permissions.enhancedControl}
        availability={permissionAvailability.enhancedControl}
        onChange={(enabled) => onPermissionChange("enhancedControl", enabled)}
      />
      <PermissionSwitch
        label="Native Companion"
        description="允许扩展连接本机 Companion，以访问浏览器外的本地能力。"
        permission={permissions.companion}
        availability={permissionAvailability.companion}
        onChange={(enabled) => onPermissionChange("companion", enabled)}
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
          label="允许跨 Tab 自动运行"
          description="允许其他已打开页面按精确 Tab ID 投递 Agent 任务或 Steering；默认只接收通知"
          checked={agent.crossTabAutoRun}
          risk
          onChange={(crossTabAutoRun) => onAgentChange({ ...agent, crossTabAutoRun })}
        />
        <CapabilitySwitch
          label="启用 Auto Steering"
          description="由判断模型检查任务是否过早停止，并在上限内自动继续"
          checked={agent.autoSteering}
          risk
          onChange={(autoSteering) => onAgentChange({ ...agent, autoSteering })}
        />
        <CapabilitySwitch
          label="正常完成也判断"
          description="Agent 正常结束后仍调用判断模型识别假完成；默认关闭以避免额外请求"
          checked={agent.autoSteerOnComplete}
          onChange={(autoSteerOnComplete) => onAgentChange({ ...agent, autoSteerOnComplete })}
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
      </details>
    </section>
  );
}

function RemoteClientNameField({ value, onSave }: { value: string; onSave(value: string): void }) {
  const { draft, setDraft, flush } = useDebouncedCommit({
    value,
    onCommit: onSave,
    isValid: (next) => next.trim().length > 0 && next.trim().length <= 120,
  });
  return (
    <label className="wa-field wa-remote-client-name">
      <span>远程控制客户端名称</span>
      <input
        aria-label="远程控制客户端名称"
        value={draft}
        maxLength={120}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <small>仅用于已授权 Server 识别这台浏览器，不进入配置或云端备份。</small>
    </label>
  );
}
