import { link, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import {
  domainError,
  NativeBackupLoadParamsSchema,
  NativeBackupSaveParamsSchema,
} from "@web-assist/contracts";

const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
function decodeBase64(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw domainError("INVALID_MESSAGE", "Backup data must be valid base64");
  }
  const data = Buffer.from(value, "base64");
  if (data.byteLength > MAX_BACKUP_BYTES) {
    throw domainError("QUOTA_EXCEEDED", "Backup exceeds the Companion size limit");
  }
  return data;
}

export class BackupCapability {
  private constructor(private readonly root: string) {}

  static async create(root: string): Promise<BackupCapability> {
    const canonical = await realpath(root);
    if (!(await stat(canonical)).isDirectory()) {
      throw domainError("INVALID_CONFIGURATION", "Backup root must be a directory");
    }
    return new BackupCapability(canonical);
  }

  async save(input: unknown, signal?: AbortSignal): Promise<{ bytes: number }> {
    const parsed = NativeBackupSaveParamsSchema.safeParse(input);
    if (!parsed.success) throw domainError("INVALID_MESSAGE", "Invalid backup save request");
    const data = decodeBase64(parsed.data.data);
    signal?.throwIfAborted();
    const target = join(this.root, parsed.data.name);
    const temporary = join(this.root, `.web-assist-${crypto.randomUUID()}.tmp`);
    await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
    try {
      signal?.throwIfAborted();
      if (parsed.data.overwrite) await rename(temporary, target);
      else {
        await link(temporary, target);
        await unlink(temporary);
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    return { bytes: data.byteLength };
  }

  async load(input: unknown, signal?: AbortSignal): Promise<{ data: string; bytes: number }> {
    const parsed = NativeBackupLoadParamsSchema.safeParse(input);
    signal?.throwIfAborted();
    if (!parsed.success) throw domainError("INVALID_MESSAGE", "Invalid backup load request");
    const target = await realpath(join(this.root, parsed.data.name));
    const relativePath = relative(this.root, target);
    if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
      throw domainError("PERMISSION_DENIED", "Backup path escapes the configured root");
    }
    const data = await readFile(target);
    signal?.throwIfAborted();
    if (data.byteLength > MAX_BACKUP_BYTES) {
      throw domainError("QUOTA_EXCEEDED", "Backup exceeds the Companion size limit");
    }
    return { data: data.toString("base64"), bytes: data.byteLength };
  }
}
