import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { AppError, isNodeError } from "../shared/errors.js";
import { durableWriteFile } from "../storage/durable-file.js";
import type { StoragePolicy } from "../storage/storage-policy.js";

const MAX_BYTES = 500 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

/** 与 write 的上限共享同一常量：写进去的内容必须能被读回。 */
export const FILE_WORKSPACE_MAX_BYTES = MAX_BYTES;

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

  /**
   * 分页读取。offset/length 以 UTF-8 字节计，缺省读满 MAX_BYTES。
   * 不传分页参数时行为与旧版一致（从头读 MAX_BYTES），只有超过 MAX_BYTES 才置 truncated，
   * 此时客户端必须显式传 offset 才能读到剩余内容——这正是旧版"写进去读不回来"的修复点。
   */
  async read(
    requestedPath: unknown,
    options: { offset?: number; length?: number } = {},
  ): Promise<{
    ok: true;
    path: unknown;
    size: number;
    truncated: boolean;
    content: string;
    offset: number;
    nextOffset: number;
  }> {
    const offset = options.offset ?? 0;
    const length = options.length ?? MAX_BYTES;
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new AppError(400, "FILE_READ_RANGE_INVALID", "offset 必须是非负整数");
    if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_BYTES)
      throw new AppError(400, "FILE_READ_RANGE_INVALID", `length 必须是 1..${MAX_BYTES} 的整数`);
    const target = await this.#resolve(requestedPath, false);
    const handle = await fs.promises.open(target, "r");
    try {
      const { size } = await handle.stat();
      if (offset > size) throw new AppError(400, "FILE_READ_RANGE_INVALID", "offset 超出文件大小");
      const end = Math.min(size, offset + length);
      const truncated = end < size;
      const decoder = new StringDecoder("utf8");
      const chunks: string[] = [];
      let position = offset;

      while (position < end) {
        const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, end - position));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        chunks.push(decoder.write(buffer.subarray(0, bytesRead)));
      }

      // Do not flush a truncated decoder: an incomplete code point at the byte limit must not become U+FFFD.
      let decoded = chunks.join("");
      // 预算连一个完整码点都放不下时（中文内容配 length=1），解码结果是空串：
      // 直接返回会让续读停滞，故补读该码点自身，宁可超出预算也不让分页卡死。
      if (truncated && decoded === "" && offset < size) {
        const need = Math.min(4, size - offset);
        const whole = Buffer.allocUnsafe(need);
        const { bytesRead } = await handle.read(whole, 0, need, offset);
        let width = 1;
        while (width < bytesRead && ((whole[width] ?? 0) & 0b1100_0000) === 0b1000_0000) width += 1;
        decoded = whole.subarray(0, Math.max(1, width)).toString("utf8");
      }
      const content = decoded + (truncated ? "" : decoder.end());
      // nextOffset 只推进"完整码点"消耗的字节，客户端据此续读永远不会切断多字节字符。
      // 但若预算连一个完整码点都放不下（例如中文内容配 length=1），解码结果为空会让
      // 偏移原地不动、续读死循环；此时必须跨过该码点本身，宁可超出预算也不停滞。
      let nextOffset = truncated ? offset + Buffer.byteLength(decoded, "utf8") : size;
      if (truncated && nextOffset <= offset && offset < size) {
        const extra = Math.min(4, size - offset);
        const probe = Buffer.allocUnsafe(extra);
        const { bytesRead } = await handle.read(probe, 0, extra, offset);
        let width = 1;
        while (width < bytesRead && ((probe[width] ?? 0) & 0b1100_0000) === 0b1000_0000) width += 1;
        nextOffset = offset + Math.max(1, width);
      }
      return {
        ok: true,
        path: requestedPath,
        size,
        truncated,
        content: truncated ? `${content}\n…(已截断，可分段读取)` : content,
        offset,
        nextOffset,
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
    const bytes = Buffer.byteLength(content);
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
    return { ok: true, path: requestedPath, bytes };
  }
}
