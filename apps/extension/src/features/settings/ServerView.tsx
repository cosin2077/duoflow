import type { ServiceSettings, SettingsSnapshot } from "@web-assist/contracts";
import { useEffect, useRef, useState } from "react";

import { WebAssistIcon } from "../chat/WebAssistIcon";
import { chromeServerSource, type ServerSource } from "../server/source";
import { ServerHttpError, type ServerToolDiagnostic } from "../server/types";
import { SecretInput } from "./SecretInput";
import { useDebouncedCommit } from "./use-debounced-commit";

function connectionErrorMessage(cause: unknown): string {
  if (
    (cause instanceof ServerHttpError && cause.status === 401) ||
    (cause !== null &&
      typeof cause === "object" &&
      "code" in cause &&
      (cause as { code?: unknown }).code === "PERMISSION_DENIED")
  ) {
    return "Server 鉴权失败（401）";
  }
  return "Server 连接失败";
}

function toolDiagnosticMessage(diagnostic: ServerToolDiagnostic): string {
  const tool =
    diagnostic.toolName === undefined ? "Server 工具" : `Server 工具 ${diagnostic.toolName}`;
  switch (diagnostic.code) {
    case "unsupported_tool":
      return `${tool} 尚未支持，已忽略`;
    case "unsupported_metadata":
      return `${tool} 的 metadata 尚未支持，已忽略`;
    case "metadata_mismatch":
      return `${tool} 的 metadata 与本地策略不匹配，已忽略`;
    case "duplicate_tool":
      return `${tool} 重复，已忽略重复项`;
    case "invalid_tool":
      return `${tool} 声明无效，已忽略`;
    case "invalid_response":
      return "Server 工具清单响应无效，未启用工具";
    case "request_failed":
      return "Server 工具清单读取失败，Server 连接仍可用";
  }
}

export function ServerView({
  settings,
  onSave,
  archive,
  onArchiveChange,
  source = chromeServerSource,
  resetSignal,
  remoteControlEnabled = false,
  remoteClientName = "Web Assist Browser",
  onRemoteControlChange,
  onRemoteClientNameChange,
  onRestore,
}: {
  settings: ServiceSettings["server"];
  onSave(settings: ServiceSettings["server"]): Promise<unknown>;
  archive?: SettingsSnapshot["services"]["archive"];
  onArchiveChange?(settings: SettingsSnapshot["services"]["archive"]): void;
  source?: ServerSource;
  resetSignal?: number;
  remoteControlEnabled?: boolean;
  remoteClientName?: string;
  onRemoteControlChange?(enabled: boolean): void;
  onRemoteClientNameChange?(value: string): void;
  /** @deprecated Use the unified archive center instead. */
  onRestore?(settings: SettingsSnapshot): void;
}) {
  const pendingSave = useRef<Promise<unknown>>(Promise.resolve());
  const requestGeneration = useRef(0);
  useEffect(
    () => () => {
      requestGeneration.current += 1;
    },
    [],
  );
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
  const [toolCount, setToolCount] = useState<number>();
  const [toolDiagnostics, setToolDiagnostics] = useState<ServerToolDiagnostic[]>([]);
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [tokenDraft, setTokenDraft] = useState("");
  const [passwordDraft, setPasswordDraft] = useState("");
  const credentialResetSignalRef = useRef(resetSignal);
  const [clientName, setClientName] = useState(remoteControlEnabled ? remoteClientName : "");
  const displayedToolDiagnostics = Array.from(
    new Map(
      toolDiagnostics.map((diagnostic) => [
        `${diagnostic.code}:${diagnostic.toolName ?? "response"}`,
        diagnostic,
      ]),
    ).values(),
  );
  useEffect(() => {
    if (remoteControlEnabled) setClientName(remoteClientName);
  }, [remoteClientName, remoteControlEnabled]);
  useEffect(() => {
    if (credentialResetSignalRef.current === resetSignal) return;
    credentialResetSignalRef.current = resetSignal;
    setTokenDraft("");
    setPasswordDraft("");
  }, [resetSignal]);
  useEffect(() => {
    if (server.authMode !== "token") setTokenDraft("");
    if (server.authMode !== "basic") setPasswordDraft("");
  }, [server.authMode]);
  const currentServer = useRef(server);
  currentServer.current = server;
  const update = (next: Partial<typeof server>, immediate = false) => {
    requestGeneration.current += 1;
    setBusy(undefined);
    setError(undefined);
    setMessage(undefined);
    setHealth(undefined);
    setToolCount(undefined);
    setToolDiagnostics([]);
    const candidate = { ...server, ...next };
    if (immediate) commitNow(candidate);
    else setDraft(candidate);
  };
  const run = (name: string, operation: (isCurrent: () => boolean) => Promise<void>) => {
    const generation = ++requestGeneration.current;
    const original = currentServer.current;
    const isCurrent = () =>
      generation === requestGeneration.current &&
      Object.keys(original).every(
        (key) =>
          original[key as keyof typeof original] ===
          currentServer.current[key as keyof typeof original],
      );
    setBusy(name);
    setError(undefined);
    setMessage(undefined);
    void operation(isCurrent)
      .catch((cause: unknown) => {
        if (isCurrent()) setError(connectionErrorMessage(cause));
      })
      .finally(() => {
        if (generation === requestGeneration.current) setBusy(undefined);
      });
  };
  const probe = async (isCurrent: () => boolean) => {
    if (source.status === undefined) {
      const result = await source.health();
      if (!isCurrent()) return;
      setHealth(result);
      setToolCount(undefined);
      setToolDiagnostics([]);
      return;
    }
    const status = await source.status();
    if (!isCurrent()) return;
    setHealth(status.health);
    setToolCount(status.toolCount);
    setToolDiagnostics(status.toolDiagnostics);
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
          title={
            health
              ? `已连接 · ${health.version}${toolDiagnostics.length > 0 ? " · 有工具诊断" : ""}`
              : server.url
                ? "未检测"
                : "未配置"
          }
        />
      </div>
      <div className="wa-server-grid">
        <input
          className="wa-input-f"
          aria-label="Server 地址"
          value={server.url}
          placeholder="https://wa.example.test/web-assist"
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
            run("health", async (isCurrent) => {
              await flushBeforeAction();
              if (!isCurrent()) return;
              setHealth(undefined);
              setToolCount(undefined);
              setToolDiagnostics([]);
              await probe(isCurrent);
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
        {error ??
          (health
            ? `已连接 · ${health.version}${toolCount === undefined ? "" : ` · 可用工具 ${toolCount}`}`
            : "")}
      </div>
      {toolDiagnostics.length > 0 ? (
        <div className="wa-hint wa-server-diagnostics" data-server-diagnostics aria-live="polite">
          {displayedToolDiagnostics.map((diagnostic) => (
            <div key={`${diagnostic.code}-${diagnostic.toolName ?? "response"}`}>
              {toolDiagnosticMessage(diagnostic)}
            </div>
          ))}
        </div>
      ) : null}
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
              configured={Boolean(server.token)}
              onClear={() => {
                if (!window.confirm("确认清除 Server Token？Server 鉴权将失败。")) return;
                setTokenDraft("");
                update({ token: "" }, true);
              }}
              clearLabel="清除 Server Token"
              autoComplete="new-password"
              placeholder={server.token ? "已配置，留空保持原值" : "Token"}
              spellCheck={false}
              value={tokenDraft}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setTokenDraft(next);
                if (next) update({ token: next });
              }}
              onBlur={() => {
                flush();
                setTokenDraft("");
              }}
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
              configured={Boolean(server.password)}
              onClear={() => {
                if (!window.confirm("确认清除 Server 密码？Server 鉴权将失败。")) return;
                setPasswordDraft("");
                update({ password: "" }, true);
              }}
              clearLabel="清除 Server 密码"
              autoComplete="new-password"
              placeholder={server.password ? "已配置，留空保持原值" : "密码"}
              value={passwordDraft}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setPasswordDraft(next);
                if (next) update({ password: next });
              }}
              onBlur={() => {
                flush();
                setPasswordDraft("");
              }}
            />
          </div>
        ) : null}
      </div>
      <label className="wa-field" htmlFor="wa-default-storage-provider">
        <span>Agent Storage 默认目标</span>
        <select
          id="wa-default-storage-provider"
          className="wa-input-f"
          value={server.defaultStorageProvider ?? ""}
          onChange={(event) =>
            update(
              {
                defaultStorageProvider: event.currentTarget
                  .value as typeof server.defaultStorageProvider,
              },
              true,
            )
          }
        >
          <option value="">每次显式选择</option>
          <option value="drive">Google Drive</option>
          <option value="server">Web Assist Server</option>
        </select>
      </label>
      <div className="wa-hint">
        未指定 provider 的 agent_storage 请求使用此目标；它与归档备份目标独立。
      </div>
      {archive !== undefined ? (
        <div className="wa-service-archive-settings" data-archive-settings>
          <label className="wa-field" htmlFor="wa-archive-provider">
            <span>Archive v4 自动备份目标</span>
            <select
              id="wa-archive-provider"
              className="wa-input-f"
              value={archive.backupProvider}
              onChange={(event) =>
                onArchiveChange?.({
                  ...archive,
                  backupProvider: event.currentTarget.value as typeof archive.backupProvider,
                  ...(event.currentTarget.value === "" ? { autoBackup: false } : {}),
                })
              }
            >
              <option value="">关闭自动归档</option>
              <option value="drive">Google Drive</option>
              <option value="server">Web Assist Server</option>
            </select>
          </label>
          <label className="wa-check-line wa-service-check">
            <input
              type="checkbox"
              checked={archive.autoBackup}
              disabled={!archive.backupProvider}
              onChange={(event) =>
                onArchiveChange?.({ ...archive, autoBackup: event.currentTarget.checked })
              }
            />
            会话变更后自动创建 Archive v4 归档
          </label>
          <div className="wa-hint">
            Archive v4
            与旧版加密备份独立；启用后会在会话变更后合并调度一次，未连接目标时保留失败状态并等待下一次变更。
          </div>
        </div>
      ) : null}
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
      {source.dump !== undefined && source.load !== undefined ? (
        <div className="wa-drive-actions wa-server-actions" data-legacy-server-config>
          <button
            className="wa-settings-button wa-primary-command"
            type="button"
            disabled={!health || busy !== undefined}
            onClick={() =>
              run("dump", async (isCurrent) => {
                await flushBeforeAction();
                if (!isCurrent()) return;
                await source.dump?.();
                if (isCurrent())
                  setMessage("旧版配置同步仅用于迁移，新的归档中心不会调用 /config 路由");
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
              run("load", async (isCurrent) => {
                await flushBeforeAction();
                if (!isCurrent()) return;
                const result = await source.load?.();
                if (!isCurrent() || result === undefined) return;
                if (result.settings) onRestore?.(result.settings);
                setMessage(
                  result.found ? "旧版配置已读取，请迁移到归档中心" : "Server 尚无旧版配置备份",
                );
              })
            }
          >
            {busy === "load" ? "恢复中" : "从 Server 恢复配置"}
          </button>
        </div>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
