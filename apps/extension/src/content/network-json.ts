import type { PageNetworkObservation } from "./network-observer";

export interface ObservedJsonApiSummary {
  networkId: string;
  method: string;
  path: string;
  status: number;
  arrayPath?: string;
  itemCount?: number;
  itemKeys?: string[];
}

export interface JsonArrayPathSummary {
  path: string;
  length: number;
  itemKeys?: string[];
}

export interface NetworkJsonInspection {
  topLevelType: "array" | "object" | "primitive";
  topLevelKeys?: string[];
  arrayPaths: JsonArrayPathSummary[];
  targetPath: string;
  totalItems?: number;
  sample: unknown;
}

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function tryParseJsonPayload(text: string | undefined): unknown {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

export function resolveJsonPath(root: unknown, jsonPath?: string): unknown {
  if (!jsonPath || jsonPath === "$" || jsonPath === ".") return root;
  const cleaned = jsonPath.trim().replace(/^\$\.?/u, "");
  if (!cleaned) return root;
  const segments: Array<string | number> = [];
  const tokenRegex = /([^.[\]]+)|\[(\d+)\]/gu;
  let match = tokenRegex.exec(cleaned);
  while (match !== null) {
    if (match[1] !== undefined) {
      if (FORBIDDEN_SEGMENTS.has(match[1])) return undefined;
      segments.push(match[1]);
    } else if (match[2] !== undefined) {
      segments.push(Number(match[2]));
    }
    match = tokenRegex.exec(cleaned);
  }
  let current: unknown = root;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof segment === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[segment];
    } else {
      if (typeof current !== "object" || Array.isArray(current)) return undefined;
      if (!Object.hasOwn(current, segment)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
  }
  return current;
}

export function projectFields(value: unknown, fields?: readonly string[]): unknown {
  if (!fields || fields.length === 0) return value;
  const projectRecord = (item: unknown): unknown => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      const resolved = resolveJsonPath(item, field);
      if (resolved !== undefined) {
        out[field] = resolved;
      }
    }
    return out;
  };
  if (Array.isArray(value)) {
    return value.map(projectRecord);
  }
  return projectRecord(value);
}

function sampleObjectKeys(arr: readonly unknown[]): string[] | undefined {
  const firstObject = arr.find(
    (item): item is Record<string, unknown> =>
      item !== null && typeof item === "object" && !Array.isArray(item),
  );
  if (!firstObject) return undefined;
  const keys = Object.keys(firstObject).slice(0, 12);
  return keys.length > 0 ? keys : undefined;
}

export function findArrayPaths(root: unknown, maxDepth = 3): JsonArrayPathSummary[] {
  const found: JsonArrayPathSummary[] = [];
  const visit = (node: unknown, path: string, depth: number) => {
    if (found.length >= 12 || depth > maxDepth || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      if (node.length > 0) {
        const itemKeys = sampleObjectKeys(node);
        found.push({
          path: path || "$",
          length: node.length,
          ...(itemKeys ? { itemKeys } : {}),
        });
      }
      return;
    }
    if (typeof node === "object") {
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (found.length >= 12) break;
        const nextPath = path ? `${path}.${key}` : key;
        visit(value, nextPath, depth + 1);
      }
    }
  };
  visit(root, "", 0);
  return found
    .sort((a, b) => {
      const aHasKeys = a.itemKeys ? 1 : 0;
      const bHasKeys = b.itemKeys ? 1 : 0;
      if (aHasKeys !== bHasKeys) return bHasKeys - aHasKeys;
      return b.length - a.length;
    })
    .slice(0, 5);
}

function boundSampleValue(value: unknown, maxChars = 4_000): unknown {
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length <= maxChars) return value;
    if (Array.isArray(value)) {
      const bounded: unknown[] = [];
      let chars = 2;
      for (const item of value) {
        const itemText = JSON.stringify(item);
        if (chars + itemText.length + 1 > maxChars && bounded.length > 0) break;
        bounded.push(item);
        chars += itemText.length + 1;
      }
      return bounded;
    }
    return `${serialized.slice(0, maxChars)}…`;
  } catch {
    return "[unserializable]";
  }
}

export function inspectJsonPayload(
  root: unknown,
  options?: {
    jsonPath?: string | undefined;
    fields?: readonly string[] | undefined;
    sampleLimit?: number | undefined;
  },
): { inspection: NetworkJsonInspection; projectedData: unknown } {
  const topLevelType: NetworkJsonInspection["topLevelType"] = Array.isArray(root)
    ? "array"
    : root !== null && typeof root === "object"
      ? "object"
      : "primitive";
  const topLevelKeys =
    topLevelType === "object"
      ? Object.keys(root as Record<string, unknown>).slice(0, 25)
      : undefined;
  const arrayPaths = findArrayPaths(root, 3);
  const targetPath = options?.jsonPath ?? arrayPaths[0]?.path ?? "$";
  const resolved = resolveJsonPath(root, targetPath);
  const projectedData = projectFields(resolved, options?.fields);
  const sampleLimit = Math.min(Math.max(options?.sampleLimit ?? 5, 1), 20);
  const totalItems = Array.isArray(projectedData) ? projectedData.length : undefined;
  const rawSample = Array.isArray(projectedData)
    ? projectedData.slice(0, sampleLimit)
    : projectedData;

  return {
    inspection: {
      topLevelType,
      ...(topLevelKeys ? { topLevelKeys } : {}),
      arrayPaths,
      targetPath,
      ...(totalItems !== undefined ? { totalItems } : {}),
      sample: boundSampleValue(rawSample, 4_000),
    },
    projectedData,
  };
}

export function compactApiPath(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const full = `${parsed.pathname}${parsed.search}`;
    return full.length > 140 ? `${full.slice(0, 140)}…` : full || "/";
  } catch {
    return rawUrl.slice(0, 140);
  }
}

export function summarizeObservedJsonApi(
  entry: PageNetworkObservation,
): ObservedJsonApiSummary | undefined {
  if (
    (entry.type !== "fetch" && entry.type !== "xhr") ||
    entry.phase !== "response" ||
    !entry.networkId ||
    entry.status === undefined ||
    entry.status < 200 ||
    entry.status >= 300
  ) {
    return undefined;
  }
  const parsed = tryParseJsonPayload(entry.summary);
  if (parsed === undefined || parsed === null || typeof parsed !== "object") return undefined;
  const arrayPaths = findArrayPaths(parsed, 3);
  const primary = arrayPaths[0];
  if (primary && primary.length >= 2) {
    return {
      networkId: entry.networkId,
      method: entry.method ? entry.method.toUpperCase() : "HTTP",
      path: compactApiPath(entry.url),
      status: entry.status,
      arrayPath: primary.path,
      itemCount: primary.length,
      ...(primary.itemKeys ? { itemKeys: primary.itemKeys.slice(0, 8) } : {}),
    };
  }
  if (!Array.isArray(parsed) && Object.keys(parsed as Record<string, unknown>).length >= 3) {
    return {
      networkId: entry.networkId,
      method: entry.method ? entry.method.toUpperCase() : "HTTP",
      path: compactApiPath(entry.url),
      status: entry.status,
    };
  }
  return undefined;
}
