import crypto from "node:crypto";
import type { AuthUser } from "../auth/auth-tenant.js";
import { AppError } from "../shared/errors.js";

export const VPS_APPROVAL_TTL_MS = 120_000;

export type VpsApprovalRisk = "low" | "medium" | "high";
export type VpsApprovalStatus =
  | "created"
  | "approved"
  | "running"
  | "completed"
  | "failed"
  | "denied"
  | "expired";

export interface VpsApprovalPublic {
  readonly id: string;
  readonly commandPreview: string;
  readonly cwdPreview: string;
  readonly risk: VpsApprovalRisk;
  readonly reason: string;
  readonly commandHash: string;
  readonly expiresAt: number;
}

export interface VpsApprovalExecution extends VpsApprovalPublic {
  readonly command: string;
  readonly cwd: string;
}

export type VpsApprovalFailureCode =
  | "approval_not_found"
  | "approval_expired"
  | "approval_consumed"
  | "approval_hash_mismatch";

export interface VpsApprovalFailure {
  readonly ok: false;
  readonly code: VpsApprovalFailureCode;
  readonly error: string;
}

export type VpsApprovalDecision =
  | { readonly ok: true; readonly execution: VpsApprovalExecution }
  | VpsApprovalFailure;

interface VpsApprovalRecord extends VpsApprovalExecution {
  readonly username: string;
  readonly createdAt: number;
  updatedAt: number;
  status: VpsApprovalStatus;
}

interface VpsApprovalInput {
  readonly command: string;
  readonly cwd: string;
  readonly risk: VpsApprovalRisk;
  readonly reason: string;
}

interface VpsApprovalStoreOptions {
  readonly ttlMs?: number;
  readonly retentionMs?: number;
  readonly maxRecords?: number;
  readonly now?: () => number;
  readonly randomBytes?: (size: number) => Buffer;
}

export interface VpsApprovalStore {
  create(user: AuthUser, input: VpsApprovalInput): VpsApprovalPublic;
  getForUser(user: AuthUser, id: string): VpsApprovalPublic | null;
  approveForUser(user: AuthUser, id: string, commandHash: string): VpsApprovalDecision;
  denyForUser(
    user: AuthUser,
    id: string,
  ): { readonly ok: true; readonly denied: true } | VpsApprovalFailure;
  markRunningForUser(user: AuthUser, id: string): { readonly ok: true } | VpsApprovalFailure;
  markFinishedForUser(
    user: AuthUser,
    id: string,
    status: "completed" | "failed",
  ): { readonly ok: true } | VpsApprovalFailure;
}

export function approvalCommandHash(command: string, cwd: string): string {
  return `sha256:${crypto.createHash("sha256").update(`${command}\0${cwd}`, "utf8").digest("hex")}`;
}

export function redactApprovalText(value: string, maxLength: number): string {
  const redacted = String(value)
    .replace(/(https?:\/\/)([^\s/@]+(?::[^\s/@]*)?@)/gi, "$1***@")
    .replace(
      /(^|[?&\s])((?:token|access_token|refresh_token|password|passwd|secret|api[_-]?key|authorization|cookie))\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s;&|]+)/gi,
      "$1$2=***",
    )
    .replace(
      /(--(?:token|access[-_]?token|refresh[-_]?token|password|passwd|secret|api[-_]?key|authorization|cookie)(?:=|\s+))(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^"'`\s;&|]+)/gi,
      "$1***",
    )
    .replace(
      /\b((?:AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|API_KEY|AUTHORIZATION|COOKIE|PASSWORD|SECRET))\s*=\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^"'`\s;&|]+)/gi,
      "$1=***",
    )
    .replace(
      /\b((?:authorization|proxy-authorization)\s*:\s*)(["']?)Bearer\s+[A-Za-z0-9._~+/=-]+\2/gi,
      "$1$2Bearer ***$2",
    )
    .replace(
      /\b((?:authorization|proxy-authorization)\s*:\s*)(["']?)(?!Bearer\b)[^"'`,\s}]+\2/gi,
      "$1$2***$2",
    )
    .replace(
      /(["'])([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[-_]?key|cookie)[A-Za-z0-9_.-]*)\1\s*:\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi,
      "$1$2$1: $1***$1",
    )
    .replace(
      /\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[-_]?key|cookie)[A-Za-z0-9_.-]*)\s*:\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^"'`,\s}]+)/gi,
      "$1: ***",
    )
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***");
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted;
}

function failure(code: VpsApprovalFailureCode, error: string): VpsApprovalFailure {
  return { ok: false, code, error };
}

export function createVpsApprovalStore(options: VpsApprovalStoreOptions = {}): VpsApprovalStore {
  const ttlMs =
    Number.isFinite(options.ttlMs) && Number(options.ttlMs) > 0
      ? Number(options.ttlMs)
      : VPS_APPROVAL_TTL_MS;
  const retentionMs =
    Number.isFinite(options.retentionMs) && Number(options.retentionMs) > 0
      ? Number(options.retentionMs)
      : ttlMs * 2;
  const maxRecords =
    Number.isFinite(options.maxRecords) && Number(options.maxRecords) > 0
      ? Math.floor(Number(options.maxRecords))
      : 1000;
  const now = options.now ?? Date.now;
  const randomBytes = options.randomBytes ?? crypto.randomBytes;
  const records = new Map<string, VpsApprovalRecord>();

  const expireIfNeeded = (record: VpsApprovalRecord): void => {
    const current = now();
    if (record.status === "created" && record.expiresAt <= current) {
      record.status = "expired";
      record.updatedAt = current;
    }
  };

  const prune = (reserveSlot = false): void => {
    const current = now();
    for (const [id, record] of records) {
      expireIfNeeded(record);
      if (
        ["denied", "expired", "completed", "failed"].includes(record.status) &&
        record.updatedAt + retentionMs <= current
      ) {
        records.delete(id);
      }
    }
    if (!reserveSlot || records.size < maxRecords) return;
    const evictable = [...records.values()]
      .filter((record) => !["approved", "running"].includes(record.status))
      .sort((a, b) => a.updatedAt - b.updatedAt);
    while (records.size >= maxRecords && evictable.length) {
      const candidate = evictable.shift();
      if (candidate) records.delete(candidate.id);
    }
  };

  const getRecord = (user: AuthUser, id: string): VpsApprovalRecord | VpsApprovalFailure => {
    const record = records.get(id);
    if (!record || record.username !== user.username)
      return failure("approval_not_found", "审批不存在或不属于当前用户");
    expireIfNeeded(record);
    if (record.status === "expired") return failure("approval_expired", "审批已过期，命令未执行");
    if (record.status !== "created")
      return failure("approval_consumed", "审批已处理，不能重复使用");
    return record;
  };

  return {
    create(user, input) {
      const createdAt = now();
      const id = `vpsap_${randomBytes(16).toString("hex")}`;
      const record: VpsApprovalRecord = {
        id,
        command: input.command,
        cwd: input.cwd,
        commandPreview: redactApprovalText(input.command, 400),
        cwdPreview: redactApprovalText(input.cwd, 200),
        risk: input.risk,
        reason: redactApprovalText(input.reason, 200),
        commandHash: approvalCommandHash(input.command, input.cwd),
        expiresAt: createdAt + ttlMs,
        username: user.username,
        createdAt,
        updatedAt: createdAt,
        status: "created",
      };
      prune(true);
      if (records.size >= maxRecords)
        throw new AppError(429, "VPS_APPROVAL_LIMIT", "VPS 审批记录已达容量上限");
      records.set(id, record);
      return publicApproval(record);
    },
    getForUser(user, id) {
      prune();
      const record = records.get(id);
      if (!record || record.username !== user.username) return null;
      expireIfNeeded(record);
      return record.status === "created" ? publicApproval(record) : null;
    },
    approveForUser(user, id, commandHash) {
      prune();
      const recordOrFailure = getRecord(user, id);
      if (isApprovalFailure(recordOrFailure)) return recordOrFailure;
      const record = recordOrFailure;
      if (record.commandHash !== commandHash)
        return failure("approval_hash_mismatch", "审批命令指纹不匹配，命令未执行");
      record.status = "approved";
      record.updatedAt = now();
      return {
        ok: true,
        execution: { ...publicApproval(record), command: record.command, cwd: record.cwd },
      };
    },
    denyForUser(user, id) {
      prune();
      const recordOrFailure = getRecord(user, id);
      if (isApprovalFailure(recordOrFailure)) return recordOrFailure;
      recordOrFailure.status = "denied";
      recordOrFailure.updatedAt = now();
      return { ok: true, denied: true };
    },
    markRunningForUser(user, id) {
      prune();
      const record = records.get(id);
      if (!record || record.username !== user.username)
        return failure("approval_not_found", "审批不存在或不属于当前用户");
      if (record.status !== "approved") return failure("approval_consumed", "审批不在可执行状态");
      record.status = "running";
      record.updatedAt = now();
      return { ok: true };
    },
    markFinishedForUser(user, id, status) {
      prune();
      const record = records.get(id);
      if (!record || record.username !== user.username)
        return failure("approval_not_found", "审批不存在或不属于当前用户");
      if (record.status !== "running") return failure("approval_consumed", "审批不在执行状态");
      record.status = status;
      record.updatedAt = now();
      return { ok: true };
    },
  };
}

function isApprovalFailure(
  value: VpsApprovalRecord | VpsApprovalFailure,
): value is VpsApprovalFailure {
  return "ok" in value;
}

function publicApproval(record: VpsApprovalRecord): VpsApprovalPublic {
  return {
    id: record.id,
    commandPreview: record.commandPreview,
    cwdPreview: record.cwdPreview,
    risk: record.risk,
    reason: record.reason,
    commandHash: record.commandHash,
    expiresAt: record.expiresAt,
  };
}
