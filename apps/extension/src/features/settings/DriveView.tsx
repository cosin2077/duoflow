import type { ServiceSettings } from "@web-assist/contracts";
import { Cloud, CloudDownload, CloudUpload, Unplug } from "lucide-react";

export function DriveView({
  settings,
  onSave,
}: {
  settings: ServiceSettings;
  onSave(settings: ServiceSettings): void;
}) {
  const configured = Boolean(settings.drive.clientId);
  const update = (drive: ServiceSettings["drive"]) => onSave({ ...settings, drive });
  return (
    <div className="wa-service-block">
      <header>
        <div>
          <strong>Google Drive 备份</strong>
          <small>{configured ? "已配置 OAuth 客户端" : "连接后可备份配置、会话与产物"}</small>
        </div>
        <span className={configured ? "wa-dot is-ready" : "wa-dot"} />
      </header>
      <label className="wa-field">
        <span>OAuth Client ID</span>
        <input
          value={settings.drive.clientId}
          placeholder="Google OAuth Client ID"
          onChange={(event) => update({ ...settings.drive, clientId: event.currentTarget.value })}
        />
      </label>
      <div className="wa-service-actions">
        <button type="button">
          <Cloud aria-hidden="true" />
          连接
        </button>
        <button type="button" disabled={!configured}>
          测试
        </button>
        <button type="button" disabled={!configured} className="wa-danger-command">
          <Unplug aria-hidden="true" />
          断开
        </button>
        <button type="button" disabled={!configured} className="wa-primary-command">
          <CloudUpload aria-hidden="true" />
          立即备份
        </button>
        <button type="button" disabled={!configured}>
          <CloudDownload aria-hidden="true" />
          从云端恢复
        </button>
      </div>
      <label className="wa-check-line">
        <input
          type="checkbox"
          disabled={!configured}
          checked={settings.drive.autoBackup}
          onChange={(event) =>
            update({ ...settings.drive, autoBackup: event.currentTarget.checked })
          }
        />
        配置变更后自动备份到 Google Drive
      </label>
    </div>
  );
}
