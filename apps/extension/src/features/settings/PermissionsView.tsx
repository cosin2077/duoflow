import type { EnhancedControlSettings } from "@web-assist/contracts";
import { AlertTriangle, Bug, Code2, Globe2 } from "lucide-react";

export function PermissionsView({
  settings,
  onAcknowledgementChange,
  onEnabledChange,
}: {
  settings: EnhancedControlSettings;
  onAcknowledgementChange(acknowledged: boolean): void;
  onEnabledChange(enabled: boolean): void;
}) {
  const acknowledged = settings.acknowledgedAt !== undefined;
  return (
    <section className="wa-settings-section" aria-labelledby="permissions-title">
      <header>
        <span>02</span>
        <div>
          <h2 id="permissions-title">权限与控制</h2>
          <p>默认注入所有网页，并在需要时按 Run 附加 CDP。</p>
        </div>
      </header>
      <div className="wa-permission-lines">
        <div className="wa-permission-line">
          <Globe2 aria-hidden="true" />
          <strong>常驻页面执行器</strong>
          <span>&lt;all_urls&gt; · document_start · 全 Frame</span>
        </div>
        <div className="wa-permission-line">
          <Bug aria-hidden="true" />
          <strong>Chrome Debugger</strong>
          <span>核心权限 · 使用时附加 · 空闲自动断开</span>
        </div>
        <div className="wa-permission-line">
          <Code2 aria-hidden="true" />
          <strong>User Scripts</strong>
          <span>仅运行用户明确提供的代码</span>
        </div>
      </div>
      <div className="wa-risk-band">
        <AlertTriangle aria-hidden="true" />
        <div>
          <h3>Enhanced Page Control</h3>
          <p>
            可使用 MAIN world、userScripts 与 CDP，能力超出普通页面 JavaScript
            限制。错误脚本可能修改页面行为、读取页面中的敏感内容或触发不可逆操作。
          </p>
        </div>
      </div>
      <label className="wa-check-line">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => onAcknowledgementChange(event.currentTarget.checked)}
        />
        我了解此能力可以绕过普通页面脚本限制
      </label>
      <label className="wa-switch-line">
        <span>
          <strong>启用 Enhanced Page Control</strong>
          <small>启用后仍按站点、Run 与工具风险记录授权。</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={settings.enabled}
          aria-label="启用 Enhanced Page Control"
          disabled={!acknowledged}
          checked={settings.enabled}
          onChange={(event) => onEnabledChange(event.currentTarget.checked)}
        />
      </label>
    </section>
  );
}
