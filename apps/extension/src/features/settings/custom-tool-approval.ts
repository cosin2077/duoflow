import { PRODUCT_NAME } from "@web-assist/brand";
import { CustomToolSchema, canonicalSha256Digest } from "@web-assist/contracts";

export interface CustomToolConfigManifest {
  host: string;
  scope: "global" | "site";
  tools: Array<{
    connectOrigins: string[];
    implementationSha256: string;
    name: string;
    runtime: "page" | "privileged";
  }>;
}

export interface CustomToolApproval {
  capabilityHash: string;
  manifest: CustomToolConfigManifest;
}

function parseTools(raw: string) {
  return raw.trim() ? CustomToolSchema.array().parse(JSON.parse(raw)) : [];
}

export async function buildCustomToolApproval(
  raw: string,
  scope: "global" | "site",
  host: string,
): Promise<CustomToolApproval> {
  const tools = await Promise.all(
    parseTools(raw).map(async (tool) => ({
      connectOrigins: [...new Set(tool.connectOrigins)].sort(),
      implementationSha256: await canonicalSha256Digest(tool.implementation),
      name: tool.name,
      runtime: tool.runtime,
    })),
  );
  const manifest: CustomToolConfigManifest = {
    scope,
    host: scope === "global" ? "*" : host,
    tools: tools.sort((left, right) => left.name.localeCompare(right.name)),
  };
  return { manifest, capabilityHash: await canonicalSha256Digest(manifest) };
}

export function customToolApprovalSummary({
  capabilityHash,
  manifest,
}: CustomToolApproval): string {
  const origins = [...new Set(manifest.tools.flatMap((tool) => tool.connectOrigins))];
  const page = manifest.tools.filter((tool) => tool.runtime === "page").map((tool) => tool.name);
  const privileged = manifest.tools
    .filter((tool) => tool.runtime === "privileged")
    .map((tool) => tool.name);
  const runtimes = [
    page.length > 0 ? `页面权限（${page.join(", ")}）` : "",
    privileged.length > 0 ? `${PRODUCT_NAME} 扩展权限（${privileged.join(", ")}）` : "",
  ].filter(Boolean);
  return [
    "允许保存并启用这些自定义工具？",
    "",
    `持久化范围：${manifest.scope === "global" ? "所有站点" : manifest.host}`,
    `工具：${manifest.tools.map((tool) => tool.name).join(", ") || "（清空）"}`,
    `运行域：${runtimes.join("；") || "无"}`,
    `声明连接 Origin：${origins.join(", ") || "无"}`,
    `内容标识：${capabilityHash}`,
    "",
    "仅保存完全信任的代码；代码、运行域或连接权限变化时会重新询问。",
  ].join("\n");
}
