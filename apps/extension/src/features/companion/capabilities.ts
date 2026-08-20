import type { CompanionHealth } from "@web-assist/contracts";

const labels = {
  filesystem: "文件系统",
  tts: "TTS",
  backup: "备份",
} as const;

export function formatCompanionCapabilities(health: CompanionHealth): string {
  const capabilities = Object.entries(health.capabilities).map(
    ([name, version]) => `${labels[name as keyof typeof labels]} v${version}`,
  );
  return capabilities.length === 0 ? "未提供附加能力" : capabilities.join(" · ");
}
