import { type AppsJson, type AppsStorageArea, appsUtf8Bytes } from "@web-assist/contracts";

import type { AppsOperationRecord } from "./registry";

const PREFIX = "wa_apps:v1:operation:";
const MAX_RECORD_BYTES = 8 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;
const MAX_RECORDS = 200;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

const TERMINAL = new Set<AppsOperationRecord["state"]>(["succeeded", "failed", "cancelled"]);
const TRANSITIONS: Record<
  AppsOperationRecord["state"],
  ReadonlySet<AppsOperationRecord["state"]>
> = {
  prepared: new Set(["awaiting_approval", "running", "failed", "cancelled"]),
  awaiting_approval: new Set(["running", "failed", "cancelled"]),
  running: new Set(["succeeded", "failed", "cancelled", "needs_verification"]),
  succeeded: new Set(),
  failed: new Set(),
  cancelled: new Set(),
  needs_verification: new Set(["succeeded", "failed", "cancelled"]),
};

const SENSITIVE = new Set(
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
  ].map((key) => key.replace(/[^A-Za-z0-9]/gu, "").toLowerCase()),
);

function error(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

function clone<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}

function rejectSensitive(value: unknown, path = "value"): void {
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      rejectSensitive(entry, `${path}[${index}]`);
    }
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE.has(key.replace(/[^A-Za-z0-9]/gu, "").toLowerCase()))
      throw error("sensitive_data", `${path}.${key} 不能写入 Apps 操作日志`);
    rejectSensitive(child, `${path}.${key}`);
  }
}

function recordKey(id: string): string {
  return `${PREFIX}${id}`;
}

export interface AppsJournalClock {
  now?(): number;
}

export interface AppsJournalPatch {
  state?: AppsOperationRecord["state"];
  dispatched?: boolean;
  reconcileData?: AppsJson;
  result?: AppsJson | null;
  updatedAt?: number;
}

export class AppsOperationJournal {
  private readonly now: () => number;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: AppsStorageArea,
    private readonly ownerId: string,
    clock: AppsJournalClock = {},
  ) {
    this.now = clock.now ?? (() => Date.now());
  }

  async begin(record: AppsOperationRecord): Promise<void> {
    return this.withLock(async () => {
      const current = await this.get(record.id);
      if (current) throw error("duplicate_operation", "Apps operation already exists");
      rejectSensitive(record.reconcileData);
      if (record.result !== null) rejectSensitive(record.result);
      const normalized = clone({ ...record, reconcileData: clone(record.reconcileData) });
      this.assertRecordSize(normalized);
      const records = await this.readAll();
      const retained = this.prune(records, this.now(), appsUtf8Bytes(normalized));
      if (retained.length >= MAX_RECORDS)
        throw error("quota_exceeded", "Apps operation journal has no available slot");
      const total =
        retained.reduce((sum, item) => sum + appsUtf8Bytes(item), 0) + appsUtf8Bytes(normalized);
      if (total > MAX_TOTAL_BYTES)
        throw error("quota_exceeded", "Apps operation journal exceeds its byte cap");
      const retainedIds = new Set(retained.map((item) => item.id));
      await Promise.all(
        records
          .filter((item) => !retainedIds.has(item.id))
          .map((item) => this.storage.remove(recordKey(item.id))),
      );
      await this.storage.set(recordKey(normalized.id), normalized);
    });
  }

  async mark(
    id: string,
    patch: AppsJournalPatch,
    options: { ownerId?: string } = {},
  ): Promise<AppsOperationRecord> {
    return this.withLock(async () => {
      const current = await this.get(id);
      if (!current) throw error("operation_missing", "Apps operation does not exist");
      if (options.ownerId !== undefined && options.ownerId !== current.ownerId)
        throw error("operation_owner", "Apps operation owner mismatch");
      if (
        patch.state !== undefined &&
        patch.state !== current.state &&
        !TRANSITIONS[current.state].has(patch.state)
      )
        throw error("invalid_transition", "Apps operation state transition is invalid");
      if (patch.reconcileData !== undefined) rejectSensitive(patch.reconcileData);
      if (patch.result !== undefined && patch.result !== null) rejectSensitive(patch.result);
      const next = clone({
        ...current,
        ...patch,
        ...(patch.updatedAt === undefined ? { updatedAt: this.now() } : {}),
      });
      this.assertRecordSize(next);
      const records = await this.readAll();
      const total = records.reduce(
        (sum, item) => (item.id === id ? sum + appsUtf8Bytes(next) : sum + appsUtf8Bytes(item)),
        0,
      );
      if (total > MAX_TOTAL_BYTES)
        throw error("quota_exceeded", "Apps operation journal exceeds its byte cap");
      await this.storage.set(recordKey(id), next);
      return next;
    });
  }

  async get(id: string): Promise<AppsOperationRecord | null> {
    const value = await this.storage.get<AppsOperationRecord>(recordKey(id));
    return value === undefined ? null : clone(value);
  }

  async list(options: { connectionId?: string } = {}): Promise<AppsOperationRecord[]> {
    const records = await this.readAll();
    return records
      .filter(
        (record) =>
          options.connectionId === undefined || record.connectionId === options.connectionId,
      )
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
      .map(clone);
  }

  private async readAll(): Promise<AppsOperationRecord[]> {
    const keys = await this.storage.keys(PREFIX);
    const values = await Promise.all(keys.map((key) => this.storage.get<AppsOperationRecord>(key)));
    return values.filter((value): value is AppsOperationRecord => value !== undefined).map(clone);
  }

  private prune(
    records: AppsOperationRecord[],
    timestamp: number,
    incomingBytes: number,
  ): AppsOperationRecord[] {
    const sorted = [...records].sort((left, right) => left.updatedAt - right.updatedAt);
    const retained = sorted.filter(
      (record) => !(TERMINAL.has(record.state) && timestamp - record.updatedAt >= RETENTION_MS),
    );
    while (
      retained.length >= MAX_RECORDS ||
      retained.reduce((sum, item) => sum + appsUtf8Bytes(item), incomingBytes) > MAX_TOTAL_BYTES
    ) {
      const index = retained.findIndex((record) => TERMINAL.has(record.state));
      if (index === -1) break;
      retained.splice(index, 1);
    }
    return retained;
  }

  private assertRecordSize(record: AppsOperationRecord): void {
    if (appsUtf8Bytes(record) > MAX_RECORD_BYTES)
      throw error("too_large", "Apps operation record exceeds its byte cap");
  }

  private withLock<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation, operation);
    this.pending = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

export const APPS_OPERATION_PREFIX = PREFIX;
