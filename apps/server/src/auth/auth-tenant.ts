import crypto from "node:crypto";
import fs from "node:fs";
import type { ServerConfig } from "../config/config.js";

export interface AuthUser {
  readonly username: string;
  readonly password?: string;
  readonly token?: string;
}

export interface AuthConfig {
  readonly users: readonly AuthUser[];
  readonly multiUser: boolean;
}

export interface Authenticator {
  readonly config: AuthConfig;
  authenticate(authorization: string | undefined): AuthUser | null;
}

function allowsUnauthenticatedHost(host: string): boolean {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "::1" || normalized === "127.0.0.1";
}

export function parseAuthUsers(raw: string): AuthUser[] {
  const value = raw.trim();
  if (!value) return [];
  const users: AuthUser[] = [];
  const usernames = new Set<string>();
  const tokens = new Set<string>();
  let recordIndex = 0;
  for (const rawLine of value.split(/[\r\n,]+/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = recordIndex++;
    const fields = line.split("|");
    const [username, password, token] = fields;
    if (fields.length !== 3 || !username || !password || !token) {
      throw new Error(`鉴权用户配置第 ${index + 1} 条格式错误，应为 username|password|token`);
    }
    if (/[\r\n:|]/.test(username) || /[\r\n|]/.test(password) || /[\r\n|\s]/.test(token)) {
      throw new Error(`鉴权用户配置第 ${index + 1} 条包含无效用户名、密码或 Token`);
    }
    if (usernames.has(username)) throw new Error(`鉴权用户配置存在重复用户名：${username}`);
    if (tokens.has(token)) throw new Error("鉴权用户配置存在重复 Token");
    usernames.add(username);
    tokens.add(token);
    users.push({ username, password, token });
  }
  return users;
}

export function loadAuthConfig(config: ServerConfig): AuthConfig {
  let users: AuthUser[];
  if (config.authFileExplicit) {
    if (!fs.existsSync(config.authFile)) throw new Error(`鉴权文件不存在：${config.authFile}`);
    users = parseAuthUsers(fs.readFileSync(config.authFile, "utf8"));
    if (users.length === 0) throw new Error("鉴权文件必须包含至少一个用户");
  } else if (config.authUsersRaw.trim()) {
    users = parseAuthUsers(config.authUsersRaw);
  } else if (fs.existsSync(config.authFile)) {
    users = parseAuthUsers(fs.readFileSync(config.authFile, "utf8"));
  } else {
    users = [];
  }

  if (users.length > 0) return { users, multiUser: true };
  if (Boolean(config.authUsername) !== Boolean(config.authPassword)) {
    throw new Error("WA_AUTH_USERNAME 与 WA_AUTH_PASSWORD 必须同时配置");
  }
  if (config.authToken || config.authUsername) {
    return {
      users: [
        {
          username: "default",
          ...(config.authToken ? { token: config.authToken } : {}),
          ...(config.authUsername
            ? { password: `${config.authUsername}\0${config.authPassword}` }
            : {}),
        },
      ],
      multiUser: false,
    };
  }
  if (!allowsUnauthenticatedHost(config.host)) {
    throw new Error("未配置鉴权时只能监听 localhost、127.0.0.1 或 ::1；远程监听必须配置鉴权");
  }
  return { users: [{ username: "default" }], multiUser: false };
}

function secureEqual(actual: string, expected: string): boolean {
  const actualHash = crypto.createHash("sha256").update(actual, "utf8").digest();
  const expectedHash = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

function parseBasic(header: string): { username: string; password: string } | null {
  try {
    const decoded = Buffer.from(header.replace(/^Basic\s+/i, ""), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) return null;
    return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) };
  } catch {
    return null;
  }
}

export function createAuthenticator(config: AuthConfig): Authenticator {
  const authenticationRequired =
    config.multiUser || config.users.some((user) => user.password || user.token);
  return {
    config,
    authenticate(authorization) {
      if (!authenticationRequired) return config.users[0] ?? { username: "default" };
      const header = authorization ?? "";
      if (/^Bearer\s+/i.test(header)) {
        const token = header.replace(/^Bearer\s+/i, "");
        return config.users.find((user) => user.token && secureEqual(token, user.token)) ?? null;
      }
      if (/^Basic\s+/i.test(header)) {
        const credentials = parseBasic(header);
        if (!credentials) return null;
        if (config.multiUser) {
          let matched: AuthUser | null = null;
          for (const candidate of config.users) {
            const nameMatch = secureEqual(credentials.username, candidate.username);
            const passMatch = candidate.password
              ? secureEqual(credentials.password, candidate.password)
              : false;
            if (nameMatch && passMatch) matched = candidate;
          }
          return matched;
        }
        const user = config.users[0];
        if (!user?.password) return null;
        const separator = user.password.indexOf("\0");
        return secureEqual(credentials.username, user.password.slice(0, separator)) &&
          secureEqual(credentials.password, user.password.slice(separator + 1))
          ? user
          : null;
      }
      return null;
    },
  };
}
