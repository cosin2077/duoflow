import {
  Check,
  CloudDownload,
  CloudUpload,
  Copy,
  ExternalLink,
  History,
  KeyRound,
  RefreshCw,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import { formatBytes } from "../../platform/format-bytes";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import type { GitHubDeviceFlowStartResult, GitHubSyncStatusResult } from "../github-sync/contracts";
import { chromeGitHubSyncSource, type GitHubSyncSource } from "../github-sync/source";
import type { ConfigSyncPullMode, ConfigSyncSummary } from "../server/config-sync";
import { SecretInput } from "./SecretInput";

function generateRecoveryPassphrase(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
  return `DF-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}-${chars.slice(12, 16).join("")}`;
}

function formatSummaryCounts(summary: ConfigSyncSummary, isZh: boolean): string {
  if (!isZh) {
    const parts = [`${summary.providerCount} model(s)`];
    if (summary.memoryCount > 0) parts.push(`${summary.memoryCount} memories`);
    if (summary.skillGuideCount > 0) parts.push(`${summary.skillGuideCount} skills`);
    const rules = summary.hookCount + summary.automationCount;
    if (rules > 0) parts.push(`${rules} rules`);
    return parts.join(" · ");
  }
  const parts = [`${summary.providerCount} 个模型`];
  if (summary.memoryCount > 0) parts.push(`${summary.memoryCount} 条记忆`);
  if (summary.skillGuideCount > 0) parts.push(`${summary.skillGuideCount} 个技能`);
  const rules = summary.hookCount + summary.automationCount;
  if (rules > 0) parts.push(`${rules} 条规则`);
  return parts.join(" · ");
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
  const [historyOpen, setHistoryOpen] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);

  const stopPolling = () => {
    if (pollTimerRef.current !== undefined) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = undefined;
    }
  };

  const refreshStatus = async (silent = false) => {
    if (!silent) {
      setBusy("status");
      setError(undefined);
    }
    try {
      const next = await source.status();
      if (!mountedRef.current) return;
      setStatus(next);
      if (next.syncError) {
        setError(next.syncError);
      }
    } catch (cause) {
      if (!mountedRef.current) return;
      if (!silent) {
        setError(readableError(cause, isZh ? "获取 GitHub 同步状态失败" : "Failed to load status"));
      }
    } finally {
      if (!silent && mountedRef.current) setBusy(undefined);
    }
  };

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
    let current = true;
    void source
      .status()
      .then((next) => {
        if (!current || !mountedRef.current) return;
        setStatus(next);
        if (next.syncError) {
          setError(next.syncError);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [active, source]);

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
            setNotice(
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
            setError(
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
          setError(
            readableError(
              cause,
              isZh ? "轮询 GitHub 授权状态失败" : "Failed to poll GitHub authorization",
            ),
          );
        }
      })();
    }, Math.max(2, intervalSec) * 1_000);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedCode(true);
      setTimeout(() => {
        if (mountedRef.current) setCopiedCode(false);
      }, 2_000);
    } catch {
      /* Clipboard can be unavailable in restricted test environments. */
    }
  };

  const handleStartDeviceFlow = () => {
    setBusy("device-start");
    setError(undefined);
    setNotice(undefined);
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
        setError(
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
    setError(undefined);
    setNotice(undefined);
    void (async () => {
      try {
        const auth = await source.connectWithToken(trimmed);
        if (!mountedRef.current) return;
        setPatInput("");
        setNotice(
          isZh
            ? `已通过 Token 连接 @${auth.state === "connected" ? auth.login : ""}`
            : "Connected via Personal Access Token",
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        setError(readableError(cause, isZh ? "Token 连接失败" : "Failed to connect with token"));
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
      setError(undefined);
      setNotice(undefined);
      try {
        await source.disconnect();
        if (!mountedRef.current) return;
        setPassphrase("");
        setEditingPassphrase(false);
        setHistoryOpen(false);
        setStatus({ auth: { state: "disconnected" } });
        setNotice(isZh ? "已断开 GitHub 账号" : "Disconnected from GitHub");
      } catch (cause) {
        if (!mountedRef.current) return;
        setError(readableError(cause, isZh ? "断开连接失败" : "Failed to disconnect"));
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

  const ensurePassphraseForAction = (): string | undefined => {
    const trimmed = passphrase.trim();
    if (trimmed) {
      if (trimmed.length < 8) {
        setError(isZh ? "同步口令至少需要 8 个字符" : "Sync passphrase must be at least 8 chars");
        return undefined;
      }
      return trimmed;
    }
    if (hasSavedPassphrase && !editingPassphrase) {
      return "";
    }
    setError(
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
    setError(undefined);
    setNotice(undefined);
    void (async () => {
      try {
        const expectedUpdatedAt = sync?.found ? sync.updatedAt : undefined;
        const result = await source.push({
          ...(resolved ? { passphrase: resolved } : {}),
          rememberPassphrase,
          ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
        });
        if (!mountedRef.current) return;
        setPassphrase("");
        setEditingPassphrase(false);
        setNotice(
          isZh
            ? `已加密上传到私有 Gist（${formatBytes(result.sizeBytes)} · ${formatSummaryCounts(result.summary, true)}）`
            : `Encrypted upload complete (${formatBytes(result.sizeBytes)})`,
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        setError(readableError(cause, isZh ? "加密上传失败" : "Failed to upload config"));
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
      setError(undefined);
      setNotice(undefined);
      try {
        const result = await source.pull({
          ...(resolved ? { passphrase: resolved } : {}),
          rememberPassphrase,
          mode,
          ...(version ? { version } : {}),
        });
        if (!mountedRef.current) return;
        if (!result.found) {
          setNotice(isZh ? "GitHub 上尚无已上传的加密配置" : "No encrypted backup found on GitHub");
          return;
        }
        setPassphrase("");
        setEditingPassphrase(false);
        setHistoryOpen(false);
        await onRestore?.();
        setNotice(
          isZh
            ? `已从 GitHub 加密备份${mode === "merge" ? "合并" : "还原"}（${formatSummaryCounts(result.summary, true)}）`
            : `Restored from GitHub (${formatSummaryCounts(result.summary, false)})`,
        );
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        setError(readableError(cause, isZh ? "拉取并解密失败" : "Failed to pull and decrypt"));
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handleDeleteBackup = () => {
    void (async () => {
      if (
        !(await confirmDialog(
          isZh
            ? "将永久删除 GitHub 上的 DuoFlow 私有同步 Gist（本机配置不受影响）。确认删除？"
            : "Permanently delete your DuoFlow sync Gist on GitHub? Local settings stay intact.",
        ))
      ) {
        return;
      }
      setBusy("delete");
      setError(undefined);
      setNotice(undefined);
      try {
        await source.deleteBackup();
        if (!mountedRef.current) return;
        setHistoryOpen(false);
        setNotice(isZh ? "已删除 GitHub 云端同步备份" : "Deleted GitHub cloud backup");
        await refreshStatus(true);
      } catch (cause) {
        if (!mountedRef.current) return;
        setError(readableError(cause, isZh ? "删除云端备份失败" : "Failed to delete backup"));
      } finally {
        if (mountedRef.current) setBusy(undefined);
      }
    })();
  };

  const handleGeneratePassphrase = () => {
    const generated = generateRecoveryPassphrase();
    setPassphrase(generated);
    setEditingPassphrase(true);
    void copyText(generated);
    setNotice(
      isZh
        ? "已生成并复制高强度同步口令，请妥善保存到密码管理器，换设备时需输入同一口令解密。"
        : "Generated and copied a strong sync passphrase. Save it in your password manager for other devices.",
    );
    setError(undefined);
  };

  const statusText = connected
    ? isZh
      ? `已连接 @${auth.login}`
      : `Connected @${auth.login}`
    : isZh
      ? "未连接"
      : "Not connected";

  return (
    <div className="wa-service-box wa-github-sync-box" data-github-sync>
      <div className="wa-service-head">
        <div>
          <div className="wa-service-heading">
            <div className="wa-service-title">
              {isZh ? "GitHub 加密同步" : "GitHub Encrypted Sync"}
            </div>
            <span className="wa-sync-recommend-badge">{isZh ? "推荐" : "Recommended"}</span>
            <span
              className={connected ? "wa-service-status is-ready" : "wa-service-status"}
              role="status"
              aria-live="polite"
            >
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
      </div>

      {!connected ? (
        <div className="wa-github-sync-connect">
          {deviceFlow ? (
            <div className="wa-github-device-card" role="status" aria-live="polite">
              <div className="wa-github-device-head">
                <span>
                  {isZh
                    ? "请在打开的 GitHub 页面输入以下一次性授权码（已自动复制）："
                    : "Enter this one-time code on GitHub (copied automatically):"}
                </span>
              </div>
              <div className="wa-github-device-code-row">
                <code className="wa-github-device-code" data-github-user-code>
                  {deviceFlow.userCode}
                </code>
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
                <a
                  className="wa-settings-button wa-github-device-link"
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
                  onClick={handleCancelDeviceFlow}
                >
                  {isZh ? "取消" : "Cancel"}
                </button>
              </div>
              <p className="wa-hint">
                {isZh
                  ? "完成授权后此处会自动连接，无需手动刷新。"
                  : "Waiting for authorization on GitHub…"}
              </p>
            </div>
          ) : (
            <div className="wa-drive-actions">
              <button
                type="button"
                className="wa-settings-button is-primary"
                disabled={busy !== undefined}
                onClick={handleStartDeviceFlow}
              >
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

          <details className="wa-github-pat-disclosure">
            <summary>
              {isZh ? "或使用 Personal Access Token 连接" : "Or connect with Personal Access Token"}
            </summary>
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
                  {busy === "pat"
                    ? isZh
                      ? "验证中…"
                      : "Verifying…"
                    : isZh
                      ? "连接 Token"
                      : "Connect"}
                </button>
              </div>
              <p className="wa-hint">
                {isZh
                  ? "只需勾选 gist 权限，不会访问你的任何代码仓库。"
                  : "Only the gist scope is needed; repositories are never accessed."}
              </p>
            </div>
          </details>
        </div>
      ) : (
        <div className="wa-github-sync-connected">
          <div className="wa-github-sync-summary">
            <p className="wa-hint">
              {sync === undefined
                ? isZh
                  ? "正在检查云端同步状态…"
                  : "Checking GitHub sync status…"
                : sync.found
                  ? isZh
                    ? `云端已有加密备份（${formatTimestamp(sync.updatedAt)} · ${formatBytes(sync.sizeBytes)}）· ${formatSummaryCounts(sync.summary, true)}${sync.history.length > 1 ? ` · 共 ${sync.history.length} 个历史版本` : ""}`
                    : `Encrypted backup (${formatTimestamp(sync.updatedAt)} · ${formatBytes(sync.sizeBytes)}) · ${formatSummaryCounts(sync.summary, false)}`
                  : isZh
                    ? `云端尚无配置备份（本机：${formatSummaryCounts(sync.localSummary, true)}）；设置同步口令后点击「一键上传」即可开始跨端同步。`
                    : `No cloud backup yet (local: ${formatSummaryCounts(sync.localSummary, false)}).`}
            </p>
          </div>

          {needPassphraseInput ? (
            <div className="wa-field">
              <label className="wa-field-label" htmlFor={`${fieldId}-passphrase`}>
                {isZh ? "同步口令（E2EE）" : "Sync passphrase (E2EE)"}
              </label>
              <div className="wa-github-passphrase-control">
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
                    className="wa-settings-button"
                    disabled={busy !== undefined}
                    onClick={handleGeneratePassphrase}
                  >
                    <KeyRound size={14} aria-hidden="true" />
                    <span>{isZh ? "生成随机口令" : "Generate"}</span>
                  </button>
                </div>
                <label className="wa-service-check">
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
            </div>
          ) : (
            <div className="wa-github-passphrase-saved">
              <span className="wa-hint">
                {isZh
                  ? "已记住本机同步口令（PBKDF2-SHA256 + AES-256-GCM 端到端加密）"
                  : "Sync passphrase remembered on this device (AES-256-GCM)"}
              </span>
              <button
                type="button"
                className="wa-settings-button"
                disabled={busy !== undefined}
                onClick={() => setEditingPassphrase(true)}
              >
                {isZh ? "更换口令" : "Change passphrase"}
              </button>
            </div>
          )}

          <div className="wa-drive-actions">
            <button
              type="button"
              className="wa-settings-button is-primary"
              disabled={busy !== undefined}
              onClick={handlePush}
            >
              <CloudUpload size={14} aria-hidden="true" />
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
              disabled={busy !== undefined || !sync?.found}
              onClick={() => handlePull("replace")}
            >
              <CloudDownload size={14} aria-hidden="true" />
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
            <button
              type="button"
              className="wa-settings-button"
              disabled={busy !== undefined || !sync?.found}
              onClick={() => handlePull("merge")}
            >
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
            {sync?.found && sync.history.length > 0 ? (
              <button
                type="button"
                className="wa-settings-button"
                disabled={busy !== undefined}
                onClick={() => setHistoryOpen((prev) => !prev)}
              >
                <History size={14} aria-hidden="true" />
                <span>
                  {isZh ? `历史版本 (${sync.history.length})` : `History (${sync.history.length})`}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              className="wa-settings-button"
              aria-label={isZh ? "刷新 GitHub 同步状态" : "Refresh GitHub sync status"}
              disabled={busy !== undefined}
              onClick={() => void refreshStatus(false)}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>{isZh ? "刷新" : "Refresh"}</span>
            </button>
            <button
              type="button"
              className="wa-settings-button"
              disabled={busy !== undefined}
              onClick={handleDisconnect}
            >
              <Unplug size={14} aria-hidden="true" />
              <span>{isZh ? "断开连接" : "Disconnect"}</span>
            </button>
          </div>

          {historyOpen && sync?.found ? (
            <div className="wa-github-history-panel" data-github-sync-history>
              <div className="wa-github-history-head">
                <strong>{isZh ? "GitHub 私有 Gist 修订历史" : "Private Gist Revisions"}</strong>
                <div className="wa-github-history-head-actions">
                  <button
                    type="button"
                    className="wa-cloud-sync-ghost-btn is-danger"
                    disabled={busy !== undefined}
                    onClick={handleDeleteBackup}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>{isZh ? "删除云端备份" : "Delete cloud backup"}</span>
                  </button>
                  <button
                    type="button"
                    className="wa-cloud-sync-ghost-icon"
                    aria-label={isZh ? "关闭历史版本列表" : "Close history"}
                    onClick={() => setHistoryOpen(false)}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <ul className="wa-cloud-sync-snapshot-list">
                {sync.history.map((item, idx) => {
                  const version = item.id ?? String(item.updatedAt);
                  return (
                    <li key={version} className="wa-cloud-sync-snapshot-item">
                      <div className="wa-cloud-sync-snapshot-info">
                        <div className="wa-cloud-sync-snapshot-head">
                          <span className="wa-cloud-sync-snapshot-time">
                            {formatTimestamp(item.updatedAt)}
                          </span>
                          <code className="wa-cloud-sync-snapshot-hash">
                            #{version.slice(0, 7)}
                          </code>
                          {idx === 0 ? (
                            <span className="wa-cloud-sync-snapshot-badge">
                              {isZh ? "最新" : "Latest"}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="wa-cloud-sync-snapshot-actions">
                        <button
                          type="button"
                          className="wa-cloud-sync-ghost-btn"
                          disabled={busy !== undefined}
                          onClick={() => handlePull("replace", item.id)}
                        >
                          {isZh ? "还原此版" : "Restore"}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      )}

      {notice ? (
        <p className="wa-hint" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="wa-agent-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});
