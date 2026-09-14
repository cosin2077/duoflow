import type { DriveClient } from "../drive/client";
import type { AgentStorageAdapter } from "./agent-storage";

const PREFIX = "web-assist-agent-";
const encodePath = (path: string) => `${PREFIX}${encodeURIComponent(path)}`;
const decodePath = (name: string) =>
  name.startsWith(PREFIX) ? decodeURIComponent(name.slice(PREFIX.length)) : undefined;
const META_SUFFIX = ".wa-meta.json";
const metadataName = (path: string) => `${encodePath(path)}${META_SUFFIX}`;

interface DriveSidecar {
  bytes: number;
  etag: string;
  contentType: "text/plain" | "application/json";
  updatedAt: number;
}

function cursorFor(path: string, recursive: boolean, after: string): string {
  return encodeURIComponent(JSON.stringify({ path, recursive, after }));
}

function afterCursor(value: string | undefined, path: string, recursive: boolean): string {
  if (!value) return "";
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as {
      path?: unknown;
      recursive?: unknown;
      after?: unknown;
    };
    if (parsed.path !== path || parsed.recursive !== recursive || typeof parsed.after !== "string")
      throw new Error();
    return parsed.after;
  } catch {
    throw new Error("INVALID_CURSOR");
  }
}

async function readSidecar(
  client: Pick<DriveClient, "downloadNamed">,
  clientId: string,
  path: string,
): Promise<DriveSidecar> {
  const value = JSON.parse(
    new TextDecoder().decode(await client.downloadNamed(clientId, metadataName(path))),
  ) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("INVALID_METADATA");
  const sidecar = value as Partial<DriveSidecar>;
  const bytes = typeof sidecar.bytes === "number" ? sidecar.bytes : Number.NaN;
  const updatedAt = typeof sidecar.updatedAt === "number" ? sidecar.updatedAt : Number.NaN;
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    !/^[a-f0-9]{64}$/u.test(String(sidecar.etag)) ||
    (sidecar.contentType !== "text/plain" && sidecar.contentType !== "application/json") ||
    !Number.isFinite(updatedAt)
  ) {
    throw new Error("INVALID_METADATA");
  }
  return sidecar as DriveSidecar;
}

/** Drive-backed Agent Home adapter. Drive is a flat namespace, so paths are encoded in file names. */
export function createDriveAgentStorageAdapter(
  client: Pick<DriveClient, "listPrefix" | "uploadNamed" | "downloadNamed" | "deleteNamed">,
  clientId: string,
): AgentStorageAdapter {
  const readCurrent = async (path: string) => {
    try {
      return await adapter.get({ path, recursive: false, limit: 50, offset: 0 });
    } catch {
      return undefined;
    }
  };
  const adapter: AgentStorageAdapter = {
    async list(input) {
      const base = (input.path ?? "").replace(/\/+$/u, "");
      const recursive = input.recursive ?? false;
      const files = await client.listPrefix(clientId, PREFIX);
      const entries = [] as Array<Record<string, unknown>>;
      for (const file of files) {
        if (file.name.endsWith(META_SUFFIX)) continue;
        const path = decodePath(file.name);
        if (!path || (base && !(path === base || path.startsWith(`${base}/`)))) continue;
        const metadata = await readSidecar(client, clientId, path);
        const relative = base ? path.slice(base.length + 1) : path;
        if (!recursive && relative.includes("/")) {
          const directory = relative.slice(0, relative.indexOf("/"));
          const dirPath = base ? `${base}/${directory}` : directory;
          if (!entries.some((entry) => entry.path === dirPath))
            entries.push({ type: "directory", path: dirPath, updatedAt: metadata.updatedAt });
          continue;
        }
        entries.push({
          type: "file",
          path,
          contentType: metadata.contentType,
          bytes: metadata.bytes,
          updatedAt: metadata.updatedAt,
          etag: metadata.etag,
        });
      }
      entries.sort((a, b) => String(a.path).localeCompare(String(b.path)));
      const after = afterCursor(input.cursor, base, recursive);
      const page = entries.filter((entry) => String(entry.path) > after).slice(0, input.limit);
      const last = page.at(-1);
      const truncated = entries.some(
        (entry) => String(entry.path) > String(page.at(-1)?.path ?? after),
      );
      return {
        ok: true,
        entries: page,
        truncated,
        ...(truncated && last ? { nextCursor: cursorFor(base, recursive, String(last.path)) } : {}),
      };
    },
    async get(input) {
      const path = String(input.path ?? "");
      const content = new TextDecoder().decode(
        await client.downloadNamed(clientId, encodePath(path)),
      );
      const metadata = await readSidecar(client, clientId, path);
      const bytes = new TextEncoder().encode(content).byteLength;
      if (bytes !== metadata.bytes || (await sha256(content)) !== metadata.etag)
        throw new Error("CORRUPT_METADATA");
      return {
        ok: true,
        file: {
          type: "file",
          path,
          contentType: metadata.contentType,
          bytes,
          updatedAt: metadata.updatedAt,
          etag: metadata.etag,
          content,
        },
      };
    },
    async put(input) {
      const path = String(input.path ?? "");
      const content = String(input.content ?? "");
      const current = input.ifMatch || input.ifNoneMatch ? await readCurrent(path) : undefined;
      if (input.ifNoneMatch === true && current) throw new Error("REVISION_CONFLICT");
      if (
        input.ifMatch !== undefined &&
        (!current || (current as { file?: { etag?: string } }).file?.etag !== input.ifMatch)
      )
        throw new Error("REVISION_CONFLICT");
      const uploaded = await client.uploadNamed(
        clientId,
        encodePath(path),
        new TextEncoder().encode(content),
      );
      const metadata: DriveSidecar = {
        bytes: uploaded.bytes,
        contentType: input.contentType ?? "text/plain",
        updatedAt: Date.now(),
        etag: await sha256(content),
      };
      await client.uploadNamed(
        clientId,
        metadataName(path),
        new TextEncoder().encode(JSON.stringify(metadata)),
      );
      return { ok: true, file: { type: "file", path, ...metadata } };
    },
    async delete(input) {
      const path = String(input.path ?? "");
      const current = input.ifMatch ? await readCurrent(path) : undefined;
      if (
        input.ifMatch !== undefined &&
        (!current || (current as { file?: { etag?: string } }).file?.etag !== input.ifMatch)
      )
        throw new Error("REVISION_CONFLICT");
      await client.deleteNamed(clientId, encodePath(path));
      await client.deleteNamed(clientId, metadataName(path));
      return { ok: true, path, deleted: true };
    },
  };
  return adapter;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
