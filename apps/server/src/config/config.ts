import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  DEFAULT_ARCHIVE_RETENTION_BYTES,
  DEFAULT_ARCHIVE_RETENTION_SNAPSHOTS,
  MAX_ARCHIVE_RETENTION_SNAPSHOTS,
  MAX_ARCHIVE_TENANT_BYTES,
} from "../shared/archive-limits.js";
import { errorMessage, isNodeError } from "../shared/errors.js";

export type Environment = Readonly<Record<string, string | undefined>>;

export interface ServerConfig {
  readonly port: number;
  readonly basePath: string;
  readonly rootApiAlias: boolean;
  readonly host: string;
  readonly root: string;
  readonly envFile: string;
  readonly authFile: string;
  readonly authFileExplicit: boolean;
  readonly authUsersRaw: string;
  readonly authToken: string;
  readonly metricsToken: string;
  readonly authUsername: string;
  readonly authPassword: string;
  readonly corsOrigins: readonly string[];
  readonly rateLimitMax: number;
  readonly rateLimitWindowMs: number;
  readonly trustProxy: boolean;
  readonly shutdownTimeoutMs: number;
  readonly storageQuotaBytes: number;
  readonly diskMinFreeBytes: number;
  readonly archiveRetentionSnapshots: number;
  readonly archiveRetentionBytes: number;
  readonly archiveMaxTenantBytes: number;
  readonly a2aOrigin?: string;
  readonly vpsEnabled: boolean;
  readonly llmApiBase: string;
  readonly llmApiKey: string;
  readonly llmJudgeModel: string;
  /** 托管 Google Drive OAuth BFF 配置；三项齐全时启用。 */
  readonly driveAuthUrl: string;
  readonly driveAuthApiKey: string;
  readonly driveAuthClientId: string;
  readonly help: boolean;
}

interface LoadConfigOptions {
  readonly projectDir?: string;
}

const portSchema = z.coerce.number().int().min(1).max(65_535);
const positiveInteger = z.coerce.number().int().positive();
const nonNegativeInteger = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const archiveRetentionSnapshotsSchema = z.coerce
  .number()
  .int()
  .nonnegative()
  .max(MAX_ARCHIVE_RETENTION_SNAPSHOTS);
const archiveBytesSchema = z.coerce.number().int().nonnegative().max(MAX_ARCHIVE_TENANT_BYTES);
const archiveTenantBytesSchema = z.coerce.number().int().positive().max(MAX_ARCHIVE_TENANT_BYTES);
const driveAuthUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (
        /^https?:$/.test(parsed.protocol) &&
        !parsed.username &&
        !parsed.password &&
        !parsed.search &&
        !parsed.hash
      );
    } catch {
      return false;
    }
  }, "必须是没有凭据、query 或 fragment 的 http(s) URL");
const driveAuthApiKeySchema = z.string().trim().min(1).max(4096);
const driveAuthClientIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "客户端 ID 格式无效");

function parseDotEnvValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(n|r|t|"|\\)/g, (_match, code: string) => {
      const escapes: Readonly<Record<string, string>> = {
        n: "\n",
        r: "\r",
        t: "\t",
        '"': '"',
        "\\": "\\",
      };
      return escapes[code] ?? code;
    });
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value.replace(/\s+#.*$/, "").trim();
}

export function parseDotEnv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  let multilineAuthUsers = false;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      values[match[1]] = parseDotEnvValue(match[2]);
      multilineAuthUsers =
        match[1] === "WA_AUTH_USERS" &&
        !(match[2].trim().startsWith('"') && match[2].trim().endsWith('"'));
      continue;
    }
    if (multilineAuthUsers && /^[^=|\s]+\|[^|\r\n]+\|[^|\s]+$/.test(trimmed)) {
      values.WA_AUTH_USERS = values.WA_AUTH_USERS ? `${values.WA_AUTH_USERS}\n${trimmed}` : trimmed;
    } else {
      multilineAuthUsers = false;
    }
  }
  return values;
}

function readDotEnv(filePath: string): Record<string, string> {
  try {
    return parseDotEnv(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return {};
    throw new Error(`读取 .env 失败：${filePath}（${errorMessage(error)}）`, { cause: error });
  }
}

function cliValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw new Error(`布尔配置只能是 true/false/1/0，收到：${value}`);
}

function parseInteger(schema: z.ZodType<number>, value: string, name: string): number {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`${name} 配置无效：${value}`);
  return result.data;
}

function parseDriveAuthValue(schema: z.ZodType<string>, value: string, name: string): string {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`${name} 配置无效`);
  return result.data;
}

// API 挂载根（不含 /api 后缀，与 userscript「Server 地址」约定一致：API_MOUNT = basePath + "/api"）。
// 纯切换：默认 /duoflow，旧路径 /remote/assist 不再存在。
function normalizeBasePath(value: string, name: string): string {
  const normalized = value.trim().replace(/\/+$/, "");
  if (
    !/^\/[a-zA-Z0-9._~-]+(?:\/[a-zA-Z0-9._~-]+)*$/.test(normalized) ||
    normalized.split("/").some((segment) => segment === "." || segment === "..") ||
    normalized.endsWith("/api")
  ) {
    throw new Error(`${name} 配置无效：应为以 / 开头的路径且不含 . 段与 /api 后缀，如 /duoflow`);
  }
  return normalized;
}

// server 根 = 向上逐级找第一个含 package.json 的目录。
// 不依赖 import.meta.url 的目录层级：dev 为 src/config、build 为 dist/config，两者层级不同，
// 用固定的 "../.." 会分别解析到 server 目录与仓库根，导致 dev/build 默认数据目录不一致。
function findServerRoot(): string {
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 4; depth += 1) {
    if (fs.existsSync(path.join(current, "package.json"))) return current;
    current = path.dirname(current);
  }
  // 定位 duoflow-server 根目录（含 package.json）
  // 改动这里的字符串会让 server/config/config 从“与上游一致”变成“偏离”，需要重新登记。
  // 这是内部报错里出现的旧目录名，不构成对外暴露，不必为了措辞改写。
  throw new Error("无法定位 duoflow-server 根目录（未找到 package.json）");
}

export function loadConfig(
  argv: readonly string[] = process.argv.slice(2),
  environment: Environment = process.env,
  options: LoadConfigOptions = {},
): ServerConfig {
  const projectDir = path.resolve(options.projectDir ?? findServerRoot());
  const envFile = path.resolve(
    cliValue(argv, "--env-file") ?? environment.WA_ENV_FILE ?? path.join(projectDir, ".env"),
  );
  const fileEnvironment = readDotEnv(envFile);
  const env = {
    ...fileEnvironment,
    ...Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== undefined)),
  };
  const root = path.resolve(cliValue(argv, "--root") ?? env.WA_ROOT ?? projectDir);
  const authFileArgument = cliValue(argv, "--auth-file");
  const authFileFromEnvironment = env.WA_AUTH_FILE?.trim() || undefined;
  const authFileExplicit = authFileArgument !== undefined || authFileFromEnvironment !== undefined;
  const authFile = path.resolve(
    authFileArgument ?? authFileFromEnvironment ?? path.join(root, "wa_auth_users.env"),
  );
  const portRaw = cliValue(argv, "--port") ?? env.WA_PORT ?? "8787";
  const basePath = normalizeBasePath(
    cliValue(argv, "--base-path") ?? (env.WA_BASE_PATH?.trim() || "/duoflow"),
    "WA_BASE_PATH",
  );
  const a2aOrigin = env.WA_A2A_ORIGIN?.trim();
  if (a2aOrigin) {
    const url = new URL(a2aOrigin);
    if (
      url.origin !== a2aOrigin ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    ) {
      throw new Error("WA_A2A_ORIGIN requires a canonical HTTPS origin (HTTP only on loopback)");
    }
  }
  const driveAuthUrlRaw = env.WA_DRIVE_AUTH_URL?.trim() || "";
  const driveAuthApiKeyRaw = env.WA_DRIVE_AUTH_API_KEY?.trim() || "";
  const driveAuthClientIdRaw = env.WA_DRIVE_AUTH_CLIENT_ID?.trim() || "";
  const driveAuthUrl = driveAuthUrlRaw
    ? parseDriveAuthValue(driveAuthUrlSchema, driveAuthUrlRaw, "WA_DRIVE_AUTH_URL")
    : "";
  const driveAuthApiKey = driveAuthApiKeyRaw
    ? parseDriveAuthValue(driveAuthApiKeySchema, driveAuthApiKeyRaw, "WA_DRIVE_AUTH_API_KEY")
    : "";
  const driveAuthClientId = driveAuthClientIdRaw
    ? parseDriveAuthValue(driveAuthClientIdSchema, driveAuthClientIdRaw, "WA_DRIVE_AUTH_CLIENT_ID")
    : "";
  const driveAuthConfiguredCount = [driveAuthUrl, driveAuthApiKey, driveAuthClientId].filter(
    Boolean,
  ).length;
  if (driveAuthConfiguredCount > 0 && driveAuthConfiguredCount < 3) {
    throw new Error(
      "托管 Drive OAuth 配置不完整：WA_DRIVE_AUTH_URL、WA_DRIVE_AUTH_API_KEY、WA_DRIVE_AUTH_CLIENT_ID 必须同时配置",
    );
  }
  if (driveAuthUrl && new URL(driveAuthUrl).protocol === "http:" && env.NODE_ENV === "production") {
    throw new Error("WA_DRIVE_AUTH_URL 配置无效：production 必须使用 HTTPS");
  }

  const archiveRetentionSnapshots = parseInteger(
    archiveRetentionSnapshotsSchema,
    env.WA_ARCHIVE_RETENTION_SNAPSHOTS ?? String(DEFAULT_ARCHIVE_RETENTION_SNAPSHOTS),
    "WA_ARCHIVE_RETENTION_SNAPSHOTS",
  );
  const archiveRetentionBytes = parseInteger(
    archiveBytesSchema,
    env.WA_ARCHIVE_RETENTION_BYTES ?? String(DEFAULT_ARCHIVE_RETENTION_BYTES),
    "WA_ARCHIVE_RETENTION_BYTES",
  );
  const archiveMaxTenantBytes = parseInteger(
    archiveTenantBytesSchema,
    env.WA_ARCHIVE_MAX_TENANT_BYTES ?? String(MAX_ARCHIVE_TENANT_BYTES),
    "WA_ARCHIVE_MAX_TENANT_BYTES",
  );
  if (archiveRetentionBytes > archiveMaxTenantBytes) {
    throw new Error("WA_ARCHIVE_RETENTION_BYTES 不能超过 WA_ARCHIVE_MAX_TENANT_BYTES");
  }

  return {
    port: parseInteger(portSchema, portRaw, "WA_PORT"),
    basePath,
    rootApiAlias: parseBoolean(env.WA_ROOT_API_ALIAS, false),
    host: env.WA_HOST?.trim() || "127.0.0.1",
    root,
    envFile,
    authFile,
    authFileExplicit,
    authUsersRaw: env.WA_AUTH_USERS ?? "",
    authToken: env.WA_AUTH_TOKEN ?? "",
    metricsToken: env.WA_METRICS_TOKEN?.trim() || "",
    authUsername: env.WA_AUTH_USERNAME ?? "",
    authPassword: env.WA_AUTH_PASSWORD ?? "",
    corsOrigins: (env.WA_CORS_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    rateLimitMax: parseInteger(
      positiveInteger,
      env.WA_RATE_LIMIT_MAX ?? "120",
      "WA_RATE_LIMIT_MAX",
    ),
    rateLimitWindowMs: parseInteger(
      positiveInteger,
      env.WA_RATE_LIMIT_WINDOW_MS ?? "60000",
      "WA_RATE_LIMIT_WINDOW_MS",
    ),
    trustProxy: parseBoolean(env.WA_TRUST_PROXY, false),
    shutdownTimeoutMs: parseInteger(
      positiveInteger,
      env.WA_SHUTDOWN_TIMEOUT_MS ?? "10000",
      "WA_SHUTDOWN_TIMEOUT_MS",
    ),
    storageQuotaBytes: parseInteger(
      nonNegativeInteger,
      env.WA_STORAGE_QUOTA_BYTES ?? "0",
      "WA_STORAGE_QUOTA_BYTES",
    ),
    diskMinFreeBytes: parseInteger(
      nonNegativeInteger,
      env.WA_DISK_MIN_FREE_BYTES ?? "268435456",
      "WA_DISK_MIN_FREE_BYTES",
    ),
    archiveRetentionSnapshots,
    archiveRetentionBytes,
    archiveMaxTenantBytes,
    // VPS 能力层：默认关；judge LLM 复用 .env 通用变量（LLM_JUDGE_MODEL 缺省回退 LLM_MODEL）
    ...(a2aOrigin ? { a2aOrigin } : {}),
    vpsEnabled: parseBoolean(env.WA_VPS_ENABLED, false),
    llmApiBase: env.LLM_API_BASE?.trim() || "",
    llmApiKey: env.LLM_API_KEY?.trim() || "",
    llmJudgeModel: env.LLM_JUDGE_MODEL?.trim() || env.LLM_MODEL?.trim() || "",
    driveAuthUrl,
    driveAuthApiKey,
    driveAuthClientId,
    help: argv.includes("--help"),
  };
}
