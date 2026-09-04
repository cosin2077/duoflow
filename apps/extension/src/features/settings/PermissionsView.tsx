import type {
  AgentBehaviorSettings,
  CapabilitySettings,
  PermissionDomain,
  PermissionSettings,
} from "@web-assist/contracts";
import { WebAssistIcon } from "../chat/WebAssistIcon";

import type { PermissionAvailability, PermissionName } from "./permission-state";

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
  code,
  advanced,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  risk?: boolean;
  code?: string;
  advanced?: boolean;
  onChange(value: boolean): void;
}) {
  const className = risk ? "wa-switch-line is-risk" : "wa-switch-line";
  return (
    <label className={className} data-settings-level={advanced ? "advanced" : undefined}>
      <span>
        <strong>
          {label} {code ? <code>{code}</code> : null}
        </strong>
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
  agent,
  onCapabilitiesChange,
  onPermissionChange,
  onAgentChange,
}: {
  capabilities: CapabilitySettings;
  permissions: PermissionSettings;
  agent: AgentBehaviorSettings;
  onCapabilitiesChange(settings: CapabilitySettings): void;
  onPermissionChange(name: PermissionName, enabled: boolean): void;
  onAgentChange(settings: AgentBehaviorSettings): void;
}) {
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="capabilities-title"
      data-settings-section="capabilities"
    >
      <header className="wa-section-heading">
        <WebAssistIcon name="puzzle" aria-hidden="true" />
        <h2 id="capabilities-title">能力开关</h2>
      </header>
      <div className="wa-capability-list">
        <label className="wa-field wa-capability-mode">
          <span>工具执行模式</span>
          <select
            aria-label="工具执行模式"
            value={agent.executionMode}
            onChange={(event) => {
              const executionMode = event.currentTarget
                .value as AgentBehaviorSettings["executionMode"];
              if (
                executionMode === "autonomous" &&
                !window.confirm(
                  "自动执行模式会让主 Agent 在不逐项确认的情况下执行页面提交、持久化写入和代码工具。确认启用？",
                )
              ) {
                return;
              }
              onAgentChange({ ...agent, executionMode });
            }}
          >
            <option value="guarded">智能保护（推荐）</option>
            <option value="read_only">只读</option>
            <option value="autonomous">自动执行</option>
          </select>
          <small>
            智能保护只确认提交、持久化写入和代码执行；子代理与翻译始终只读。自动执行仍受工具开关、导航恢复和
            Remote Control 授权约束。
          </small>
        </label>
        <label className="wa-field wa-capability-mode">
          <span>LLM 请求通道</span>
          <select
            aria-label="LLM 请求通道"
            aria-disabled="true"
            defaultValue="extension_background"
          >
            <option value="extension_background">扩展后台 fetch（固定）</option>
          </select>
          <small>
            固定由扩展后台 fetch 发起，可在扩展 Service Worker DevTools Network 查看，不受页面
            CSP/SW 影响。
          </small>
        </label>
        <CapabilitySwitch
          label="启用 DOM 编辑工具组"
          code="add_element / remove_element / set_style / inject_css"
          description="允许 Agent 改动页面结构"
          checked={capabilities.domToolsEnabled}
          advanced
          onChange={(domToolsEnabled) => onCapabilitiesChange({ ...capabilities, domToolsEnabled })}
        />
        <CapabilitySwitch
          label="启用 run_js 工具"
          description="允许 Agent 执行任意页面 JS，能力强，请谨慎开启"
          checked={permissions.enhancedControl.enabled}
          risk
          advanced
          onChange={(enabled) => onPermissionChange("enhancedControl", enabled)}
        />
        <CapabilitySwitch
          label="刷新/重开后自动继续上次任务"
          description="刷新页面或重新打开页面时，继续上一次未完成的任务（关闭时刷新后弹框确认）"
          checked={agent.resumeInterruptedRuns}
          onChange={(resumeInterruptedRuns) => onAgentChange({ ...agent, resumeInterruptedRuns })}
        />
        <CapabilitySwitch
          label="允许跨 Tab Agent 自动运行"
          description="开启后任何页面均可自动派发任务到本页；普通未读通知不受影响。"
          checked={agent.crossTabAutoRun}
          risk
          advanced
          onChange={(crossTabAutoRun) => onAgentChange({ ...agent, crossTabAutoRun })}
        />
        <CapabilitySwitch
          label="启用 Auto Steering"
          description="对话停止时（错误/正常结束/轮数上限等，用户主动停止除外），对照任务目标分析停止原因，判断是否自动模拟用户继续推进任务（可能自动推进，请谨慎开启）"
          checked={agent.autoSteering}
          risk
          onChange={(autoSteering) => onAgentChange({ ...agent, autoSteering })}
        />
        <CapabilitySwitch
          label="正常完成也判断"
          description="默认关闭：对话正常结束时不做判断（省一次请求）。勾选后正常完成也会评估，用于发现「声称完成但实际未完成」的任务"
          checked={agent.autoSteerOnComplete}
          advanced
          onChange={(autoSteerOnComplete) => onAgentChange({ ...agent, autoSteerOnComplete })}
        />
        <CapabilitySwitch
          label="失败后自动总结经验"
          description="请求因可迁移问题失败时，使用模型提炼一条受限经验并追加到长期记忆"
          checked={agent.reasoningBankEnabled}
          risk
          advanced
          onChange={(reasoningBankEnabled) => onAgentChange({ ...agent, reasoningBankEnabled })}
        />
        <CapabilitySwitch
          label="显示用量总览"
          description="输入框上方一行展示轮次 / 上下文 / 累计 token / 单轮耗时"
          checked={capabilities.showUsageStats}
          onChange={(showUsageStats) => onCapabilitiesChange({ ...capabilities, showUsageStats })}
        />
      </div>
    </section>
  );
}

interface NativePermissionsViewProps {
  permissions: PermissionSettings;
  permissionAvailability: PermissionAvailability;
  agent: AgentBehaviorSettings;
  onPermissionChange(name: PermissionName, enabled: boolean): void;
  onAgentChange(settings: AgentBehaviorSettings): void;
}

export function NativePermissionsView({
  permissions,
  permissionAvailability,
  agent,
  onPermissionChange,
  onAgentChange,
}: NativePermissionsViewProps) {
  return (
    <section className="wa-settings-section" data-settings-section="native-permissions">
      <details className="wa-capability-advanced">
        <summary>Chrome 原生授权与通知</summary>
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
