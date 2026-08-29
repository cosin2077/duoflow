import type { ToolDefinition } from "./tools";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new TypeError("Tool definition contains a non-finite number");
    return value;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalize(record[key])]),
    );
  }
  throw new TypeError(`Tool definition contains an unsupported ${typeof value} value`);
}

export async function canonicalSha256Digest(value: unknown): Promise<string> {
  const canonical = JSON.stringify(canonicalize(value));
  const bytes = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function toolDefinitionDigest(definition: ToolDefinition): Promise<string> {
  return canonicalSha256Digest(definition);
}
