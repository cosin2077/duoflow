import { lstat, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const MAX_FILE_BYTES = 32 * 1024 * 1024;

const RootConfigurationSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    path: z.string().min(1),
  })
  .strict();

const ReadRequestSchema = z
  .object({
    rootId: z.string().min(1),
    path: z.string().min(1),
    encoding: z.enum(["utf8", "base64"]).default("utf8"),
  })
  .strict();

const WriteRequestSchema = ReadRequestSchema.extend({
  data: z.string(),
  overwrite: z.boolean().default(false),
}).strict();

const ListRequestSchema = z
  .object({ rootId: z.string().min(1), path: z.string().default(".") })
  .strict();

export type FilesystemReadRequest = z.infer<typeof ReadRequestSchema>;
export type FilesystemWriteRequest = z.infer<typeof WriteRequestSchema>;
export type FilesystemListRequest = z.infer<typeof ListRequestSchema>;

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
  ): Promise<{ data: string; encoding: "utf8" | "base64"; bytes: number }> {
    const request = ReadRequestSchema.parse(input);
    const target = await this.resolveExisting(request.rootId, request.path);
    const metadata = await stat(target);
    if (!metadata.isFile() || metadata.size > MAX_FILE_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "File is not readable within the Companion size limit");
    }
    const data = await readFile(target);
    return {
      data: data.toString(request.encoding),
      encoding: request.encoding,
      bytes: data.byteLength,
    };
  }

  async write(input: unknown): Promise<{ bytes: number }> {
    const request = WriteRequestSchema.parse(input);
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
    const data = Buffer.from(request.data, request.encoding);
    if (data.byteLength > MAX_FILE_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "File exceeds the Companion size limit");
    }
    await writeFile(lexical, data, { flag: request.overwrite ? "w" : "wx", mode: 0o600 });
    return { bytes: data.byteLength };
  }

  async list(
    input: unknown,
  ): Promise<Array<{ name: string; kind: "file" | "directory" | "other" }>> {
    const request = ListRequestSchema.parse(input);
    const target = await this.resolveExisting(request.rootId, request.path);
    const entries = await readdir(target, { withFileTypes: true });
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
