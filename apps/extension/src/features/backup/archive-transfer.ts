import {
  type ArchiveChunkReader,
  type ArchiveManifest,
  ArchiveManifestSchema,
  type ArchiveManifestWithMetadata,
  type ArchiveReadOptions,
  archiveHash,
  validateArchiveBundle,
} from "./archive";

export interface ArchiveAdapter {
  hasChunks(hashes: string[], signal?: AbortSignal): Promise<string[]>;
  putChunk(hash: string, data: string, signal?: AbortSignal): Promise<void>;
  getChunk(hash: string, signal?: AbortSignal): Promise<unknown>;
  putSnapshot(manifest: ArchiveManifest, signal?: AbortSignal): Promise<void>;
  getSnapshot(id: string, options?: { signal?: AbortSignal; sourceId?: string }): Promise<unknown>;
  listSnapshots(
    cursor?: string | null,
    signal?: AbortSignal,
  ): Promise<{ snapshots: unknown[]; nextCursor: string | null }>;
}

export interface ArchiveBundleForUpload {
  manifest: ArchiveManifest;
  chunks: Map<string, string>;
}

const archiveUploadQueues = new Map<string, Promise<void>>();

export function serializeArchiveUpload<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (locks !== undefined) {
    return locks
      .request<Promise<T>>(`web-assist:archive-upload:${key}`, operation)
      .then((result) => result);
  }

  const previous = archiveUploadQueues.get(key) ?? Promise.resolve();
  const result = previous.then(operation, operation);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  archiveUploadQueues.set(key, settled);
  void settled.finally(() => {
    if (archiveUploadQueues.get(key) === settled) archiveUploadQueues.delete(key);
  });
  return result;
}

function throwIfAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted();
}

function uniqueReferences(manifest: ArchiveManifest): string[] {
  return [
    ...new Set(
      [
        ...manifest.globals.chunks,
        ...manifest.sites.flatMap(({ data, fileSystem }) => [
          ...data.chunks,
          ...(fileSystem === undefined
            ? []
            : [fileSystem.catalog, ...fileSystem.contents].flatMap((part) => part.chunks)),
        ]),
        ...(manifest.agentStorage?.chunks ?? []),
      ].map(({ hash }) => hash),
    ),
  ];
}

async function validateLocalChunks(
  manifest: ArchiveManifest,
  readChunk: ArchiveChunkReader,
  options: ArchiveReadOptions,
): Promise<void> {
  await validateArchiveBundle(manifest, readChunk, options);
}

export async function uploadArchive(
  adapter: ArchiveAdapter,
  rawManifest: unknown,
  readChunk: ArchiveChunkReader,
  options: ArchiveReadOptions & { beforePublish?: () => Promise<void> } = {},
): Promise<ArchiveManifest> {
  throwIfAborted(options.signal);
  const manifest = ArchiveManifestSchema.parse(rawManifest);
  await validateLocalChunks(manifest, readChunk, options);
  throwIfAborted(options.signal);
  const references = uniqueReferences(manifest);
  const missing = await adapter.hasChunks(references, options.signal);
  throwIfAborted(options.signal);
  if (
    !Array.isArray(missing) ||
    new Set(missing).size !== missing.length ||
    missing.some((hash) => !references.includes(hash))
  ) {
    throw new Error("归档服务缺块响应无效");
  }
  for (const hash of missing) {
    throwIfAborted(options.signal);
    const data = await readChunk(hash);
    throwIfAborted(options.signal);
    const reference = [
      ...manifest.globals.chunks,
      ...manifest.sites.flatMap(({ data: part, fileSystem }) => [
        ...part.chunks,
        ...(fileSystem === undefined
          ? []
          : [fileSystem.catalog, ...fileSystem.contents].flatMap((item) => item.chunks)),
      ]),
      ...(manifest.agentStorage?.chunks ?? []),
    ].find((ref) => ref.hash === hash);
    if (
      typeof data !== "string" ||
      reference === undefined ||
      new TextEncoder().encode(data).byteLength !== reference.bytes ||
      (await archiveHash(data)) !== hash
    ) {
      throw new Error("本地归档块缺失或完整性校验失败");
    }
    await adapter.putChunk(hash, data, options.signal);
    throwIfAborted(options.signal);
  }
  throwIfAborted(options.signal);
  await options.beforePublish?.();
  throwIfAborted(options.signal);
  await adapter.putSnapshot(manifest, options.signal);
  throwIfAborted(options.signal);
  return manifest;
}

export async function downloadArchive(
  adapter: ArchiveAdapter,
  id: string,
  options: ArchiveReadOptions = {},
): Promise<{ manifest: ArchiveManifest; chunks: Map<string, string> }> {
  throwIfAborted(options.signal);
  const manifest = ArchiveManifestSchema.parse(
    await adapter.getSnapshot(id, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.sourceId === undefined ? {} : { sourceId: options.sourceId }),
    }),
  );
  if (manifest.id !== id) throw new Error("归档快照 ID 不一致");
  const chunks = new Map<string, string>();
  const readChunk: ArchiveChunkReader = async (hash) => {
    if (chunks.has(hash)) return chunks.get(hash);
    const value = await adapter.getChunk(hash, options.signal);
    chunks.set(hash, typeof value === "string" ? value : "");
    return value;
  };
  await validateArchiveBundle(manifest, readChunk, options);
  throwIfAborted(options.signal);
  // validateArchiveBundle has read every referenced chunk; only return validated text.
  for (const hash of uniqueReferences(manifest)) {
    const value = chunks.get(hash);
    if (value === undefined) throw new Error("归档块读取不完整");
  }
  return { manifest, chunks };
}

export async function listArchiveSnapshots(
  adapter: ArchiveAdapter,
  signal?: AbortSignal,
): Promise<ArchiveManifest[]> {
  const snapshots: ArchiveManifest[] = [];
  let cursor: string | null = null;
  do {
    throwIfAborted(signal);
    const page = await adapter.listSnapshots(cursor, signal);
    if (!page || !Array.isArray(page.snapshots)) throw new Error("归档快照列表响应无效");
    snapshots.push(
      ...page.snapshots.map((value) => {
        const manifest = ArchiveManifestSchema.parse(value);
        if (
          value !== null &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          typeof (value as { sourceId?: unknown }).sourceId === "string"
        ) {
          return {
            ...manifest,
            sourceId: (value as { sourceId: string }).sourceId,
          } satisfies ArchiveManifestWithMetadata;
        }
        return manifest;
      }),
    );
    if (page.nextCursor !== null && typeof page.nextCursor !== "string")
      throw new Error("归档快照游标无效");
    if (cursor !== null && page.nextCursor === cursor) throw new Error("归档快照游标未前进");
    cursor = page.nextCursor;
  } while (cursor !== null);
  return snapshots;
}

function latestSnapshot(snapshots: readonly ArchiveManifest[]): ArchiveManifest | undefined {
  return [...snapshots].sort(
    (left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id),
  )[0];
}

export async function uploadArchiveAgainstLatest(
  adapter: ArchiveAdapter,
  build: () => Promise<ArchiveBundleForUpload>,
  options: ArchiveReadOptions = {},
): Promise<{ bundle: ArchiveBundleForUpload; manifest: ArchiveManifest }> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    throwIfAborted(options.signal);
    const baseline = latestSnapshot(await listArchiveSnapshots(adapter, options.signal));
    const baselineId = baseline?.id ?? "";
    const bundle = await build();
    if (baseline && bundle.manifest.createdAt <= baseline.createdAt) {
      bundle.manifest.createdAt = baseline.createdAt + 1;
    }
    try {
      const manifest = await uploadArchive(
        adapter,
        bundle.manifest,
        async (hash) => bundle.chunks.get(hash),
        {
          ...options,
          beforePublish: async () => {
            throwIfAborted(options.signal);
            const currentId =
              latestSnapshot(await listArchiveSnapshots(adapter, options.signal))?.id ?? "";
            throwIfAborted(options.signal);
            if (currentId !== baselineId) {
              throw Object.assign(new Error("归档目标已更新，正在重新生成快照"), {
                code: "ARCHIVE_SOURCE_CONFLICT",
              });
            }
          },
        },
      );
      return { bundle, manifest };
    } catch (error) {
      const conflict =
        error !== null &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ARCHIVE_SOURCE_CONFLICT";
      if (!conflict || attempt === 2) throw error;
    }
  }
  throw new Error("Archive 上传重试耗尽");
}
