import { PRODUCT_NAME } from "@duoflow/brand";
import type { ServiceSettings, SettingsSnapshot } from "@duoflow/contracts";
import {
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Dices,
  History,
  Loader2,
  RefreshCw,
  Unplug,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { Select } from "../../platform/ui/Select";
import { useSettingsToast } from "../notifications/page-toasts";
import { generateUniqueClientName } from "../remote-control/client-name";
import type {
  ConfigSyncPullMode,
  ConfigSyncStatusResult,
  ConfigSyncSummary,
} from "../server/config-sync";
import { chromeServerSource, type ServerSource } from "../server/source";
import { ServerHttpError, type ServerToolDiagnostic } from "../server/types";
import { CloudSnapshotsModal } from "./CloudSnapshotsModal";
import { SecretInput } from "./SecretInput";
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

export interface ServerProbeStatus {
  state: "idle" | "connected" | "error";
  version?: string | undefined;
  hasToolDiagnostics?: boolean | undefined;
  error?: string | undefined;
}

export function hasActiveServerAuth(
  server: ServiceSettings["server"],
  drafts?: { token?: string; password?: string },
): boolean {
  if (server.authMode === "basic") {
    return Boolean(server.username.trim() && (server.password || drafts?.password));
  }
  return Boolean(server.token.trim() || drafts?.token?.trim());
}

export function resolveServerStatusDisplay(input: {
  server: ServiceSettings["server"];
  probe?: ServerProbeStatus | undefined;
  remoteControlEnabled?: boolean | undefined;
  isZh: boolean;
  drafts?: { token?: string; password?: string };
}): {
  text: string;
  className: "is-ready" | "is-error" | "is-unchecked" | "is-unconfigured";
  hasUrl: boolean;
  hasAuth: boolean;
} {
  const { server, probe, remoteControlEnabled = false, isZh, drafts } = input;
  const hasUrl = Boolean(server.url.trim());
  const hasAuth = hasActiveServerAuth(server, drafts);
  const rcSuffix = remoteControlEnabled
    ? hasUrl
      ? isZh
        ? " · 远控已开"
        : " · Remote on"
      : isZh
        ? " · 远控待连"
        : " · Remote pending"
    : "";

  if (probe?.state === "connected" && probe.version) {
    const diag = probe.hasToolDiagnostics ? (isZh ? " · 有工具诊断" : " · Diagnostics") : "";
    return {
      text: isZh
        ? `已连接 · ${probe.version}${diag}${rcSuffix}`
        : `Connected · ${probe.version}${diag}${rcSuffix}`,
      className: "is-ready",
      hasUrl,
      hasAuth,
    };
  }
  if (probe?.state === "error") {
    return {
      text: `${isZh ? "连接失败" : "Connection failed"}${rcSuffix}`,
      className: "is-error",
      hasUrl,
      hasAuth,
    };
  }
  if (!hasUrl) {
    return {
      text: `${isZh ? "未配置" : "Not configured"}${rcSuffix}`,
      className: "is-unconfigured",
      hasUrl,
      hasAuth,
    };
  }
  if (!hasAuth) {
    return {
      text: `${isZh ? "未鉴权 · 未检测" : "No auth · Untested"}${rcSuffix}`,
      className: "is-unchecked",
      hasUrl,
      hasAuth,
    };
  }
  return {
    text: `${isZh ? "已填凭据 · 未检测" : "Credentials set · Untested"}${rcSuffix}`,
    className: "is-unchecked",
    hasUrl,
    hasAuth,
  };
}

export function ServerView({
  embedded = false,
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
  trajectoryServerUploadEnabled = false,
  onTrajectoryServerUploadChange,
  onRestore,
  onProbeStatusChange,
}: {
  embedded?: boolean;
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
  trajectoryServerUploadEnabled?: boolean;
  onTrajectoryServerUploadChange?(enabled: boolean): void;
  onRestore?(settings: SettingsSnapshot): void;
  onProbeStatusChange?(status: ServerProbeStatus): void;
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
  const [clientName, setClientName] = useState(remoteClientName);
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
  const { notify: pushToast, dismiss: dismissToast } = useSettingsToast();
  const isZh = locale === "zh-CN";
  const showFeedback = (kind: "success" | "info" | "error", title: string) => {
    if (pushToast) {
      setMessage(undefined);
      setError(undefined);
      pushToast({ key: "server-sync-feedback", kind, title });
    } else if (kind === "error") {
      setMessage(undefined);
      setError(title);
    } else {
      setError(undefined);
      setMessage(title);
    }
  };
  const probeState: ServerProbeStatus["state"] = health
    ? "connected"
    : probeError
      ? "error"
      : "idle";
  const probeVersion = health?.version;
  const probeHasToolDiagnostics = toolDiagnostics.length > 0;
  const currentProbeStatus: ServerProbeStatus =
    probeState === "connected"
      ? {
          state: "connected",
          version: probeVersion,
          hasToolDiagnostics: probeHasToolDiagnostics,
        }
      : probeState === "error"
        ? { state: "error", error: probeError }
        : { state: "idle" };
  useEffect(() => {
    onProbeStatusChange?.(
      probeState === "connected"
        ? {
            state: "connected",
            version: probeVersion,
            hasToolDiagnostics: probeHasToolDiagnostics,
          }
        : probeState === "error"
          ? { state: "error", error: probeError }
          : { state: "idle" },
    );
  }, [onProbeStatusChange, probeState, probeVersion, probeHasToolDiagnostics, probeError]);
  const {
    text: serviceStatusText,
    className: serviceStatusClass,
    hasUrl: hasServerUrl,
  } = resolveServerStatusDisplay({
    server,
    probe: currentProbeStatus,
    remoteControlEnabled,
    isZh,
    drafts: { token: tokenDraft, password: passwordDraft },
  });
  useEffect(() => {
    setClientName(remoteClientName);
  }, [remoteClientName]);
  const commitClientName = () => {
    const trimmed = clientName.trim();
    if (!trimmed) {
      setClientName(remoteClientName);
      return;
    }
    if (trimmed !== clientName) setClientName(trimmed);
    if (trimmed !== remoteClientName) {
      onRemoteClientNameChange?.(trimmed);
    }
  };
  const handleRandomizeClientName = () => {
    const nextName = generateUniqueClientName({ previousName: clientName || remoteClientName });
    setClientName(nextName);
    onRemoteClientNameChange?.(nextName);
  };
  const resetPendingRequestsAndStatus = useCallback(() => {
    requestGeneration.current += 1;
    cloudRefreshGeneration.current += 1;
    setBusy(undefined);
    setError(undefined);
    setProbeError(undefined);
    setHealth(undefined);
    setCloudStatus(undefined);
    setCloudRefreshing(false);
    setCloudError(undefined);
    setToolCount(undefined);
    setToolDiagnostics([]);
  }, []);
  useEffect(() => {
    if (credentialResetSignalRef.current === resetSignal) return;
    credentialResetSignalRef.current = resetSignal;
    resetPendingRequestsAndStatus();
    setTokenDraft("");
    setPasswordDraft("");
  }, [resetSignal, resetPendingRequestsAndStatus]);
  useEffect(() => {
    if (server.authMode !== "token") setTokenDraft("");
    if (server.authMode !== "basic") setPasswordDraft("");
  }, [server.authMode]);
  const currentServer = useRef(server);
  currentServer.current = server;
  const connectionSignature = `${server.url}\0${server.authMode}\0${server.username}\0${server.password}\0${server.token}`;
  const prevConnectionSignature = useRef(connectionSignature);
  useEffect(() => {
    if (prevConnectionSignature.current === connectionSignature) return;
    prevConnectionSignature.current = connectionSignature;
    resetPendingRequestsAndStatus();
  }, [connectionSignature, resetPendingRequestsAndStatus]);
  const update = (next: Partial<typeof server>, immediate = false) => {
    resetPendingRequestsAndStatus();
    setMessage(undefined);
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
    dismissToast?.("server-sync-feedback");
    void operation(isCurrent)
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        // A probe reports its own failure: the status badge must not fall back to 未检测 once
        // the user has actually tested the connection and it did not work.
        if (name === "health") setProbeError(connectionErrorMessage(cause, false));
        else showFeedback("error", connectionErrorMessage(cause, true));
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
    hasServerUrl && hasActiveServerAuth(server, { token: tokenDraft, password: passwordDraft });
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
  const lastAutoRefreshAt = useRef(0);
  useEffect(() => {
    const savedHasCredentials =
      Boolean(settings.url.trim()) &&
      (settings.authMode === "token"
        ? Boolean(settings.token.trim())
        : Boolean(settings.username.trim() || settings.password));
    if (!savedHasCredentials || source.configSyncStatus === undefined) return;
    let cancelled = false;
    const fetchLatest = () =>
      pendingSave.current
        .catch(() => undefined)
        .then(() => {
          if (cancelled) return undefined;
          return source.configSyncStatus?.();
        })
        .then((syncStatus) => {
          if (!cancelled && syncStatus !== undefined) {
            lastAutoRefreshAt.current = Date.now();
            setCloudStatus(syncStatus);
          }
        })
        .catch(() => undefined);
    void fetchLatest();
    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastAutoRefreshAt.current < 15_000) return;
      void fetchLatest();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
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
      showFeedback("success", "已加密上传全部配置到云端（含 API Key、记忆、技能指南与规则）");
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
          showFeedback("info", "云端尚无配置备份，请先在已配置的设备上点击「一键上传配置」");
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
        setCloudSnapshotsOpen(false);
        showFeedback(
          "success",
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
      showFeedback("error", "当前 Server 版本不支持按版本删除备份，请先更新并重启 duoflow-server");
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
          showFeedback("error", "未找到要删除的云端快照（请确认 Server 已更新到最新版本）");
          return;
        }
        showFeedback("success", "已删除所选云端配置快照");
      });
    })();
  };
  const handleCloudConfigPruneHistory = () => {
    if (!source.configSyncDelete || pruneTargets.length === 0) return;
    if (!supportsVersionedDelete) {
      showFeedback(
        "error",
        "当前 Server 版本不支持按版本清理旧备份，请先更新并重启 duoflow-server",
      );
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
          showFeedback("error", "未能清理旧备份（请确认 Server 已更新到最新版本）");
          return;
        }
        showFeedback("success", `已清理 ${deletedCount} 份历史备份，仅保留最新一份`);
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
        lastAutoRefreshAt.current = Date.now();
        setCloudStatus(latest);
        setCloudError(undefined);
      }
    } catch (cause: unknown) {
      if (reportError && generation === cloudRefreshGeneration.current) {
        const message = connectionErrorMessage(cause, true);
        setCloudError(message);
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
  const renderCloudSnapshotsModal = () => (
    <CloudSnapshotsModal
      open={cloudSnapshotsOpen}
      title={isZh ? "云端配置备份" : "Cloud Config Backups"}
      isZh={isZh}
      snapshots={cloudSnapshots}
      refreshing={cloudRefreshing}
      disabled={!hasServerCredentials || busy !== undefined}
      error={cloudError}
      showMerge={Boolean(cloudStatus?.found && cloudStatus.localSummary.providerCount > 0)}
      canPruneOld={pruneTargets.length > 0 && Boolean(source.configSyncDelete)}
      pruning={busy === "config-sync-delete"}
      onRefresh={source.configSyncStatus ? () => void refreshCloudStatus(true) : undefined}
      onPruneOld={source.configSyncDelete ? handleCloudConfigPruneHistory : undefined}
      onPull={(mode, version) => handleCloudConfigPull(mode, version)}
      onDelete={source.configSyncDelete ? handleCloudConfigDelete : undefined}
      onClose={() => setCloudSnapshotsOpen(false)}
    />
  );
  const flushBeforeAction = async () => {
    flush();
    await pendingSave.current;
  };
  const hasAnyServerConfig = Boolean(
    server.url.trim() || server.token || server.password || server.username.trim(),
  );
  const isServerConnected = Boolean(health);
  const handleDisconnectServer = () => {
    void (async () => {
      const confirmed = await confirmDialog(
        isServerConnected
          ? isZh
            ? "断开 DuoFlow Server 将清空本机保存的服务地址与鉴权凭据，并关闭 Remote Control；不会删除服务端已保存的云端备份与归档。确认断开？"
            : "Disconnect DuoFlow Server and clear the saved URL and credentials? Cloud backups on your server will stay intact."
          : remoteControlEnabled
            ? isZh
              ? "将清空本机填写的 Server 地址与凭据，并关闭 Remote Control；不会影响服务端已有数据。确认清空？"
              : "Clear the locally entered Server URL and credentials, and turn off Remote Control? Remote server data will remain intact."
            : isZh
              ? "将清空本机填写的 Server 地址与凭据；不会影响服务端已有数据。确认清空？"
              : "Clear the locally entered Server URL and credentials? Remote server data will remain intact.",
      );
      if (!confirmed) return;
      setTokenDraft("");
      setPasswordDraft("");
      setCloudSnapshotsOpen(false);
      if (remoteControlEnabled) {
        onRemoteControlChange?.(false);
      }
      update({ url: "", token: "", username: "", password: "" }, true);
      showFeedback(
        "success",
        isServerConnected
          ? isZh
            ? "已断开 DuoFlow Server 连接"
            : "Disconnected from DuoFlow Server"
          : isZh
            ? "已清空 DuoFlow Server 配置"
            : "Cleared DuoFlow Server configuration",
      );
    })();
  };
  return (
    <div className="wa-service-box wa-sync-service-box" data-server-view="">
      <div
        className={
          embedded
            ? "wa-service-head wa-github-sync-head wa-server-compact-head"
            : "wa-service-head wa-github-sync-head"
        }
      >
        <div className="wa-github-sync-head-main">
          <div className="wa-service-heading">
            <div className={embedded ? "wa-service-title wa-sr-only" : "wa-service-title"}>
              {isZh ? "DuoFlow Server（自部署服务）" : "DuoFlow Server"}
            </div>
            <span
              className={`wa-service-status ${serviceStatusClass}`}
              role="status"
              aria-live="polite"
            >
              <span className="wa-service-status-dot" aria-hidden="true" />
              <span>{serviceStatusText}</span>
            </span>
          </div>
          {embedded ? null : (
            <div className="wa-service-meta">
              {isZh
                ? "填写自部署 HTTP/VPS 地址以开启服务端抓页、远程操控、沙箱与云端归档；不用可留空（远程部署需 HTTPS）。"
                : "Self-hosted HTTP/VPS API URL for server fetch, remote control, sandbox, and cloud archive. Leave blank if unused (HTTPS required remotely)."}
            </div>
          )}
        </div>
        {hasAnyServerConfig ? (
          <div className="wa-github-header-actions">
            <button
              type="button"
              className={`wa-github-ghost-btn${isServerConnected ? " is-danger" : ""}`}
              disabled={busy !== undefined}
              onClick={handleDisconnectServer}
            >
              <Unplug size={13} aria-hidden="true" />
              <span>
                {isServerConnected
                  ? isZh
                    ? "断开连接"
                    : "Disconnect"
                  : isZh
                    ? "清空配置"
                    : "Clear config"}
              </span>
            </button>
          </div>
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
            <RefreshCw
              size={14}
              strokeWidth={1.75}
              className={busy === "health" ? "wa-spin" : undefined}
              aria-hidden="true"
            />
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
                : "")}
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
      <div className="wa-field wa-server-auth-field">
        <span className="wa-field-label">{isZh ? "鉴权方式" : "Authentication"}</span>
        <div
          className={`wa-server-auth-controls ${server.authMode === "token" ? "is-token" : "is-basic"}`}
        >
          <Select
            className="wa-input-f"
            aria-label={isZh ? "鉴权方式" : "Authentication"}
            value={server.authMode}
            onChange={(value) => update({ authMode: value as typeof server.authMode }, true)}
          >
            <option value="token">Bearer Token</option>
            <option value="basic">{isZh ? "用户名与密码" : "Username & password"}</option>
          </Select>
          {server.authMode === "token" ? (
            <SecretInput
              id="wa-server-token"
              label="Server Token"
              configured={Boolean(server.token)}
              onClear={() => {
                void (async () => {
                  if (
                    !(await confirmDialog(
                      isZh
                        ? "确认清除 Server Token？Server 鉴权将失败。"
                        : "Clear Server Token? Server authentication will fail.",
                    ))
                  )
                    return;
                  setTokenDraft("");
                  update({ token: "" }, true);
                })();
              }}
              clearLabel={isZh ? "清除 Server Token" : "Clear Server Token"}
              autoComplete="new-password"
              placeholder={server.token ? (isZh ? "已配置" : "Configured") : "Server Token"}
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
            <div className="wa-server-basic-fields">
              <input
                className="wa-input-f"
                aria-label="用户名"
                autoComplete="username"
                placeholder={isZh ? "用户名" : "Username"}
                value={server.username}
                onChange={(event) => update({ username: event.currentTarget.value })}
                onBlur={flush}
              />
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
          )}
        </div>
      </div>
      {showCloudConfigSync ? (
        <div className="wa-field wa-server-config-sync" data-server-config-sync>
          <span className="wa-field-label">
            {isZh ? "云端加密配置同步" : "Encrypted cloud config sync"}
          </span>
          <div className="wa-server-config-sync-control">
            <div className="wa-github-status-strip wa-sync-status-strip" aria-live="polite">
              <div className="wa-github-status-main">
                <Cloud
                  size={15}
                  className={
                    cloudStatus?.found ? "wa-github-status-icon is-ready" : "wa-github-status-icon"
                  }
                  aria-hidden="true"
                />
                <span>{formatCloudSyncStatus(cloudStatus, isZh)}</span>
              </div>
            </div>
            <div className="wa-github-actions-bar wa-sync-actions-bar">
              <div className="wa-github-actions-primary">
                <button
                  className={
                    preferRestorePrimary
                      ? "wa-settings-button"
                      : "wa-settings-button is-primary wa-primary-command"
                  }
                  type="button"
                  aria-busy={busy === "config-sync-push"}
                  disabled={!hasServerCredentials || busy !== undefined}
                  onClick={handleCloudConfigPush}
                >
                  {busy === "config-sync-push" ? (
                    <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                  ) : (
                    <CloudUpload size={14} aria-hidden="true" />
                  )}
                  <span>
                    {busy === "config-sync-push"
                      ? isZh
                        ? "上传中..."
                        : "Uploading..."
                      : isZh
                        ? "一键上传配置"
                        : "Upload config"}
                  </span>
                </button>
                <button
                  className={
                    preferRestorePrimary
                      ? "wa-settings-button is-primary wa-primary-command"
                      : "wa-settings-button"
                  }
                  type="button"
                  aria-busy={busy === "config-sync-pull"}
                  disabled={!hasServerCredentials || busy !== undefined}
                  onClick={() => handleCloudConfigPull("replace")}
                >
                  {busy === "config-sync-pull" ? (
                    <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                  ) : (
                    <CloudDownload size={14} aria-hidden="true" />
                  )}
                  <span>
                    {busy === "config-sync-pull"
                      ? isZh
                        ? "还原中..."
                        : "Restoring..."
                      : isZh
                        ? "一键还原"
                        : "Restore"}
                  </span>
                </button>
              </div>
              {source.configSyncStatus ? (
                <button
                  className="wa-settings-button"
                  type="button"
                  disabled={!hasServerCredentials || busy !== undefined}
                  onClick={handleOpenCloudSnapshots}
                >
                  <History size={14} aria-hidden="true" />
                  <span>
                    {cloudSnapshots.length > 0
                      ? isZh
                        ? `管理备份 (${cloudSnapshots.length})`
                        : `Manage backups (${cloudSnapshots.length})`
                      : isZh
                        ? "管理备份"
                        : "Manage backups"}
                  </span>
                </button>
              ) : null}
            </div>
            {!hasServerCredentials ? (
              <div className="wa-hint">
                {isZh
                  ? "请先在上方填写 Server 地址与鉴权凭据后启用。"
                  : "Enter the Server URL and credentials above to enable."}
              </div>
            ) : null}
            {!pushToast && message ? (
              <p className="wa-sync-feedback wa-github-feedback" role="status" aria-live="polite">
                <CheckCircle2 size={14} aria-hidden="true" />
                {message}
              </p>
            ) : null}
          </div>
          {renderCloudSnapshotsModal()}
        </div>
      ) : null}
      {archive !== undefined ? (
        <div className="wa-field wa-service-archive-settings" data-archive-settings>
          <label className="wa-field-label" htmlFor="wa-archive-provider">
            {isZh ? "会话全量自动归档" : "Session auto-archive"}
          </label>
          <div className="wa-service-archive-control">
            <div className="wa-service-archive-row">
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
                {archive.backupProvider === "drive" ? (
                  <option value="drive">Google Drive</option>
                ) : null}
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
                {isZh ? "会话变更后自动归档到云端" : "Auto-archive sessions after changes"}
              </label>
            </div>
            <div className="wa-hint">
              {isZh
                ? "按分块归档对话、标注与扩展数据（剔除全局密钥，非端到端加密），未连接时下次变更重试。"
                : "Archives chats, annotations, and workspace data in chunks (secrets excluded; not E2E encrypted), retrying on the next update if offline."}
            </div>
          </div>
        </div>
      ) : null}
      {onTrajectoryServerUploadChange ? (
        <div className="wa-field wa-server-toggle-field" data-server-trajectory-upload>
          <span className="wa-field-label">{isZh ? "运行轨迹上报" : "Trajectory upload"}</span>
          <div className="wa-server-toggle-control">
            <div className="wa-server-switch-row wa-server-remote-row">
              <label className="wa-server-switch-label" htmlFor="wa-server-trajectory-upload">
                {isZh
                  ? "自动上传运行轨迹（JSON）到 Server"
                  : "Auto-upload runtime trajectories (JSON) to Server"}
              </label>
              <input
                id="wa-server-trajectory-upload"
                type="checkbox"
                checked={trajectoryServerUploadEnabled}
                onChange={(event) => onTrajectoryServerUploadChange(event.currentTarget.checked)}
              />
            </div>
            <div className="wa-hint">
              {isZh
                ? "任务结束自动同步脱敏 JSON 轨迹到服务端 /trajectories，便于复盘与评估。"
                : "Syncs credential-redacted JSON trajectories to /trajectories after each run for review and evaluation."}
            </div>
          </div>
        </div>
      ) : null}
      <div className="wa-field wa-server-remote-field">
        <span className="wa-field-label">Server Remote Control</span>
        <div className="wa-server-toggle-control">
          <div className="wa-server-switch-row wa-server-remote-row">
            <div className="wa-server-switch-label-group">
              <label className="wa-server-switch-label" htmlFor="wa-server-remote-control">
                {isZh ? "允许 Server Remote Control" : "Enable Server Remote Control"}
              </label>
              <span
                className={`wa-server-remote-badge ${remoteControlEnabled ? "is-enabled" : "is-disabled"}`}
                aria-live="polite"
              >
                <span className="wa-server-remote-badge-dot" aria-hidden="true" />
                <span>
                  {remoteControlEnabled
                    ? isZh
                      ? "已开启"
                      : "Enabled"
                    : isZh
                      ? "已关闭"
                      : "Disabled"}
                </span>
              </span>
            </div>
            <input
              id="wa-server-remote-control"
              type="checkbox"
              checked={remoteControlEnabled}
              onChange={(event) => onRemoteControlChange?.(event.currentTarget.checked)}
            />
          </div>
          <div className="wa-hint">
            {isZh
              ? "允许自部署 Server 向当前浏览器下发远程任务并同步标签页端点状态。"
              : "Allow your self-hosted Server to dispatch remote tasks to this browser and sync tab endpoints."}
          </div>
        </div>
      </div>
      <div className="wa-field wa-server-client-field">
        <label className="wa-field-label" htmlFor="wa-server-client-name">
          {isZh ? "客户端名称" : "Client name"}
        </label>
        <div className="wa-server-client-control">
          <div className="wa-server-client-input-row">
            <input
              id="wa-server-client-name"
              className="wa-input-f"
              aria-label={isZh ? "远程控制客户端名称" : "Remote control client name"}
              maxLength={120}
              placeholder={
                isZh
                  ? "浏览器名称，例如 DuoFlow Browser · Mac-7k3m"
                  : "Browser name, e.g. DuoFlow Browser · Mac-7k3m"
              }
              spellCheck={false}
              value={clientName}
              onChange={(event) => setClientName(event.currentTarget.value)}
              onBlur={commitClientName}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitClientName();
                  event.currentTarget.blur();
                }
              }}
            />
            <button
              type="button"
              className="wa-settings-button wa-server-client-randomize"
              title={isZh ? "重新生成随机客户端名称" : "Generate a random client name"}
              aria-label={isZh ? "随机生成客户端名称" : "Generate random client name"}
              onClick={handleRandomizeClientName}
            >
              <Dices size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? "随机生成" : "Randomize"}</span>
            </button>
          </div>
          <div className="wa-hint">
            {isZh
              ? "用于在 Remote Control 与运行轨迹中区分多台浏览器（云端配置同步不覆盖）。"
              : "Distinguishes this browser in Remote Control and trajectory records (preserved during cloud sync)."}
          </div>
        </div>
      </div>
      {!pushToast && !showCloudConfigSync && message ? (
        <p className="wa-sync-feedback wa-github-feedback" role="status" aria-live="polite">
          <CheckCircle2 size={14} aria-hidden="true" />
          {message}
        </p>
      ) : null}
    </div>
  );
}
