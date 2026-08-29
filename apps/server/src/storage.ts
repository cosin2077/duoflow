import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { ServerError } from "./errors";

function shortHash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
}

function readableSegment(value: string, maxLength: number): string {
  const sanitized = [...value.trim()]
    .map((character) =>
      character.charCodeAt(0) < 32 || /[\\/:*?"<>|]/u.test(character) ? "_" : character,
    )
    .join("")
    .slice(0, maxLength);
  return sanitized || "default";
}

export function userStorageSegment(username: string): string {
  return `${readableSegment(username, 48)}--${shortHash(username)}`;
}

export function originStorageSegment(origin: string): string {
  const value = origin || "unknown";
  const readable = value.replace(/[^a-zA-Z0-9._-]/gu, "_").slice(0, 96) || "unknown";
  return `${readable}--${shortHash(value)}`;
}

export function conversationStorageSegment(conversationId: string): string {
  return `${readableSegment(conversationId, 48)}--${shortHash(conversationId)}`;
}

export interface UserStoragePaths {
  base: string;
  conversations: string;
  state: string;
  config: string;
  configFile: string;
}

export function storagePaths(root: string, username: string): UserStoragePaths {
  const base = path.join(root, "web-assist-data", "users", userStorageSegment(username));
  return {
    base,
    conversations: path.join(base, "conversations"),
    state: path.join(base, "state"),
    config: path.join(base, "config"),
    configFile: path.join(base, "config", "web-assist.json"),
  };
}

export function resolveInRoot(root: string, relativePath: string): string {
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(normalizedRoot, relativePath);
  assertInRoot(normalizedRoot, resolved);
  return resolved;
}

function assertInRoot(root: string, target: string): void {
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new ServerError(400, "路径越界: 仅允许 root 目录内的文件");
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export async function resolveExistingInRoot(root: string, relativePath: string): Promise<string> {
  const lexicalTarget = resolveInRoot(root, relativePath);
  try {
    const [resolvedRoot, resolvedTarget] = await Promise.all([
      realpath(root),
      realpath(lexicalTarget),
    ]);
    assertInRoot(resolvedRoot, resolvedTarget);
    return resolvedTarget;
  } catch (error) {
    if (isNotFound(error)) throw new ServerError(404, "文件不存在");
    throw error;
  }
}

export async function resolveWriteInRoot(root: string, relativePath: string): Promise<string> {
  await mkdir(root, { recursive: true });
  const lexicalTarget = resolveInRoot(root, relativePath);
  const resolvedRoot = await realpath(root);
  try {
    const targetStat = await lstat(lexicalTarget);
    if (targetStat.isSymbolicLink()) throw new ServerError(400, "文件路径不能是符号链接");
    const resolvedTarget = await realpath(lexicalTarget);
    assertInRoot(resolvedRoot, resolvedTarget);
    return resolvedTarget;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }

  let ancestor = path.dirname(lexicalTarget);
  while (true) {
    try {
      const resolvedAncestor = await realpath(ancestor);
      assertInRoot(resolvedRoot, resolvedAncestor);
      return lexicalTarget;
    } catch (error) {
      if (!isNotFound(error)) throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw new ServerError(400, "无法解析文件父目录");
      ancestor = parent;
    }
  }
}

export async function atomicWriteJson(file: string, value: unknown): Promise<number> {
  const serialized = JSON.stringify(value);
  return atomicWriteText(file, serialized);
}

export async function atomicWriteText(file: string, value: string): Promise<number> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, value, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, file);
    await chmod(file, 0o600);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return Buffer.byteLength(value);
}

export async function readJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
