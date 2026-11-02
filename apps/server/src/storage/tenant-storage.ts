import crypto from "node:crypto";
import path from "node:path";
import type { AuthUser } from "../auth/auth-tenant.js";

export interface TenantStoragePaths {
  readonly base: string;
  readonly files: string;
  readonly remoteControl: string;
  readonly remoteTasks: string;
  /**
   * @deprecated 无消费者：VPS 默认 cwd 与 HOME 都是 serverWorkspace（bwrap 内 /workspace）。
   * 保留字段只为与上游 storagePaths 形状一致（见 docs/upstream-source-ledger.json）；
   * 不要再往这里落任何 Agent 产物，否则会产生读者以为存在、实际没人读的目录。
   */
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
