import type { AppsConnectionSummary } from "@web-assist/contracts";
import { useEffect, useState } from "react";

import { type AppsSource, chromeAppsSource } from "../apps/source";

export function AppsView({ source = chromeAppsSource }: { source?: AppsSource }) {
  const [connections, setConnections] = useState<AppsConnectionSummary[]>([]);
  const [defaultConnectionId, setDefaultConnectionId] = useState<string | null>(null);
  const [profileId, setProfileId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState("http://localhost/");
  const [serverBroker, setServerBroker] = useState(false);

  const connectDrive = (mode: "file" | "full", connectionId?: string) => {
    setBusy(true);
    setError(undefined);
    void source
      .connect({
        ...(profileId ? { authProfileId: profileId } : {}),
        ...(connectionId ? { connectionId } : {}),
        mode,
      })
      .then(() => {
        setMessage(mode === "full" ? "已重新授权完整文件管理" : "Apps 已连接");
        reload();
      })
      .catch(() => setError(mode === "full" ? "完整文件管理重新授权失败" : "Apps 授权失败"))
      .finally(() => setBusy(false));
  };

  const reload = () => {
    void Promise.all([
      source.migrateLegacy(),
      source.listConnections(),
      source.listAuthProfiles(),
      source.getDefaultDriveConnectionId(),
      source.serverBrokerAvailable(),
    ])
      .then(([, nextConnections, nextProfiles, nextDefault, nextServerBroker]) => {
        setConnections(nextConnections);
        setProfileId((current) => current || nextProfiles[0]?.id || "");
        setDefaultConnectionId(nextDefault);
        setServerBroker(nextServerBroker);
      })
      .catch(() => setError("无法读取 Apps 连接"));
  };
  useEffect(reload, [source]);

  const saveProfile = () => {
    if (!profileId.trim() || !clientId.trim() || !clientSecret) return;
    setBusy(true);
    setError(undefined);
    void source
      .saveAuthProfile({
        id: profileId.trim(),
        label: profileId.trim(),
        clientId: clientId.trim(),
        clientSecret,
        redirectUri: redirectUri.trim(),
      })
      .then(() => {
        setClientSecret("");
        setMessage("OAuth profile 已保存");
        reload();
      })
      .catch(() => setError("OAuth profile 保存失败"))
      .finally(() => setBusy(false));
  };

  return (
    <section className="wa-service-block" data-settings-section="apps-runtime">
      <header className="wa-section-heading">
        <h2>Apps 连接</h2>
      </header>
      <p className="wa-service-meta">
        连接凭据只保存在扩展后台；页面和模型仅看到账号、能力和状态。
        {serverBroker ? " 当前使用 Web Assist Server 托管 Drive OAuth。" : ""}
      </p>
      <div className="wa-field">
        <label>
          Profile ID
          <input value={profileId} onChange={(event) => setProfileId(event.currentTarget.value)} />
        </label>
      </div>
      <div className="wa-field">
        <label>
          OAuth Client ID
          <input value={clientId} onChange={(event) => setClientId(event.currentTarget.value)} />
        </label>
      </div>
      <div className="wa-field">
        <label>
          OAuth Client 密钥
          <input
            type="password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.currentTarget.value)}
          />
        </label>
      </div>
      <div className="wa-field">
        <label>
          Redirect URI
          <input
            value={redirectUri}
            onChange={(event) => setRedirectUri(event.currentTarget.value)}
          />
        </label>
      </div>
      <div className="wa-drive-actions">
        <button
          className="wa-settings-button wa-primary-command"
          type="button"
          disabled={busy}
          onClick={saveProfile}
        >
          保存 profile
        </button>
        <button
          className="wa-settings-button"
          type="button"
          disabled={busy || (!serverBroker && !profileId)}
          onClick={() => connectDrive("file")}
        >
          连接 Google Drive
        </button>
      </div>
      <ul aria-label="Apps 连接列表">
        {connections.map((connection) => (
          <li key={connection.id}>
            <span>
              {connection.label} · {connection.status}
              {connection.id === defaultConnectionId ? " · 默认 Drive" : ""}
            </span>
            {connection.appId === "google-drive" && connection.status !== "disconnected" ? (
              <button
                type="button"
                disabled={busy || connection.id === defaultConnectionId}
                onClick={() => {
                  setBusy(true);
                  setError(undefined);
                  void source
                    .setDefaultDriveConnectionId(connection.id)
                    .then(() => {
                      setDefaultConnectionId(connection.id);
                      setMessage("默认 Drive 连接已更新");
                    })
                    .catch(() => setError("默认 Drive 连接更新失败"))
                    .finally(() => setBusy(false));
                }}
              >
                设为默认
              </button>
            ) : null}
            {connection.appId === "google-drive" && connection.status === "reauth_required" ? (
              <button
                type="button"
                disabled={busy || (!serverBroker && !profileId)}
                onClick={() => connectDrive("full", connection.id)}
              >
                重新授权完整文件管理
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                void source.disconnect(connection.id).then(reload);
              }}
            >
              断开
            </button>
          </li>
        ))}
      </ul>
      {message ? <p role="status">{message}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
