export const MAX_ARCHIVE_CHUNK_BYTES = 512 * 1024;
export const MAX_ARCHIVE_CHUNK_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_ARCHIVE_MANIFEST_BODY_BYTES = 8 * 1024 * 1024;

export const MAX_ARCHIVE_PART_CHUNKS = 1_024;
export const MAX_ARCHIVE_PART_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_SNAPSHOT_CHUNKS = 4_096;
export const MAX_ARCHIVE_SNAPSHOT_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_RETENTION_SNAPSHOTS = 100;
export const MAX_ARCHIVE_TENANT_BYTES = 2 * 1024 * 1024 * 1024;

export const DEFAULT_ARCHIVE_RETENTION_SNAPSHOTS = 30;
export const DEFAULT_ARCHIVE_RETENTION_BYTES = 2 * 1024 * 1024 * 1024;

export interface ArchiveLimits {
  readonly maxChunkBytes: number;
  readonly maxPartChunks: number;
  readonly maxPartBytes: number;
  readonly maxSnapshotChunks: number;
  readonly maxSnapshotBytes: number;
  readonly maxTenantBytes: number;
  readonly retentionCount: number;
  readonly retentionBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxChunkBytes: MAX_ARCHIVE_CHUNK_BYTES,
  maxPartChunks: MAX_ARCHIVE_PART_CHUNKS,
  maxPartBytes: 64 * 1024 * 1024,
  maxSnapshotChunks: MAX_ARCHIVE_SNAPSHOT_CHUNKS,
  maxSnapshotBytes: 128 * 1024 * 1024,
  maxTenantBytes: MAX_ARCHIVE_TENANT_BYTES,
  retentionCount: DEFAULT_ARCHIVE_RETENTION_SNAPSHOTS,
  retentionBytes: DEFAULT_ARCHIVE_RETENTION_BYTES,
};

export function resolveArchiveLimits(overrides: Partial<ArchiveLimits> = {}): ArchiveLimits {
  const maxTenantBytes = overrides.maxTenantBytes ?? DEFAULT_ARCHIVE_LIMITS.maxTenantBytes;
  const limits: ArchiveLimits = {
    ...DEFAULT_ARCHIVE_LIMITS,
    ...overrides,
    maxTenantBytes,
    retentionBytes:
      overrides.retentionBytes ?? Math.min(DEFAULT_ARCHIVE_LIMITS.retentionBytes, maxTenantBytes),
  };
  validateArchiveLimits(limits);
  return limits;
}

export function validateArchiveLimits(limits: ArchiveLimits): void {
  const entries: ReadonlyArray<readonly [string, number]> = [
    ["maxChunkBytes", limits.maxChunkBytes],
    ["maxPartChunks", limits.maxPartChunks],
    ["maxPartBytes", limits.maxPartBytes],
    ["maxSnapshotChunks", limits.maxSnapshotChunks],
    ["maxSnapshotBytes", limits.maxSnapshotBytes],
    ["maxTenantBytes", limits.maxTenantBytes],
    ["retentionCount", limits.retentionCount],
    ["retentionBytes", limits.retentionBytes],
  ];
  for (const [name, value] of entries) {
    const allowZero = name === "retentionCount" || name === "retentionBytes";
    if (!Number.isSafeInteger(value) || (!allowZero && value <= 0) || (allowZero && value < 0))
      throw new Error(`Archive ${name} 必须是${allowZero ? "非负" : "正"}整数`);
  }
  if (limits.maxChunkBytes > MAX_ARCHIVE_CHUNK_BYTES)
    throw new Error(`Archive maxChunkBytes 不能超过 ${MAX_ARCHIVE_CHUNK_BYTES} 字节`);
  if (limits.maxPartChunks > MAX_ARCHIVE_PART_CHUNKS)
    throw new Error(`Archive maxPartChunks 不能超过 ${MAX_ARCHIVE_PART_CHUNKS}`);
  if (limits.maxPartBytes > MAX_ARCHIVE_PART_BYTES)
    throw new Error(`Archive maxPartBytes 不能超过 ${MAX_ARCHIVE_PART_BYTES} 字节`);
  if (limits.maxSnapshotChunks > MAX_ARCHIVE_SNAPSHOT_CHUNKS)
    throw new Error(`Archive maxSnapshotChunks 不能超过 ${MAX_ARCHIVE_SNAPSHOT_CHUNKS}`);
  if (limits.maxSnapshotBytes > MAX_ARCHIVE_SNAPSHOT_BYTES)
    throw new Error(`Archive maxSnapshotBytes 不能超过 ${MAX_ARCHIVE_SNAPSHOT_BYTES} 字节`);
  if (limits.maxTenantBytes > MAX_ARCHIVE_TENANT_BYTES)
    throw new Error(`Archive maxTenantBytes 不能超过 ${MAX_ARCHIVE_TENANT_BYTES} 字节`);
  if (limits.retentionCount > MAX_ARCHIVE_RETENTION_SNAPSHOTS)
    throw new Error(`Archive retentionCount 不能超过 ${MAX_ARCHIVE_RETENTION_SNAPSHOTS}`);
  if (limits.retentionBytes > limits.maxTenantBytes)
    throw new Error("Archive retentionBytes 不能超过 maxTenantBytes");
  if (limits.maxPartChunks > limits.maxSnapshotChunks)
    throw new Error("Archive maxPartChunks 不能超过 maxSnapshotChunks");
  if (limits.maxPartBytes > limits.maxSnapshotBytes)
    throw new Error("Archive maxPartBytes 不能超过 maxSnapshotBytes");
  if (limits.maxChunkBytes > limits.maxPartBytes)
    throw new Error("Archive 单 chunk 上限不能超过 part 上限");
}
