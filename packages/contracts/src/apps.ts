import { z } from "zod";

/** JSON values accepted by the Apps connector boundary. */
export interface AppsJsonObject {
  [key: string]: AppsJson;
}
export type AppsJson = null | boolean | number | string | AppsJson[] | AppsJsonObject;

export const AppsJsonSchema: z.ZodType<AppsJson> = z.lazy(
  () =>
    z.union([
      z.null(),
      z.boolean(),
      z.number().finite(),
      z.string(),
      z.array(AppsJsonSchema),
      z.record(z.string(), AppsJsonSchema),
    ]) as z.ZodType<AppsJson>,
);

export const AppsConnectionStatusSchema = z.enum([
  "unverified",
  "ready",
  "reauth_required",
  "disconnected",
]);
export type AppsConnectionStatus = z.infer<typeof AppsConnectionStatusSchema>;

export const AppsConnectionSummarySchema = z
  .object({
    id: z.string().min(1),
    appId: z.string().min(1),
    label: z.string().min(1),
    accountId: z.string().nullable(),
    accountLabel: z.string().nullable(),
    workspaceId: z.string().nullable(),
    grantedScopes: z.array(z.string()),
    enabledCapabilities: z.array(z.string()),
    status: AppsConnectionStatusSchema,
    createdAt: z.number().int().nonnegative().nullable(),
    updatedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type AppsConnectionSummary = z.infer<typeof AppsConnectionSummarySchema>;

export const AppsAuthProfileSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    clientId: z.string().min(1),
    redirectUri: z.string().url(),
  })
  .strict()
  .refine((value) => {
    try {
      const url = new URL(value.redirectUri);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, "OAuth redirectUri must be an HTTP(S) URL without credentials");
export type AppsAuthProfile = z.infer<typeof AppsAuthProfileSchema>;

export const AppsOperationEffectSchema = z.enum([
  "read",
  "local_download",
  "write",
  "trash",
  "restore",
]);
export const AppsReplayPolicySchema = z.enum(["safe_read", "reconcile_only"]);
export const AppsResourceScopeSchema = z.enum(["file", "folder", "none"]);
export type AppsResourceScope = z.infer<typeof AppsResourceScopeSchema>;

export const AppsResourceRefSchema = z
  .object({
    appId: z.string().min(1),
    connectionId: z.string().min(1),
    kind: z.string().min(1),
    id: z.string().min(1),
  })
  .strict();
export type AppsResourceRef = z.infer<typeof AppsResourceRefSchema>;

export const AppsOperationSummarySchema = z
  .object({
    appId: z.string().min(1),
    id: z.string().min(1),
    toolName: z.string().min(1),
    title: z.string().min(1),
    description: z.string().min(1),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.record(z.string(), z.unknown()),
    requiredCapabilities: z.array(z.string()),
    effect: AppsOperationEffectSchema,
    replay: AppsReplayPolicySchema,
    timeoutMs: z.number().int().positive(),
    resourceScope: AppsResourceScopeSchema.default("none"),
  })
  .strict();
export type AppsOperationSummary = z.infer<typeof AppsOperationSummarySchema>;

export const AppsDiscoverInputSchema = z.object({ appId: z.string().min(1).optional() }).strict();

export const AppsDiscoverContextSchema = z
  .object({ allowedConnectionIds: z.array(z.string()).default([]) })
  .strict();

export const AppsDiscoverResultSchema = z
  .object({
    connections: z.array(AppsConnectionSummarySchema),
    operations: z.array(AppsOperationSummarySchema),
  })
  .strict();
export type AppsDiscoverResult = z.infer<typeof AppsDiscoverResultSchema>;

export const AppsAuthorizationModeSchema = z.enum(["file", "full"]);
export type AppsAuthorizationMode = z.infer<typeof AppsAuthorizationModeSchema>;

export const AppsAuthorizationStartResultSchema = z
  .object({ attemptId: z.string().min(1), url: z.string().url() })
  .strict();
export type AppsAuthorizationStartResult = z.infer<typeof AppsAuthorizationStartResultSchema>;

export interface AppsConnectionCredential {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string[];
  permissionId?: string;
}

export interface AppsConnectionRecord {
  public: AppsConnectionSummary & {
    authProfileId: string;
    epoch: string;
  };
  credential: AppsConnectionCredential | null;
}

export interface AppsStorageArea {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
}

export function appsUtf8Bytes(value: unknown): number {
  let serialized: string | undefined;
  try {
    serialized = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  return serialized === undefined ? 0 : new TextEncoder().encode(serialized).byteLength;
}

const RESERVED = new Set(
  [
    "credential",
    "token",
    "accessToken",
    "access_token",
    "refreshToken",
    "refresh_token",
    "clientSecret",
    "client_secret",
    "secret",
    "authorization",
    "apiKey",
    "api_key",
    "password",
    "privateKey",
    "source",
    "confirmed",
    "allowedConnectionIds",
    "allowedResources",
    "authProfileId",
    "epoch",
    "connectionEpoch",
    "ownerId",
    "operationId",
    "signal",
  ].map((key) => key.replace(/[^A-Za-z0-9]/g, "").toLowerCase()),
);

function normaliseKey(key: string): string {
  return key.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertJson(value: unknown, path: string): asserts value is AppsJson {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return;
    throw new Error(`${path} must be finite JSON`);
  }
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      assertJson(entry, `${path}[${index}]`);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) assertJson(entry, `${path}.${key}`);
    return;
  }
  throw new Error(`${path} must be JSON`);
}

function identity(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(identity).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${identity(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export type AppsJsonSchemaNode = {
  type: "object" | "string" | "integer" | "boolean" | "array";
  properties?: Record<string, AppsJsonSchemaNode>;
  required?: string[];
  additionalProperties?: false;
  items?: AppsJsonSchemaNode;
  enum?: AppsJson[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
};

const SCHEMA_KEYS: Record<AppsJsonSchemaNode["type"], readonly string[]> = {
  object: ["type", "properties", "required", "additionalProperties", "enum"],
  string: ["type", "enum", "minLength", "maxLength"],
  integer: ["type", "enum", "minimum", "maximum"],
  boolean: ["type", "enum"],
  array: ["type", "items", "minItems", "maxItems", "enum"],
};

function valueMatchesType(value: AppsJson, type: AppsJsonSchemaNode["type"]): boolean {
  if (type === "object") return isRecord(value);
  if (type === "array") return Array.isArray(value);
  if (type === "string") return typeof value === "string";
  if (type === "boolean") return typeof value === "boolean";
  return Number.isSafeInteger(value);
}

export function validateAppsSchema(
  schema: unknown,
  path = "schema",
  reservedPropertyNames: ReadonlySet<string> = RESERVED,
): asserts schema is AppsJsonSchemaNode {
  if (!isRecord(schema) || typeof schema.type !== "string" || !(schema.type in SCHEMA_KEYS)) {
    throw new Error(`${path}.type is unsupported`);
  }
  const type = schema.type as AppsJsonSchemaNode["type"];
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYS[type].includes(key)) throw new Error(`${path}.${key} is unsupported`);
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0)
      throw new Error(`${path}.enum is invalid`);
    const values = new Set<string>();
    schema.enum.forEach((value, index) => {
      assertJson(value, `${path}.enum[${index}]`);
      if (!valueMatchesType(value, type)) throw new Error(`${path}.enum has wrong type`);
      if (values.has(identity(value))) throw new Error(`${path}.enum contains duplicates`);
      values.add(identity(value));
      assertReservedProperties(value, `${path}.enum[${index}]`, reservedPropertyNames);
    });
  }
  if (type === "object") {
    if (!isRecord(schema.properties) || schema.additionalProperties !== false) {
      throw new Error(`${path}.object requires properties and additionalProperties=false`);
    }
    if (schema.required !== undefined) {
      if (!Array.isArray(schema.required)) throw new Error(`${path}.required is invalid`);
      const names = new Set<string>();
      for (const name of schema.required) {
        if (typeof name !== "string" || !(name in schema.properties) || names.has(name)) {
          throw new Error(`${path}.required contains an unknown or duplicate field`);
        }
        names.add(name);
      }
    }
    for (const [name, child] of Object.entries(schema.properties)) {
      if (reservedPropertyNames.has(normaliseKey(name)))
        throw new Error(`${path}.${name} is reserved`);
      validateAppsSchema(child, `${path}.${name}`, reservedPropertyNames);
    }
  }
  if (type === "array") {
    if (schema.items === undefined) throw new Error(`${path}.items is required`);
    validateAppsSchema(schema.items, `${path}.items`, reservedPropertyNames);
  }
  const bounds = schema as AppsJsonSchemaNode & Record<string, unknown>;
  for (const key of ["minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems"]) {
    const value = bounds[key];
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    ) {
      throw new Error(`${path}.${key} is invalid`);
    }
  }
  if (
    typeof schema.minLength === "number" &&
    typeof schema.maxLength === "number" &&
    schema.minLength > schema.maxLength
  )
    throw new Error(`${path}.minLength exceeds maxLength`);
  if (
    typeof schema.minimum === "number" &&
    typeof schema.maximum === "number" &&
    schema.minimum > schema.maximum
  )
    throw new Error(`${path}.minimum exceeds maximum`);
  if (
    typeof schema.minItems === "number" &&
    typeof schema.maxItems === "number" &&
    schema.minItems > schema.maxItems
  )
    throw new Error(`${path}.minItems exceeds maxItems`);
}

function assertReservedProperties(
  value: AppsJson,
  path: string,
  reserved: ReadonlySet<string>,
): void {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      assertReservedProperties(entry, `${path}[${index}]`, reserved);
    }
  } else if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (reserved.has(normaliseKey(key))) throw new Error(`${path}.${key} is reserved`);
      assertReservedProperties(entry, `${path}.${key}`, reserved);
    }
  }
}

export function validateAppsValue(
  value: unknown,
  schema: AppsJsonSchemaNode,
  path = "value",
): asserts value is AppsJson {
  assertJson(value, path);
  if (!valueMatchesType(value, schema.type)) throw new Error(`${path} has the wrong type`);
  if (schema.enum && !schema.enum.some((entry) => identity(entry) === identity(value)))
    throw new Error(`${path} is not in enum`);
  if (schema.type === "object") {
    const record = value as Record<string, AppsJson>;
    for (const name of schema.required ?? [])
      if (!(name in record)) throw new Error(`${path}.${name} is required`);
    for (const [name, entry] of Object.entries(record)) {
      const child = schema.properties?.[name];
      if (!child) throw new Error(`${path}.${name} is undeclared`);
      validateAppsValue(entry, child, `${path}.${name}`);
    }
  } else if (schema.type === "array") {
    const entries = value as AppsJson[];
    if (schema.minItems !== undefined && entries.length < schema.minItems)
      throw new Error(`${path} has too few items`);
    if (schema.maxItems !== undefined && entries.length > schema.maxItems)
      throw new Error(`${path} has too many items`);
    const items = schema.items;
    if (!items) throw new Error(`${path}.items is required`);
    for (const [index, entry] of entries.entries()) {
      validateAppsValue(entry, items, `${path}[${index}]`);
    }
  } else if (schema.type === "string") {
    const length = [...(value as string)].length;
    if (schema.minLength !== undefined && length < schema.minLength)
      throw new Error(`${path} is too short`);
    if (schema.maxLength !== undefined && length > schema.maxLength)
      throw new Error(`${path} is too long`);
  } else if (schema.type === "integer") {
    const number = value as number;
    if (schema.minimum !== undefined && number < schema.minimum)
      throw new Error(`${path} is below minimum`);
    if (schema.maximum !== undefined && number > schema.maximum)
      throw new Error(`${path} is above maximum`);
  }
}
