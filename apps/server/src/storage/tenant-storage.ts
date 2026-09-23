import crypto from "node:crypto";
import path from "node:path";
import type { AuthUser } from "../auth/auth-tenant.js";

export interface TenantStoragePaths {
  readonly base: string;
  readonly files: string;
  readonly remoteControl: string;
  readonly remoteTasks: string;
  readonly agentHome: string;
  readonly serverWorkspace: string;
}

function sanitizeSegment(value: string): string {
  return (
    Array.from(value, (character) =>
      character.charCodeAt(0) <= 31 || '\\/:*?"<>|'.includes(character) ? "_" : character,
    )
      .join("")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "default"
  );
}

export function userStorageSegment(username: string): string {
  const readable = sanitizeSegment(username).slice(0, 48);
  const hash = crypto.createHash("sha256").update(username, "utf8").digest("hex").slice(0, 12);
  return `${readable}--${hash}`;
}

export function storagePaths(
  root: string,
  authUser: AuthUser,
  multiUser: boolean,
): TenantStoragePaths {
  const dataDir = path.join(root, "web-assist-data");
  const base = multiUser
    ? path.join(dataDir, "users", userStorageSegment(authUser.username))
    : dataDir;
  return {
    base,
    files: multiUser ? path.join(base, "files") : root,
    remoteControl: path.join(base, "remote-control"),
    remoteTasks: path.join(base, "remote-control", "tasks"),
    agentHome: path.join(base, "agent-home"),
    serverWorkspace: path.join(base, "server-workspace"),
  };
}
