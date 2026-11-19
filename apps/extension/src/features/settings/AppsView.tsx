import { PRODUCT_NAME } from "@web-assist/brand";
import type { AppsConnectionSummary } from "@web-assist/contracts";
import { useEffect, useRef, useState } from "react";
import { type AppsSource, chromeAppsSource } from "../apps/source";
import { SecretInput } from "./SecretInput";
import { SettingsField, SettingsGroup, SettingsRow, useSettingsDesign } from "./SettingsDesign";

function isAuthorizationCancelled(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "authorization_cancelled") return true;
  if (
    "details" in error &&
    error.details &&
    typeof error.details === "object" &&
    "appsCode" in error.details &&
    error.details.appsCode === "authorization_cancelled"
  )
    return true;
  return (
    "message" in error &&
    typeof error.message === "string" &&
    error.message.startsWith("authorization_cancelled:")
  );
}

export function AppsView({ source = chromeAppsSource }: { source?: AppsSource }) {
  const sidepanel = useSettingsDesign();
  const [connections, setConnections] = useState<AppsConnectionSummary[]>([]);
  const [defaultConnectionId, setDefaultConnectionId] = useState<string | null>(null);
  const [profileId, setProfileId] = useState("");
  const [busy, setBusy] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const cancelRequestedRef = useRef(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState("http://localhost/");
  const [serverBroker, setServerBroker] = useState(false);

  const connectDrive = (mode: "file" | "full", connectionId?: string) => {
    setBusy(true);
    setAuthorizing(true);
    setCancelRequested(false);
    cancelRequestedRef.current = false;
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
      .catch((cause) => {
        if (!cancelRequestedRef.current || !isAuthorizationCancelled(cause))
          setError(mode === "full" ? "完整文件管理重新授权失败" : "Apps 授权失败");
      })
      .finally(() => {
        setBusy(false);
        setAuthorizing(false);
        setCancelRequested(false);
        cancelRequestedRef.current = false;
      });
  };

  const cancelDriveAuthorization = () => {
    if (!authorizing || cancelRequested) return;
    setCancelRequested(true);
    cancelRequestedRef.current = true;
    setError(undefined);
    void source
      .cancelAuthorization()
      .then((cancelled) => {
        if (cancelled) setMessage("Google Drive 授权已取消");
        else {
          cancelRequestedRef.current = false;
          setCancelRequested(false);
          setMessage("Google Drive 授权已进入提交阶段，无法取消");
        }
      })
      .catch(() => {
        cancelRequestedRef.current = false;
        setCancelRequested(false);
        setError("取消 Google Drive 授权失败");
      });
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

  if (sidepanel)
    return (
      <SettingsGroup
        title="Apps 连接"
        section="apps-runtime"
        note={
          serverBroker
            ? "Drive OAuth 由 Server 托管，凭据只保存在扩展后台。"
            : "连接凭据只保存在扩展后台。"
        }
      >
        <SettingsField label="Profile ID" id="wa-apps-profile">
          <input
            id="wa-apps-profile"
            value={profileId}
            onChange={(event) => setProfileId(event.currentTarget.value)}
          />
        </SettingsField>
        <SettingsField label="OAuth Client ID" id="wa-apps-client">
          <input
            id="wa-apps-client"
            value={clientId}
            onChange={(event) => setClientId(event.currentTarget.value)}
          />
        </SettingsField>
        <SecretInput
          id="wa-apps-secret"
          label="OAuth Client 密钥"
          value={clientSecret}
          onChange={(event) => setClientSecret(event.currentTarget.value)}
        />
        <SettingsField label="Redirect URI" id="wa-apps-redirect">
          <input
            id="wa-apps-redirect"
            value={redirectUri}
            onChange={(event) => setRedirectUri(event.currentTarget.value)}
          />
        </SettingsField>
        <SettingsRow title="OAuth profile">
          <button className="wa-set-btn" type="button" disabled={busy} onClick={saveProfile}>
            保存 profile
          </button>
        </SettingsRow>
        <SettingsRow
          title="Google Drive"
          description={serverBroker ? "通过托管 Server 授权" : "使用当前 OAuth profile 授权"}
        >
          <button
            className="wa-set-btn"
            type="button"
            disabled={busy || (!serverBroker && !profileId)}
            onClick={() => connectDrive("file")}
          >
            连接 Google Drive
          </button>
        </SettingsRow>
        {authorizing && serverBroker ? (
          <SettingsRow title="正在授权">
            <button
              className="wa-set-btn"
              type="button"
              disabled={cancelRequested}
              onClick={cancelDriveAuthorization}
            >
              {cancelRequested ? "取消中" : "取消授权"}
            </button>
          </SettingsRow>
        ) : null}
        <ul className="wa-set-connections" aria-label="Apps 连接列表">
          {connections.map((connection) => (
            <li key={connection.id}>
              <SettingsRow
                title={connection.label}
                description={`${connection.status}${connection.id === defaultConnectionId ? " · 默认 Drive" : ""}`}
              >
                <button
                  className="wa-set-btn"
                  type="button"
                  onClick={() => {
                    void source.disconnect(connection.id).then(reload);
                  }}
                >
                  断开
                </button>
              </SettingsRow>
              {connection.appId === "google-drive" && connection.status !== "disconnected" ? (
                <SettingsRow title="默认 Drive">
                  <button
                    className="wa-set-btn"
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
                </SettingsRow>
              ) : null}
              {connection.appId === "google-drive" && connection.status === "reauth_required" ? (
                <SettingsRow title="完整文件管理">
                  <button
                    className="wa-set-btn"
                    type="button"
                    disabled={busy || (!serverBroker && !profileId)}
                    onClick={() => connectDrive("full", connection.id)}
                  >
                    重新授权完整文件管理
                  </button>
                </SettingsRow>
              ) : null}
            </li>
          ))}
        </ul>
        {message || error ? (
          <SettingsRow
            title="连接状态"
            description={
              <span role={error ? "alert" : "status"} title={error ?? message}>
                {error ?? message}
              </span>
            }
          />
        ) : null}
      </SettingsGroup>
    );
  return (
    <section className="wa-service-block" data-settings-section="apps-runtime">
      <header className="wa-section-heading">
        <h2>Apps 连接</h2>
      </header>
      <p className="wa-service-meta">
        连接凭据只保存在扩展后台；页面和模型仅看到账号、能力和状态。
        {serverBroker ? ` 当前使用 ${PRODUCT_NAME} Server 托管 Drive OAuth。` : ""}
      </p>
      <div className="wa-field">
        <label className="wa-field-label" htmlFor="wa-apps-profile-id">
          Profile ID
        </label>
        <input
          id="wa-apps-profile-id"
          value={profileId}
          onChange={(event) => setProfileId(event.currentTarget.value)}
        />
      </div>
      <div className="wa-field">
        <label className="wa-field-label" htmlFor="wa-apps-client-id">
          OAuth Client ID
        </label>
        <input
          id="wa-apps-client-id"
          value={clientId}
          onChange={(event) => setClientId(event.currentTarget.value)}
        />
      </div>
      <div className="wa-field">
        <label className="wa-field-label" htmlFor="wa-apps-client-secret">
          OAuth Client 密钥
        </label>
        <input
          id="wa-apps-client-secret"
          type="password"
          value={clientSecret}
          onChange={(event) => setClientSecret(event.currentTarget.value)}
        />
      </div>
      <div className="wa-field">
        <label className="wa-field-label" htmlFor="wa-apps-redirect-uri">
          Redirect URI
        </label>
        <input
          id="wa-apps-redirect-uri"
          value={redirectUri}
          onChange={(event) => setRedirectUri(event.currentTarget.value)}
        />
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
        {authorizing && serverBroker ? (
          <button
            className="wa-settings-button"
            type="button"
            disabled={cancelRequested}
            onClick={cancelDriveAuthorization}
          >
            {cancelRequested ? "取消中" : "取消授权"}
          </button>
        ) : null}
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
