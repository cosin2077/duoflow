import type { z } from "zod";

type DiscriminatedActionBranch = {
  shape?: Record<string, unknown>;
};

type DiscriminatedActionUnion<T extends z.ZodTypeAny> = T & {
  options: readonly DiscriminatedActionBranch[];
};

function branchActionValues(actionField: unknown): string[] {
  if (!actionField || typeof actionField !== "object") return [];
  const candidate = actionField as {
    values?: Iterable<unknown>;
    options?: readonly unknown[];
    value?: unknown;
  };
  if (candidate.values) {
    return Array.from(candidate.values).filter((v): v is string => typeof v === "string");
  }
  if (Array.isArray(candidate.options)) {
    return candidate.options.filter((v): v is string => typeof v === "string");
  }
  if (typeof candidate.value === "string") {
    return [candidate.value];
  }
  return [];
}

/**
 * Flat JSON Schemas exposed to LLMs merge optional parameters from every `action`
 * into one top-level object, whereas backend Zod `discriminatedUnion` branches use
 * `.strict()`. Strip any key that the tool's own JSON Schema advertises when it does
 * not belong to the selected `action` branch, while keeping genuinely unknown keys
 * so `.strict()` still catches hallucinations and typos.
 */
export function stripInactiveActionKeys(
  raw: unknown,
  unionSchema: { options: readonly DiscriminatedActionBranch[] },
  declaredToolKeys: ReadonlySet<string>,
): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  const action = record.action;
  if (typeof action !== "string") return raw;

  let branchKeys: Set<string> | undefined;
  for (const option of unionSchema.options) {
    const shape = option.shape;
    if (!shape) continue;
    if (branchActionValues(shape.action).includes(action)) {
      branchKeys = new Set(Object.keys(shape));
      break;
    }
  }
  if (!branchKeys) return raw;

  let changed = false;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!branchKeys.has(key) && declaredToolKeys.has(key)) {
      changed = true;
      continue;
    }
    cleaned[key] = value;
  }
  return changed ? cleaned : raw;
}

export function parseDiscriminatedActionInput<T extends z.ZodTypeAny>(
  schema: DiscriminatedActionUnion<T>,
  raw: unknown,
  declaredToolKeys: ReadonlySet<string>,
): z.output<T> {
  return schema.parse(stripInactiveActionKeys(raw, schema, declaredToolKeys));
}

export function schemaPropertyKeySet(parameters: {
  properties?: Record<string, unknown>;
}): ReadonlySet<string> {
  return new Set(Object.keys(parameters.properties ?? {}));
}

function isBranchFieldRequired(fieldSchema: unknown): boolean {
  if (!fieldSchema || typeof fieldSchema !== "object") return false;
  const candidate = fieldSchema as {
    isOptional?: () => boolean;
    def?: { type?: string };
    _def?: { typeName?: string };
  };
  if (typeof candidate.isOptional === "function") {
    return !candidate.isOptional();
  }
  const typeName = candidate.def?.type ?? candidate._def?.typeName ?? "";
  return !["optional", "default", "ZodOptional", "ZodDefault"].includes(typeName);
}

/**
 * Generates a human- and LLM-readable summary of required parameter groups for
 * each action branch directly from the Zod discriminated union contract.
 */
export function describeDiscriminatedActionRequirements(
  unionSchema: { options: readonly DiscriminatedActionBranch[] },
  aliases?: Readonly<Record<string, string>>,
): string {
  const parts: string[] = [];
  for (const option of unionSchema.options) {
    const shape = option.shape;
    if (!shape) continue;
    const actions = branchActionValues(shape.action);
    if (actions.length === 0) continue;
    const requiredKeys = Object.entries(shape)
      .filter(([key, fieldSchema]) => key !== "action" && isBranchFieldRequired(fieldSchema))
      .map(([key]) => aliases?.[key] ?? key);
    const label = actions.join("/");
    parts.push(
      requiredKeys.length > 0
        ? `${label} 需 ${requiredKeys.join(" + ")}`
        : `${label} 无额外必填参数`,
    );
  }
  return parts.join("；");
}
