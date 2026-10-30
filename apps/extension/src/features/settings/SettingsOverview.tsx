import type { SettingsSnapshot } from "@web-assist/contracts";
import { AboutView } from "./AboutView";
import { findActiveProvider } from "./model";
import { SettingsGroup, SettingsRow } from "./SettingsDesign";

function Keys({ value }: { value: string }) {
  return (
    <span className="wa-set-keys">
      {value.split("+").map((key) => (
        <kbd key={key}>{key.toLowerCase() === "alt" ? "Alt" : key.toUpperCase()}</kbd>
      ))}
    </span>
  );
}

export function SettingsOverview({
  settings,
  loaded,
  version,
  runtimeLabel,
  onNavigate,
}: {
  settings: SettingsSnapshot;
  loaded: boolean;
  version: string;
  runtimeLabel: string;
  onNavigate(category: string): void;
}) {
  const provider = findActiveProvider(settings);
  const protocol =
    provider?.kind === "anthropic"
      ? "Anthropic"
      : provider?.kind === "gemini"
        ? "Gemini"
        : "OpenAI 兼容";
  return (
    <div className="wa-set-page" data-settings-section="status">
      <SettingsGroup title="配置状态" id="configuration-status-title">
        <SettingsRow
          title="模型"
          description={!loaded ? "读取中…" : provider ? `已配置 · ${protocol}` : "未配置"}
          success={Boolean(provider)}
          onClick={() => onNavigate("model")}
        >
          <span className="wa-set-row-value">{provider?.model ?? "未配置"}</span>
        </SettingsRow>
        <SettingsRow
          title="服务"
          description="HTTP Server 或 Native Companion"
          onClick={() => onNavigate("services")}
        >
          <span className="wa-set-row-value">
            {settings.services.server.url
              ? "HTTP Server"
              : settings.permissions.companion.enabled
                ? "Native Companion"
                : "可选"}
          </span>
        </SettingsRow>
        <SettingsRow
          title="Google Drive"
          description="需连接托管授权 Server"
          onClick={() => onNavigate("services")}
        >
          <span className="wa-set-row-value">
            {settings.services.drive.clientId ? "已配置" : "未配置"}
          </span>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="快捷键">
        <SettingsRow title="打开 / 关闭面板" onClick={() => onNavigate("interaction")}>
          <Keys value={settings.shortcuts.panel} />
        </SettingsRow>
        <SettingsRow title="选区截图" onClick={() => onNavigate("interaction")}>
          <Keys value={settings.shortcuts.screenshot} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="执行">
        <SettingsRow title="工具执行模式" onClick={() => onNavigate("agent")}>
          <span className="wa-set-row-value">
            {settings.agent.executionMode === "guarded"
              ? "按需确认"
              : settings.agent.executionMode === "read_only"
                ? "只读"
                : "自动执行"}
          </span>
        </SettingsRow>
        <SettingsRow title="定时任务" onClick={() => onNavigate("tasks")}>
          <span className="wa-set-row-value">{runtimeLabel}</span>
        </SettingsRow>
      </SettingsGroup>
      <AboutView version={version} />
    </div>
  );
}
