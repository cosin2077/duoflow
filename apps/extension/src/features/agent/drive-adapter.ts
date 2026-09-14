import {
  type AgentStorageAdapter,
  type AgentStorageDeleteResult,
  type AgentStorageFile,
  type AgentStorageGetResult,
  type AgentStorageListEntry,
  type AgentStorageListResult,
  AgentStoragePathSchema,
  type AgentStoragePutResult,
  type DomainError,
  domainError,
} from "@web-assist/contracts";
import { z } from "zod";

import type { DriveClient, DriveMutationOptions } from "../drive/client";

const PREFIX = "web-assist-agent-";
const META_SUFFIX = ".wa-meta.json";
const encodePath = (path: string) => `${PREFIX}${encodeURIComponent(path)}`;
const decodePath = (name: string) =>
  name.startsWith(PREFIX) ? decodeURIComponent(name.slice(PREFIX.length)) : undefined;
const metadataName = (path: string) => `${encodePath(path)}${META_SUFFIX}`;

const DriveSidecarSchema = z
  .object({
    bytes: z.number().int().nonnegative(),
    etag: z.string().regex(/^[a-f0-9]{64}$/u),
    contentType: z.enum(["text/plain", "application/json"]),
    updatedAt: z.number().finite().nonnegative(),
  })
  .strict();

type DriveSidecar = z.infer<typeof DriveSidecarSchema>;
type DriveRemoteFile = { id: string; name: string; etag: string | undefined };
type DriveAgentStorageClient = Pick<
  DriveClient,
  "listPrefix" | "uploadNamed" | "downloadNamed" | "deleteNamed"
>;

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
      throw new Error("cursor mismatch");
    return parsed.after;
  } catch {
    throw domainError("INVALID_MESSAGE", "INVALID_CURSOR");
  }
}

function mutationOptions(etag: string | undefined): DriveMutationOptions {
  return etag === undefined ? {} : { ifMatch: etag };
}

function hasCode(error: unknown, code: DomainError["code"]): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === code);
}

function errorText(error: unknown): string {
  return error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
    ? error.message
    : String(error);
}

async function readSidecar(
  client: Pick<DriveClient, "downloadNamed">,
  clientId: string,
  path: string,
): Promise<DriveSidecar> {
  let bytes: Uint8Array;
  try {
    bytes = await client.downloadNamed(clientId, metadataName(path));
  } catch (error) {
    if (hasCode(error, "NOT_FOUND")) throw error;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw domainError("INVALID_CONFIGURATION", `Drive Agent Home sidecar 无效：${path}`);
  }
  const parsed = DriveSidecarSchema.safeParse(value);
  if (!parsed.success)
    throw domainError("INVALID_CONFIGURATION", `Drive Agent Home sidecar 无效：${path}`);
  return parsed.data;
}

/** Drive-backed Agent Home adapter. Drive is a flat namespace, so paths are encoded in file names. */
export function createDriveAgentStorageAdapter(
  client: DriveAgentStorageClient,
  clientId: string,
): AgentStorageAdapter {
  const remoteFile = async (path: string): Promise<DriveRemoteFile | undefined> => {
    const matches = (await client.listPrefix(clientId, PREFIX)).filter(
      (file) => file.name === encodePath(path),
    );
    if (matches.length > 1) throw domainError("REVISION_CONFLICT", `DUPLICATE_PATH: ${path}`);
    const match = matches[0];
    return match === undefined ? undefined : { id: match.id, name: match.name, etag: match.etag };
  };
  const remoteMetadata = async (path: string): Promise<DriveRemoteFile | undefined> => {
    const matches = (await client.listPrefix(clientId, PREFIX)).filter(
      (file) => file.name === metadataName(path),
    );
    if (matches.length > 1) throw domainError("REVISION_CONFLICT", `DUPLICATE_PATH: ${path}`);
    const match = matches[0];
    return match === undefined ? undefined : { id: match.id, name: match.name, etag: match.etag };
  };
  const adapter: AgentStorageAdapter = {
    async list(input): Promise<AgentStorageListResult> {
      const base = (input.path ?? "").replace(/\/+$/u, "");
      const recursive = input.recursive ?? false;
      const files = await client.listPrefix(clientId, PREFIX);
      const entries: AgentStorageListEntry[] = [];
      const seen = new Set<string>();
      for (const file of files) {
        if (file.name.endsWith(META_SUFFIX)) continue;
        const path = decodePath(file.name);
        if (!path || (base && !(path === base || path.startsWith(`${base}/`)))) continue;
        if (seen.has(path)) throw domainError("REVISION_CONFLICT", `DUPLICATE_PATH: ${path}`);
        seen.add(path);
        const metadata = await readSidecar(client, clientId, path);
        const relative = base ? path.slice(base.length + 1) : path;
        if (!recursive && relative.includes("/")) {
          const directory = relative.slice(0, relative.indexOf("/"));
          const dirPath = base ? `${base}/${directory}` : directory;
          if (!entries.some((entry) => entry.type === "directory" && entry.path === dirPath)) {
            entries.push({ type: "directory", path: dirPath, updatedAt: metadata.updatedAt });
          }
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
      entries.sort((a, b) => a.path.localeCompare(b.path));
      const after = afterCursor(input.cursor, base, recursive);
      const page = entries.filter((entry) => entry.path > after).slice(0, input.limit ?? 50);
      const last = page.at(-1);
      const truncated = entries.some((entry) => entry.path > (last?.path ?? after));
      return {
        ok: true,
        entries: page,
        truncated,
        ...(truncated && last ? { nextCursor: cursorFor(base, recursive, last.path) } : {}),
      };
    },
    async get(input): Promise<AgentStorageGetResult> {
      const path = AgentStoragePathSchema.parse(input.path);
      const content = new TextDecoder().decode(
        await client.downloadNamed(clientId, encodePath(path)),
      );
      const metadata = await readSidecar(client, clientId, path);
      const contentBytes = new TextEncoder().encode(content).byteLength;
      if (
        contentBytes !== metadata.bytes ||
        (await sha256(content)) !== metadata.etag ||
        (metadata.contentType === "application/json" && !isJson(content))
      ) {
        throw domainError(
          "INVALID_CONFIGURATION",
          `Drive Agent Home 正文与 sidecar 不一致：${path}`,
        );
      }
      return {
        ok: true,
        file: {
          type: "file",
          path,
          contentType: metadata.contentType,
          bytes: contentBytes,
          updatedAt: metadata.updatedAt,
          etag: metadata.etag,
          content,
        },
      };
    },
    async put(input): Promise<AgentStoragePutResult> {
      const path = AgentStoragePathSchema.parse(input.path);
      const content = input.content ?? "";
      const contentType = input.contentType ?? "text/plain";
      if (contentType === "application/json" && !isJson(content)) {
        throw domainError("INVALID_MESSAGE", "application/json content 不是合法 JSON");
      }
      const current = await readCurrent(adapter, path);
      const currentRemote = await remoteFile(path);
      const currentMetadataRemote = await remoteMetadata(path);
      if ((currentRemote === undefined) !== (currentMetadataRemote === undefined)) {
        throw domainError("INVALID_CONFIGURATION", `Drive Agent Home 资源不完整：${path}`);
      }
      if (input.ifNoneMatch === true && current !== undefined)
        throw domainError("REVISION_CONFLICT", "文件已存在");
      if (input.ifMatch !== undefined && (current === undefined || current.etag !== input.ifMatch))
        throw domainError("REVISION_CONFLICT", "文件 etag 不匹配");
      const uploaded = await client.uploadNamed(
        clientId,
        encodePath(path),
        new TextEncoder().encode(content),
        mutationOptions(currentRemote?.etag),
      );
      const metadata: DriveSidecar = {
        bytes: uploaded.bytes,
        contentType,
        updatedAt: Date.now(),
        etag: await sha256(content),
      };
      try {
        await client.uploadNamed(
          clientId,
          metadataName(path),
          new TextEncoder().encode(JSON.stringify(metadata)),
          mutationOptions(currentMetadataRemote?.etag),
        );
      } catch (error) {
        try {
          if (current !== undefined) {
            await client.uploadNamed(
              clientId,
              encodePath(path),
              new TextEncoder().encode(current.content),
              mutationOptions(uploaded.etag),
            );
            const restoredMetadata: DriveSidecar = {
              bytes: current.bytes,
              contentType: current.contentType,
              updatedAt: Date.now(),
              etag: current.etag,
            };
            await client.uploadNamed(
              clientId,
              metadataName(path),
              new TextEncoder().encode(JSON.stringify(restoredMetadata)),
              mutationOptions(currentMetadataRemote?.etag),
            );
          } else {
            await client.deleteNamed(clientId, encodePath(path), mutationOptions(uploaded.etag));
          }
        } catch (rollbackError) {
          throw domainError(
            "UNCERTAIN_SIDE_EFFECT",
            `Drive Agent Home 写入失败且回滚无法确认：${errorText(error)}；${errorText(rollbackError)}`,
            true,
          );
        }
        throw error;
      }
      return { ok: true, file: { type: "file", path, ...metadata } };
    },
    async delete(input): Promise<AgentStorageDeleteResult> {
      const path = AgentStoragePathSchema.parse(input.path);
      const current = await readCurrent(adapter, path);
      const currentRemote = await remoteFile(path);
      const currentMetadataRemote = await remoteMetadata(path);
      if (current === undefined) throw domainError("NOT_FOUND", "Agent Home file does not exist");
      if ((currentRemote === undefined) !== (currentMetadataRemote === undefined)) {
        throw domainError("INVALID_CONFIGURATION", `Drive Agent Home 资源不完整：${path}`);
      }
      if (input.ifMatch !== undefined && current.etag !== input.ifMatch)
        throw domainError("REVISION_CONFLICT", "文件 etag 不匹配");
      await client.deleteNamed(clientId, encodePath(path), mutationOptions(currentRemote?.etag));
      try {
        await client.deleteNamed(
          clientId,
          metadataName(path),
          mutationOptions(currentMetadataRemote?.etag),
        );
      } catch (error) {
        try {
          await client.uploadNamed(
            clientId,
            encodePath(path),
            new TextEncoder().encode(current.content),
          );
        } catch (rollbackError) {
          throw domainError(
            "UNCERTAIN_SIDE_EFFECT",
            `Drive Agent Home 删除失败且正文回滚无法确认：${errorText(error)}；${errorText(rollbackError)}`,
            true,
          );
        }
        throw error;
      }
      return { ok: true, path, deleted: true };
    },
  };
  return adapter;
}

async function readCurrent(
  adapter: AgentStorageAdapter,
  path: string,
): Promise<AgentStorageFile | undefined> {
  try {
    return (await adapter.get({ path })).file;
  } catch (error) {
    if (hasCode(error, "NOT_FOUND")) return undefined;
    throw error;
  }
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
