import type { SettingsSnapshot } from "@web-assist/contracts";
import { Box, Cloud, Server } from "lucide-react";

import { findActiveProvider } from "./model";

export function ConfigurationStatus({ settings }: { settings: SettingsSnapshot }) {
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
          <Box aria-hidden="true" />
          <span>
            <strong>模型</strong>
            <small>{provider ? `已配置 · ${provider.name}` : "未配置"}</small>
          </span>
        </div>
        <div className={server || companion ? "is-ready" : undefined}>
          <Server aria-hidden="true" />
          <span>
            <strong>服务</strong>
            <small>{server ? "HTTP Server" : companion ? "Native Companion" : "未配置"}</small>
          </span>
        </div>
        <div className={drive ? "is-ready" : undefined}>
          <Cloud aria-hidden="true" />
          <span>
            <strong>Google Drive</strong>
            <small>{drive ? "已配置" : "未连接"}</small>
          </span>
        </div>
      </div>
    </section>
  );
}
