import type { z } from "zod";

const DANGEROUS_KEYS = new Set<PropertyKey>(["__proto__", "constructor", "prototype"]);
const MAX_CLONE_DEPTH = 32;

export interface ParseEvolvableOptions {
  readonly maxPasses?: number;
  /**
   * When true, invalid non-unknown field values (such as a retired enum option)
   * are pruned so Zod can repopulate their declared `.default(...)` values.
   */
  readonly pruneInvalidFields?: boolean;
}

export type ParseEvolvableResult<T> =
  | {
      readonly success: true;
      readonly data: T;
      readonly strippedPaths: readonly string[];
      readonly defaultedPaths: readonly string[];
    }
  | {
      readonly success: false;
      readonly error: z.ZodError;
    };

export interface ParseEvolvableArrayResult<T> {
  readonly items: T[];
  readonly strippedCount: number;
  readonly skippedCount: number;
}

function cloneSafe(value: unknown, depth = 0): unknown {
  if (depth > MAX_CLONE_DEPTH) return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => cloneSafe(item, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      copy[key] = cloneSafe(entry, depth + 1);
    }
    return copy;
  }
  return value;
}

function formatPath(path: readonly PropertyKey[]): string {
  return path.map((segment) => String(segment)).join(".");
}

function deleteLeafAtPath(root: unknown, path: readonly PropertyKey[]): boolean {
  if (path.length === 0 || root === null || typeof root !== "object") return false;
  let current: unknown = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    if (current === null || typeof current !== "object") return false;
    const segment = path[index];
    if (segment === undefined || DANGEROUS_KEYS.has(segment)) return false;
    current = (current as Record<PropertyKey, unknown>)[segment];
  }
  if (current === null || typeof current !== "object") return false;
  const leaf = path[path.length - 1];
  if (leaf === undefined || DANGEROUS_KEYS.has(leaf)) return false;
  if (Array.isArray(current)) {
    const numericIndex = typeof leaf === "number" ? leaf : Number(leaf);
    if (!Number.isInteger(numericIndex) || numericIndex < 0 || numericIndex >= current.length) {
      return false;
    }
    current.splice(numericIndex, 1);
    return true;
  }
  if (!Object.hasOwn(current, leaf)) return false;
  delete (current as Record<PropertyKey, unknown>)[leaf];
  return true;
}

function prunePathOrAncestor(root: unknown, path: readonly PropertyKey[]): string | undefined {
  for (let length = path.length; length >= 1; length -= 1) {
    const targetPath = path.slice(0, length);
    if (deleteLeafAtPath(root, targetPath)) {
      return formatPath(targetPath);
    }
  }
  return undefined;
}

/**
 * Parses a persisted or synced record against a strict Zod schema with
 * schema-driven forward/backward evolution:
 * - Unrecognized keys (retired fields from older builds or new fields from newer builds)
 *   are stripped automatically without hardcoding legacy field names.
 * - When `pruneInvalidFields` is enabled, invalid leaf values are pruned so Zod can
 *   repopulate declared defaults rather than rejecting the entire snapshot.
 */
export function parseEvolvableRecord<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  options: ParseEvolvableOptions = {},
): ParseEvolvableResult<T> {
  const direct = schema.safeParse(raw);
  if (direct.success) {
    return {
      success: true,
      data: direct.data,
      strippedPaths: [],
      defaultedPaths: [],
    };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { success: false, error: direct.error };
  }

  const maxPasses = options.maxPasses ?? 16;
  const pruneInvalidFields = options.pruneInvalidFields ?? false;
  const candidate = cloneSafe(raw);
  const strippedPaths = new Set<string>();
  const defaultedPaths = new Set<string>();
  let lastError: z.ZodError = direct.error;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const attempt = schema.safeParse(candidate);
    if (attempt.success) {
      return {
        success: true,
        data: attempt.data,
        strippedPaths: [...strippedPaths],
        defaultedPaths: [...defaultedPaths],
      };
    }
    lastError = attempt.error;
    let mutated = false;

    // Delete higher array indices before lower ones within the same pass so splice indices stay valid.
    const orderedIssues = [...attempt.error.issues].sort((left, right) => {
      const leftLast = left.path[left.path.length - 1];
      const rightLast = right.path[right.path.length - 1];
      if (typeof leftLast === "number" && typeof rightLast === "number") {
        return rightLast - leftLast;
      }
      return right.path.length - left.path.length;
    });

    for (const issue of orderedIssues) {
      if (issue.code === "unrecognized_keys" && "keys" in issue && Array.isArray(issue.keys)) {
        for (const key of issue.keys) {
          const fullPath = [...issue.path, key];
          if (deleteLeafAtPath(candidate, fullPath)) {
            strippedPaths.add(formatPath(fullPath));
            mutated = true;
          }
        }
      } else if (pruneInvalidFields && issue.path.length > 0) {
        const pruned = prunePathOrAncestor(candidate, issue.path);
        if (pruned !== undefined) {
          defaultedPaths.add(pruned);
          mutated = true;
        }
      }
    }

    if (!mutated) break;
  }

  return { success: false, error: lastError };
}

/**
 * Evolves and validates an array of persisted/synced records item by item so that
 * one obsolete or malformed entry does not block restoration of valid entries.
 */
export function parseEvolvableArray<T>(
  itemSchema: z.ZodType<T>,
  raw: unknown,
  options: ParseEvolvableOptions = {},
): ParseEvolvableArrayResult<T> {
  if (!Array.isArray(raw)) {
    return { items: [], strippedCount: 0, skippedCount: 0 };
  }
  const items: T[] = [];
  let strippedCount = 0;
  let skippedCount = 0;
  for (const entry of raw) {
    const parsed = parseEvolvableRecord(itemSchema, entry, options);
    if (parsed.success) {
      items.push(parsed.data);
      if (parsed.strippedPaths.length > 0 || parsed.defaultedPaths.length > 0) {
        strippedCount += 1;
      }
    } else {
      skippedCount += 1;
    }
  }
  return { items, strippedCount, skippedCount };
}
