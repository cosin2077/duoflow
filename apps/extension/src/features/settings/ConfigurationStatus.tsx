import type { SettingsSnapshot } from "@web-assist/contracts";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { findActiveProvider } from "./model";

export function ConfigurationStatus({
  settings,
  loaded = true,
}: {
  settings: SettingsSnapshot;
  loaded?: boolean;
}) {
  const provider = findActiveProvider(settings);
  const companion = settings.permissions.companion.enabled;
  const server = Boolean(settings.services.server.url);
  const drive = Boolean(settings.services.drive.clientId);
  return (
    <section
      className="wa-settings-section wa-status-section"
      aria-labelledby="configuration-status-title"
      data-settings-section="status"
    >
      <h2 id="configuration-status-title">配置状态</h2>
      <div className="wa-status-grid">
        <div className={provider ? "is-ready" : undefined}>
          <span className="wa-status-icon" aria-hidden="true">
            <WebAssistIcon name="cube" />
          </span>
          <span className="wa-status-copy">
            <strong>模型</strong>
            <small>{!loaded ? "读取中…" : provider ? `已配置 · ${provider.name}` : "未配置"}</small>
          </span>
        </div>
        <div className={server || companion ? "is-ready" : undefined}>
          <span className="wa-status-icon" aria-hidden="true">
            <WebAssistIcon name="server" />
          </span>
          <span className="wa-status-copy">
            <strong>服务</strong>
            <small>
              {!loaded
                ? "读取中…"
                : server
                  ? "HTTP Server"
                  : companion
                    ? "Native Companion"
                    : "可选，不用管"}
            </small>
          </span>
        </div>
        <div className={drive ? "is-ready" : undefined}>
          <span className="wa-status-icon" aria-hidden="true">
            <WebAssistIcon name="cloud" />
          </span>
          <span className="wa-status-copy">
            <strong>Google Drive</strong>
            <small>{drive ? "已配置" : "需连接托管授权 Server"}</small>
          </span>
        </div>
      </div>
    </section>
  );
}
