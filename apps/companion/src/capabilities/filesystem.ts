import {
  link,
  lstat,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import {
  domainError,
  NativeFilesystemListParamsSchema,
  NativeFilesystemReadParamsSchema,
  NativeFilesystemWriteParamsSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import { decodeBase64Strict } from "./base64.js";

const MAX_FILE_BYTES = 32 * 1024 * 1024;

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
  ): Promise<{ data: string; encoding: "utf8" | "base64"; bytes: number }> {
    const request = NativeFilesystemReadParamsSchema.parse(input);
    signal?.throwIfAborted();
    const target = await this.resolveExisting(request.rootId, request.path);
    const metadata = await stat(target);
    if (!metadata.isFile() || metadata.size > MAX_FILE_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "File is not readable within the Companion size limit");
    }
    const data = await readFile(target);
    signal?.throwIfAborted();
    return {
      data: data.toString(request.encoding),
      encoding: request.encoding,
      bytes: data.byteLength,
    };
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
