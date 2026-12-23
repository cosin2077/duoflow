import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AppError, errorMessage, isNodeError } from "../shared/errors.js";
import { durableWriteFile } from "../storage/durable-file.js";
import type { StoragePolicy } from "../storage/storage-policy.js";

const MAX_KNOWN_CLIENTS = 500;
const HEARTBEAT_FLUSH_INTERVAL_MS = 5 * 60 * 1000;

export const knownClientSchema = z.strictObject({
  clientId: z.string().trim().min(1).max(200),
  clientName: z.string().max(200).default(""),
  extensionVersion: z.string().max(40).optional(),
  platform: z.string().max(120).optional(),
  a2aVersion: z.literal("1.0").optional(),
  firstSeenAt: z.number().int().positive(),
  lastSeenAt: z.number().int().positive(),
  lastDisconnectedAt: z.number().int().positive().optional(),
  archived: z.boolean().optional(),
});

const clientDirectoryFileSchema = z.strictObject({
  version: z.literal(1),
  clients: z.array(knownClientSchema).max(MAX_KNOWN_CLIENTS),
});

export type KnownClientRecord = z.infer<typeof knownClientSchema>;

export interface ClientDirectoryPatch {
  readonly clientId: string;
  readonly clientName?: string | undefined;
  readonly extensionVersion?: string | undefined;
  readonly platform?: string | undefined;
  readonly a2aVersion?: "1.0" | undefined;
  readonly seenAt?: number | undefined;
  readonly disconnectedAt?: number | undefined;
  readonly reconnect?: boolean | undefined;
  readonly heartbeatOnly?: boolean | undefined;
}

export interface ClientDirectory {
  load(): Promise<void>;
  list(): KnownClientRecord[];
  get(clientId: string): KnownClientRecord | undefined;
  record(patch: ClientDirectoryPatch): Promise<KnownClientRecord | null>;
  setArchived(
    clientId: string,
    archived: boolean,
    fallbackName?: string,
  ): Promise<KnownClientRecord>;
  flush(): Promise<void>;
}

function cleanString(value: string | undefined, maxLen: number): string {
  return String(value ?? "")
    .trim()
    .slice(0, maxLen);
}

export function createClientDirectory(
  root: string,
  policy?: StoragePolicy,
  now: () => number = Date.now,
  warn: (message: string) => void = () => undefined,
): ClientDirectory {
  const file = join(root, "clients.json");
  const records = new Map<string, KnownClientRecord>();
  let lastFlushedAt = 0;
  let dirty = false;
  let writeChain: Promise<void> = Promise.resolve();

  const trimToLimit = () => {
    if (records.size <= MAX_KNOWN_CLIENTS) return;
    const sorted = [...records.values()].sort(
      (a, b) =>
        Number(Boolean(b.archived)) - Number(Boolean(a.archived)) || a.lastSeenAt - b.lastSeenAt,
    );
    const excess = records.size - MAX_KNOWN_CLIENTS;
    for (const item of sorted.slice(0, excess)) {
      records.delete(item.clientId);
    }
  };

  const persistNow = async (): Promise<void> => {
    trimToLimit();
    const payload = {
      version: 1 as const,
      clients: [...records.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt),
    };
    const serialized = JSON.stringify(payload);
    const run = writeChain.then(async () => {
      await durableWriteFile(file, serialized, { ...(policy ? { policy } : {}) });
      lastFlushedAt = now();
      dirty = false;
    });
    writeChain = run.catch((error: unknown) => {
      warn(`持久化客户端目录失败：${errorMessage(error).slice(0, 200)}`);
    });
    await run;
  };

  return {
    async load() {
      records.clear();
      try {
        const raw = await readFile(file, "utf8");
        const parsed = clientDirectoryFileSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) {
          warn("客户端目录文件格式无效，已忽略并等待重建");
          return;
        }
        for (const item of parsed.data.clients) {
          records.set(item.clientId, item);
        }
        lastFlushedAt = now();
      } catch (error) {
        if (!isNodeError(error) || error.code !== "ENOENT") {
          warn(`读取客户端目录失败：${errorMessage(error).slice(0, 200)}`);
        }
      }
    },

    list() {
      return [...records.values()]
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt || a.clientId.localeCompare(b.clientId))
        .map((item) => ({ ...item }));
    },

    get(clientId: string) {
      const id = cleanString(clientId, 200);
      const found = records.get(id);
      return found ? { ...found } : undefined;
    },

    async record(patch: ClientDirectoryPatch) {
      const clientId = cleanString(patch.clientId, 200);
      if (!clientId) return null;
      const ts = Math.max(1, Math.floor(patch.seenAt ?? now()));
      const existing = records.get(clientId);
      const nextName = cleanString(patch.clientName, 200);
      const nextExtVer = cleanString(patch.extensionVersion, 40);
      const nextPlatform = cleanString(patch.platform, 120);

      let significantChange = !existing;
      const next: KnownClientRecord = existing
        ? { ...existing }
        : {
            clientId,
            clientName: nextName,
            firstSeenAt: ts,
            lastSeenAt: ts,
          };

      if (nextName && nextName !== next.clientName) {
        next.clientName = nextName;
        significantChange = true;
      }
      if (nextExtVer && nextExtVer !== next.extensionVersion) {
        next.extensionVersion = nextExtVer;
        significantChange = true;
      }
      if (nextPlatform && nextPlatform !== next.platform) {
        next.platform = nextPlatform;
        significantChange = true;
      }
      if (patch.a2aVersion === "1.0" && next.a2aVersion !== "1.0") {
        next.a2aVersion = "1.0";
        significantChange = true;
      }
      if (ts > next.lastSeenAt) {
        next.lastSeenAt = ts;
      }
      if (ts < next.firstSeenAt) {
        next.firstSeenAt = ts;
        significantChange = true;
      }
      if (patch.disconnectedAt && patch.disconnectedAt > 0) {
        const discTs = Math.floor(patch.disconnectedAt);
        if (next.lastDisconnectedAt !== discTs) {
          next.lastDisconnectedAt = discTs;
          significantChange = true;
        }
      }
      if (patch.reconnect && next.archived) {
        delete next.archived;
        significantChange = true;
      }

      records.set(clientId, next);
      dirty = true;

      const shouldFlush =
        significantChange ||
        (!patch.heartbeatOnly && ts - lastFlushedAt >= 15_000) ||
        ts - lastFlushedAt >= HEARTBEAT_FLUSH_INTERVAL_MS;
      if (shouldFlush) {
        await persistNow().catch(() => undefined);
      }
      return { ...next };
    },

    async setArchived(clientId: string, archived: boolean, fallbackName?: string) {
      const id = cleanString(clientId, 200);
      if (!id) throw new AppError(400, "REMOTE_INVALID_INPUT", "缺少 clientId");
      const ts = Math.max(1, Math.floor(now()));
      const existing = records.get(id);
      const next: KnownClientRecord = existing
        ? { ...existing }
        : {
            clientId: id,
            clientName: cleanString(fallbackName, 200),
            firstSeenAt: ts,
            lastSeenAt: ts,
          };
      if (archived) {
        next.archived = true;
      } else {
        delete next.archived;
      }
      records.set(id, next);
      dirty = true;
      await persistNow();
      return { ...next };
    },

    async flush() {
      if (dirty) {
        await persistNow().catch(() => undefined);
      } else {
        await writeChain;
      }
    },
  };
}
