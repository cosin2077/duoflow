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
      .catch(() => {
        setHealth(undefined);
        setError("无法连接 Native Companion，请确认本机服务已安装并运行");
      })
      .finally(() => setConnecting(false));
  };
  return (
    <div className="wa-companion-connect">
      <div className="wa-companion-state">
        <Laptop aria-hidden="true" size={21} />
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
    </div>
  );
}
