import {
  AlertCircle,
  Check,
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  ExternalLink,
  GitMerge,
  History,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unplug,
} from "lucide-react";
import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { formatBytes } from "../../platform/format-bytes";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import {
  type GitHubDeviceFlowStartResult,
  GitHubSyncSnapshotIdSchema,
  type GitHubSyncStatusResult,
} from "../github-sync/contracts";
import { chromeGitHubSyncSource, type GitHubSyncSource } from "../github-sync/source";
import { useSettingsToast } from "../notifications/page-toasts";
import type { ConfigSyncPullMode, ConfigSyncSummary } from "../server/config-sync";
import { type CloudSnapshotRow, CloudSnapshotsModal } from "./CloudSnapshotsModal";
import { SecretInput } from "./SecretInput";

function generateRecoveryPassphrase(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
  return `DF-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}-${chars.slice(12, 16).join("")}`;
}

function buildSummaryBadges(summary: ConfigSyncSummary, isZh: boolean): string[] {
  if (!isZh) {
    const parts = [`${summary.providerCount} model(s)`];
    if (summary.memoryCount > 0) parts.push(`${summary.memoryCount} memories`);
    if (summary.skillGuideCount > 0) parts.push(`${summary.skillGuideCount} skills`);
    const rules = summary.hookCount + summary.automationCount;
    if (rules > 0) parts.push(`${rules} rules`);
    return parts;
  }
  const parts = [`${summary.providerCount} 个模型`];
  if (summary.memoryCount > 0) parts.push(`${summary.memoryCount} 条记忆`);
  if (summary.skillGuideCount > 0) parts.push(`${summary.skillGuideCount} 个技能`);
  const rules = summary.hookCount + summary.automationCount;
  if (rules > 0) parts.push(`${rules} 条规则`);
  return parts;
}

function formatSummaryCounts(summary: ConfigSyncSummary, isZh: boolean): string {
  return buildSummaryBadges(summary, isZh).join(" · ");
}

function isManagedSnapshotId(id: string | undefined): id is string {
  return typeof id === "string" && GitHubSyncSnapshotIdSchema.safeParse(id).success;
}

function shortVersionHash(version: string): string {
  const dash = version.lastIndexOf("-");
  if (dash > 0 && version.length - dash - 1 >= 6) {
    return version.slice(dash + 1, dash + 9);
  }
  return version.slice(0, 7);
}

function formatTimestamp(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function readableError(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message && cause.message !== "The RPC handler failed") {
    return cause.message;
  }
  return fallback;
}

export const GitHubSyncView = memo(function GitHubSyncView({
  source = chromeGitHubSyncSource,
  active = true,
  onRestore,
}: {
  source?: GitHubSyncSource;
  active?: boolean;
  onRestore?(): Promise<void> | void;
}) {
  const { locale } = useI18n();
  const isZh = locale === "zh-CN";
  const confirmDialog = useConfirmDialog();
  const { notify: pushToast, dismiss: dismissToast } = useSettingsToast();
  const fieldId = useId();

  const [status, setStatus] = useState<GitHubSyncStatusResult>();
  const [deviceFlow, setDeviceFlow] = useState<GitHubDeviceFlowStartResult>();
  const [patInput, setPatInput] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [rememberPassphrase, setRememberPassphrase] = useState(true);
  const [editingPassphrase, setEditingPassphrase] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [copiedCode, setCopiedCode] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [statusLoadError, setStatusLoadError] = useState<string>();
  const [fieldError, setFieldError] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [modalRefreshing, setModalRefreshing] = useState(false);
  const [modalError, setModalError] = useState<string>();

  const showToastFeedback = useCallback(
    (kind: "success" | "info" | "error", title: string, key = "github-sync-feedback") => {
      setFieldError(undefined);
      if (pushToast) {
        setNotice(undefined);
        setError(undefined);
        pushToast({ key, kind, title });
      } else if (kind === "error") {
        setNotice(undefined);
        setError(title);
      } else {
        setError(undefined);
        setNotice(title);
      }
    },
    [pushToast],
  );
  const clearFeedback = useCallback(() => {
    setNotice(undefined);
    setError(undefined);
    setFieldError(undefined);
    dismissToast?.("github-sync-feedback");
  }, [dismissToast]);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);
  const refreshGenRef = useRef(0);
  const lastAutoRefreshAtRef = useRef(0);

  const stopPolling = () => {
    if (pollTimerRef.current !== undefined) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = undefined;
    }
  };

  const refreshStatus = useCallback(
    async (
      silentOrOptions: boolean | { silent?: boolean; forModal?: boolean } = false,
    ): Promise<GitHubSyncStatusResult | undefined> => {
      const opts =
        typeof silentOrOptions === "boolean" ? { silent: silentOrOptions } : silentOrOptions;
      const { silent = false, forModal = false } = opts;
      const generation = ++refreshGenRef.current;
      if (forModal) {
        setModalRefreshing(true);
        setModalError(undefined);
      } else if (!silent) {
        setBusy("status");
        clearFeedback();
      }
      try {
        const next = await source.status();
        if (!mountedRef.current || generation !== refreshGenRef.current) return undefined;
        lastAutoRefreshAtRef.current = Date.now();
        setStatusLoadError(undefined);
        setStatus(next);
        if (next.syncError) {
          if (forModal) setModalError(next.syncError);
          if (!silent && !forModal) showToastFeedback("error", next.syncError);
        } else {
          if (forModal) setModalError(undefined);
          else if (!silent) clearFeedback();
        }
        return next;
      } catch (cause) {
        if (!mountedRef.current || generation !== refreshGenRef.current) return undefined;
        const message = readableError(
          cause,
          isZh ? "获取 GitHub 同步状态失败" : "Failed to load status",
        );
        setStatusLoadError(message);
        if (forModal) setModalError(message);
        if (!silent && !forModal) {
          showToastFeedback("error", message);
        }
        return undefined;
      } finally {
        if (mountedRef.current && generation === refreshGenRef.current) {
          if (forModal) setModalRefreshing(false);
          if (!silent && !forModal) setBusy(undefined);
        }
      }
    },
    [clearFeedback, isZh, showToastFeedback, source],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== undefined) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = undefined;
      }
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    void refreshStatus({ silent: true });
    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastAutoRefreshAtRef.current < 15_000) return;
      void refreshStatus({ silent: true });
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [active, refreshStatus]);

  const schedulePoll = (intervalSec: number) => {
    stopPolling();
    pollTimerRef.current = setTimeout(() => {
      void (async () => {
        if (!mountedRef.current) return;
        try {
          const result = await source.pollDeviceFlow();
          if (!mountedRef.current) return;
          if (result.status === "connected") {
            stopPolling();
            setDeviceFlow(undefined);
            showToastFeedback(
              "success",
              isZh
                ? `已连接 GitHub 账号 @${result.auth?.state === "connected" ? result.auth.login : ""}`
                : "Connected to GitHub",
            );
            await refreshStatus(true);
            return;
          }
          if (result.status === "expired" || result.status === "denied") {
            stopPolling();
            setDeviceFlow(undefined);
            showToastFeedback(
              "error",
              result.message ??
                (isZh ? "GitHub 授权未完成，请重试" : "GitHub authorization was not completed"),
            );
            return;
          }
          schedulePoll(result.intervalSec ?? intervalSec);
        } catch (cause) {
          if (!mountedRef.current) return;
          stopPolling();
          setDeviceFlow(undefined);
          showToastFeedback(
            "error",
            readableError(
              cause,
              isZh ? "轮询 GitHub 授权状态失败" : "Failed to poll GitHub authorization",
            ),
          );
        }
      })();
    }, Math.max(2, intervalSec) * 1_000);
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (!navigator.clipboard?.writeText) return false;
      await navigator.clipboard.writeText(text);
      setCopiedCode(true);
      setTimeout(() => {
        if (mountedRef.current) setCopiedCode(false);
      }, 2_000);
      return true;
    } catch {
      /* Clipboard can be unavailable in restricted test environments. */
      return false;
    }
  };

  const handleStartDeviceFlow = () => {
    setBusy("device-start");
    clearFeedback();
    void (async () => {
      try {
        const started = await source.startDeviceFlow();
        if (!mountedRef.current) return;
        setDeviceFlow(started);
        void copyText(started.userCode);
        if (typeof window !== "undefined") {
          window.open(started.verificationUri, "_blank", "noopener,noreferrer");
        }
        schedulePoll(started.intervalSec);
      } catch (cause) {
        if (!mountedRef.current) return;
        showToastFeedback(
          "error",
          readableError(cause, isZh ? "发起 GitHub 登录失败" : "Failed to start GitHub sign-in"),
        );
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handleCancelDeviceFlow = () => {
    stopPolling();
    setDeviceFlow(undefined);
    void source.cancelDeviceFlow().catch(() => undefined);
  };

  const handleConnectPat = () => {
    const trimmed = patInput.trim();
    if (!trimmed || busy !== undefined) return;
    setBusy("pat");
    clearFeedback();
    void (async () => {
      try {
        const auth = await source.connectWithToken(trimmed);
        if (!mountedRef.current) return;
        setPatInput("");
        showToastFeedback(
          "success",
          isZh
            ? `已通过 Token 连接 @${auth.state === "connected" ? auth.login : ""}`
            : "Connected via Personal Access Token",
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        showToastFeedback(
          "error",
          readableError(cause, isZh ? "Token 连接失败" : "Failed to connect with token"),
        );
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handleDisconnect = () => {
    void (async () => {
      const confirmed = await confirmDialog(
        isZh
          ? "断开 GitHub 连接将清除本机保存的授权与同步口令，不会删除 GitHub 上的云端加密 Gist。确认断开？"
          : "Disconnect GitHub from this browser? Your encrypted Gist on GitHub will stay intact.",
      );
      if (!confirmed) return;
      stopPolling();
      setDeviceFlow(undefined);
      setBusy("disconnect");
      clearFeedback();
      try {
        await source.disconnect();
        if (!mountedRef.current) return;
        setPassphrase("");
        setEditingPassphrase(false);
        setHistoryOpen(false);
        setStatusLoadError(undefined);
        setStatus({ auth: { state: "disconnected" } });
        showToastFeedback("success", isZh ? "已断开 GitHub 账号" : "Disconnected from GitHub");
      } catch (cause) {
        if (!mountedRef.current) return;
        showToastFeedback(
          "error",
          readableError(cause, isZh ? "断开连接失败" : "Failed to disconnect"),
        );
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const auth = status?.auth ?? { state: "disconnected" as const };
  const connected = auth.state === "connected";
  const hasSavedPassphrase = connected && auth.hasSavedPassphrase;
  const needPassphraseInput = !hasSavedPassphrase || editingPassphrase;
  const sync = status?.sync;
  const statusError = status?.syncError ?? statusLoadError;
  const authExpired =
    connected &&
    (status?.syncErrorCode === "auth_expired" ||
      Boolean(statusError && /授权已失效|Bad credentials|401/i.test(statusError)));

  const ensurePassphraseForAction = (): string | undefined => {
    const trimmed = passphrase.trim();
    if (trimmed) {
      if (trimmed.length < 8) {
        setFieldError(
          isZh ? "同步口令至少需要 8 个字符" : "Sync passphrase must be at least 8 chars",
        );
        return undefined;
      }
      setFieldError(undefined);
      return trimmed;
    }
    if (hasSavedPassphrase && !editingPassphrase) {
      setFieldError(undefined);
      return "";
    }
    setFieldError(
      isZh
        ? "请先输入至少 8 位同步口令（或点击「生成随机口令」），用于端到端加密"
        : "Enter an 8+ character sync passphrase for end-to-end encryption",
    );
    return undefined;
  };

  const handlePush = () => {
    const resolved = ensurePassphraseForAction();
    if (resolved === undefined || busy !== undefined) return;
    setBusy("push");
    clearFeedback();
    void (async () => {
      try {
        // Pre-flight refresh to detect newer remote updates and guard against empty/smaller local overwrites
        const latest = (await refreshStatus({ silent: true })) ?? status;
        if (!mountedRef.current) return;
        const latestSync = latest?.sync;
        if (latestSync?.found) {
          const local = latestSync.localSummary;
          const remote = latestSync.summary;
          const localTotal = local.providerCount + local.memoryCount + local.skillGuideCount;
          const remoteTotal = remote.providerCount + remote.memoryCount + remote.skillGuideCount;
          if (local.providerCount === 0 && remote.providerCount > 0) {
            const ok = await confirmDialog(
              isZh
                ? `警告：本机尚未配置任何模型，而 GitHub 云端已有 ${remote.providerCount} 个模型配置（${formatSummaryCounts(remote, true)}）。\n确认继续上传覆盖最新配置吗？（历史快照仍可随时回退）`
                : `Warning: this device has 0 models while GitHub cloud has ${remote.providerCount} model(s). Upload anyway?`,
            );
            if (!ok) return;
          } else if (localTotal < remoteTotal) {
            const ok = await confirmDialog(
              isZh
                ? `本机配置（${formatSummaryCounts(local, true)}）少于 GitHub 云端（${formatSummaryCounts(remote, true)}）。\n确认上传为最新配置吗？（旧快照会自动保留在管理列表中）`
                : `Local config has fewer items than GitHub cloud. Continue uploading?`,
            );
            if (!ok) return;
          }
        }

        const expectedUpdatedAt = latestSync?.found ? latestSync.updatedAt : undefined;
        const result = await source.push({
          ...(resolved ? { passphrase: resolved } : {}),
          rememberPassphrase,
          ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
        });
        if (!mountedRef.current) return;
        setPassphrase("");
        setEditingPassphrase(false);
        showToastFeedback(
          "success",
          isZh
            ? `已加密上传至私有 Gist（${formatBytes(result.sizeBytes)}）`
            : `Encrypted upload complete (${formatBytes(result.sizeBytes)})`,
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        const isConflict =
          cause !== null &&
          typeof cause === "object" &&
          "code" in cause &&
          (cause as { code?: unknown }).code === "REVISION_CONFLICT";
        const message = readableError(cause, isZh ? "加密上传失败" : "Failed to upload config");
        showToastFeedback("error", message);
        if (isConflict || /授权已失效|Bad credentials|401/i.test(message)) {
          void refreshStatus(true);
        }
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handlePull = (mode: ConfigSyncPullMode, version?: string) => {
    const resolved = ensurePassphraseForAction();
    if (resolved === undefined || busy !== undefined) return;
    void (async () => {
      const confirmMsg =
        mode === "replace"
          ? isZh
            ? "将用 GitHub 云端加密配置覆盖本机模型配置、记忆、技能与规则（不会影响当前 GitHub 登录状态）。确认继续？"
            : "Replace local models, memories, skills, and rules with the encrypted GitHub backup?"
          : isZh
            ? "将把 GitHub 云端配置按 ID 合并到本机（保留本机已有项，同名项以云端为准）。确认继续？"
            : "Merge encrypted GitHub backup into local settings?";
      if (!(await confirmDialog(confirmMsg))) return;
      setBusy(version ? `pull-${version}` : `pull-${mode}`);
      clearFeedback();
      try {
        const result = await source.pull({
          ...(resolved ? { passphrase: resolved } : {}),
          rememberPassphrase,
          mode,
          ...(version ? { version } : {}),
        });
        if (!mountedRef.current) return;
        if (!result.found) {
          showToastFeedback(
            "info",
            isZh ? "GitHub 上尚无已上传的加密配置" : "No encrypted backup found on GitHub",
          );
          return;
        }
        setPassphrase("");
        setEditingPassphrase(false);
        setHistoryOpen(false);
        await onRestore?.();
        showToastFeedback(
          "success",
          isZh
            ? `已从 GitHub 加密备份${mode === "merge" ? "合并" : "还原"}（${formatSummaryCounts(result.summary, true)}）`
            : `Restored from GitHub (${formatSummaryCounts(result.summary, false)})`,
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        const message = readableError(
          cause,
          isZh ? "拉取并解密失败" : "Failed to pull and decrypt",
        );
        showToastFeedback("error", message);
        if (/授权已失效|Bad credentials|401/i.test(message)) {
          void refreshStatus(true);
        }
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handleDeleteAllBackups = () => {
    void (async () => {
      if (
        !(await confirmDialog(
          isZh
            ? "将永久删除 GitHub 上的 DuoFlow 私有同步 Gist 及全部快照（本机配置不受影响）。确认删除？"
            : "Permanently delete your DuoFlow sync Gist and all snapshots on GitHub? Local settings stay intact.",
        ))
      ) {
        return;
      }
      setBusy("delete");
      clearFeedback();
      try {
        await source.deleteBackup();
        if (!mountedRef.current) return;
        setHistoryOpen(false);
        showToastFeedback(
          "success",
          isZh ? "已删除全部 GitHub 云端同步备份" : "Deleted all GitHub cloud backups",
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        showToastFeedback(
          "error",
          readableError(cause, isZh ? "删除云端备份失败" : "Failed to delete backup"),
        );
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handleDeleteSnapshot = (version: string, isLatest: boolean) => {
    void (async () => {
      const confirmMsg = isLatest
        ? isZh
          ? "确认删除这份最新云端快照？若存在旧版本，将自动回退到上一份快照；本机配置不受影响。"
          : "Delete the latest cloud snapshot? If an older snapshot exists, it becomes the latest."
        : isZh
          ? "确认删除这份历史云端快照？删除后不可恢复。"
          : "Delete this historical cloud snapshot? This cannot be undone.";
      if (!(await confirmDialog(confirmMsg))) return;
      setBusy(`delete-${version}`);
      clearFeedback();
      try {
        await source.deleteBackup({ version });
        if (!mountedRef.current) return;
        showToastFeedback(
          "success",
          isZh ? "已删除所选云端快照" : "Deleted selected cloud snapshot",
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        showToastFeedback(
          "error",
          readableError(cause, isZh ? "删除云端快照失败" : "Failed to delete snapshot"),
        );
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handlePruneOldSnapshots = (olderIds: string[]) => {
    if (olderIds.length === 0) return;
    void (async () => {
      if (
        !(await confirmDialog(
          isZh
            ? `确认清理除最新外的 ${olderIds.length} 份历史云端快照？删除后不可恢复。`
            : `Delete ${olderIds.length} older cloud snapshot(s) and keep only the latest?`,
        ))
      ) {
        return;
      }
      setBusy("prune");
      clearFeedback();
      try {
        const res = await source.deleteBackup({ versions: olderIds });
        if (!mountedRef.current) return;
        const count = res.deletedCount ?? olderIds.length;
        showToastFeedback(
          "success",
          isZh ? `已清理 ${count} 份历史快照，仅保留最新一份` : `Pruned ${count} older snapshot(s)`,
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        showToastFeedback(
          "error",
          readableError(cause, isZh ? "清理旧快照失败" : "Failed to prune snapshots"),
        );
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handleGeneratePassphrase = () => {
    const generated = generateRecoveryPassphrase();
    setPassphrase(generated);
    setEditingPassphrase(true);
    void copyText(generated).then((copied) => {
      if (!mountedRef.current) return;
      showToastFeedback(
        "success",
        copied
          ? isZh
            ? "已生成并复制高强度同步口令，请妥善保存到密码管理器，换设备时需输入同一口令解密。"
            : "Generated and copied a strong sync passphrase. Save it in your password manager for other devices."
          : isZh
            ? "已生成高强度同步口令（自动复制不可用，请手动复制保存），换设备时需输入同一口令解密。"
            : "Generated a strong sync passphrase (clipboard unavailable — please copy and save it manually).",
      );
    });
  };

  const statusText = connected
    ? authExpired
      ? isZh
        ? `授权已失效 @${auth.login}`
        : `Auth expired @${auth.login}`
      : isZh
        ? `已连接 @${auth.login}`
        : `Connected @${auth.login}`
    : isZh
      ? "未连接"
      : "Not connected";
  const statusBadgeClass = connected
    ? authExpired
      ? "wa-service-status is-error"
      : "wa-service-status is-ready"
    : "wa-service-status";

  const renderDeviceFlowCard = () =>
    deviceFlow ? (
      <div className="wa-github-device-card" role="status" aria-live="polite">
        <div className="wa-github-device-head">
          <span className="wa-github-device-title">
            {isZh
              ? "请在 GitHub 授权页输入以下一次性授权码（已自动复制）："
              : "Enter this one-time code on GitHub (copied automatically):"}
          </span>
          <button type="button" className="wa-github-ghost-btn" onClick={handleCancelDeviceFlow}>
            {isZh ? "取消" : "Cancel"}
          </button>
        </div>
        <div className="wa-github-device-code-row">
          <code className="wa-github-device-code" data-github-user-code>
            {deviceFlow.userCode}
          </code>
          <a
            className="wa-settings-button is-primary wa-github-device-link"
            href={deviceFlow.verificationUri}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>{isZh ? "打开授权页" : "Open GitHub"}</span>
          </a>
          <button
            type="button"
            className="wa-settings-button"
            onClick={() => void copyText(deviceFlow.userCode)}
          >
            {copiedCode ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            <span>
              {copiedCode ? (isZh ? "已复制" : "Copied") : isZh ? "复制授权码" : "Copy code"}
            </span>
          </button>
        </div>
        <p className="wa-github-device-waiting">
          <Loader2 size={13} className="wa-spin" aria-hidden="true" />
          <span>
            {isZh
              ? "正在等待 GitHub 授权完成，通过后将自动连接…"
              : "Waiting for authorization on GitHub…"}
          </span>
        </p>
      </div>
    ) : null;

  const renderPatDisclosure = (summaryLabel: string) => (
    <details className="wa-github-pat-disclosure">
      <summary>{summaryLabel}</summary>
      <div className="wa-github-pat-body">
        <div className="wa-drive-code-row">
          <SecretInput
            id={`${fieldId}-pat`}
            label={isZh ? "GitHub Personal Access Token" : "GitHub Personal Access Token"}
            autoComplete="off"
            placeholder="ghp_... / github_pat_..."
            value={patInput}
            onChange={(event) => setPatInput(event.currentTarget.value)}
          />
          <button
            type="button"
            className="wa-settings-button"
            disabled={!patInput.trim() || busy !== undefined}
            onClick={handleConnectPat}
          >
            {busy === "pat" ? (isZh ? "验证中…" : "Verifying…") : isZh ? "连接 Token" : "Connect"}
          </button>
        </div>
        <p className="wa-hint">
          {isZh
            ? "只需勾选 gist 权限，不会访问你的任何代码仓库。"
            : "Only the gist scope is needed; repositories are never accessed."}
        </p>
      </div>
    </details>
  );

  return (
    <div className="wa-service-box wa-sync-service-box wa-github-sync-box" data-github-sync>
      <div className="wa-service-head wa-github-sync-head">
        <div className="wa-github-sync-head-main">
          <div className="wa-service-heading">
            <div className="wa-service-title">
              {isZh ? "GitHub 加密同步" : "GitHub Encrypted Sync"}
            </div>
            <span className="wa-sync-recommend-badge">{isZh ? "推荐" : "Recommended"}</span>
            <span className={statusBadgeClass} role="status" aria-live="polite">
              <span className="wa-service-status-dot" aria-hidden="true" />
              <span>{statusText}</span>
            </span>
          </div>
          <div className="wa-service-meta">
            {isZh
              ? "无需自建服务器，用个人 GitHub 账号加密同步模型配置（含 API Key）、记忆、技能与规则；仅申请最小 gist 权限，密文存于私有 Gist。"
              : "Zero self-hosting: end-to-end encrypted sync for models (including API keys), memories, skills, and rules via a private GitHub Gist (minimal gist scope only)."}
          </div>
        </div>
        {connected ? (
          <div className="wa-github-header-actions">
            <button
              type="button"
              className="wa-github-ghost-btn"
              aria-label={isZh ? "刷新 GitHub 同步状态" : "Refresh GitHub sync status"}
              disabled={busy !== undefined || modalRefreshing}
              onClick={() => void refreshStatus(false)}
            >
              <RefreshCw
                size={13}
                className={busy === "status" || modalRefreshing ? "wa-spin" : undefined}
                aria-hidden="true"
              />
              <span>{isZh ? "刷新" : "Refresh"}</span>
            </button>
            <button
              type="button"
              className="wa-github-ghost-btn is-danger"
              disabled={busy !== undefined}
              onClick={handleDisconnect}
            >
              <Unplug size={13} aria-hidden="true" />
              <span>{isZh ? "断开连接" : "Disconnect"}</span>
            </button>
          </div>
        ) : null}
      </div>

      {!connected ? (
        <div className="wa-github-sync-connect">
          {deviceFlow ? (
            renderDeviceFlowCard()
          ) : (
            <div className="wa-github-actions-bar">
              <button
                type="button"
                className="wa-settings-button is-primary"
                aria-busy={busy === "device-start"}
                disabled={busy !== undefined}
                onClick={handleStartDeviceFlow}
              >
                {busy === "device-start" ? (
                  <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                ) : null}
                <span>
                  {busy === "device-start"
                    ? isZh
                      ? "正在获取授权码…"
                      : "Starting…"
                    : isZh
                      ? "一键连接 GitHub"
                      : "Connect with GitHub"}
                </span>
              </button>
            </div>
          )}

          {renderPatDisclosure(
            isZh ? "或使用 Personal Access Token 连接" : "Or connect with Personal Access Token",
          )}
        </div>
      ) : (
        <div className="wa-github-sync-connected">
          <div
            className={
              statusError && sync === undefined
                ? "wa-github-status-strip is-error"
                : "wa-github-status-strip"
            }
          >
            {statusError && sync === undefined ? (
              <>
                <div className="wa-github-status-main is-error" role="alert">
                  <AlertCircle
                    size={15}
                    className="wa-github-status-icon is-error"
                    aria-hidden="true"
                  />
                  <span className="wa-github-status-error-text">{statusError}</span>
                </div>
                <div className="wa-github-status-actions">
                  {authExpired ? (
                    <button
                      type="button"
                      className="wa-settings-button is-primary wa-github-compact-btn"
                      aria-busy={busy === "device-start"}
                      disabled={busy !== undefined}
                      onClick={handleStartDeviceFlow}
                    >
                      {busy === "device-start" ? (
                        <Loader2 size={13} className="wa-spin" aria-hidden="true" />
                      ) : null}
                      <span>
                        {busy === "device-start"
                          ? isZh
                            ? "正在获取授权码…"
                            : "Starting…"
                          : isZh
                            ? "重新授权 GitHub"
                            : "Reconnect GitHub"}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="wa-settings-button wa-github-compact-btn"
                      disabled={busy !== undefined}
                      onClick={() => void refreshStatus(false)}
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      <span>{isZh ? "重试" : "Retry"}</span>
                    </button>
                  )}
                </div>
              </>
            ) : sync === undefined ? (
              <div className="wa-github-status-main">
                <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                <span>{isZh ? "正在检查云端同步状态…" : "Checking GitHub sync status…"}</span>
              </div>
            ) : sync.found ? (
              <>
                <div className="wa-github-status-main">
                  <Cloud size={15} className="wa-github-status-icon is-ready" aria-hidden="true" />
                  <span className="wa-github-status-title">
                    {isZh ? "云端已有加密备份" : "Encrypted backup ready"}
                  </span>
                  <span className="wa-github-status-meta">
                    {formatTimestamp(sync.updatedAt)} · {formatBytes(sync.sizeBytes)}
                  </span>
                </div>
                <div className="wa-github-status-pills">
                  {buildSummaryBadges(sync.summary, isZh).map((badge) => (
                    <span key={badge} className="wa-github-count-pill">
                      {badge}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <div className="wa-github-status-main">
                <Cloud size={15} className="wa-github-status-icon" aria-hidden="true" />
                <span className="wa-github-status-title">
                  {isZh ? "云端尚无配置备份" : "No cloud backup yet"}
                </span>
                <span className="wa-github-status-meta">
                  {isZh
                    ? `本机待同步：${formatSummaryCounts(sync.localSummary, true)}`
                    : `Local: ${formatSummaryCounts(sync.localSummary, false)}`}
                </span>
              </div>
            )}
          </div>

          {authExpired ? (
            <>
              {renderDeviceFlowCard()}
              {renderPatDisclosure(
                isZh
                  ? "或使用新的 Personal Access Token 重新连接（保留本机同步口令）"
                  : "Or reconnect with a new Personal Access Token (keeps saved passphrase)",
              )}
            </>
          ) : null}

          {needPassphraseInput ? (
            <div className="wa-github-passphrase-card">
              <div className="wa-github-passphrase-head">
                <label className="wa-github-passphrase-label" htmlFor={`${fieldId}-passphrase`}>
                  <Lock size={13} aria-hidden="true" />
                  <span>{isZh ? "同步口令（端到端加密）" : "Sync passphrase (E2EE)"}</span>
                </label>
                {auth.hasSavedPassphrase ? (
                  <button
                    type="button"
                    className="wa-github-ghost-btn"
                    onClick={() => {
                      setEditingPassphrase(false);
                      setPassphrase("");
                      setError(undefined);
                    }}
                  >
                    {isZh ? "取消修改" : "Cancel"}
                  </button>
                ) : null}
              </div>
              <div className="wa-github-passphrase-row">
                <SecretInput
                  id={`${fieldId}-passphrase`}
                  label={isZh ? "GitHub 同步口令" : "GitHub sync passphrase"}
                  autoComplete="new-password"
                  placeholder={
                    isZh
                      ? "至少 8 位，多台设备需输入同一口令"
                      : "At least 8 chars (same across devices)"
                  }
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.currentTarget.value)}
                />
                <button
                  type="button"
                  className="wa-settings-button wa-github-generate-btn"
                  disabled={busy !== undefined}
                  onClick={handleGeneratePassphrase}
                >
                  <KeyRound size={14} aria-hidden="true" />
                  <span>{isZh ? "生成随机口令" : "Generate"}</span>
                </button>
              </div>
              <label className="wa-check-line wa-service-check wa-github-remember-check">
                <input
                  type="checkbox"
                  checked={rememberPassphrase}
                  onChange={(event) => setRememberPassphrase(event.currentTarget.checked)}
                />
                <span>
                  {isZh
                    ? "在本机记住口令（仅存本机受信任存储，后续一键同步免重复输入）"
                    : "Remember on this device (stored locally only)"}
                </span>
              </label>
            </div>
          ) : (
            <div className="wa-github-passphrase-saved">
              <div className="wa-github-passphrase-saved-info">
                <ShieldCheck size={16} className="wa-github-shield-icon" aria-hidden="true" />
                <div className="wa-github-passphrase-saved-text">
                  <span className="wa-github-passphrase-saved-title">
                    {isZh ? "已记住本机同步口令" : "Sync passphrase remembered"}
                  </span>
                  <span className="wa-github-passphrase-saved-meta">
                    {isZh
                      ? "PBKDF2-SHA256 + AES-256-GCM 端到端加密"
                      : "PBKDF2-SHA256 + AES-256-GCM E2EE"}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="wa-settings-button wa-github-compact-btn"
                disabled={busy !== undefined}
                onClick={() => setEditingPassphrase(true)}
              >
                {isZh ? "更换口令" : "Change"}
              </button>
            </div>
          )}

          <div className="wa-github-actions-bar">
            <div className="wa-github-actions-primary">
              <button
                type="button"
                className="wa-settings-button is-primary"
                aria-busy={busy === "push"}
                disabled={busy !== undefined || authExpired}
                onClick={handlePush}
              >
                {busy === "push" ? (
                  <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                ) : (
                  <CloudUpload size={14} aria-hidden="true" />
                )}
                <span>
                  {busy === "push"
                    ? isZh
                      ? "加密上传中…"
                      : "Uploading…"
                    : isZh
                      ? "一键上传"
                      : "Upload"}
                </span>
              </button>
              <button
                type="button"
                className="wa-settings-button"
                aria-busy={busy === "pull-merge"}
                disabled={busy !== undefined || authExpired || !sync?.found}
                onClick={() => handlePull("merge")}
              >
                {busy === "pull-merge" ? (
                  <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                ) : (
                  <GitMerge size={14} aria-hidden="true" />
                )}
                <span>
                  {busy === "pull-merge"
                    ? isZh
                      ? "合并中…"
                      : "Merging…"
                    : isZh
                      ? "合并拉取"
                      : "Merge"}
                </span>
              </button>
              <button
                type="button"
                className="wa-settings-button"
                aria-busy={busy === "pull-replace"}
                disabled={busy !== undefined || authExpired || !sync?.found}
                onClick={() => handlePull("replace")}
              >
                {busy === "pull-replace" ? (
                  <Loader2 size={14} className="wa-spin" aria-hidden="true" />
                ) : (
                  <CloudDownload size={14} aria-hidden="true" />
                )}
                <span>
                  {busy === "pull-replace"
                    ? isZh
                      ? "还原中…"
                      : "Restoring…"
                    : isZh
                      ? "拉取覆盖"
                      : "Pull & Replace"}
                </span>
              </button>
            </div>
            <button
              type="button"
              className={historyOpen ? "wa-settings-button is-active" : "wa-settings-button"}
              disabled={busy !== undefined || authExpired}
              onClick={() => {
                setHistoryOpen(true);
                void refreshStatus({ forModal: true });
              }}
            >
              <History size={14} aria-hidden="true" />
              <span>
                {sync?.found && sync.history.length > 0
                  ? isZh
                    ? `管理备份 (${sync.history.length})`
                    : `Manage backups (${sync.history.length})`
                  : isZh
                    ? "管理备份"
                    : "Manage backups"}
              </span>
            </button>
          </div>

          {(() => {
            const historyList = sync?.found ? sync.history : [];
            const managedSnapshots = historyList.filter((item) => isManagedSnapshotId(item.id));
            const pruneTargetIds = managedSnapshots
              .slice(1)
              .map((item) => item.id)
              .filter((id): id is string => Boolean(id));
            const hasLegacyOnly = historyList.length > 0 && managedSnapshots.length === 0;
            const snapshotRows: CloudSnapshotRow[] = historyList.map((item, idx) => {
              const version = item.id ?? String(item.updatedAt);
              return {
                key: version,
                version: item.id,
                shortHash: shortVersionHash(version),
                updatedAt: item.updatedAt,
                sizeBytes: item.sizeBytes,
                summary: item.summary,
                isLatest: idx === 0,
                canDelete: isManagedSnapshotId(item.id),
              };
            });
            return (
              <CloudSnapshotsModal
                open={historyOpen}
                title={isZh ? "GitHub 云端配置备份" : "GitHub Cloud Backups"}
                isZh={isZh}
                snapshots={snapshotRows}
                refreshing={modalRefreshing}
                disabled={busy !== undefined}
                error={modalError}
                showMerge
                canPruneOld={pruneTargetIds.length > 0}
                pruning={busy === "prune"}
                footerNote={
                  hasLegacyOnly
                    ? isZh
                      ? "当前为旧版单文件修订；执行一次「一键上传」后将自动升级为多文件快照，支持单条删除与清理旧备份。"
                      : "Legacy single-file revisions: upload once to upgrade to multi-file snapshots with per-item deletion."
                    : undefined
                }
                onRefresh={() => void refreshStatus({ forModal: true })}
                onPruneOld={() => handlePruneOldSnapshots(pruneTargetIds)}
                onDeleteAll={handleDeleteAllBackups}
                onPull={(mode, version) => handlePull(mode, version)}
                onDelete={(version, isLatest) => {
                  if (version && isManagedSnapshotId(version)) {
                    handleDeleteSnapshot(version, isLatest);
                  }
                }}
                onClose={() => setHistoryOpen(false)}
              />
            );
          })()}
        </div>
      )}

      {!pushToast && notice ? (
        <p className="wa-sync-feedback wa-github-feedback" role="status">
          <CheckCircle2 size={14} aria-hidden="true" />
          {notice}
        </p>
      ) : null}
      {fieldError || (!pushToast && error) ? (
        <p className="wa-sync-error wa-agent-error" role="alert">
          <AlertCircle size={14} aria-hidden="true" />
          {fieldError ?? error}
        </p>
      ) : null}
    </div>
  );
});
