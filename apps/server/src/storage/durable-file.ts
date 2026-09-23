import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { StoragePolicy } from "./storage-policy.js";

export interface DurableFileHandle {
  writeFile(content: string): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface DurableFileOperations {
  mkdir(directory: string, options: { recursive: true; mode: number }): Promise<unknown>;
  open(file: string, flags: string | number, mode?: number): Promise<DurableFileHandle>;
  rename(from: string, to: string): Promise<void>;
  rm(file: string, options: { force: true }): Promise<void>;
}

interface DurableWriteOptions {
  readonly policy?: StoragePolicy | undefined;
  readonly files?: DurableFileOperations;
  readonly mode?: number;
  readonly randomSuffix?: () => string;
}

const defaultOperations: DurableFileOperations = {
  mkdir: (directory, options) => fs.promises.mkdir(directory, options),
  open: (file, flags, mode) => fs.promises.open(file, flags, mode),
  rename: (from, to) => fs.promises.rename(from, to),
  rm: (file, options) => fs.promises.rm(file, options),
};

export async function durableWriteFile(
  file: string,
  content: string,
  options: DurableWriteOptions = {},
): Promise<void> {
  if (options.policy) {
    const { policy, ...writeOptions } = options;
    return policy.withWrite(file, Buffer.byteLength(content), () =>
      durableWriteFile(file, content, writeOptions),
    );
  }
  const target = path.resolve(file);
  const directory = path.dirname(target);
  const files = options.files ?? defaultOperations;
  const mode = options.mode ?? 0o600;
  const suffix = options.randomSuffix?.() ?? crypto.randomBytes(8).toString("hex");
  const temporary = `${target}.${process.pid}.${suffix}.tmp`;
  await files.mkdir(directory, { recursive: true, mode: 0o700 });
  let handle: DurableFileHandle | undefined;
  try {
    handle = await files.open(temporary, "wx", mode);
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await files.rename(temporary, target);
    const directoryHandle = await files.open(directory, "r");
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await files.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
