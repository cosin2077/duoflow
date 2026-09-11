import type { DriveClient } from "../drive/client";
import { ArchiveManifestSchema } from "./archive";
import type { ArchiveAdapter } from "./archive-transfer";

const CHUNK_PREFIX = "web-assist-archive-chunk-";
const SNAPSHOT_PREFIX = "web-assist-archive-snapshot-";

function chunkName(hash: string): string {
  return `${CHUNK_PREFIX}${hash}.json`;
}

function snapshotName(id: string): string {
  return `${SNAPSHOT_PREFIX}${id}.json`;
}

function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export function createDriveArchiveAdapter(
  client: Pick<DriveClient, "listNamed" | "listPrefix" | "uploadNamed" | "downloadNamed">,
  clientId: string,
): ArchiveAdapter {
  return {
    async hasChunks(hashes) {
      const missing: string[] = [];
      for (const hash of hashes) {
        if ((await client.listNamed(clientId, chunkName(hash))).length === 0) missing.push(hash);
      }
      return missing;
    },
    async putChunk(hash, data) {
      await client.uploadNamed(clientId, chunkName(hash), textBytes(data));
    },
    async getChunk(hash) {
      return new TextDecoder().decode(await client.downloadNamed(clientId, chunkName(hash)));
    },
    async putSnapshot(manifest) {
      await client.uploadNamed(
        clientId,
        snapshotName(manifest.id),
        textBytes(JSON.stringify(manifest)),
      );
    },
    async getSnapshot(id) {
      return ArchiveManifestSchema.parse(
        JSON.parse(
          new TextDecoder().decode(await client.downloadNamed(clientId, snapshotName(id))),
        ) as unknown,
      );
    },
    async listSnapshots() {
      const files = await client.listPrefix(clientId, SNAPSHOT_PREFIX);
      const snapshots = [];
      for (const file of files) {
        if (!file.name.startsWith(SNAPSHOT_PREFIX) || !file.name.endsWith(".json")) continue;
        const id = file.name.slice(SNAPSHOT_PREFIX.length, -5);
        if (!/^snapshot_[a-f0-9]{32}$/u.test(id)) continue;
        snapshots.push(
          ArchiveManifestSchema.parse(
            JSON.parse(
              new TextDecoder().decode(await client.downloadNamed(clientId, file.name)),
            ) as unknown,
          ),
        );
      }
      snapshots.sort((left, right) => right.createdAt - left.createdAt);
      return { snapshots, nextCursor: null };
    },
  };
}
