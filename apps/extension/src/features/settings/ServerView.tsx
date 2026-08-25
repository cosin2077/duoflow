import type { ServiceSettings, SettingsSnapshot } from "@web-assist/contracts";
import { Download, RefreshCw, Server as ServerIcon, Upload } from "lucide-react";
import { useState } from "react";

import { chromeServerSource, type ServerSource } from "../server/source";

export function ServerView({
  settings,
  onSave,
  onRestore,
  source = chromeServerSource,
}: {
  settings: ServiceSettings;
  onSave(settings: ServiceSettings): void;
  onRestore(settings: SettingsSnapshot): void;
  source?: ServerSource;
}) {
  const server = settings.server;
  const [health, setHealth] = useState<Awaited<ReturnType<ServerSource["health"]>>>();
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const update = (next: Partial<typeof server>) => {
    setHealth(undefined);
    onSave({ ...settings, server: { ...server, ...next } });
  };
  const run = (name: string, operation: () => Promise<void>) => {
    setBusy(name);
    setError(undefined);
    setMessage(undefined);
    void operation()
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "Server 操作失败"),
      )
      .finally(() => setBusy(undefined));
  };
  return (
    <details className="wa-service-block wa-service-disclosure" open>
      <summary>
        <span>
          <strong>HTTP Server</strong>
          <small>{health ? `已连接 · ${health.version}` : server.url ? "未检测" : "未配置"}</small>
        </span>
        <span className={health ? "wa-dot is-ready" : "wa-dot"} />
      </summary>
      <div className="wa-service-body">
        <div className="wa-service-field-grid">
          <label className="wa-field">
            <span>Server 地址</span>
            <input
              value={server.url}
              placeholder="http://127.0.0.1:8787/remote/assist"
              onChange={(event) => update({ url: event.currentTarget.value })}
            />
          </label>
          <label className="wa-field">
            <span>鉴权方式</span>
            <select
              value={server.authMode}
              onChange={(event) =>
                update({ authMode: event.currentTarget.value as typeof server.authMode })
              }
            >
              <option value="token">Bearer Token</option>
              <option value="basic">用户名与密码</option>
            </select>
          </label>
          {server.authMode === "token" ? (
            <label className="wa-field">
              <span>Server Token</span>
              <input
                type="password"
                autoComplete="new-password"
                value={server.token}
                onChange={(event) => update({ token: event.currentTarget.value })}
              />
            </label>
          ) : null}
          {server.authMode === "basic" ? (
            <>
              <label className="wa-field">
                <span>用户名</span>
                <input
                  value={server.username}
                  onChange={(event) => update({ username: event.currentTarget.value })}
                />
              </label>
              <label className="wa-field">
                <span>密码</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={server.password}
                  onChange={(event) => update({ password: event.currentTarget.value })}
                />
              </label>
            </>
          ) : null}
        </div>
        <div className="wa-service-actions">
          <button
            type="button"
            disabled={!server.url || busy !== undefined}
            onClick={() => run("health", async () => setHealth(await source.health()))}
          >
            <RefreshCw aria-hidden="true" />
            {busy === "health" ? "检测中" : "检测连接"}
          </button>
          <button
            type="button"
            disabled={!health || busy !== undefined}
            onClick={() =>
              run("dump", async () => {
                await source.dump();
                setMessage("配置已同步到 Server");
              })
            }
          >
            <Upload aria-hidden="true" />
            {busy === "dump" ? "同步中" : "同步配置"}
          </button>
          <button
            type="button"
            disabled={!health || busy !== undefined}
            onClick={() =>
              run("load", async () => {
                const result = await source.load();
                if (result.settings) onRestore(result.settings);
                setMessage(result.found ? "配置已从 Server 恢复" : "Server 尚无配置备份");
              })
            }
          >
            <Download aria-hidden="true" />
            {busy === "load" ? "恢复中" : "从 Server 恢复"}
          </button>
        </div>
        <p className="wa-service-help">
          <ServerIcon aria-hidden="true" size={15} />
          <span>
            配置同步会把模型 API 凭据写入 Server；仅连接可信本机服务或受保护的 HTTPS 服务。
          </span>
        </p>
        {message ? <p role="status">{message}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </details>
  );
}
