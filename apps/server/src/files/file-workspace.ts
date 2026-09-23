import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { AppError, isNodeError } from "../shared/errors.js";
import { durableWriteFile } from "../storage/durable-file.js";
import type { StoragePolicy } from "../storage/storage-policy.js";

const MAX_BYTES = 500 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

function isPathWithin(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

export class FileWorkspace {
  readonly #root: string;
  readonly #sensitiveFiles: ReadonlySet<string>;
  readonly #protectedDirectories: readonly string[];
  readonly #policy: StoragePolicy | undefined;

  constructor(
    root: string,
    sensitiveFiles: readonly string[],
    protectedDirectories: readonly string[] = [],
    policy?: StoragePolicy,
  ) {
    this.#root = path.resolve(root);
    this.#sensitiveFiles = new Set(sensitiveFiles.map((file) => path.resolve(file)));
    this.#protectedDirectories = protectedDirectories.map((directory) => path.resolve(directory));
    this.#policy = policy;
  }

  #canonicalPath(candidate: string, rootReal: string): string {
    return isPathWithin(this.#root, candidate)
      ? path.resolve(rootReal, path.relative(this.#root, candidate))
      : candidate;
  }

  #isSensitive(candidate: string, rootReal: string): boolean {
    return (
      [...this.#sensitiveFiles].some((file) => this.#canonicalPath(file, rootReal) === candidate) ||
      this.#protectedDirectories.some((directory) =>
        isPathWithin(this.#canonicalPath(directory, rootReal), candidate),
      )
    );
  }

  async #resolve(requestedPath: unknown, write: boolean): Promise<string> {
    await fs.promises.mkdir(this.#root, { recursive: true, mode: 0o700 });
    const rootReal = await fs.promises.realpath(this.#root);
    const lexical = path.resolve(rootReal, String(requestedPath ?? ""));
    if (this.#isSensitive(lexical, rootReal))
      throw new AppError(403, "SENSITIVE_FILE", "拒绝访问 Server 敏感文件");
    if (!isPathWithin(rootReal, lexical))
      throw new AppError(400, "PATH_OUTSIDE_WORKSPACE", "路径越界：仅允许当前用户文件目录内的文件");
    try {
      const real = await fs.promises.realpath(lexical);
      if (this.#isSensitive(real, rootReal))
        throw new AppError(403, "SENSITIVE_FILE", "拒绝访问 Server 敏感文件");
      if (!isPathWithin(rootReal, real))
        throw new AppError(
          400,
          "PATH_OUTSIDE_WORKSPACE",
          "路径越界：仅允许当前用户文件目录内的文件",
        );
      return real;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (!write || !isNodeError(error) || error.code !== "ENOENT") return lexical;
      try {
        const entry = await fs.promises.lstat(lexical);
        if (entry.isSymbolicLink())
          throw new AppError(
            400,
            "PATH_OUTSIDE_WORKSPACE",
            "路径越界：仅允许当前用户文件目录内的文件",
          );
      } catch (lstatError) {
        if (!isNodeError(lstatError) || lstatError.code !== "ENOENT") throw lstatError;
      }
      let ancestor = path.dirname(lexical);
      while (!fs.existsSync(ancestor) && ancestor !== path.dirname(ancestor))
        ancestor = path.dirname(ancestor);
      const ancestorReal = await fs.promises.realpath(ancestor);
      if (!isPathWithin(rootReal, ancestorReal))
        throw new AppError(
          400,
          "PATH_OUTSIDE_WORKSPACE",
          "路径越界：仅允许当前用户文件目录内的文件",
        );
      const target = path.resolve(ancestorReal, path.relative(ancestor, lexical));
      if (this.#isSensitive(target, rootReal))
        throw new AppError(403, "SENSITIVE_FILE", "拒绝访问 Server 敏感文件");
      return target;
    }
  }

  async read(
    requestedPath: unknown,
  ): Promise<{ ok: true; path: unknown; size: number; truncated: boolean; content: string }> {
    const target = await this.#resolve(requestedPath, false);
    const handle = await fs.promises.open(target, "r");
    try {
      const { size } = await handle.stat();
      const truncated = size > MAX_BYTES;
      const bytesToRead = Math.min(size, MAX_BYTES);
      const decoder = new StringDecoder("utf8");
      const chunks: string[] = [];
      let position = 0;

      while (position < bytesToRead) {
        const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, bytesToRead - position));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        chunks.push(decoder.write(buffer.subarray(0, bytesRead)));
      }

      // Do not flush a truncated decoder: an incomplete code point at the byte limit must not become U+FFFD.
      const content = chunks.join("") + (truncated ? "" : decoder.end());
      return {
        ok: true,
        path: requestedPath,
        size,
        truncated,
        content: truncated ? `${content}\n…(已截断，可分段读取)` : content,
      };
    } finally {
      await handle.close();
    }
  }

  async write(
    requestedPath: unknown,
    value: unknown,
  ): Promise<{ ok: true; path: unknown; bytes: number }> {
    const target = await this.#resolve(requestedPath, true);
    const content = String(value ?? "");
    const parent = path.dirname(target);
    await fs.promises.mkdir(parent, { recursive: true, mode: 0o700 });
    const [rootReal, parentReal] = await Promise.all([
      fs.promises.realpath(this.#root),
      fs.promises.realpath(parent),
    ]);
    if (!isPathWithin(rootReal, parentReal))
      throw new AppError(400, "PATH_OUTSIDE_WORKSPACE", "路径越界：仅允许当前用户文件目录内的文件");
    const resolvedTarget = path.join(parentReal, path.basename(target));
    if (this.#isSensitive(resolvedTarget, rootReal))
      throw new AppError(403, "SENSITIVE_FILE", "拒绝访问 Server 敏感文件");
    await durableWriteFile(resolvedTarget, content, { policy: this.#policy });
    return { ok: true, path: requestedPath, bytes: Buffer.byteLength(content) };
  }
}
