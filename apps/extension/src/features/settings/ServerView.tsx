import type { ServiceSettings, SettingsSnapshot } from "@web-assist/contracts";
import { useEffect, useRef, useState } from "react";

import { WebAssistIcon } from "../chat/WebAssistIcon";
import { chromeServerSource, type ServerSource } from "../server/source";
import { SecretInput } from "./SecretInput";
import { useDebouncedCommit } from "./use-debounced-commit";

export function ServerView({
  settings,
  onSave,
  onRestore,
  source = chromeServerSource,
  resetSignal,
  remoteControlEnabled = false,
  remoteClientName = "Web Assist Browser",
  onRemoteControlChange,
  onRemoteClientNameChange,
}: {
  settings: ServiceSettings["server"];
  onSave(settings: ServiceSettings["server"]): Promise<unknown>;
  onRestore(settings: SettingsSnapshot): void;
  source?: ServerSource;
  resetSignal?: number;
  remoteControlEnabled?: boolean;
  remoteClientName?: string;
  onRemoteControlChange?(enabled: boolean): void;
  onRemoteClientNameChange?(value: string): void;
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
  const [clientName, setClientName] = useState(remoteControlEnabled ? remoteClientName : "");
  useEffect(() => {
    if (remoteControlEnabled) setClientName(remoteClientName);
  }, [remoteClientName, remoteControlEnabled]);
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
    <div className="wa-service-box">
      <div className="wa-service-head">
        <div>
          <div className="wa-service-title">本地服务</div>
          <div className="wa-service-meta">
            API 根地址；留空禁用服务端抓取、本地文件读写与配置同步。远程部署必须使用 HTTPS。
          </div>
        </div>
        <span
          className={health ? "wa-service-status-icon is-ready" : "wa-service-status-icon"}
          title={health ? `已连接 · ${health.version}` : server.url ? "未检测" : "未配置"}
        />
      </div>
      <div className="wa-server-grid">
        <input
          className="wa-input-f"
          aria-label="Server 地址"
          value={server.url}
          placeholder="https://wa.example.test/remote/assist"
          spellCheck={false}
          onChange={(event) => update({ url: event.currentTarget.value })}
          onBlur={flush}
        />
        <button
          className="wa-settings-button wa-server-test"
          type="button"
          aria-label="检测连接"
          aria-busy={busy === "health"}
          disabled={busy !== undefined}
          onClick={() =>
            run("health", async () => {
              await flushBeforeAction();
              setHealth(await source.health());
            })
          }
        >
          <WebAssistIcon name="refresh" aria-hidden="true" />
          <span>{busy === "health" ? "检测中" : "测试"}</span>
        </button>
      </div>
      <div
        className={error ? "wa-server-test-status is-error" : "wa-server-test-status"}
        aria-live="polite"
      >
        {error ?? (health ? `已连接 · ${health.version}` : "")}
      </div>
      <div className="wa-server-auth-grid">
        <select
          className="wa-input-f"
          aria-label="鉴权方式"
          value={server.authMode}
          onChange={(event) =>
            update({ authMode: event.currentTarget.value as typeof server.authMode }, true)
          }
        >
          <option value="token">Bearer Token</option>
          <option value="basic">用户名与密码</option>
        </select>
        {server.authMode === "token" ? (
          <div>
            <SecretInput
              id="wa-server-token"
              label="Server Token"
              autoComplete="new-password"
              placeholder="Token"
              spellCheck={false}
              value={server.token}
              onChange={(event) => update({ token: event.currentTarget.value })}
              onBlur={flush}
            />
          </div>
        ) : null}
        {server.authMode === "basic" ? (
          <div className="wa-server-basic-fields">
            <input
              className="wa-input-f"
              aria-label="用户名"
              autoComplete="username"
              value={server.username}
              onChange={(event) => update({ username: event.currentTarget.value })}
              onBlur={flush}
            />
            <SecretInput
              id="wa-server-password"
              label="密码"
              autoComplete="new-password"
              value={server.password}
              onChange={(event) => update({ password: event.currentTarget.value })}
              onBlur={flush}
            />
          </div>
        ) : null}
      </div>
      <div className="wa-shortcut-check-row wa-server-remote-row">
        <input
          id="wa-server-remote-control"
          type="checkbox"
          checked={remoteControlEnabled}
          onChange={(event) => onRemoteControlChange?.(event.currentTarget.checked)}
        />
        <label htmlFor="wa-server-remote-control">允许 Server Remote Control</label>
      </div>
      <input
        className="wa-input-f"
        aria-label="远程控制客户端名称"
        maxLength={120}
        placeholder={
          remoteControlEnabled ? "浏览器名称，例如 Office Chrome" : "留空自动生成浏览器名称"
        }
        spellCheck={false}
        value={clientName}
        onChange={(event) => setClientName(event.currentTarget.value)}
        onBlur={() => {
          if (clientName.trim()) onRemoteClientNameChange?.(clientName);
        }}
      />
      <div className="wa-hint" aria-live="polite">
        {remoteControlEnabled ? "已开启" : "已关闭"}
      </div>
      <div className="wa-drive-actions wa-server-actions">
        <button
          className="wa-settings-button wa-primary-command"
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
          {busy === "dump" ? "同步中" : "同步配置到 Server"}
        </button>
        <button
          className="wa-settings-button"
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
          {busy === "load" ? "恢复中" : "从 Server 恢复配置"}
        </button>
      </div>
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
