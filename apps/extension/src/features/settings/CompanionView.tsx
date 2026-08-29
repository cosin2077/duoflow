import type { CompanionHealth } from "@web-assist/contracts";
import { Laptop, RefreshCw, RotateCcw, Save } from "lucide-react";
import { useState } from "react";

import { formatCompanionCapabilities } from "../companion/capabilities";
import { type CompanionSource, chromeCompanionSource } from "../companion/source";
import { SecretInput } from "./SecretInput";

export function CompanionView({
  source = chromeCompanionSource,
  hostName,
}: {
  source?: CompanionSource;
  hostName?: string;
}) {
  const [health, setHealth] = useState<CompanionHealth>();
  const [error, setError] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [backupAction, setBackupAction] = useState<"backup" | "restore">();
  const [result, setResult] = useState<string>();
  const connect = () => {
    setConnecting(true);
    setError(undefined);
    void source
      .connect(hostName)
      .then(setHealth)
      .catch(() => {
        setHealth(undefined);
        setError("无法连接 Native Companion，请确认本机服务已安装并运行");
      })
      .finally(() => setConnecting(false));
  };
  const runBackup = (action: "backup" | "restore") => {
    if (passphrase.length < 8) {
      setError("备份密码至少需要 8 个字符");
      return;
    }
    setError(undefined);
    setResult(undefined);
    setBackupAction(action);
    void source[action](passphrase)
      .then((value) =>
        setResult(
          action === "backup"
            ? `已加密备份 ${"bytes" in value ? value.bytes : 0} 字节`
            : "已恢复 Companion 备份",
        ),
      )
      .catch(() => setError(action === "backup" ? "Companion 备份失败" : "Companion 恢复失败"))
      .finally(() => setBackupAction(undefined));
  };
  return (
    <div className="wa-companion-connect">
      <div className="wa-companion-state">
        <Laptop aria-hidden="true" size={21} />
        <div>
          <strong>{health ? `已连接 · ${health.hostVersion}` : "未连接"}</strong>
          <span>{health ? formatCompanionCapabilities(health) : "浏览器功能独立可用"}</span>
        </div>
        <button
          type="button"
          aria-label={health ? "重新检测 Companion" : "连接 Companion"}
          disabled={connecting}
          onClick={connect}
        >
          <RefreshCw aria-hidden="true" size={16} />
          {connecting ? "连接中" : health ? "重新检测" : "连接"}
        </button>
      </div>
      {health?.capabilities.backup === 1 ? (
        <div className="wa-companion-backup">
          <label htmlFor="wa-companion-backup-password">
            <span>Companion 备份密码</span>
            <SecretInput
              id="wa-companion-backup-password"
              label="Companion 备份密码"
              autoComplete="new-password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.currentTarget.value)}
            />
          </label>
          <div className="wa-inline-actions">
            <button
              type="button"
              disabled={backupAction !== undefined}
              onClick={() => runBackup("backup")}
            >
              <Save aria-hidden="true" size={16} />
              {backupAction === "backup" ? "备份中" : "备份到 Companion"}
            </button>
            <button
              type="button"
              disabled={backupAction !== undefined}
              onClick={() => runBackup("restore")}
            >
              <RotateCcw aria-hidden="true" size={16} />
              {backupAction === "restore" ? "恢复中" : "从 Companion 恢复"}
            </button>
          </div>
          {result ? <p role="status">{result}</p> : null}
        </div>
      ) : null}
      {error ? (
        <p className="wa-agent-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
