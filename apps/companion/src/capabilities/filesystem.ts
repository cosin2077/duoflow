import {
  link,
  lstat,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";

import {
  domainError,
  NativeFilesystemListParamsSchema,
  NativeFilesystemReadParamsSchema,
  NativeFilesystemWriteParamsSchema,
} from "@duoflow/contracts";
import { z } from "zod";

import { decodeBase64Strict } from "./base64.js";

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const DEFAULT_UTF8_PAGE_BYTES = 180_000;
const DEFAULT_BASE64_PAGE_BYTES = 135_000;

const RootConfigurationSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    path: z.string().min(1),
  })
  .strict();

export type FilesystemReadRequest = z.infer<typeof NativeFilesystemReadParamsSchema>;
export type FilesystemWriteRequest = z.infer<typeof NativeFilesystemWriteParamsSchema>;
export type FilesystemListRequest = z.infer<typeof NativeFilesystemListParamsSchema>;

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

export class FilesystemCapability {
  private constructor(private readonly roots: ReadonlyMap<string, string>) {}

  static async create(input: unknown): Promise<FilesystemCapability> {
    const configurations = z.array(RootConfigurationSchema).max(32).parse(input);
    const roots = new Map<string, string>();
    for (const configuration of configurations) {
      const canonical = await realpath(configuration.path);
      if (!(await stat(canonical)).isDirectory()) {
        throw domainError("INVALID_CONFIGURATION", "Filesystem root must be a directory");
      }
      if (roots.has(configuration.id)) {
        throw domainError("INVALID_CONFIGURATION", "Filesystem root identifiers must be unique");
      }
      roots.set(configuration.id, canonical);
    }
    return new FilesystemCapability(roots);
  }

  async read(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<{
    data: string;
    encoding: "utf8" | "base64";
    bytes: number;
    totalBytes?: number;
    offset?: number;
    nextOffset?: number | null;
    truncated?: boolean;
  }> {
    const request = NativeFilesystemReadParamsSchema.parse(input);
    signal?.throwIfAborted();
    const target = await this.resolveExisting(request.rootId, request.path);
    const metadata = await stat(target);
    if (!metadata.isFile() || metadata.size > MAX_FILE_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "File is not readable within the Companion size limit");
    }
    const hasRange =
      request.offset !== undefined ||
      request.maxBytes !== undefined ||
      request.maxChars !== undefined;
    const defaultPageBytes =
      request.encoding === "base64" ? DEFAULT_BASE64_PAGE_BYTES : DEFAULT_UTF8_PAGE_BYTES;
    if (!hasRange && metadata.size <= defaultPageBytes) {
      const data = await readFile(target);
      signal?.throwIfAborted();
      return {
        data: data.toString(request.encoding),
        encoding: request.encoding,
        bytes: data.byteLength,
      };
    }

    const handle = await open(target, "r");
    try {
      const totalBytes = metadata.size;
      const offset = Math.min(request.offset ?? 0, totalBytes);
      if (request.encoding === "base64") {
        let byteBudget = request.maxBytes ?? (hasRange ? totalBytes - offset : defaultPageBytes);
        if (request.maxChars !== undefined) {
          byteBudget = Math.min(byteBudget, Math.max(1, Math.floor(request.maxChars / 4) * 3));
        }
        const length = Math.max(0, Math.min(totalBytes - offset, byteBudget));
        const buffer = Buffer.allocUnsafe(length);
        let readTotal = 0;
        while (readTotal < length) {
          signal?.throwIfAborted();
          const { bytesRead } = await handle.read(
            buffer,
            readTotal,
            Math.min(READ_CHUNK_BYTES, length - readTotal),
            offset + readTotal,
          );
          if (bytesRead === 0) break;
          readTotal += bytesRead;
        }
        const slice = buffer.subarray(0, readTotal);
        const nextOffset =
          offset + slice.byteLength < totalBytes ? offset + slice.byteLength : null;
        return {
          data: slice.toString("base64"),
          encoding: "base64",
          bytes: slice.byteLength,
          totalBytes,
          offset,
          nextOffset,
          truncated: offset > 0 || nextOffset !== null,
        };
      }

      const maxChars = request.maxChars;
      const byteBudget = Math.min(
        totalBytes - offset,
        request.maxBytes ??
          (maxChars !== undefined
            ? maxChars * 4
            : hasRange
              ? totalBytes - offset
              : defaultPageBytes),
      );
      const decoder = new StringDecoder("utf8");
      const chunks: string[] = [];
      let decodedChars = 0;
      let position = offset;
      const end = offset + byteBudget;
      while (position < end && (maxChars === undefined || decodedChars < maxChars)) {
        signal?.throwIfAborted();
        const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, end - position));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        const piece = decoder.write(buffer.subarray(0, bytesRead));
        chunks.push(piece);
        decodedChars += piece.length;
      }
      const reachedEof = position >= totalBytes;
      let decoded = chunks.join("") + (reachedEof ? decoder.end() : "");
      if (decoded === "" && offset < totalBytes && byteBudget > 0) {
        const need = Math.min(4, totalBytes - offset);
        const whole = Buffer.allocUnsafe(need);
        const { bytesRead } = await handle.read(whole, 0, need, offset);
        let width = 1;
        while (width < bytesRead && ((whole[width] ?? 0) & 0b1100_0000) === 0b1000_0000) width += 1;
        decoded = whole.subarray(0, Math.max(1, width)).toString("utf8");
      }
      if (maxChars !== undefined && decoded.length > maxChars) {
        let cut = maxChars;
        const prev = decoded.charCodeAt(cut - 1);
        const curr = decoded.charCodeAt(cut);
        if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
          cut = cut > 1 ? cut - 1 : Math.min(decoded.length, 2);
        }
        decoded = decoded.slice(0, cut);
      }
      const consumedBytes = Buffer.byteLength(decoded, "utf8");
      const nextOffset = offset + consumedBytes < totalBytes ? offset + consumedBytes : null;
      return {
        data: decoded,
        encoding: "utf8",
        bytes: consumedBytes,
        totalBytes,
        offset,
        nextOffset,
        truncated: offset > 0 || nextOffset !== null,
      };
    } finally {
      await handle.close();
    }
  }

  async write(input: unknown, signal?: AbortSignal): Promise<{ bytes: number }> {
    const request = NativeFilesystemWriteParamsSchema.parse(input);
    signal?.throwIfAborted();
    const root = this.requireRoot(request.rootId);
    const lexical = this.resolveLexical(root, request.path);
    const parent = await realpath(dirname(lexical));
    if (!isWithin(root, parent)) {
      throw domainError("PERMISSION_DENIED", "Filesystem path escapes the configured root");
    }
    try {
      const existing = await lstat(lexical);
      if (existing.isSymbolicLink()) {
        throw domainError("PERMISSION_DENIED", "Filesystem symlinks are not writable");
      }
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code !== "ENOENT"
      ) {
        throw error;
      }
    }
    // Never let a lax base64 decode turn a corrupted transfer into a "successful"
    // write of a truncated file.
    const data =
      request.encoding === "base64"
        ? decodeBase64Strict(request.data, "Filesystem data must be valid base64")
        : Buffer.from(request.data, request.encoding);
    if (data.byteLength > MAX_FILE_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "File exceeds the Companion size limit");
    }
    const temporary = join(parent, `.web-assist-${crypto.randomUUID()}.tmp`);
    await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
    try {
      signal?.throwIfAborted();
      if (request.overwrite) await rename(temporary, lexical);
      else {
        await link(temporary, lexical);
        await unlink(temporary);
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    return { bytes: data.byteLength };
  }

  async list(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Array<{ name: string; kind: "file" | "directory" | "other" }>> {
    const request = NativeFilesystemListParamsSchema.parse(input);
    signal?.throwIfAborted();
    const target = await this.resolveExisting(request.rootId, request.path);
    const entries = await readdir(target, { withFileTypes: true });
    signal?.throwIfAborted();
    return entries.map((entry) => ({
      name: entry.name,
      kind: entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other",
    }));
  }

  private requireRoot(rootId: string): string {
    const root = this.roots.get(rootId);
    if (!root) throw domainError("NOT_FOUND", "Filesystem root is not configured");
    return root;
  }

  private resolveLexical(root: string, input: string): string {
    if (isAbsolute(input)) {
      throw domainError("PERMISSION_DENIED", "Filesystem paths must be relative to a root");
    }
    const candidate = resolve(root, input);
    if (!isWithin(root, candidate)) {
      throw domainError("PERMISSION_DENIED", "Filesystem path escapes the configured root");
    }
    return candidate;
  }

  private async resolveExisting(rootId: string, input: string): Promise<string> {
    const root = this.requireRoot(rootId);
    const candidate = this.resolveLexical(root, input);
    const canonical = await realpath(candidate);
    if (!isWithin(root, canonical)) {
      throw domainError("PERMISSION_DENIED", "Filesystem symlink escapes the configured root");
    }
    return canonical;
  }
}
