import type { DriveClient } from "../drive/client";
import { ArchiveManifestSchema, type ArchiveManifestWithMetadata, archiveHash } from "./archive";
import type { ArchiveAdapter } from "./archive-transfer";

// Keep the canonical names identical to the userscript so a Drive archive can
// move between runtimes. The old extension prefix remains readable for data
// created before the cross-runtime contract was fixed.
const CHUNK_PREFIX = "wa-archive-chunk-";
const SNAPSHOT_PREFIX = "wa-archive-snapshot-";
const LEGACY_CHUNK_PREFIX = "web-assist-archive-chunk-";
const LEGACY_SNAPSHOT_PREFIX = "web-assist-archive-snapshot-";
const SNAPSHOT_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
const CHUNK_RESPONSE_MAX_BYTES = 2 * 512 * 1024 + 4096;

function chunkName(hash: string): string {
  return `${CHUNK_PREFIX}${hash}.json`;
}

function snapshotName(id: string): string {
  return `${SNAPSHOT_PREFIX}${id}.json`;
}

function legacyChunkName(hash: string): string {
  return `${LEGACY_CHUNK_PREFIX}${hash}.json`;
}

function legacySnapshotName(id: string): string {
  return `${LEGACY_SNAPSHOT_PREFIX}${id}.json`;
}

function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeChunk(value: Uint8Array): string {
  const text = new TextDecoder().decode(value);
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as { data?: unknown }).data === "string"
    ) {
      return (parsed as { data: string }).data;
    }
  } catch {
    // Legacy extension chunks were stored as raw text.
  }
  return text;
}

export function createDriveArchiveAdapter(
  client: Pick<
    DriveClient,
    "listNamed" | "listPrefix" | "uploadNamed" | "downloadNamed" | "downloadFileId"
  >,
  clientId: string,
): ArchiveAdapter {
  return {
    async hasChunks(hashes) {
      const missing: string[] = [];
      for (const hash of hashes) {
        const canonical = await client.listNamed(clientId, chunkName(hash));
        const legacy =
          canonical.length === 0 ? await client.listNamed(clientId, legacyChunkName(hash)) : [];
        const files = canonical.length > 0 ? canonical : legacy;
        let valid = false;
        for (const file of files) {
          try {
            const data = decodeChunk(
              await client.downloadFileId(clientId, file.id, {
                maxBytes: CHUNK_RESPONSE_MAX_BYTES,
              }),
            );
            if ((await archiveHash(data)) === hash) {
              valid = true;
              break;
            }
          } catch {
            // A corrupt or temporarily unreadable copy is not usable for an upload.
          }
        }
        if (!valid) missing.push(hash);
      }
      return missing;
    },
    async putChunk(hash, data) {
      // The userscript stores chunk bodies in a small JSON envelope. This is
      // the canonical cross-runtime representation; reads still accept the
      // old raw-text extension format below.
      await client.uploadNamed(clientId, chunkName(hash), textBytes(JSON.stringify({ data })));
    },
    async getChunk(hash) {
      const canonical = await client.listNamed(clientId, chunkName(hash));
      const files =
        canonical.length > 0 ? canonical : await client.listNamed(clientId, legacyChunkName(hash));
      if (files.length === 0)
        return decodeChunk(
          await client.downloadNamed(clientId, chunkName(hash), {
            maxBytes: CHUNK_RESPONSE_MAX_BYTES,
          }),
        );
      let lastError: unknown;
      for (const file of files) {
        try {
          const data = decodeChunk(
            await client.downloadFileId(clientId, file.id, { maxBytes: CHUNK_RESPONSE_MAX_BYTES }),
          );
          if ((await archiveHash(data)) === hash) return data;
          lastError = new Error("Google Drive 归档块内容哈希不匹配");
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError instanceof Error ? lastError : new Error("Google Drive 归档块不可读");
    },
    async putSnapshot(manifest) {
      await client.uploadNamed(
        clientId,
        snapshotName(manifest.id),
        textBytes(JSON.stringify(manifest)),
      );
    },
    async getSnapshot(id, options = {}) {
      const data = options.sourceId
        ? await client.downloadFileId(clientId, options.sourceId, {
            maxBytes: SNAPSHOT_RESPONSE_MAX_BYTES,
          })
        : await (async () => {
            const canonical = await client.listNamed(clientId, snapshotName(id));
            if (canonical.length > 1) throw new Error("Google Drive 快照存在重复资源");
            if (canonical[0])
              return client.downloadFileId(clientId, canonical[0].id, {
                maxBytes: SNAPSHOT_RESPONSE_MAX_BYTES,
              });
            const legacy = await client.listNamed(clientId, legacySnapshotName(id));
            if (legacy.length > 1) throw new Error("Google Drive 快照存在重复资源");
            if (legacy[0])
              return client.downloadFileId(clientId, legacy[0].id, {
                maxBytes: SNAPSHOT_RESPONSE_MAX_BYTES,
              });
            return client.downloadNamed(clientId, snapshotName(id), {
              maxBytes: SNAPSHOT_RESPONSE_MAX_BYTES,
            });
          })();
      const manifest = ArchiveManifestSchema.parse(
        JSON.parse(new TextDecoder().decode(data)) as unknown,
      );
      if (manifest.id !== id) throw new Error("Drive 快照文件 ID 与内容不一致");
      return manifest;
    },
    async listSnapshots() {
      const files = [
        ...(await client.listPrefix(clientId, SNAPSHOT_PREFIX)),
        ...(await client.listPrefix(clientId, LEGACY_SNAPSHOT_PREFIX)),
      ].filter(
        (file, index, all) => all.findIndex((candidate) => candidate.id === file.id) === index,
      );
      const snapshots = [];
      for (const file of files) {
        const prefix = file.name.startsWith(SNAPSHOT_PREFIX)
          ? SNAPSHOT_PREFIX
          : file.name.startsWith(LEGACY_SNAPSHOT_PREFIX)
            ? LEGACY_SNAPSHOT_PREFIX
            : "";
        if (!prefix || !file.name.endsWith(".json")) continue;
        const id = file.name.slice(prefix.length, -5);
        if (!/^snapshot_[a-f0-9]{32}$/u.test(id)) continue;
        const manifest = ArchiveManifestSchema.parse(
          JSON.parse(
            new TextDecoder().decode(
              await client.downloadFileId(clientId, file.id, {
                maxBytes: SNAPSHOT_RESPONSE_MAX_BYTES,
              }),
            ),
          ) as unknown,
        );
        if (manifest.id !== id) throw new Error("Drive 快照文件名与内容不一致");
        const listed = manifest as ArchiveManifestWithMetadata;
        Object.defineProperty(listed, "sourceId", {
          value: file.id,
          enumerable: false,
          configurable: false,
          writable: false,
        });
        snapshots.push(listed);
      }
      snapshots.sort((left, right) => right.createdAt - left.createdAt);
      return { snapshots, nextCursor: null };
    },
  };
}
