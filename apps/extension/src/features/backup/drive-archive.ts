import type { DriveClient } from "../drive/client";
import { ArchiveManifestSchema, type ArchiveManifestWithMetadata, archiveHash } from "./archive";
import type { ArchiveAdapter } from "./archive-transfer";

const CHUNK_PREFIX = "wa-archive-chunk-";
const SNAPSHOT_PREFIX = "wa-archive-snapshot-";
const SNAPSHOT_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
const CHUNK_RESPONSE_MAX_BYTES = 2 * 512 * 1024 + 4096;

function chunkName(hash: string): string {
  return `${CHUNK_PREFIX}${hash}.json`;
}

function snapshotName(id: string): string {
  return `${SNAPSHOT_PREFIX}${id}.json`;
}

function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeChunk(value: Uint8Array): string {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(value));
  if (
    parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    typeof (parsed as { data?: unknown }).data === "string"
  ) {
    return (parsed as { data: string }).data;
  }
  throw new Error("Google Drive 归档块格式无效");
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
        const files = await client.listNamed(clientId, chunkName(hash));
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
      await client.uploadNamed(clientId, chunkName(hash), textBytes(JSON.stringify({ data })));
    },
    async getChunk(hash) {
      const files = await client.listNamed(clientId, chunkName(hash));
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
            const files = await client.listNamed(clientId, snapshotName(id));
            if (files.length > 1) throw new Error("Google Drive 快照存在重复资源");
            if (files[0])
              return client.downloadFileId(clientId, files[0].id, {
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
      const files = await client.listPrefix(clientId, SNAPSHOT_PREFIX);
      const snapshots = [];
      for (const file of files) {
        if (!file.name.startsWith(SNAPSHOT_PREFIX) || !file.name.endsWith(".json")) continue;
        const id = file.name.slice(SNAPSHOT_PREFIX.length, -5);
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
