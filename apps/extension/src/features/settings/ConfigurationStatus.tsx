import type { SettingsSnapshot } from "@web-assist/contracts";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { findActiveProvider } from "./model";

export function ConfigurationStatus({
  settings,
  loaded = true,
  onNavigate,
}: {
  settings: SettingsSnapshot;
  loaded?: boolean;
  /** Options only: the cards are shortcuts into the matching category. */
  onNavigate?(category: string): void;
}) {
  const provider = findActiveProvider(settings);
  const companion = settings.permissions.companion.enabled;
  const server = Boolean(settings.services.server.url);
  const drive = Boolean(settings.services.drive.clientId);
  const card = (options: {
    key: string;
    title: string;
    value: string;
    icon: "cube" | "server" | "cloud";
    ready: boolean;
    category: string;
  }) => {
    const content = (
      <>
        <span className="wa-status-icon" aria-hidden="true">
          <WebAssistIcon name={options.icon} />
        </span>
        <span className="wa-status-copy">
          <strong>{options.title}</strong>
          <small>{options.value}</small>
        </span>
      </>
    );
    return onNavigate ? (
      <button
        key={options.key}
        type="button"
        className={`wa-status-card${options.ready ? " is-ready" : ""}`}
        aria-label={`${options.title}：${options.value}，前往设置`}
        onClick={() => onNavigate?.(options.category)}
      >
        {content}
      </button>
    ) : (
      <div key={options.key} className={options.ready ? "is-ready" : undefined}>
        {content}
      </div>
    );
  };
  return (
    <section
      className="wa-settings-section wa-status-section"
      aria-labelledby="configuration-status-title"
      data-settings-section="status"
    >
      <h2 id="configuration-status-title">配置状态</h2>
      <div className="wa-status-grid">
        {card({
          key: "model",
          title: "模型",
          value: !loaded ? "读取中…" : provider ? `已配置 · ${provider.name}` : "未配置",
          icon: "cube",
          ready: Boolean(provider),
          category: "model",
        })}
        {card({
          key: "services",
          title: "服务",
          value: !loaded
            ? "读取中…"
            : server
              ? "HTTP Server"
              : companion
                ? "Native Companion"
                : "可选 · 未启用",
          icon: "server",
          ready: server || companion,
          category: "services",
        })}
        {card({
          key: "drive",
          title: "Google Drive",
          value: drive ? "已配置" : "需连接托管授权 Server",
          icon: "cloud",
          ready: drive,
          category: "services",
        })}
      </div>
    </section>
  );
}
