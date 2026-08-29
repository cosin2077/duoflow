import type { ServiceSettings, SettingsSnapshot } from "@web-assist/contracts";
import { Download, RefreshCw, Server as ServerIcon, Upload } from "lucide-react";
import { useRef, useState } from "react";

import { chromeServerSource, type ServerSource } from "../server/source";
import { SecretInput } from "./SecretInput";
import { useDebouncedCommit } from "./use-debounced-commit";

export function ServerView({
  settings,
  onSave,
  onRestore,
  source = chromeServerSource,
  resetSignal,
}: {
  settings: ServiceSettings["server"];
  onSave(settings: ServiceSettings["server"]): Promise<unknown>;
  onRestore(settings: SettingsSnapshot): void;
  source?: ServerSource;
  resetSignal?: number;
}) {
  const pendingSave = useRef<Promise<unknown>>(Promise.resolve());
  const {
    draft: server,
    setDraft,
    flush,
    commitNow,
  } = useDebouncedCommit({
    value: settings,
    onCommit: (next) => {
      pendingSave.current = Promise.resolve(onSave(next));
    },
    resetSignal,
  });
  const [health, setHealth] = useState<Awaited<ReturnType<ServerSource["health"]>>>();
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const update = (next: Partial<typeof server>, immediate = false) => {
    setHealth(undefined);
    const candidate = { ...server, ...next };
    if (immediate) commitNow(candidate);
    else setDraft(candidate);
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
  const flushBeforeAction = async () => {
    flush();
    await pendingSave.current;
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
              onBlur={flush}
            />
          </label>
          <label className="wa-field">
            <span>鉴权方式</span>
            <select
              value={server.authMode}
              onChange={(event) =>
                update({ authMode: event.currentTarget.value as typeof server.authMode }, true)
              }
            >
              <option value="token">Bearer Token</option>
              <option value="basic">用户名与密码</option>
            </select>
          </label>
          {server.authMode === "token" ? (
            <label className="wa-field" htmlFor="wa-server-token">
              <span>Server Token</span>
              <SecretInput
                id="wa-server-token"
                label="Server Token"
                autoComplete="new-password"
                value={server.token}
                onChange={(event) => update({ token: event.currentTarget.value })}
                onBlur={flush}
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
                  onBlur={flush}
                />
              </label>
              <label className="wa-field" htmlFor="wa-server-password">
                <span>密码</span>
                <SecretInput
                  id="wa-server-password"
                  label="密码"
                  autoComplete="new-password"
                  value={server.password}
                  onChange={(event) => update({ password: event.currentTarget.value })}
                  onBlur={flush}
                />
              </label>
            </>
          ) : null}
        </div>
        <div className="wa-service-actions">
          <button
            type="button"
            disabled={!server.url || busy !== undefined}
            onClick={() =>
              run("health", async () => {
                await flushBeforeAction();
                setHealth(await source.health());
              })
            }
          >
            <RefreshCw aria-hidden="true" />
            {busy === "health" ? "检测中" : "检测连接"}
          </button>
          <button
            type="button"
            disabled={!health || busy !== undefined}
            onClick={() =>
              run("dump", async () => {
                await flushBeforeAction();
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
                await flushBeforeAction();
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
          <span>配置同步会排除模型、搜索与连接凭据；远程服务仍应使用受保护的 HTTPS。</span>
        </p>
        {message ? <p role="status">{message}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </details>
  );
}
