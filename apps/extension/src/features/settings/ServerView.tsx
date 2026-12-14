import { PRODUCT_NAME } from "@duoflow/brand";
import type { ServiceSettings, SettingsSnapshot } from "@duoflow/contracts";
import { RefreshCw, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";
import type {
  ConfigSyncPullMode,
  ConfigSyncStatusResult,
  ConfigSyncSummary,
} from "../server/config-sync";
import { chromeServerSource, type ServerSource } from "../server/source";
import { ServerHttpError, type ServerToolDiagnostic } from "../server/types";
import { SecretInput } from "./SecretInput";
import {
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
  useSettingsDesign,
} from "./SettingsDesign";
import { useDebouncedCommit } from "./use-debounced-commit";

function connectionErrorMessage(cause: unknown, allowDetailMessage = false): string {
  if (
    (cause instanceof ServerHttpError && cause.status === 401) ||
    (cause !== null &&
      typeof cause === "object" &&
      "code" in cause &&
      (cause as { code?: unknown }).code === "PERMISSION_DENIED")
  ) {
    return "Server 鉴权失败（401）";
  }
  if (
    allowDetailMessage &&
    cause instanceof Error &&
    cause.message &&
    !cause.message.startsWith("Server HTTP ")
  ) {
    if (cause.message === "The RPC handler failed") {
      return "云端同步服务返回异常，请确认 Server 已更新并重试";
    }
    return cause.message;
  }
  return "Server 连接失败";
}

function formatSummaryCounts(summary: ConfigSyncSummary): string {
  const parts = [`${summary.providerCount} 个模型`];
  if (summary.memoryCount > 0) parts.push(`${summary.memoryCount} 条记忆`);
  if (summary.skillGuideCount > 0) parts.push(`${summary.skillGuideCount} 个技能`);
  const rulesCount = summary.hookCount + summary.automationCount;
  if (rulesCount > 0) parts.push(`${rulesCount} 条规则`);
  return parts.join(" · ");
}

function formatCloudSyncStatus(status: ConfigSyncStatusResult | undefined, isZh = true): string {
  if (status === undefined) {
    return isZh
      ? "同步模型配置（含 API Key）、记忆、技能指南与规则，使用 Server 凭据派生的 AES-256-GCM 密钥静态加密保存（自动归档负责会话与工作区备份）。"
      : "Syncs model profiles (including API keys), memories, skill guides, and rules encrypted at rest with an AES-256-GCM key derived from your server credentials.";
  }
  if (!status.found) {
    if (status.history.length > 0) {
      return isZh
        ? `云端当前无最新主备份，但仍有 ${status.history.length} 份历史备份（可点「管理备份」还原或清理）。`
        : `No active primary backup in the cloud, but ${status.history.length} snapshot(s) remain (use Manage backups to restore or prune).`;
    }
    return isZh
      ? `云端尚无配置备份（本机：${formatSummaryCounts(status.localSummary)}）；点击「一键上传」即可加密保存。`
      : "No cloud config backup yet. Click Upload config to save an encrypted backup.";
  }
  const time = new Date(status.updatedAt).toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const historyNote =
    status.history.length > 0
      ? isZh
        ? ` · 含 ${status.history.length} 份历史版本`
        : ` · ${status.history.length} snapshots`
      : "";
  return isZh
    ? `云端已有备份（${time}）· ${formatSummaryCounts(status.summary)}${historyNote}`
    : `Cloud backup (${time}) · ${status.summary.providerCount} model(s)${historyNote}`;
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
  remoteClientName = `${PRODUCT_NAME} Browser`,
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
  onRestore?(settings: SettingsSnapshot): void;
}) {
  const sidepanel = useSettingsDesign();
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
  const [cloudStatus, setCloudStatus] = useState<ConfigSyncStatusResult>();
  const [cloudSnapshotsOpen, setCloudSnapshotsOpen] = useState(false);
  const [cloudRefreshing, setCloudRefreshing] = useState(false);
  const [cloudError, setCloudError] = useState<string>();
  const cloudRefreshGeneration = useRef(0);
  useEffect(
    () => () => {
      cloudRefreshGeneration.current += 1;
    },
    [],
  );
  const [toolCount, setToolCount] = useState<number>();
  const [toolDiagnostics, setToolDiagnostics] = useState<ServerToolDiagnostic[]>([]);
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  // Separate from `error`: a failed probe must survive later field edits, while `error` is
  // cleared on any change so a stale "保存失败" cannot outlive the value it described.
  const [probeError, setProbeError] = useState<string>();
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
  const { locale } = useI18n();
  const confirmDialog = useConfirmDialog();
  const isZh = locale === "zh-CN";
  const serviceStatusText = health
    ? isZh
      ? `已连接 · ${health.version}${toolDiagnostics.length > 0 ? " · 有工具诊断" : ""}`
      : `Connected · ${health.version}${toolDiagnostics.length > 0 ? " · Diagnostics" : ""}`
    : probeError
      ? isZh
        ? "连接失败"
        : "Connection failed"
      : server.url
        ? isZh
          ? "未检测"
          : "Untested"
        : isZh
          ? "未配置"
          : "Not configured";
  const serviceStatusClass = health
    ? "is-ready"
    : probeError
      ? "is-error"
      : server.url
        ? "is-unchecked"
        : "is-unconfigured";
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
    setProbeError(undefined);
    setMessage(undefined);
    setHealth(undefined);
    setCloudStatus(undefined);
    setCloudRefreshing(false);
    setCloudError(undefined);
    cloudRefreshGeneration.current += 1;
    setToolCount(undefined);
    setToolDiagnostics([]);
    const candidate = { ...server, ...next };
    if (immediate) commitNow(candidate);
    else setDraft(candidate);
  };
  const isSameServerConnection = (
    left: ServiceSettings["server"],
    right: ServiceSettings["server"],
  ) =>
    left.url === right.url &&
    left.authMode === right.authMode &&
    left.username === right.username &&
    left.password === right.password &&
    left.token === right.token;
  const run = (name: string, operation: (isCurrent: () => boolean) => Promise<void>) => {
    const generation = ++requestGeneration.current;
    const original = currentServer.current;
    const isCurrent = () =>
      generation === requestGeneration.current &&
      isSameServerConnection(original, currentServer.current);
    setBusy(name);
    setError(undefined);
    setProbeError(undefined);
    setMessage(undefined);
    void operation(isCurrent)
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        // A probe reports its own failure: the status badge must not fall back to 未检测 once
        // the user has actually tested the connection and it did not work.
        if (name === "health") setProbeError(connectionErrorMessage(cause, false));
        else setError(connectionErrorMessage(cause, true));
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
    if (
      source.configSyncStatus !== undefined &&
      status.health.capabilities.includes("config_sync")
    ) {
      void source
        .configSyncStatus()
        .then((syncStatus) => {
          if (isCurrent()) setCloudStatus(syncStatus);
        })
        .catch(() => undefined);
    }
  };
  const hasServerCredentials =
    Boolean(server.url.trim()) &&
    (server.authMode === "token"
      ? Boolean(server.token.trim() || tokenDraft.trim())
      : Boolean(server.username.trim() || server.password || passwordDraft));
  const showCloudConfigSync =
    source.configSyncPush !== undefined && source.configSyncPull !== undefined;
  const preferRestorePrimary =
    cloudStatus?.found === true && cloudStatus.localSummary.providerCount === 0;
  const cloudSnapshots = (() => {
    if (!cloudStatus) return [];
    const list: Array<{
      key: string;
      version: string | undefined;
      shortHash?: string | undefined;
      updatedAt: number;
      sizeBytes: number;
      summary: ConfigSyncSummary;
      isLatest: boolean;
    }> = [];
    const extractHash = (id?: string) => {
      if (!id) return undefined;
      const idx = id.indexOf("-");
      return idx >= 0 ? id.slice(idx + 1) : undefined;
    };
    if (cloudStatus.found) {
      list.push({
        key: `latest:${cloudStatus.id ?? String(cloudStatus.updatedAt)}`,
        version: cloudStatus.id,
        shortHash: extractHash(cloudStatus.id),
        updatedAt: cloudStatus.updatedAt,
        sizeBytes: cloudStatus.sizeBytes,
        summary: cloudStatus.summary,
        isLatest: true,
      });
    }
    for (const item of cloudStatus.history) {
      list.push({
        key: `hist:${item.id ?? String(item.updatedAt)}`,
        version: item.id,
        shortHash: extractHash(item.id),
        updatedAt: item.updatedAt,
        sizeBytes: item.sizeBytes,
        summary: item.summary,
        isLatest: false,
      });
    }
    return list;
  })();
  const formatSnapshotTime = (ts: number) =>
    new Date(ts).toLocaleString(undefined, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  const formatSnapshotSize = (bytes: number) =>
    bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
  useEffect(() => {
    const savedHasCredentials =
      Boolean(settings.url.trim()) &&
      (settings.authMode === "token"
        ? Boolean(settings.token.trim())
        : Boolean(settings.username.trim() || settings.password));
    if (!savedHasCredentials || source.configSyncStatus === undefined) return;
    let cancelled = false;
    void pendingSave.current
      .catch(() => undefined)
      .then(() => {
        if (cancelled) return undefined;
        return source.configSyncStatus?.();
      })
      .then((syncStatus) => {
        if (!cancelled && syncStatus !== undefined) setCloudStatus(syncStatus);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    source,
    settings.url,
    settings.authMode,
    settings.token,
    settings.username,
    settings.password,
  ]);
  const handleCloudConfigPush = () =>
    run("config-sync-push", async (isCurrent) => {
      await flushBeforeAction();
      if (!isCurrent()) return;
      let latestStatus = cloudStatus;
      if (source.configSyncStatus !== undefined) {
        try {
          latestStatus = await source.configSyncStatus();
          if (isCurrent()) setCloudStatus(latestStatus);
        } catch {
          // Proceed with cached status if meta check fails transiently.
        }
      }
      if (!isCurrent()) return;
      if (latestStatus?.found) {
        const local = latestStatus.localSummary;
        const remote = latestStatus.summary;
        const localTotal = local.providerCount + local.memoryCount + local.skillGuideCount;
        const remoteTotal = remote.providerCount + remote.memoryCount + remote.skillGuideCount;
        if (local.providerCount === 0 && remote.providerCount > 0) {
          if (
            !(await confirmDialog(
              `警告：本机尚未配置任何模型，而云端已有 ${remote.providerCount} 个模型配置（${formatSummaryCounts(remote)}）。\n确认用本机空配置覆盖云端吗？（服务端会自动保留历史版本可回退）`,
            ))
          ) {
            return;
          }
        } else if (localTotal < remoteTotal) {
          if (
            !(await confirmDialog(
              `本机配置（${formatSummaryCounts(local)}）少于云端（${formatSummaryCounts(remote)}）。\n确认覆盖云端配置吗？（服务端会自动保留历史版本可回退）`,
            ))
          ) {
            return;
          }
        }
      }
      if (!isCurrent()) return;
      const result = await source.configSyncPush?.(
        latestStatus?.found ? { expectedUpdatedAt: latestStatus.updatedAt } : {},
      );
      if (!isCurrent() || result === undefined) return;
      if (source.configSyncStatus !== undefined) {
        void source
          .configSyncStatus()
          .then((refreshed) => {
            if (isCurrent()) setCloudStatus(refreshed);
          })
          .catch(() => undefined);
      } else {
        setCloudStatus({
          found: true,
          updatedAt: result.updatedAt,
          sizeBytes: result.sizeBytes,
          summary: result.summary,
          history: latestStatus?.history ?? [],
          localSummary: result.summary,
        });
      }
      setMessage("已加密上传全部配置到云端（含 API Key、记忆、技能指南与规则）");
    });
  const handleCloudConfigPull = (mode: ConfigSyncPullMode = "replace", version?: string) => {
    const confirmText =
      version !== undefined
        ? mode === "merge"
          ? "确认将该云端快照合并到本机？本机已有配置会被保留，同 ID 项以该快照为准。"
          : "确认从该云端快照还原配置？将覆盖本机的模型配置、记忆、技能与规则，保留当前 Server 连接与设备名称。"
        : mode === "merge"
          ? "确认将云端配置合并到本机？本机已有配置会被保留，同 ID 项以云端为准。"
          : "确认从云端一键还原配置？将覆盖本机的模型配置（含 API Key）、记忆、技能与规则，保留当前 Server 连接与设备名称。";
    void (async () => {
      if (!(await confirmDialog(confirmText))) return;
      run("config-sync-pull", async (isCurrent) => {
        await flushBeforeAction();
        if (!isCurrent()) return;
        const result = await source.configSyncPull?.({
          mode,
          ...(version === undefined ? {} : { version }),
        });
        if (!isCurrent() || result === undefined) return;
        if (!result.found) {
          setCloudStatus((prev) => ({
            found: false,
            history: prev?.history ?? [],
            localSummary: prev?.localSummary ?? {
              providerCount: 0,
              memoryCount: 0,
              skillGuideCount: 0,
              hookCount: 0,
              automationCount: 0,
            },
          }));
          setMessage("云端尚无配置备份，请先在已配置的设备上点击「一键上传配置」");
          return;
        }
        if (source.configSyncStatus !== undefined) {
          void source
            .configSyncStatus()
            .then((refreshed) => {
              if (isCurrent()) setCloudStatus(refreshed);
            })
            .catch(() => undefined);
        } else {
          setCloudStatus({
            found: true,
            ...(result.id === undefined ? {} : { id: result.id }),
            updatedAt: result.updatedAt,
            sizeBytes: result.sizeBytes,
            summary: result.summary,
            history: result.history,
            localSummary: result.summary,
          });
        }
        onRestore?.(result.settings);
        setMessage(
          version !== undefined
            ? mode === "merge"
              ? "已将所选云端快照合并到本机（当前 Server 连接与设备名称已保留）"
              : "已从所选云端快照还原配置（当前 Server 连接与设备名称已保留）"
            : mode === "merge"
              ? "已将云端配置合并到本机（当前 Server 连接与设备名称已保留）"
              : "已从云端解密还原全部配置（当前 Server 连接与设备名称已保留）",
        );
      });
    })();
  };
  const supportsVersionedDelete =
    cloudStatus !== undefined &&
    ((cloudStatus.found && typeof cloudStatus.id === "string") ||
      cloudStatus.history.some((item) => typeof item.id === "string"));
  const pruneTargets = cloudStatus
    ? cloudStatus.found
      ? cloudStatus.history
      : cloudStatus.history.slice(1)
    : [];
  const handleCloudConfigDelete = (version: string | undefined, isLatest: boolean) => {
    if (!source.configSyncDelete) return;
    if (!supportsVersionedDelete || !version) {
      setError("当前 Server 版本不支持按版本删除备份，请先更新并重启 duoflow-server");
      return;
    }
    const confirmText = isLatest
      ? "确认删除这份最新云端备份？若存在历史版本，将自动回退到上一份历史快照。"
      : "确认删除这份云端历史备份？删除后不可恢复。";
    void (async () => {
      if (!(await confirmDialog(confirmText))) return;
      run("config-sync-delete", async (isCurrent) => {
        await flushBeforeAction();
        if (!isCurrent()) return;
        const result = await source.configSyncDelete?.({ version });
        if (!isCurrent()) return;
        if (source.configSyncStatus !== undefined) {
          const refreshed = await source.configSyncStatus();
          if (isCurrent()) setCloudStatus(refreshed);
        }
        if (result && !result.deleted) {
          setError("未找到要删除的云端快照（请确认 Server 已更新到最新版本）");
          return;
        }
        setMessage("已删除所选云端配置快照");
      });
    })();
  };
  const totalCloudBytes = cloudSnapshots.reduce((sum, item) => sum + item.sizeBytes, 0);
  useEffect(() => {
    if (!cloudSnapshotsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setCloudSnapshotsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cloudSnapshotsOpen]);
  const handleCloudConfigPruneHistory = () => {
    if (!source.configSyncDelete || pruneTargets.length === 0) return;
    if (!supportsVersionedDelete) {
      setError("当前 Server 版本不支持按版本清理旧备份，请先更新并重启 duoflow-server");
      return;
    }
    const count = pruneTargets.length;
    void (async () => {
      if (!(await confirmDialog(`确认删除除最新外的 ${count} 份历史备份？删除后不可恢复。`)))
        return;
      const targets = pruneTargets
        .map((item) => item.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      if (targets.length === 0) return;
      run("config-sync-delete", async (isCurrent) => {
        await flushBeforeAction();
        if (!isCurrent()) return;
        let deletedCount = 0;
        for (const version of targets) {
          const result = await source.configSyncDelete?.({ version });
          if (result?.deleted) deletedCount += 1;
        }
        if (!isCurrent()) return;
        if (source.configSyncStatus !== undefined) {
          const refreshed = await source.configSyncStatus();
          if (isCurrent()) setCloudStatus(refreshed);
        }
        if (deletedCount === 0) {
          setError("未能清理旧备份（请确认 Server 已更新到最新版本）");
          return;
        }
        setMessage(`已清理 ${deletedCount} 份历史备份，仅保留最新一份`);
      });
    })();
  };
  const refreshCloudStatus = async (reportError = false) => {
    if (!hasServerCredentials || source.configSyncStatus === undefined) return;
    const generation = ++cloudRefreshGeneration.current;
    setCloudRefreshing(true);
    if (reportError) setCloudError(undefined);
    try {
      const latest = await source.configSyncStatus();
      if (generation === cloudRefreshGeneration.current) {
        setCloudStatus(latest);
        setCloudError(undefined);
      }
    } catch (cause: unknown) {
      if (reportError && generation === cloudRefreshGeneration.current) {
        const message = connectionErrorMessage(cause, true);
        setCloudError(message);
        setError(message);
      }
    } finally {
      if (generation === cloudRefreshGeneration.current) {
        setCloudRefreshing(false);
      }
    }
  };
  const handleOpenCloudSnapshots = () => {
    setCloudSnapshotsOpen(true);
    void refreshCloudStatus(true);
  };
  const renderCloudSnapshotsModal = () =>
    cloudSnapshotsOpen ? (
      <div className="wa-cloud-sync-modal-backdrop">
        <button
          type="button"
          className="wa-cloud-sync-modal-scrim"
          aria-label="关闭云端备份管理"
          tabIndex={-1}
          onClick={() => setCloudSnapshotsOpen(false)}
        />
        <div
          className="wa-cloud-sync-modal"
          role="dialog"
          aria-modal="true"
          aria-label="管理云端备份"
          data-cloud-sync-snapshots
        >
          <div className="wa-cloud-sync-modal-header">
            <h3 className="wa-cloud-sync-modal-title">云端配置备份</h3>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              {source.configSyncStatus ? (
                <button
                  type="button"
                  className="wa-cloud-sync-ghost-btn"
                  aria-label="刷新云端备份列表"
                  disabled={!hasServerCredentials || busy !== undefined || cloudRefreshing}
                  onClick={() => void refreshCloudStatus(true)}
                >
                  <RefreshCw
                    size={13}
                    aria-hidden="true"
                    style={
                      cloudRefreshing
                        ? { animation: "wa-spin 0.9s linear infinite", marginRight: 4 }
                        : { marginRight: 4 }
                    }
                  />
                  {cloudRefreshing ? "刷新中..." : "刷新"}
                </button>
              ) : null}
              <button
                type="button"
                className="wa-cloud-sync-ghost-icon"
                aria-label="关闭云端备份管理"
                onClick={() => setCloudSnapshotsOpen(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="wa-cloud-sync-modal-toolbar">
            <span>
              {cloudRefreshing && cloudSnapshots.length === 0
                ? "正在从云端同步最新备份列表…"
                : `共 ${cloudSnapshots.length} 份备份 · 总计 ${formatSnapshotSize(totalCloudBytes)}`}
            </span>
            {pruneTargets.length > 0 && source.configSyncDelete ? (
              <button
                type="button"
                className="wa-cloud-sync-ghost-btn is-danger"
                disabled={!hasServerCredentials || busy !== undefined || cloudRefreshing}
                onClick={handleCloudConfigPruneHistory}
              >
                清理旧备份
              </button>
            ) : null}
          </div>
          {cloudError ? (
            <div
              className="wa-hint is-error"
              style={{ padding: "14px", textAlign: "center" }}
              role="alert"
            >
              {cloudError}
            </div>
          ) : cloudSnapshots.length === 0 ? (
            <div
              className="wa-hint"
              style={{ padding: "18px 14px", textAlign: "center" }}
              role="status"
            >
              {cloudRefreshing ? "正在获取云端最新备份…" : "云端暂无配置备份"}
            </div>
          ) : (
            <ul className="wa-cloud-sync-snapshot-list">
              {cloudSnapshots.map((item) => (
                <li key={item.key} className="wa-cloud-sync-snapshot-item">
                  <div className="wa-cloud-sync-snapshot-info">
                    <div className="wa-cloud-sync-snapshot-head">
                      <span className="wa-cloud-sync-snapshot-time">
                        {formatSnapshotTime(item.updatedAt)}
                      </span>
                      {item.shortHash ? (
                        <code className="wa-cloud-sync-snapshot-hash">#{item.shortHash}</code>
                      ) : null}
                      {item.isLatest ? (
                        <span className="wa-cloud-sync-snapshot-badge">最新</span>
                      ) : null}
                      <span className="wa-cloud-sync-snapshot-size">
                        {formatSnapshotSize(item.sizeBytes)}
                      </span>
                    </div>
                    <div className="wa-cloud-sync-snapshot-meta">
                      {formatSummaryCounts(item.summary)}
                      {item.summary.deviceName ? ` · ${item.summary.deviceName}` : ""}
                    </div>
                  </div>
                  <div className="wa-cloud-sync-snapshot-actions">
                    <button
                      type="button"
                      className="wa-cloud-sync-ghost-btn"
                      disabled={!hasServerCredentials || busy !== undefined || cloudRefreshing}
                      onClick={() => {
                        setCloudSnapshotsOpen(false);
                        handleCloudConfigPull("replace", item.version);
                      }}
                    >
                      还原
                    </button>
                    {cloudStatus?.found && cloudStatus.localSummary.providerCount > 0 ? (
                      <button
                        type="button"
                        className="wa-cloud-sync-ghost-btn"
                        disabled={!hasServerCredentials || busy !== undefined || cloudRefreshing}
                        onClick={() => {
                          setCloudSnapshotsOpen(false);
                          handleCloudConfigPull("merge", item.version);
                        }}
                      >
                        合并
                      </button>
                    ) : null}
                    {source.configSyncDelete ? (
                      <button
                        type="button"
                        className="wa-cloud-sync-ghost-icon is-danger"
                        aria-label="删除此备份"
                        title="删除此备份"
                        disabled={!hasServerCredentials || busy !== undefined || cloudRefreshing}
                        onClick={() => handleCloudConfigDelete(item.version, item.isLatest)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    ) : null;
  const flushBeforeAction = async () => {
    flush();
    await pendingSave.current;
  };
  if (sidepanel)
    return (
      <>
        <SettingsGroup
          title="HTTP Server"
          note="留空禁用本地文件与服务端功能，远程部署须使用 HTTPS。"
        >
          <SettingsField label="Server 地址" id="wa-server-url">
            <input
              id="wa-server-url"
              aria-label="Server 地址"
              value={server.url}
              placeholder="https://your-server.example"
              spellCheck={false}
              onChange={(event) => update({ url: event.currentTarget.value })}
              onBlur={flush}
            />
          </SettingsField>
          <SettingsRow
            title="测试连接"
            description={
              <span
                role={error || probeError ? "alert" : "status"}
                title={probeError ?? error ?? (health ? `已连接 · ${health.version}` : "")}
              >
                {probeError ??
                  error ??
                  (health
                    ? `已连接 · ${health.version}${toolCount === undefined ? "" : ` · 可用工具 ${toolCount}`}`
                    : "未检测")}
              </span>
            }
          >
            <button
              className="wa-set-btn"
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
              {busy === "health" ? "检测中" : "测试"}
            </button>
          </SettingsRow>
          {toolDiagnostics.length ? (
            <div data-server-diagnostics>
              {displayedToolDiagnostics.map((diagnostic) => (
                <SettingsRow
                  key={`${diagnostic.code}-${diagnostic.toolName ?? "response"}`}
                  title="工具诊断"
                  description={toolDiagnosticMessage(diagnostic)}
                />
              ))}
            </div>
          ) : null}
          <SettingsRow
            title="凭据存储"
            description="凭据保存在本机 chrome.storage.local（仅扩展页面可读），未加密。请勿在共享 Chrome 配置的机器上填写生产密钥。"
          />
          <SettingsRow title="鉴权方式">
            <Select
              className="wa-set-select"
              aria-label="鉴权方式"
              value={server.authMode}
              onChange={(value) => update({ authMode: value as typeof server.authMode }, true)}
            >
              <option value="token">Bearer Token</option>
              <option value="basic">用户名与密码</option>
            </Select>
          </SettingsRow>
          {server.authMode === "token" ? (
            <SecretInput
              id="wa-server-token"
              label="Server Token"
              configured={Boolean(server.token)}
              onClear={() => {
                void (async () => {
                  if (!(await confirmDialog("确认清除 Server Token？Server 鉴权将失败。"))) return;
                  setTokenDraft("");
                  update({ token: "" }, true);
                })();
              }}
              clearLabel="清除 Server Token"
              autoComplete="new-password"
              placeholder={server.token ? "已配置" : "Token"}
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
          ) : (
            <>
              <SettingsField label="用户名" id="wa-server-username">
                <input
                  id="wa-server-username"
                  aria-label="用户名"
                  autoComplete="username"
                  value={server.username}
                  onChange={(event) => update({ username: event.currentTarget.value })}
                  onBlur={flush}
                />
              </SettingsField>
              <SecretInput
                id="wa-server-password"
                label="密码"
                configured={Boolean(server.password)}
                onClear={() => {
                  void (async () => {
                    if (!(await confirmDialog("确认清除 Server 密码？Server 鉴权将失败。"))) return;
                    setPasswordDraft("");
                    update({ password: "" }, true);
                  })();
                }}
                clearLabel="清除 Server 密码"
                autoComplete="new-password"
                placeholder={server.password ? "已配置" : "密码"}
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
            </>
          )}
          {message ? (
            <SettingsRow title="操作结果" description={<span role="status">{message}</span>} />
          ) : null}
        </SettingsGroup>
        {showCloudConfigSync ? (
          <SettingsGroup title="云端加密配置同步" note={formatCloudSyncStatus(cloudStatus)}>
            <div data-server-config-sync>
              <SettingsRow
                title="上传当前配置"
                description="静态加密上传全部配置与 API Key（密钥由 Server 凭据派生）"
              >
                <button
                  className="wa-set-btn"
                  type="button"
                  disabled={!hasServerCredentials || busy !== undefined}
                  onClick={handleCloudConfigPush}
                >
                  {busy === "config-sync-push" ? "上传中" : "一键上传配置"}
                </button>
              </SettingsRow>
              <SettingsRow title="还原云端配置" description="新设备填入地址和 Token 后即可还原">
                <button
                  className="wa-set-btn"
                  type="button"
                  disabled={!hasServerCredentials || busy !== undefined}
                  onClick={() => handleCloudConfigPull("replace")}
                >
                  {busy === "config-sync-pull" ? "还原中" : "一键还原配置"}
                </button>
              </SettingsRow>
              {source.configSyncStatus ? (
                <SettingsRow title="管理云端备份" description="按版本还原、合并或删除历史快照">
                  <button
                    className="wa-set-btn"
                    type="button"
                    disabled={!hasServerCredentials || busy !== undefined}
                    onClick={handleOpenCloudSnapshots}
                  >
                    {cloudSnapshots.length > 0 ? `管理备份 (${cloudSnapshots.length})` : "管理备份"}
                  </button>
                </SettingsRow>
              ) : null}
              {renderCloudSnapshotsModal()}
            </div>
          </SettingsGroup>
        ) : null}
        {archive !== undefined ? (
          <SettingsGroup title="自动归档" note="Archive v5 独立保存，连接目标后按会话变更调度。">
            <SettingsRow title="备份目标">
              <Select
                id="wa-archive-provider"
                className="wa-set-select"
                aria-label="Archive v5 自动备份目标"
                value={archive.backupProvider}
                onChange={(value) =>
                  onArchiveChange?.({
                    ...archive,
                    backupProvider: value as typeof archive.backupProvider,
                    ...(value === "" ? { autoBackup: false } : {}),
                  })
                }
              >
                <option value="">关闭自动归档</option>
                <option value="drive">Google Drive</option>
                <option value="server">{`${PRODUCT_NAME} Server`}</option>
              </Select>
            </SettingsRow>
            <SettingsSwitchRow
              label="会话变更后自动创建 Archive v5 归档"
              checked={archive.autoBackup}
              disabled={!archive.backupProvider}
              onChange={(autoBackup) => onArchiveChange?.({ ...archive, autoBackup })}
            />
          </SettingsGroup>
        ) : null}
        <SettingsGroup title="远程控制">
          <SettingsSwitchRow
            id="wa-server-remote-control"
            label="允许 Server Remote Control"
            checked={remoteControlEnabled}
            onChange={(enabled) => onRemoteControlChange?.(enabled)}
          />
          <SettingsField label="远程控制客户端名称" id="wa-server-client-name">
            <input
              id="wa-server-client-name"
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
          </SettingsField>
        </SettingsGroup>
      </>
    );
  return (
    <div className="wa-service-box">
      <div className="wa-service-head">
        <div>
          {sidepanel ? (
            <div className="wa-service-title">{isZh ? "本地服务" : "DuoFlow Server"}</div>
          ) : (
            <div className="wa-service-heading">
              <div className="wa-service-title">{isZh ? "本地服务" : "DuoFlow Server"}</div>
              <span
                className={`wa-service-status ${serviceStatusClass}`}
                role="status"
                aria-live="polite"
              >
                <span className="wa-service-status-dot" aria-hidden="true" />
                <span>{serviceStatusText}</span>
              </span>
            </div>
          )}
          <div className="wa-service-meta">
            {isZh
              ? "API 根地址；留空禁用服务端抓取、本地文件读写与归档备份。远程部署必须使用 HTTPS。"
              : "API base URL. Leave blank to disable server fetch, workspace files, and cloud backups. Remote deployments require HTTPS."}
          </div>
        </div>
        {sidepanel ? (
          <span
            className={health ? "wa-service-status-icon is-ready" : "wa-service-status-icon"}
            title={serviceStatusText}
          />
        ) : null}
      </div>
      <div className="wa-field wa-server-url-field">
        <label className="wa-field-label" htmlFor="wa-server-url">
          {isZh ? "Server 地址" : "Server URL"}
        </label>
        <div className="wa-server-grid">
          <input
            id="wa-server-url"
            className="wa-input-f"
            aria-label={isZh ? "Server 地址" : "Server URL"}
            value={server.url}
            placeholder="https://your-server.example"
            spellCheck={false}
            onChange={(event) => update({ url: event.currentTarget.value })}
            onBlur={flush}
          />
          <button
            className="wa-settings-button wa-server-test"
            type="button"
            aria-label={isZh ? "检测连接" : "Test connection"}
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
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {busy === "health" ? (isZh ? "检测中" : "Testing") : isZh ? "测试" : "Test"}
            </span>
          </button>
          <div
            className={
              error || probeError ? "wa-server-test-status is-error" : "wa-server-test-status"
            }
            aria-live="polite"
          >
            {probeError ??
              error ??
              (health
                ? isZh
                  ? `已连接 · ${health.version}${toolCount === undefined ? "" : ` · 可用工具 ${toolCount}`}`
                  : `Connected · ${health.version}${toolCount === undefined ? "" : ` · ${toolCount} tools`}`
                : isZh
                  ? "尚未测试"
                  : "Not tested")}
          </div>
        </div>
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
        <div className="wa-field">
          <span className="wa-field-label">{isZh ? "鉴权方式" : "Authentication"}</span>
          <Select
            className="wa-input-f"
            aria-label={isZh ? "鉴权方式" : "Authentication"}
            value={server.authMode}
            onChange={(value) => update({ authMode: value as typeof server.authMode }, true)}
          >
            <option value="token">Bearer Token</option>
            <option value="basic">{isZh ? "用户名与密码" : "Username & password"}</option>
          </Select>
        </div>
        {server.authMode === "token" ? (
          <div className="wa-field">
            <label className="wa-field-label" htmlFor="wa-server-token">
              Server Token
            </label>
            <SecretInput
              id="wa-server-token"
              label="Server Token"
              configured={Boolean(server.token)}
              onClear={() => {
                void (async () => {
                  if (!(await confirmDialog("确认清除 Server Token？Server 鉴权将失败。"))) return;
                  setTokenDraft("");
                  update({ token: "" }, true);
                })();
              }}
              clearLabel="清除 Server Token"
              autoComplete="new-password"
              placeholder={server.token ? "已配置" : "Token"}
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
            <label className="wa-field">
              <span className="wa-field-label">用户名</span>
              <input
                className="wa-input-f"
                aria-label="用户名"
                autoComplete="username"
                value={server.username}
                onChange={(event) => update({ username: event.currentTarget.value })}
                onBlur={flush}
              />
            </label>
            <div className="wa-field">
              <label className="wa-field-label" htmlFor="wa-server-password">
                密码
              </label>
              <SecretInput
                id="wa-server-password"
                label="密码"
                configured={Boolean(server.password)}
                onClear={() => {
                  void (async () => {
                    if (!(await confirmDialog("确认清除 Server 密码？Server 鉴权将失败。"))) return;
                    setPasswordDraft("");
                    update({ password: "" }, true);
                  })();
                }}
                clearLabel="清除 Server 密码"
                autoComplete="new-password"
                placeholder={server.password ? "已配置" : "密码"}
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
          </div>
        ) : null}
      </div>
      {showCloudConfigSync ? (
        <div className="wa-field wa-server-config-sync" data-server-config-sync>
          <span className="wa-field-label">
            {isZh ? "云端加密配置同步" : "Encrypted cloud config sync"}
          </span>
          <div className="wa-server-config-sync-control">
            <div className="wa-drive-actions wa-server-actions">
              <button
                className={
                  preferRestorePrimary
                    ? "wa-settings-button"
                    : "wa-settings-button wa-primary-command"
                }
                type="button"
                disabled={!hasServerCredentials || busy !== undefined}
                onClick={handleCloudConfigPush}
              >
                {busy === "config-sync-push"
                  ? isZh
                    ? "上传中..."
                    : "Uploading..."
                  : isZh
                    ? "一键上传配置"
                    : "Upload config"}
              </button>
              <button
                className={
                  preferRestorePrimary
                    ? "wa-settings-button wa-primary-command"
                    : "wa-settings-button"
                }
                type="button"
                disabled={!hasServerCredentials || busy !== undefined}
                onClick={() => handleCloudConfigPull("replace")}
              >
                {busy === "config-sync-pull"
                  ? isZh
                    ? "还原中..."
                    : "Restoring..."
                  : isZh
                    ? "一键还原"
                    : "Restore"}
              </button>
              {source.configSyncStatus ? (
                <button
                  className="wa-settings-button"
                  type="button"
                  disabled={!hasServerCredentials || busy !== undefined}
                  onClick={handleOpenCloudSnapshots}
                >
                  {cloudSnapshots.length > 0
                    ? isZh
                      ? `管理备份 (${cloudSnapshots.length})`
                      : `Manage backups (${cloudSnapshots.length})`
                    : isZh
                      ? "管理备份"
                      : "Manage backups"}
                </button>
              ) : null}
            </div>
            <div className="wa-hint" aria-live="polite">
              {formatCloudSyncStatus(cloudStatus, isZh)}
            </div>
            {message ? (
              <div className="wa-hint" role="status" aria-live="polite">
                {message}
              </div>
            ) : null}
          </div>
          {renderCloudSnapshotsModal()}
        </div>
      ) : null}
      {archive !== undefined ? (
        <div className="wa-field wa-service-archive-settings" data-archive-settings>
          <label className="wa-field-label" htmlFor="wa-archive-provider">
            {isZh ? "Archive v5 自动备份目标" : "Auto cloud archive target"}
          </label>
          <div className="wa-service-archive-control">
            <Select
              id="wa-archive-provider"
              className="wa-input-f"
              value={archive.backupProvider}
              onChange={(value) =>
                onArchiveChange?.({
                  ...archive,
                  backupProvider: value as typeof archive.backupProvider,
                  ...(value === "" ? { autoBackup: false } : {}),
                })
              }
            >
              <option value="">{isZh ? "关闭自动归档" : "Off"}</option>
              <option value="drive">Google Drive</option>
              <option value="server">{`${PRODUCT_NAME} Server`}</option>
            </Select>
            <label className="wa-check-line wa-service-check">
              <input
                type="checkbox"
                checked={archive.autoBackup}
                disabled={!archive.backupProvider}
                onChange={(event) =>
                  onArchiveChange?.({ ...archive, autoBackup: event.currentTarget.checked })
                }
              />
              {isZh
                ? "会话变更后自动创建 Archive v5 归档"
                : "Automatically archive sessions after changes"}
            </label>
            <div className="wa-hint">
              {isZh
                ? "与旧版加密备份独立；启用后会在会话变更后合并调度一次，未连接目标时保留失败状态并等待下一次变更。"
                : "Runs independently of encrypted config backups; schedules a coalesced archive after session changes."}
            </div>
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
        <label htmlFor="wa-server-remote-control">
          {isZh ? "允许 Server Remote Control" : "Enable Server Remote Control"}
        </label>
      </div>
      <div className="wa-field wa-server-client-field">
        <label className="wa-field-label" htmlFor="wa-server-client-name">
          {isZh ? "客户端名称" : "Client name"}
        </label>
        <div className="wa-server-client-control">
          <input
            id="wa-server-client-name"
            className="wa-input-f"
            aria-label={isZh ? "远程控制客户端名称" : "Remote control client name"}
            maxLength={120}
            placeholder={
              remoteControlEnabled
                ? isZh
                  ? "浏览器名称，例如 Office Chrome"
                  : "Browser name, e.g. Office Chrome"
                : isZh
                  ? "留空自动生成浏览器名称"
                  : "Leave blank to auto-generate"
            }
            spellCheck={false}
            value={clientName}
            onChange={(event) => setClientName(event.currentTarget.value)}
            onBlur={() => {
              if (clientName.trim()) onRemoteClientNameChange?.(clientName);
            }}
          />
          <div className="wa-hint" aria-live="polite">
            {remoteControlEnabled ? (isZh ? "已开启" : "Enabled") : isZh ? "已关闭" : "Disabled"}
          </div>
        </div>
      </div>
    </div>
  );
}
