import type {
  AgentBehaviorSettings,
  CapabilitySettings,
  PermissionDomain,
  PermissionSettings,
  UiLocalePreference,
} from "@web-assist/contracts";
import { LOCALE_METADATA, SUPPORTED_LOCALES } from "@web-assist/i18n";
import { useId } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import type { PermissionAvailability, PermissionName } from "./permission-state";
import {
  SettingsField,
  SettingsGroup,
  SettingsSection,
  SettingsSwitchRow,
  useSettingsDesign,
} from "./SettingsDesign";
import { SettingsSelect } from "./SettingsSelect";
import safetyStyles from "./settings-safety-reference.css?inline";

/**
 * 安全边界的既有事实说明。这里只复述产品现有行为（Chrome 注入范围 + 无域名白名单能力），
 * 不参与任何授权计算，也不新增审批行为。
 */
const SAFETY_SCOPE_NOTE =
  "当前没有域名白名单/黑名单的持久化与执行能力，因此这里不提供域名规则。页面自动化仍只在 Chrome 允许注入的 http/https 页面内运行；chrome://、扩展商店与其它扩展页不会被注入。";

/** 矩阵卡内的次级小节标题（纯视觉分组，无 ARIA 语义负担）。 */
function SafetySubgroupTitle({ children }: { children: string }) {
  return (
    <p className="wa-safety-subgroup-title" aria-hidden="true">
      {children}
    </p>
  );
}

export function PermissionSwitch({
  label,
  description,
  permission,
  availability,
  showLabel = true,
  onChange,
}: {
  label: string;
  description: string;
  permission: PermissionDomain;
  availability: PermissionAvailability[PermissionName];
  showLabel?: boolean;
  onChange(enabled: boolean): void;
}) {
  const sidepanel = useSettingsDesign();
  if (sidepanel)
    return (
      <SettingsSwitchRow
        label={label}
        description={
          !availability.available && availability.reason ? availability.reason : description
        }
        checked={permission.enabled}
        disabled={!availability.available && !permission.enabled}
        onChange={onChange}
      />
    );
  return (
    <label className="wa-switch-line is-risk">
      <span>
        <strong className={showLabel ? undefined : "wa-sr-only"}>{label}</strong>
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
        disabled={!availability.available && !permission.enabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </label>
  );
}

function CapabilityRow({
  id,
  label,
  description,
  riskNote,
  checked,
  risk,
  riskLite,
  code,
  advanced,
  disabled = false,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  riskNote?: string;
  checked: boolean;
  risk?: boolean;
  riskLite?: boolean;
  code?: string;
  advanced?: boolean;
  disabled?: boolean;
  onChange(value: boolean): void;
}) {
  const sidepanel = useSettingsDesign();
  if (sidepanel)
    return (
      <SettingsSwitchRow
        id={id}
        label={label}
        description={description}
        checked={checked}
        disabled={disabled}
        advanced={advanced}
        onChange={onChange}
      />
    );
  return (
    <div
      className={`wa-capability-row${risk ? " wa-risk" : ""}${riskLite ? " wa-risk-lite" : ""}`}
      data-settings-level={advanced ? "advanced" : undefined}
    >
      <label className="wa-capability-copy" htmlFor={id}>
        <strong>{label}</strong>
        <span>
          {description}
          {code ? (
            <>
              ：<code>{code}</code>
            </>
          ) : null}
        </span>
        {riskNote ? <span className="wa-capability-risk-note">{riskNote}</span> : null}
      </label>
      <label className="wa-switch" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-checked={checked}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span className="wa-switch-track" aria-hidden="true" />
      </label>
    </div>
  );
}

export function PermissionsView({
  capabilities,
  permissions,
  agent,
  enhancedControlAvailability = { available: true },
  onCapabilitiesChange,
  onPermissionChange,
  onAgentChange,
}: {
  capabilities: CapabilitySettings;
  permissions: PermissionSettings;
  agent: AgentBehaviorSettings;
  enhancedControlAvailability?: PermissionAvailability["enhancedControl"];
  onCapabilitiesChange(settings: CapabilitySettings): void;
  onPermissionChange(name: PermissionName, enabled: boolean): void;
  onAgentChange(settings: AgentBehaviorSettings): void;
}) {
  const sidepanel = useSettingsDesign();
  const modeDescriptionId = useId();
  const changeExecutionMode = (executionMode: AgentBehaviorSettings["executionMode"]) => {
    if (
      executionMode === "autonomous" &&
      !window.confirm(
        "自动执行模式会让主 Agent 在不逐项确认的情况下执行页面提交、持久化写入和代码工具。确认启用？",
      )
    ) {
      return;
    }
    onAgentChange({ ...agent, executionMode });
  };
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="capabilities-title"
      data-settings-section="capabilities"
      title="能力开关"
      groupedChildren={sidepanel}
      heading={
        <header className={`wa-section-heading${sidepanel ? "" : " wa-sr-only"}`}>
          <WebAssistIcon name="puzzle" aria-hidden="true" />
          <h2 id="capabilities-title">能力开关</h2>
        </header>
      }
    >
      <div className="wa-capability-list wa-safety-stack">
        <section className="wa-capability-subgroup" aria-label="执行与权限">
          <div className="wa-capability-group-title wa-safety-card-head">
            <span>执行与权限</span>
          </div>
          <div className="wa-capability-subgroup-card wa-set-group-box">
            {sidepanel ? (
              <SettingsField
                label="工具执行模式"
                id="wa-permissionsview-1"
                help={<>按需确认只在提交、持久化写入和执行代码前确认；子代理与翻译始终只读。</>}
              >
                <div className="wa-sidepanel-execution-mode">
                  <fieldset id="wa-permissionsview-1" className="wa-sidepanel-execution-segments">
                    <legend className="wa-sr-only">工具执行模式</legend>
                    {(
                      [
                        ["read_only", "只读"],
                        ["guarded", "按需确认"],
                        ["autonomous", "自动执行"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={agent.executionMode === value}
                        onClick={() => changeExecutionMode(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </fieldset>
                  <p className="wa-sidepanel-execution-help">
                    {agent.executionMode === "read_only" ? (
                      "仅读取页面并回答，不执行页面写入或代码工具。"
                    ) : agent.executionMode === "guarded" ? (
                      <>
                        <span className="wa-sidepanel-execution-recommendation">推荐</span>
                        只读操作直接执行；提交、持久化写入和代码工具先确认。
                      </>
                    ) : (
                      "主 Agent 可直接执行高风险操作；仍受硬性安全规则限制。"
                    )}
                  </p>
                </div>
              </SettingsField>
            ) : (
              <fieldset className="wa-execution-presets" aria-label="工具执行模式">
                <legend>全局执行模式</legend>
                <div className="wa-execution-preset-grid">
                  {(
                    [
                      ["read_only", "只读", "只读取页面并回答，不执行页面写入或代码工具。"],
                      [
                        "guarded",
                        "按需确认",
                        "只读操作直接执行；提交、持久化写入和代码工具先确认。",
                      ],
                      [
                        "autonomous",
                        "自动执行",
                        "主 Agent 可直接执行高风险操作；仍受硬性安全规则限制。",
                      ],
                    ] as const
                  ).map(([value, title, description]) => (
                    <button
                      key={value}
                      type="button"
                      aria-label={title}
                      aria-describedby={`${modeDescriptionId}-${value}`}
                      aria-pressed={agent.executionMode === value}
                      onClick={() => changeExecutionMode(value)}
                    >
                      <strong>{title}</strong>
                      {value === "guarded" ? <small>推荐</small> : null}
                      <span id={`${modeDescriptionId}-${value}`}>{description}</span>
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            <CapabilityRow
              id="wa-full-access"
              label="完全访问权限"
              description="允许主 Agent 自动执行页面提交、持久化写入、代码工具及 Server 文件/命令等高风险操作；仍受硬性安全规则限制。"
              riskNote="仅在本会话跟随全局且全局非只读时生效；会话单独选择自动执行不会启用此权限。"
              checked={agent.fullAccessEnabled}
              risk
              onChange={(fullAccessEnabled) => {
                if (
                  fullAccessEnabled &&
                  !window.confirm(
                    "完全访问权限会让主 Agent 自动执行高风险操作，包括页面提交、持久化写入、代码工具、Server 文件与命令。确认启用？",
                  )
                ) {
                  return;
                }
                onAgentChange({ ...agent, fullAccessEnabled });
              }}
            />
            {sidepanel ? <small>跟随全局且非只读时生效。</small> : null}
            <SettingsField
              label={sidepanel ? "请求通道" : "LLM 请求通道"}
              id="wa-permissionsview-2"
              optionsTag="div"
              optionsClassName="wa-field wa-capability-mode wa-capability-transport"
              advanced
              help={
                <>
                  固定由扩展后台 fetch 发起，可在扩展 Service Worker DevTools Network 查看，不受页面
                  CSP/SW 影响。
                </>
              }
            >
              <div className="wa-capability-transport-control">
                <SettingsSelect
                  id="wa-permissionsview-2"
                  ariaLabel="LLM 请求通道"
                  value="fetch"
                  options={[{ value: "fetch", label: "扩展后台 fetch（固定）" }]}
                  disabled
                  onChange={() => undefined}
                />
                <WebAssistIcon
                  className="wa-capability-transport-indicator"
                  name="pin"
                  aria-hidden="true"
                />
              </div>
            </SettingsField>
          </div>
        </section>
        <section className="wa-capability-subgroup" aria-label="工具权限矩阵">
          <div className="wa-capability-group-title wa-safety-card-head">
            <span>工具权限矩阵</span>
          </div>
          <div className="wa-capability-subgroup-card wa-set-group-box">
            <CapabilityRow
              id="wa-dom-tools"
              label="启用 DOM 编辑工具组"
              code="add_element / remove_element / set_style / inject_css"
              description="允许 Agent 改动页面结构"
              checked={capabilities.domToolsEnabled}
              advanced
              onChange={(domToolsEnabled) =>
                onCapabilitiesChange({ ...capabilities, domToolsEnabled })
              }
            />
            <CapabilityRow
              id="wa-run-js"
              label="启用 run_js 工具"
              description={
                !enhancedControlAvailability.available
                  ? `不可用原因：${enhancedControlAvailability.reason ?? "请先在 Chrome 扩展详情允许用户脚本"}`
                  : "允许 Agent 执行任意页面 JS，能力强，请谨慎开启"
              }
              checked={permissions.enhancedControl.enabled}
              disabled={
                !enhancedControlAvailability.available && !permissions.enhancedControl.enabled
              }
              riskLite
              advanced
              onChange={(enabled) => onPermissionChange("enhancedControl", enabled)}
            />
            <SafetySubgroupTitle>自动运行</SafetySubgroupTitle>
            <CapabilityRow
              id="wa-resume-pending"
              label="刷新/重开后自动继续上次任务"
              description="刷新页面或重新打开页面时，继续上一次未完成的任务（关闭时刷新后弹框确认）"
              checked={agent.resumeInterruptedRuns}
              onChange={(resumeInterruptedRuns) =>
                onAgentChange({ ...agent, resumeInterruptedRuns })
              }
            />
            <CapabilityRow
              id="wa-cross-tab-auto-run"
              label="允许跨 Tab Agent 自动运行"
              description="开启后任何页面均可自动派发任务到本页；普通未读通知不受影响。"
              checked={agent.crossTabAutoRun}
              riskLite
              advanced
              onChange={(crossTabAutoRun) => onAgentChange({ ...agent, crossTabAutoRun })}
            />
            <CapabilityRow
              id="wa-auto-steer"
              label="启用 Auto Steering"
              description="对话停止时（错误/正常结束/轮数上限等，用户主动停止除外），对照任务目标分析停止原因，判断是否自动模拟用户继续推进任务（可能自动推进，请谨慎开启）"
              checked={agent.autoSteering}
              riskLite
              onChange={(autoSteering) => onAgentChange({ ...agent, autoSteering })}
            />
            <CapabilityRow
              id="wa-auto-steer-complete"
              label="正常完成也判断"
              description="默认关闭：对话正常结束时不做判断（省一次请求）。勾选后正常完成也会评估，用于发现「声称完成但实际未完成」的任务"
              checked={agent.autoSteerOnComplete}
              advanced
              onChange={(autoSteerOnComplete) => onAgentChange({ ...agent, autoSteerOnComplete })}
            />
            <CapabilityRow
              id="wa-reasoning-bank"
              label="失败后自动总结经验"
              description="请求因可迁移问题失败时，使用模型提炼一条受限经验并追加到长期记忆"
              checked={agent.reasoningBankEnabled}
              riskLite
              advanced
              onChange={(reasoningBankEnabled) => onAgentChange({ ...agent, reasoningBankEnabled })}
            />
            <SafetySubgroupTitle>请求与显示</SafetySubgroupTitle>
            <CapabilityRow
              id="wa-usage-stats"
              label="显示用量总览"
              description="展示本次任务轮次、当前上下文、本次用量和上轮耗时；上下文前的 ~ 表示估算。"
              checked={capabilities.showUsageStats}
              onChange={(showUsageStats) =>
                onCapabilitiesChange({ ...capabilities, showUsageStats })
              }
            />
            <CapabilityRow
              id="wa-agent-operation-pointer"
              label="显示 Agent 操作指针"
              description="显示 Agent 点击、输入、拖拽等页面操作的鼠标路径；关闭后不影响页面操作，仅隐藏视觉反馈"
              checked={capabilities.agentOperationPointerEnabled}
              onChange={(agentOperationPointerEnabled) =>
                onCapabilitiesChange({ ...capabilities, agentOperationPointerEnabled })
              }
            />
            <SettingsField
              label="操作演示节奏"
              id="wa-permissionsview-3"
              optionsTag="div"
              optionsClassName="wa-field wa-capability-mode wa-capability-pointer-pace"
              help={<>慢速演示会延长指针移动和结果停留，适合录屏或现场讲解。</>}
            >
              <SettingsSelect
                id="wa-permissionsview-3"
                ariaLabel="操作演示节奏"
                value={capabilities.agentOperationPointerPace}
                options={[
                  { value: "normal", label: "标准" },
                  { value: "demo", label: "慢速演示" },
                ]}
                onChange={(value) =>
                  onCapabilitiesChange({
                    ...capabilities,
                    agentOperationPointerPace:
                      value as CapabilitySettings["agentOperationPointerPace"],
                  })
                }
              />
            </SettingsField>
          </div>
        </section>
        <section className="wa-capability-subgroup" aria-label="适用范围">
          <div className="wa-capability-group-title wa-safety-card-head">
            <span>适用范围</span>
          </div>
          <div className="wa-capability-subgroup-card wa-set-group-box">
            <ul className="wa-safety-scope-list">
              <li>
                <strong>可执行页面</strong>
                <span>
                  仅 http/https 普通网页可执行页面工具；chrome://、扩展商店与扩展自身页面由 Chrome
                  拒绝注入。
                </span>
              </li>
              <li>
                <strong>确认范围</strong>
                <span>
                  按需确认只在页面提交、持久化写入、本地文件、用户脚本与对外写入前请求确认；子代理与翻译始终只读。
                </span>
              </li>
              <li>
                <strong>不可绕过</strong>
                <span>
                  修改生命周期 Hook 始终需要确认。自动执行可以免去部分扩展管理和 Agent
                  配置写入的确认。
                </span>
              </li>
            </ul>
            <p className="wa-safety-scope-note">{SAFETY_SCOPE_NOTE}</p>
          </div>
        </section>
      </div>
      <style>{safetyStyles}</style>
    </SettingsSection>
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
  const sidepanel = useSettingsDesign();
  const { t } = useI18n();
  if (sidepanel)
    return (
      <SettingsGroup title="Chrome 原生授权与通知" section="native-permissions">
        <PermissionSwitch
          label="增强页面控制"
          description="允许 Agent 通过 Chrome User Scripts 执行页面脚本。"
          permission={permissions.enhancedControl}
          availability={permissionAvailability.enhancedControl}
          onChange={(enabled) => onPermissionChange("enhancedControl", enabled)}
        />
        <PermissionSwitch
          label="Native Companion"
          description="连接本机 Companion，访问浏览器外的本地能力。"
          permission={permissions.companion}
          availability={permissionAvailability.companion}
          onChange={(enabled) => onPermissionChange("companion", enabled)}
        />
        <SettingsField
          id="wa-ui-locale"
          label={t("settings.language.label")}
          help={t("settings.language.description")}
        >
          <SettingsSelect
            id="wa-ui-locale"
            ariaLabel={t("settings.language.label")}
            value={agent.uiLocale}
            onChange={(value) => onAgentChange({ ...agent, uiLocale: value as UiLocalePreference })}
            options={[
              { value: "system", label: t("settings.language.system") },
              ...SUPPORTED_LOCALES.map((code) => ({
                value: code,
                label: LOCALE_METADATA[code].nativeLabel,
              })),
            ]}
          />
        </SettingsField>
        <SettingsSwitchRow
          id="wa-desktop-notifications"
          label="桌面运行通知"
          description="任务状态变化时发送浏览器通知"
          checked={agent.desktopNotifications}
          onChange={(desktopNotifications) => onAgentChange({ ...agent, desktopNotifications })}
        />
      </SettingsGroup>
    );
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
        <SettingsField
          id="wa-ui-locale-options"
          label={t("settings.language.label")}
          help={t("settings.language.description")}
        >
          <SettingsSelect
            id="wa-ui-locale-options"
            ariaLabel={t("settings.language.label")}
            value={agent.uiLocale}
            onChange={(value) => onAgentChange({ ...agent, uiLocale: value as UiLocalePreference })}
            options={[
              { value: "system", label: t("settings.language.system") },
              ...SUPPORTED_LOCALES.map((code) => ({
                value: code,
                label: LOCALE_METADATA[code].nativeLabel,
              })),
            ]}
          />
        </SettingsField>
        <CapabilityRow
          id="wa-desktop-notifications"
          label="桌面运行通知"
          description="任务完成、失败、状态不确定与恢复时发送浏览器通知"
          checked={agent.desktopNotifications}
          onChange={(desktopNotifications) => onAgentChange({ ...agent, desktopNotifications })}
        />
      </details>
    </section>
  );
}
