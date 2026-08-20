import type { CompanionHealth } from "@web-assist/contracts";
import { Laptop, RefreshCw } from "lucide-react";
import { useState } from "react";

import { formatCompanionCapabilities } from "../companion/capabilities";
import { type CompanionSource, chromeCompanionSource } from "../companion/source";

export function CompanionView({ source = chromeCompanionSource }: { source?: CompanionSource }) {
  const [health, setHealth] = useState<CompanionHealth>();
  const [error, setError] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const connect = () => {
    setConnecting(true);
    setError(undefined);
    void source
      .connect()
      .then(setHealth)
      .catch((cause: unknown) => {
        setHealth(undefined);
        setError(cause instanceof Error ? cause.message : "Native Companion is unavailable");
      })
      .finally(() => setConnecting(false));
  };
  return (
    <section className="wa-settings-section">
      <header>
        <span>04</span>
        <div className="wa-companion-copy">
          <h2>Native Companion</h2>
          <p>可选的 macOS 后台，用于浏览器退出后的任务、受限文件系统、系统 TTS 与大型产物。</p>
        </div>
      </header>
      <div className="wa-companion-state">
        <Laptop aria-hidden="true" size={28} />
        <div>
          <strong>{health ? `已连接 · ${health.hostVersion}` : "未连接"}</strong>
          <span>{health ? formatCompanionCapabilities(health) : "扩展功能仍可独立使用"}</span>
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
      {error ? (
        <p className="wa-agent-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
