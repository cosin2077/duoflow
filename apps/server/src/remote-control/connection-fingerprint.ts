import crypto from "node:crypto";

// 与 userscript tampermonkey.web-assist.js 的 serverConnectionIdentity() 完全一致：
// 顺序固定的数组，元素：[normalizedUrl, mode, ...credentials]
// 任何顺序/字段变更都会让客户端 fingerprint 失配，必须两边一起改。
export function buildServerConnectionIdentity(input: {
  serverUrl: string;
  mode: "token" | "basic";
  token?: string;
  username?: string;
  password?: string;
}): string {
  const url = String(input.serverUrl || "")
    .trim()
    .replace(/\/+$/, "");
  const mode = input.mode === "basic" ? "basic" : "token";
  const credentials: string[] = [];
  if (mode === "token") {
    credentials.push(String(input.token || ""));
  } else {
    credentials.push(String(input.username || ""));
    credentials.push(String(input.password || ""));
  }
  return JSON.stringify([url, mode, ...credentials]);
}

// FNV-1a 32-bit：与 userscript fnv1a32Hex 字节级一致。
// FNV offset basis: 0x811c9dc5；prime: 0x01000193。
export function fnv1a32Hex(input: string): string {
  const bytes = Buffer.from(input, "utf8");
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i] as number;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export type FingerprintAlgorithm = "sha256" | "fnv1a32";

// 与 userscript remoteControlFingerprint() 输出格式对齐：
// 优先 SHA-256（Node 有 crypto），降级 FNV-1a（虽然这里永远有 SHA-256，但保留对客户端降级场景的对照能力）。
export function computeRemoteControlFingerprint(
  identity: string,
  algorithm: FingerprintAlgorithm = "sha256",
): string {
  if (algorithm === "fnv1a32") return `fnv1a32:${fnv1a32Hex(identity)}`;
  const hex = crypto.createHash("sha256").update(identity, "utf8").digest("hex");
  return `sha256:${hex}`;
}

// 按 prefix 解析客户端上报的 fingerprint。无法识别时返回 null（调用方决定 reject 还是 fallback）。
// prefix 大小写不敏感（用户可能在控制台手敲）；hash 必须小写十六进制。
export function parseFingerprint(
  value: string,
): { algorithm: FingerprintAlgorithm; hash: string } | null {
  const trimmed = String(value || "").trim();
  const colon = trimmed.indexOf(":");
  if (colon < 0) return null;
  const algo = trimmed.slice(0, colon).toLowerCase();
  const hash = trimmed.slice(colon + 1);
  if (algo === "sha256")
    return /^[0-9a-f]{64}$/i.test(hash) ? { algorithm: "sha256", hash: hash.toLowerCase() } : null;
  if (algo === "fnv1a32")
    return /^[0-9a-f]{8}$/i.test(hash) ? { algorithm: "fnv1a32", hash: hash.toLowerCase() } : null;
  return null;
}

// 比对两个 fingerprint：必须同算法 + hash 恒等（timingSafeEqual 防止计时攻击）。
export function fingerprintsEqual(actual: string, expected: string): boolean {
  if (actual.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(actual, "utf8"), Buffer.from(expected, "utf8"));
  } catch {
    return false;
  }
}
