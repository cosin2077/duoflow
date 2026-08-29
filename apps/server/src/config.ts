import { readFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

export interface AuthUser {
  username: string;
  password: string;
  token: string;
}

export interface ServerConfig {
  host: string;
  port: number;
  root: string;
  authFile: string;
  authUsers: AuthUser[];
}

const EnvironmentSchema = z
  .object({
    HOST: z.string().trim().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(8_787),
    ROOT: z.string().trim().min(1).default(process.cwd()),
    WA_AUTH_USERS: z.string().optional(),
    WA_AUTH_FILE: z.string().optional(),
    WA_AUTH_TOKEN: z.string().optional(),
    WA_AUTH_USERNAME: z.string().optional(),
    WA_AUTH_PASSWORD: z.string().optional(),
  })
  .passthrough();

export function parseAuthUsers(raw: string): AuthUser[] {
  const users: AuthUser[] = [];
  const usernames = new Set<string>();
  const tokens = new Set<string>();
  for (const rawLine of raw.split(/[\r\n,]+/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const fields = line.split("|");
    if (fields.length !== 3 || fields.some((field) => field.length === 0)) {
      throw new Error("鉴权用户格式错误，应为 username|password|token");
    }
    const [username, password, token] = fields as [string, string, string];
    if (/[\r\n:|]/u.test(username) || /[\r\n|]/u.test(password) || /[\r\n|\s]/u.test(token)) {
      throw new Error("鉴权用户包含无效用户名、密码或 Token");
    }
    if (usernames.has(username)) throw new Error(`鉴权用户存在重复用户名: ${username}`);
    if (tokens.has(token)) throw new Error("鉴权用户存在重复 Token");
    usernames.add(username);
    tokens.add(token);
    users.push({ username, password, token });
  }
  return users;
}

async function readUsersFile(file: string, required: boolean): Promise<AuthUser[]> {
  try {
    return parseAuthUsers(await readFile(file, "utf8"));
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      if (required) throw new Error("鉴权文件不存在");
      return [];
    }
    throw error;
  }
}

export async function resolveServerConfig(
  input: NodeJS.ProcessEnv = process.env,
): Promise<ServerConfig> {
  const environment = EnvironmentSchema.parse(input);
  const root = path.resolve(environment.ROOT);
  const explicitAuthFile = Boolean(environment.WA_AUTH_FILE?.trim());
  const authFile = path.resolve(
    environment.WA_AUTH_FILE?.trim() || path.join(root, "wa_auth_users.env"),
  );
  let authUsers = explicitAuthFile
    ? await readUsersFile(authFile, true)
    : environment.WA_AUTH_USERS?.trim()
      ? parseAuthUsers(environment.WA_AUTH_USERS)
      : await readUsersFile(authFile, false);
  if (explicitAuthFile && authUsers.length === 0) {
    throw new Error("鉴权文件必须包含至少一个用户");
  }
  if (authUsers.length === 0) {
    const username = environment.WA_AUTH_USERNAME?.trim() || "default";
    const password = environment.WA_AUTH_PASSWORD ?? "";
    const token = environment.WA_AUTH_TOKEN?.trim() ?? "";
    const basicConfigured = Boolean(environment.WA_AUTH_USERNAME || environment.WA_AUTH_PASSWORD);
    if (basicConfigured && (!environment.WA_AUTH_USERNAME || !environment.WA_AUTH_PASSWORD)) {
      throw new Error("WA_AUTH_USERNAME 与 WA_AUTH_PASSWORD 必须同时配置");
    }
    if (!token && !basicConfigured) throw new Error("必须配置 Server 鉴权");
    authUsers = [{ username, password, token }];
  }
  return {
    host: environment.HOST,
    port: environment.PORT,
    root,
    authFile,
    authUsers,
  };
}
