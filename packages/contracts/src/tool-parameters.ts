export class ToolValidationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ToolValidationError";
  }
}
export type ToolParameterSchema = boolean | Record<string, unknown>;
const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const KEYS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "$ref",
  "$defs",
  "definitions",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "title",
  "description",
  "default",
  "examples",
  "example",
  "$schema",
  "$id",
  "deprecated",
  "readOnly",
  "writeOnly",
]);
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function json(value: unknown, seen = new Set<object>(), depth = 0): boolean {
  if (depth > 64) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  if (!Array.isArray(value) && Object.prototype.toString.call(value) !== "[object Object]")
    return false;
  if (Object.getOwnPropertySymbols(value).length) return false;
  seen.add(value);
  const valid = Array.isArray(value)
    ? Array.from(
        { length: value.length },
        (_, index) => Object.hasOwn(value, index) && json(value[index], seen, depth + 1),
      ).every(Boolean)
    : Object.values(value).every((child) => json(child, seen, depth + 1));
  seen.delete(value);
  return valid;
}
function identity(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(identity).join(",")}]`;
  if (record(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${identity(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
function schemaError(path: string, reason: string): never {
  throw new ToolValidationError("invalid_schema", `${path} ${reason}`);
}
function argumentError(path: string, reason: string): never {
  throw new ToolValidationError("invalid_arguments", `${path} ${reason}`);
}
function reference(root: Record<string, unknown>, ref: unknown): ToolParameterSchema {
  if (typeof ref !== "string" || !ref.startsWith("#/"))
    schemaError("$ref", "只支持当前schema内的#/引用");
  let target: unknown = root;
  for (const encoded of ref.slice(2).split("/")) {
    const part = encoded.replace(/~1/gu, "/").replace(/~0/gu, "~");
    if (!target || typeof target !== "object" || !Object.hasOwn(target, part))
      schemaError("$ref", "指向不存在的schema");
    target = Reflect.get(target, part);
  }
  if (typeof target !== "boolean" && !record(target)) schemaError("$ref", "必须指向schema");
  return target;
}
export function validateToolParameterSchema(
  root: unknown,
): asserts root is Record<string, unknown> {
  if (!record(root) || root.type !== "object") schemaError("parameters.type", "必须为object");
  let fields = 0;
  const check = (value: unknown, path: string, depth: number): void => {
    if (depth > 32 || ++fields > 2000) schemaError(path, "过深或字段过多");
    if (typeof value === "boolean") return;
    if (!record(value)) schemaError(path, "必须是schema对象");
    for (const key of Object.keys(value))
      if (!KEYS.has(key)) schemaError(`${path}.${key}`, "不支持此关键字");
    const types =
      value.type === undefined ? [] : Array.isArray(value.type) ? value.type : [value.type];
    if (
      value.type !== undefined &&
      (!types.length ||
        types.some((type) => typeof type !== "string" || !TYPES.has(type)) ||
        new Set(types).size !== types.length)
    )
      schemaError(`${path}.type`, "非法");
    for (const key of ["properties", "$defs", "definitions"]) {
      if (value[key] === undefined) continue;
      const map = value[key];
      if (!record(map)) schemaError(`${path}.${key}`, "必须是对象");
      for (const [name, child] of Object.entries(map))
        check(child, `${path}.${key}.${name}`, depth + 1);
    }
    if (value.$ref !== undefined) reference(root, value.$ref);
    if (
      value.required !== undefined &&
      (!Array.isArray(value.required) ||
        value.required.some((name) => typeof name !== "string") ||
        new Set(value.required).size !== value.required.length)
    )
      schemaError(`${path}.required`, "必须是不重复字段名数组");
    for (const key of ["additionalProperties", "items", "not"])
      if (value[key] !== undefined) check(value[key], `${path}.${key}`, depth + 1);
    for (const key of ["anyOf", "oneOf", "allOf"]) {
      if (value[key] === undefined) continue;
      const branches = value[key];
      if (!Array.isArray(branches) || !branches.length || branches.length > 50)
        schemaError(`${path}.${key}`, "必须为1..50个schema");
      for (const [index, child] of branches.entries())
        check(child, `${path}.${key}[${index}]`, depth + 1);
    }
    if (
      value.enum !== undefined &&
      (!Array.isArray(value.enum) ||
        !value.enum.length ||
        !value.enum.every((child) => json(child)))
    )
      schemaError(`${path}.enum`, "必须是非空JSON数组");
    if (Object.hasOwn(value, "const") && !json(value.const))
      schemaError(`${path}.const`, "必须是有限JSON值");
    for (const key of [
      "minimum",
      "maximum",
      "exclusiveMinimum",
      "exclusiveMaximum",
      "multipleOf",
    ]) {
      const bound = value[key];
      if (
        bound !== undefined &&
        (typeof bound !== "number" ||
          !Number.isFinite(bound) ||
          (key === "multipleOf" && bound <= 0))
      )
        schemaError(`${path}.${key}`, "必须是有效数值");
    }
    for (const key of [
      "minLength",
      "maxLength",
      "minItems",
      "maxItems",
      "minProperties",
      "maxProperties",
    ]) {
      const bound = value[key];
      if (
        bound !== undefined &&
        (typeof bound !== "number" || !Number.isSafeInteger(bound) || bound < 0)
      )
        schemaError(`${path}.${key}`, "必须是非负整数");
    }
    for (const [min, max] of [
      ["minimum", "maximum"],
      ["minLength", "maxLength"],
      ["minItems", "maxItems"],
      ["minProperties", "maxProperties"],
    ] as const) {
      if (
        typeof value[min] === "number" &&
        typeof value[max] === "number" &&
        value[min] > value[max]
      )
        schemaError(path, `${min}不能大于${max}`);
    }
    if (value.uniqueItems !== undefined && typeof value.uniqueItems !== "boolean")
      schemaError(`${path}.uniqueItems`, "必须是boolean");
    if (value.pattern !== undefined) {
      if (typeof value.pattern !== "string" || value.pattern.length > 2000)
        schemaError(`${path}.pattern`, "必须为最多2000字符的正则字符串");
      try {
        new RegExp(value.pattern);
      } catch {
        schemaError(`${path}.pattern`, "不是有效正则");
      }
    }
  };
  check(root, "parameters", 0);
}
function matches(value: unknown, type: unknown): boolean {
  if (type === "null") return value === null;
  if (type === "object") return record(value);
  if (type === "array") return Array.isArray(value);
  if (type === "integer") return Number.isSafeInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}
export function validateToolArguments(
  value: unknown,
  root: Record<string, unknown>,
  path = "arguments",
): void {
  validateToolParameterSchema(root);
  if (!json(value)) argumentError(path, "必须是有限JSON值（最多64层）");
  const evaluate = (
    value: unknown,
    schema: ToolParameterSchema,
    path: string,
    depth: number,
  ): void => {
    if (depth > 64)
      throw new ToolValidationError(
        "validation_depth_exceeded",
        `${path} schema引用或输入嵌套过深`,
      );
    if (schema === true) return;
    if (schema === false) argumentError(path, "不允许此值");
    if (schema.$ref !== undefined) check(value, reference(root, schema.$ref), path, depth + 1);
    const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
    if (types.length && !types.some((type) => matches(value, type))) {
      const actualType = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
      argumentError(path, `类型不符合schema（期望 ${types.join("|")}，实际为 ${actualType}）`);
    }
    if (
      Array.isArray(schema.enum) &&
      !schema.enum.some((option) => identity(option) === identity(value))
    )
      argumentError(path, "不在enum中");
    if (Object.hasOwn(schema, "const") && identity(schema.const) !== identity(value))
      argumentError(path, "不符合const");
    let unresolved: ToolValidationError | undefined;
    const passes = (child: ToolParameterSchema): boolean | undefined => {
      try {
        check(value, child, path, depth + 1);
        return true;
      } catch (error) {
        if (!(error instanceof ToolValidationError)) throw error;
        if (error.code === "invalid_arguments") return false;
        if (["schema_reference_cycle", "validation_depth_exceeded"].includes(error.code)) {
          unresolved = error;
          return undefined;
        }
        throw error;
      }
    };
    if (Array.isArray(schema.allOf))
      for (const child of schema.allOf) check(value, child, path, depth + 1);
    if (Array.isArray(schema.anyOf) && !schema.anyOf.some((child) => passes(child) === true)) {
      if (unresolved) throw unresolved;
      argumentError(path, "不满足anyOf");
    }
    if (Array.isArray(schema.oneOf)) {
      const branches = schema.oneOf.map(passes);
      if (branches.some((result) => result === undefined) && unresolved) throw unresolved;
      if (branches.filter((result) => result === true).length !== 1)
        argumentError(path, "必须恰好满足一个oneOf分支");
    }
    if (schema.not !== undefined) {
      const excluded = passes(schema.not as ToolParameterSchema);
      if (excluded === undefined && unresolved) throw unresolved;
      if (excluded) argumentError(path, "命中not排除条件");
    }
    if (record(value)) {
      for (const name of (schema.required as string[] | undefined) ?? [])
        if (!Object.hasOwn(value, name)) argumentError(`${path}.${name}`, "必填");
      const properties = record(schema.properties) ? schema.properties : {};
      if (schema.additionalProperties === false) {
        const extraKeys = Object.keys(value).filter((name) => !Object.hasOwn(properties, name));
        if (extraKeys.length > 0) {
          const allowedKeys = Object.keys(properties);
          const allowedHint =
            allowedKeys.length > 0
              ? `（允许的字段：${allowedKeys.join(", ")}）`
              : "（此对象不允许任何字段）";
          argumentError(
            `${path}.${extraKeys[0]}`,
            `不支持未定义的字段 ${extraKeys.join(", ")}${allowedHint}`,
          );
        }
      }
      for (const [name, child] of Object.entries(value)) {
        if (Object.hasOwn(properties, name))
          check(child, properties[name] as ToolParameterSchema, `${path}.${name}`, depth + 1);
        else if (schema.additionalProperties !== undefined)
          check(
            child,
            schema.additionalProperties as ToolParameterSchema,
            `${path}.${name}`,
            depth + 1,
          );
      }
      const size = Object.keys(value).length;
      if (
        (typeof schema.minProperties === "number" && size < schema.minProperties) ||
        (typeof schema.maxProperties === "number" && size > schema.maxProperties)
      )
        argumentError(path, "属性数量超限");
    } else if (Array.isArray(value)) {
      if (
        (typeof schema.minItems === "number" && value.length < schema.minItems) ||
        (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      )
        argumentError(path, "数组数量超限");
      if (schema.items !== undefined)
        for (const [index, child] of value.entries())
          check(child, schema.items as ToolParameterSchema, `${path}[${index}]`, depth + 1);
      if (schema.uniqueItems && new Set(value.map(identity)).size !== value.length)
        argumentError(path, "数组元素必须唯一");
    } else if (typeof value === "string") {
      if (typeof schema.minLength === "number" || typeof schema.maxLength === "number") {
        const length = [...value].length;
        if (
          (typeof schema.minLength === "number" && length < schema.minLength) ||
          (typeof schema.maxLength === "number" && length > schema.maxLength)
        )
          argumentError(path, "长度超限");
      }
      if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value))
        argumentError(path, "不符合pattern");
    } else if (typeof value === "number") {
      if (
        (typeof schema.minimum === "number" && value < schema.minimum) ||
        (typeof schema.maximum === "number" && value > schema.maximum) ||
        (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) ||
        (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum)
      )
        argumentError(path, "超出数值范围");
      if (
        typeof schema.multipleOf === "number" &&
        Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-10
      )
        argumentError(path, "不符合multipleOf");
    }
  };
  const active = new WeakMap<object, Set<unknown>>();
  const memo = new WeakMap<object, Map<unknown, true | string>>();
  let checks = 0;
  let cycles = 0;
  const check = (
    value: unknown,
    schema: ToolParameterSchema,
    path: string,
    depth: number,
  ): void => {
    if (depth > 64)
      throw new ToolValidationError(
        "validation_depth_exceeded",
        `${path} schema引用或输入嵌套过深`,
      );
    if (typeof schema === "boolean") {
      evaluate(value, schema, path, depth);
      return;
    }
    const cached = memo.get(schema)?.get(value);
    if (cached === true) return;
    if (typeof cached === "string")
      throw new ToolValidationError("invalid_arguments", `${path}${cached}`);
    let visiting = active.get(schema);
    if (visiting?.has(value)) {
      cycles++;
      throw new ToolValidationError("schema_reference_cycle", `${path} schema引用循环未推进输入`);
    }
    if (++checks > 100000)
      throw new ToolValidationError(
        "validation_budget_exceeded",
        "schema/输入校验超过100000个检查节点，请缩小输入或简化schema",
      );
    if (!visiting) {
      visiting = new Set();
      active.set(schema, visiting);
    }
    visiting.add(value);
    const cycleBoundary = cycles;
    const cache = () => {
      let results = memo.get(schema);
      if (!results) {
        results = new Map();
        memo.set(schema, results);
      }
      return results;
    };
    try {
      evaluate(value, schema, path, depth);
      cache().set(value, true);
    } catch (error) {
      // A failure depending on an active recursion path must not poison a later branch.
      if (
        cycles === cycleBoundary &&
        error instanceof ToolValidationError &&
        error.code === "invalid_arguments" &&
        error.message.startsWith(path)
      )
        cache().set(value, error.message.slice(path.length));
      throw error;
    } finally {
      visiting.delete(value);
    }
  };
  check(value, root, path, 0);
}

function snakeToCamelKey(key: string): string {
  return key.replace(/_([a-z0-9])/gu, (_, ch: string) => ch.toUpperCase());
}

function camelToSnakeKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/gu, "$1_$2").toLowerCase();
}

/**
 * Recursively remaps unambiguous `snake_case` <-> `camelCase` object keys (e.g. `max_results` -> `maxResults`)
 * to match canonical keys declared in `schema.properties`.
 * - Never overwrites a canonical key that is already present on the object.
 * - Never touches unknown keys whose casing counterpart is not in `schema.properties`
 *   (so truly invalid arguments still fail strict validation cleanly).
 */
export function normalizeToolArgumentsToSchema(
  value: Record<string, unknown>,
  root: Record<string, unknown>,
): Record<string, unknown> {
  const resolveRef = (ref: string): Record<string, unknown> | undefined => {
    if (!ref.startsWith("#/")) return undefined;
    const parts = ref.slice(2).split("/");
    let current: unknown = root;
    for (const part of parts) {
      if (!record(current)) return undefined;
      current = current[part.replace(/~1/gu, "/").replace(/~0/gu, "~")];
    }
    return record(current) ? current : undefined;
  };

  const visit = (input: unknown, schema: Record<string, unknown>, depth: number): unknown => {
    if (depth > 32) return input;
    if (typeof schema.$ref === "string") {
      const target = resolveRef(schema.$ref);
      if (target) return visit(input, target, depth + 1);
    }
    if (Array.isArray(input)) {
      if (record(schema.items)) {
        let changed = false;
        const itemSchema = schema.items;
        const next = input.map((item) => {
          const updated = visit(item, itemSchema, depth + 1);
          if (updated !== item) changed = true;
          return updated;
        });
        return changed ? next : input;
      }
      return input;
    }
    if (!record(input)) return input;

    // Collect candidate properties from this schema and any allOf/anyOf/oneOf object branches
    const mergedProps: Record<string, Record<string, unknown>> = {};
    const collectProps = (s: Record<string, unknown>, branchDepth: number) => {
      if (branchDepth > 6) return;
      if (typeof s.$ref === "string") {
        const target = resolveRef(s.$ref);
        if (target) collectProps(target, branchDepth + 1);
      }
      if (record(s.properties)) {
        for (const [k, v] of Object.entries(s.properties)) {
          if (record(v) && !Object.hasOwn(mergedProps, k)) {
            mergedProps[k] = v;
          }
        }
      }
      for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
        const branches = s[keyword];
        if (Array.isArray(branches)) {
          for (const branch of branches) {
            if (record(branch)) collectProps(branch, branchDepth + 1);
          }
        }
      }
    };
    collectProps(schema, 0);

    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [rawKey, rawVal] of Object.entries(input)) {
      let key = rawKey;
      if (!Object.hasOwn(mergedProps, rawKey)) {
        const camel = snakeToCamelKey(rawKey);
        const snake = camelToSnakeKey(rawKey);
        if (
          camel !== rawKey &&
          Object.hasOwn(mergedProps, camel) &&
          !Object.hasOwn(input, camel) &&
          !Object.hasOwn(out, camel)
        ) {
          key = camel;
          changed = true;
        } else if (
          snake !== rawKey &&
          Object.hasOwn(mergedProps, snake) &&
          !Object.hasOwn(input, snake) &&
          !Object.hasOwn(out, snake)
        ) {
          key = snake;
          changed = true;
        }
      }
      const childSchema = Object.hasOwn(mergedProps, key) ? mergedProps[key] : undefined;
      const nextVal = childSchema ? visit(rawVal, childSchema, depth + 1) : rawVal;
      if (nextVal !== rawVal) changed = true;
      out[key] = nextVal;
    }
    return changed ? out : input;
  };

  const normalized = visit(value, root, 0);
  return record(normalized) ? normalized : value;
}
