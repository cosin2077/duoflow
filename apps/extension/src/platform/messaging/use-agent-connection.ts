import { useEffect, useState } from "react";

import { createChromeRpcClient } from "./client";

export type AgentConnectionStatus = "connecting" | "connected" | "unavailable";

export function useAgentConnection(): AgentConnectionStatus {
  const [status, setStatus] = useState<AgentConnectionStatus>("connecting");

  useEffect(() => {
    let active = true;
    void createChromeRpcClient()
      .call("system.status", {})
      .then(() => {
        if (active) setStatus("connected");
      })
      .catch(() => {
        if (active) setStatus("unavailable");
      });
    return () => {
      active = false;
    };
  }, []);

  return status;
}

export function connectionLabel(status: AgentConnectionStatus): string {
  switch (status) {
    case "connecting":
      return "正在连接浏览器 Agent";
    case "connected":
      return "浏览器 Agent 已连接";
    case "unavailable":
      return "浏览器 Agent 暂不可用";
  }
}
