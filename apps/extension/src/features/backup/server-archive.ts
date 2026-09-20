import type { ServerSettings } from "@web-assist/contracts";

import type { ServerClient } from "../server/client";
import { ArchiveChunkHashSchema, ArchiveManifestSchema } from "./archive";
import type { ArchiveAdapter } from "./archive-transfer";

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Server 归档响应格式无效");
  }
  return value as Record<string, unknown>;
}

function ok(value: unknown): Record<string, unknown> {
  const body = record(value);
  if (body.ok !== true) throw new Error("Server 归档响应未确认成功");
  return body;
}

function hash(value: unknown): string {
  return ArchiveChunkHashSchema.parse(value);
}

export function createServerArchiveAdapter(
  client: Pick<ServerClient, "json" | "getJson">,
  settings: ServerSettings,
): ArchiveAdapter {
  return {
    async hasChunks(hashes, signal) {
      const body = ok(await client.json(settings, "/backups/chunks/check", { hashes }, signal));
      if (!Array.isArray(body.missing)) throw new Error("Server 缺块响应格式无效");
      return body.missing.map(hash);
    },
    async putChunk(expectedHash, data, signal) {
      const body = ok(
        await client.json(
          settings,
          `/backups/chunks/${encodeURIComponent(hash(expectedHash))}`,
          { data },
          signal,
        ),
      );
      if (
        hash(body.hash) !== expectedHash ||
        body.bytes !== new TextEncoder().encode(data).byteLength
      ) {
        throw new Error("Server 归档块响应校验失败");
      }
    },
    async getChunk(expectedHash, signal) {
      const body = ok(
        await client.getJson(
          settings,
          `/backups/chunks/${encodeURIComponent(hash(expectedHash))}`,
          signal,
        ),
      );
      if (typeof body.data !== "string") throw new Error("Server 归档块缺少 data");
      return body.data;
    },
    async putSnapshot(manifest, signal) {
      const body = ok(await client.json(settings, "/backups/snapshots", { manifest }, signal));
      if (ArchiveManifestSchema.parse(manifest).id !== body.id) {
        throw new Error("Server 快照响应 ID 不一致");
      }
    },
    async getSnapshot(id, options) {
      const body = ok(
        await client.getJson(
          settings,
          `/backups/snapshots/${encodeURIComponent(ArchiveManifestSchema.shape.id.parse(id))}`,
          options?.signal,
        ),
      );
      return ArchiveManifestSchema.parse(body.manifest);
    },
    async listSnapshots(cursor, signal) {
      const query = `?detail=full&limit=100${
        cursor === null || cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`
      }`;
      const body = ok(await client.getJson(settings, `/backups/snapshots${query}`, signal));
      if (!Array.isArray(body.snapshots)) throw new Error("Server 快照列表格式无效");
      return {
        snapshots: body.snapshots.map((value) => ArchiveManifestSchema.parse(value)),
        nextCursor:
          body.nextCursor === null ? null : ArchiveManifestSchema.shape.id.parse(body.nextCursor),
      };
    },
  };
}
