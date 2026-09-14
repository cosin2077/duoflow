import {
  type AgentStorageInput,
  AgentStorageInputSchema,
  AgentStorageListPathSchema,
  AgentStoragePathSchema,
  domainError,
} from "@web-assist/contracts";
import type { WebAssistDatabase } from "../../platform/storage/database";

export interface AgentStorageFile {
  path: string;
  content: string;
  contentType: "text/plain" | "application/json";
  bytes: number;
  etag: string;
  updatedAt: number;
}

export interface AgentStorageCatalogFile {
  provider: "default" | "drive" | "server";
  path: string;
  contentType: "text/plain" | "application/json";
  content: string;
}

export interface AgentStorageCatalog {
  version: 1;
  files: AgentStorageCatalogFile[];
}

export interface AgentStorageAdapter {
  list(input: AgentStorageAdapterInput): Promise<unknown>;
  get(input: AgentStorageAdapterInput): Promise<unknown>;
  put(input: AgentStorageAdapterInput): Promise<unknown>;
  delete(input: AgentStorageAdapterInput): Promise<unknown>;
}

export type AgentStorageAdapterInput = {
  path?: string;
  recursive?: boolean;
  limit?: number;
  offset?: number;
  cursor?: string;
  content?: string;
  contentType?: "text/plain" | "application/json";
  ifMatch?: string;
  ifNoneMatch?: true;
};

export interface AgentStorageServiceOptions {
  resolveDefaultProvider?: () => Promise<"drive" | "server" | undefined>;
}

const MAX_CONTENT_BYTES = 30 * 1024 * 1024;
const MAX_CATALOG_FILES = 10_000;
const MAX_CATALOG_BYTES = 64 * 1024 * 1024;
const PREFIX = "agent-home:";

function key(provider: string, path: string) {
  return `${PREFIX}${provider}:${path}`;
}
function parseKey(value: string, provider: string): string | undefined {
  const prefix = `${PREFIX}${provider}:`;
  return value.startsWith(prefix) ? value.slice(prefix.length) : undefined;
}
async function etag(content: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}
function bytes(content: string) {
  return new TextEncoder().encode(content).byteLength;
}

export class AgentStorageService {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly adapters: Partial<Record<"drive" | "server", AgentStorageAdapter>> = {},
    private readonly options: AgentStorageServiceOptions = {},
  ) {}

  async execute(raw: unknown, context: { readOnly?: boolean } = {}) {
    const parsed = AgentStorageInputSchema.parse(raw);
    const input: AgentStorageInput = {
      ...parsed,
      limit: parsed.limit ?? (parsed.action === "get" ? 16_384 : 50),
      offset: parsed.offset ?? 0,
      recursive: parsed.recursive ?? false,
    };
    if (context.readOnly && ["put", "delete"].includes(input.action))
      throw domainError("PERMISSION_DENIED", "只读子代理不能写入 Agent Home");
    const provider =
      input.provider === "default" && this.options.resolveDefaultProvider
        ? await this.options.resolveDefaultProvider()
        : input.provider;
    if (provider === undefined) {
      throw domainError(
        "INVALID_CONFIGURATION",
        "STORAGE_PROVIDER_REQUIRED: 请先选择 Agent Home 默认目标，或显式指定 provider",
      );
    }
    if (provider !== "default") {
      const adapter = this.adapters[provider];
      if (!adapter)
        throw domainError(
          "INVALID_CONFIGURATION",
          `STORAGE_PROVIDER_UNAVAILABLE: ${provider} Agent Home provider 未就绪`,
        );
      // All provider adapter methods share the same serialized input shape. A
      // direct indexed access on the action union is inferred as a union of
      // functions by TypeScript (whose parameter becomes an intersection), so
      // normalize it to the adapter contract before dispatching.
      const fn: (input: AgentStorageAdapterInput) => Promise<unknown> = adapter[input.action];
      const adapterInput: AgentStorageAdapterInput = {
        recursive: input.recursive,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        offset: input.offset,
        ...(input.path === undefined ? {} : { path: input.path }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        ...(input.content === undefined ? {} : { content: input.content }),
        ...(input.contentType === undefined ? {} : { contentType: input.contentType }),
        ...(input.ifMatch === undefined ? {} : { ifMatch: input.ifMatch }),
        ...(input.ifNoneMatch === undefined ? {} : { ifNoneMatch: input.ifNoneMatch }),
      };
      const result = await fn(adapterInput);
      if (input.action === "get")
        return pageRemoteGetResult(result, input.offset ?? 0, input.limit ?? 16_384);
      if (input.action === "list") return validateRemoteListResult(result, input);
      return result;
    }
    switch (input.action) {
      case "list":
        return this.listLocal(input);
      case "get":
        return this.getLocal(input);
      case "put":
        return this.putLocal(input);
      case "delete":
        return this.deleteLocal(input);
    }
  }

  /** Export the complete contents of one provider for archive v3. */
  async exportCatalog(provider: "default" | "drive" | "server"): Promise<AgentStorageCatalog> {
    const files: AgentStorageCatalogFile[] = [];
    if (provider === "default") {
      const rows = await this.database.globalState.toArray();
      for (const row of rows) {
        const path = parseKey(row.key, "default");
        if (!path) continue;
        const value = row.value;
        if (!isAgentStorageFile(value))
          throw domainError("INVALID_CONFIGURATION", `Agent Home 文件 ${path} 格式无效`);
        files.push({ provider, path, contentType: value.contentType, content: value.content });
      }
      return validateCatalog({ version: 1, files });
    }
    const adapter = this.adapters[provider];
    if (!adapter)
      throw domainError("INVALID_CONFIGURATION", `STORAGE_PROVIDER_UNAVAILABLE: ${provider}`);
    let cursor: string | undefined;
    do {
      const listed = parseListResult(
        await adapter.list({
          recursive: true,
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
      for (const entry of listed.entries) {
        if (entry.type !== "file") continue;
        const path = AgentStoragePathSchema.parse(entry.path);
        const result = parseGetResult(await adapter.get({ path }));
        if (result.file.path !== path)
          throw domainError("INVALID_CONFIGURATION", `Agent Home provider 返回了错误路径：${path}`);
        files.push({
          provider,
          path,
          contentType: result.file.contentType,
          content: result.file.content,
        });
        if (files.length > MAX_CATALOG_FILES)
          throw domainError("QUOTA_EXCEEDED", "Agent Home 归档文件数量超过限制");
      }
      cursor = listed.nextCursor;
    } while (cursor !== undefined);
    return validateCatalog({ version: 1, files });
  }

  /** Import a validated archive catalog, rolling back completed provider writes on failure. */
  async importCatalog(catalogInput: unknown): Promise<{ imported: number; total: number }> {
    const catalog = validateCatalog(catalogInput);
    const unique = new Map<string, AgentStorageCatalogFile>();
    for (const file of catalog.files) {
      const key = `${file.provider}:${file.path}`;
      const previous = unique.get(key);
      if (
        previous &&
        (previous.content !== file.content || previous.contentType !== file.contentType)
      ) {
        throw domainError("REVISION_CONFLICT", `Agent Home 归档路径重复：${file.path}`);
      }
      unique.set(key, file);
    }
    const changes: Array<{ file: AgentStorageCatalogFile; before?: AgentStorageFile }> = [];
    try {
      for (const file of unique.values()) {
        const before = await this.readForArchive(file.provider, file.path);
        await this.writeForArchive(file);
        changes.push({ file, ...(before === undefined ? {} : { before }) });
      }
      return { imported: changes.length, total: unique.size };
    } catch (error) {
      for (const change of changes.reverse()) {
        try {
          if (change.before === undefined) {
            await this.deleteForArchive(change.file.provider, change.file.path);
          } else {
            await this.writeForArchive({
              provider: change.file.provider,
              path: change.before.path,
              contentType: change.before.contentType,
              content: change.before.content,
            });
          }
        } catch {
          throw domainError("UNCERTAIN_SIDE_EFFECT", "Agent Home 归档恢复失败，回滚无法确认");
        }
      }
      throw error;
    }
  }

  private async listLocal(input: AgentStorageInput) {
    const provider = "default";
    const base = input.path?.replace(/\/+$/u, "") ?? "";
    const rows = await this.database.globalState.toArray();
    const files: AgentStorageFile[] = [];
    for (const row of rows) {
      const path = parseKey(row.key, provider);
      if (!path || (base && !(path === base || path.startsWith(`${base}/`)))) continue;
      if (!input.recursive && base && path.slice(base.length + 1).includes("/")) continue;
      const value = row.value;
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const file = value as AgentStorageFile;
      if (typeof file.path === "string" && typeof file.content === "string") files.push(file);
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    const after = input.cursor
      ? decodeCursor(input.cursor, { path: base, recursive: input.recursive })
      : "";
    const entries = new Map<string, Record<string, unknown>>();
    for (const file of files) {
      const relative = base ? file.path.slice(base.length + 1) : file.path;
      if (!input.recursive && relative.includes("/")) {
        const directory = relative.slice(0, relative.indexOf("/"));
        const path = base ? `${base}/${directory}` : directory;
        const prior = entries.get(path);
        if (!prior || Number(prior.updatedAt) < file.updatedAt)
          entries.set(path, { type: "directory", path, updatedAt: file.updatedAt });
        continue;
      }
      const { content: _content, ...metadata } = file;
      entries.set(file.path, { type: "file", ...metadata });
    }
    const ordered = [...entries.values()].sort((a, b) =>
      String(a.path).localeCompare(String(b.path)),
    );
    const selected = ordered
      .filter((entry) => String(entry.path) > after)
      .slice(0, input.limit ?? 50);
    const last = selected.at(-1);
    const truncated = ordered.some(
      (entry) => String(entry.path) > String(selected.at(-1)?.path ?? after),
    );
    return {
      ok: true,
      entries: selected,
      truncated,
      ...(truncated && last
        ? {
            nextCursor: encodeCursor(String(last.path), {
              path: base,
              recursive: input.recursive,
            }),
          }
        : {}),
    };
  }

  private async getLocal(input: AgentStorageInput) {
    const path = AgentStoragePathSchema.parse(input.path);
    const row = await this.database.globalState.get(key("default", path));
    if (!row) throw domainError("NOT_FOUND", "Agent Home file does not exist");
    const file = row.value as AgentStorageFile;
    return {
      ok: true,
      file: { ...file, ...pageContent(file.content, input.offset ?? 0, input.limit ?? 16_384) },
    };
  }

  private async putLocal(input: AgentStorageInput) {
    const path = AgentStoragePathSchema.parse(input.path);
    const content = input.content ?? "";
    const contentType = input.contentType ?? "text/plain";
    const size = bytes(content);
    if (size > MAX_CONTENT_BYTES)
      throw domainError("QUOTA_EXCEEDED", "Agent Home 单文件超过 30 MiB");
    if (contentType === "application/json") {
      try {
        JSON.parse(content);
      } catch {
        throw domainError("INVALID_MESSAGE", "application/json content 不是合法 JSON");
      }
    }
    const id = key("default", path);
    const file: AgentStorageFile = {
      path,
      content,
      contentType,
      bytes: size,
      etag: await etag(content),
      updatedAt: Date.now(),
    };
    await this.database.transaction("rw", this.database.globalState, async () => {
      const current = await this.database.globalState.get(id);
      const currentFile = current?.value as AgentStorageFile | undefined;
      if (input.ifNoneMatch === true && currentFile)
        throw domainError("REVISION_CONFLICT", "文件已存在");
      if (input.ifMatch !== undefined && (!currentFile || currentFile.etag !== input.ifMatch))
        throw domainError("REVISION_CONFLICT", "文件 etag 不匹配");
      await this.database.globalState.put({ key: id, value: file, updatedAt: file.updatedAt });
    });
    const { content: _content, ...metadata } = file;
    return { ok: true, file: metadata };
  }

  private async deleteLocal(input: AgentStorageInput) {
    const path = AgentStoragePathSchema.parse(input.path);
    const id = key("default", path);
    await this.database.transaction("rw", this.database.globalState, async () => {
      const current = await this.database.globalState.get(id);
      const file = current?.value as AgentStorageFile | undefined;
      if (!file) throw domainError("NOT_FOUND", "Agent Home file does not exist");
      if (input.ifMatch !== undefined && file.etag !== input.ifMatch)
        throw domainError("REVISION_CONFLICT", "文件 etag 不匹配");
      await this.database.globalState.delete(id);
    });
    return { ok: true, path, deleted: true as const };
  }

  private async readForArchive(
    provider: "default" | "drive" | "server",
    path: string,
  ): Promise<AgentStorageFile | undefined> {
    if (provider === "default") {
      const row = await this.database.globalState.get(key(provider, path));
      if (!row || !isAgentStorageFile(row.value)) return undefined;
      return row.value;
    }
    const adapter = this.adapters[provider];
    if (!adapter)
      throw domainError("INVALID_CONFIGURATION", `STORAGE_PROVIDER_UNAVAILABLE: ${provider}`);
    try {
      return parseGetResult(await adapter.get({ path })).file;
    } catch (error) {
      if (error instanceof Error && /not.?found|不存在|missing/iu.test(error.message))
        return undefined;
      throw error;
    }
  }

  private async writeForArchive(file: AgentStorageCatalogFile): Promise<void> {
    if (file.provider === "default") {
      await this.putLocal({
        action: "put",
        provider: "default",
        path: file.path,
        content: file.content,
        contentType: file.contentType,
        recursive: false,
        limit: 50,
        offset: 0,
      });
      return;
    }
    const adapter = this.adapters[file.provider];
    if (!adapter)
      throw domainError("INVALID_CONFIGURATION", `STORAGE_PROVIDER_UNAVAILABLE: ${file.provider}`);
    const before = await this.readForArchive(file.provider, file.path);
    await adapter.put({
      path: file.path,
      content: file.content,
      contentType: file.contentType,
      ...(before === undefined ? { ifNoneMatch: true as const } : { ifMatch: before.etag }),
    });
  }

  private async deleteForArchive(
    provider: "default" | "drive" | "server",
    path: string,
  ): Promise<void> {
    if (provider === "default") {
      await this.database.globalState.delete(key(provider, path));
      return;
    }
    const adapter = this.adapters[provider];
    if (!adapter)
      throw domainError("INVALID_CONFIGURATION", `STORAGE_PROVIDER_UNAVAILABLE: ${provider}`);
    const before = await this.readForArchive(provider, path);
    if (before !== undefined) await adapter.delete({ path, ifMatch: before.etag });
  }
}

function isAgentStorageFile(value: unknown): value is AgentStorageFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const file = value as Partial<AgentStorageFile>;
  return (
    typeof file.path === "string" &&
    AgentStoragePathSchema.safeParse(file.path).success &&
    typeof file.content === "string" &&
    (file.contentType === "text/plain" || file.contentType === "application/json") &&
    typeof file.bytes === "number" &&
    Number.isSafeInteger(file.bytes) &&
    file.bytes >= 0 &&
    file.bytes <= MAX_CONTENT_BYTES &&
    bytes(file.content) === file.bytes &&
    typeof file.etag === "string" &&
    /^[a-f0-9]{64}$/u.test(file.etag) &&
    typeof file.updatedAt === "number" &&
    Number.isFinite(file.updatedAt) &&
    file.updatedAt >= 0 &&
    (file.contentType !== "application/json" || isJson(file.content))
  );
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function validateCatalog(value: unknown): AgentStorageCatalog {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw domainError("INVALID_CONFIGURATION", "Agent Home catalog 格式无效");
  }
  const input = value as { version?: unknown; files?: unknown };
  if (
    input.version !== 1 ||
    !Array.isArray(input.files) ||
    input.files.length > MAX_CATALOG_FILES
  ) {
    throw domainError("INVALID_CONFIGURATION", "Agent Home catalog 版本或数量无效");
  }
  let bytesTotal = 0;
  const files = input.files.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw domainError("INVALID_CONFIGURATION", "Agent Home catalog 文件格式无效");
    }
    const file = raw as Partial<AgentStorageCatalogFile>;
    if (file.provider !== "default" && file.provider !== "drive" && file.provider !== "server") {
      throw domainError("INVALID_CONFIGURATION", "Agent Home catalog provider 无效");
    }
    const path = AgentStoragePathSchema.parse(file.path);
    if (
      typeof file.content !== "string" ||
      (file.contentType !== "text/plain" && file.contentType !== "application/json")
    ) {
      throw domainError("INVALID_CONFIGURATION", `Agent Home catalog 文件字段无效：${path}`);
    }
    if (file.contentType === "application/json") {
      try {
        JSON.parse(file.content);
      } catch {
        throw domainError("INVALID_CONFIGURATION", `Agent Home JSON 正文无效：${path}`);
      }
    }
    bytesTotal += bytes(file.content);
    if (bytesTotal > MAX_CATALOG_BYTES)
      throw domainError("QUOTA_EXCEEDED", "Agent Home 归档正文超过 64 MiB");
    return { provider: file.provider, path, contentType: file.contentType, content: file.content };
  });
  return { version: 1, files };
}

function parseListResult(value: unknown): {
  entries: Array<{ type: string; path: string }>;
  nextCursor?: string;
} {
  const result = validateRemoteListResult(value, {
    action: "list",
    provider: "default",
    recursive: true,
    limit: 100,
    offset: 0,
  });
  return {
    entries: result.entries as Array<{ type: string; path: string }>,
    ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
  };
}

function validateRemoteListResult(value: unknown, input: AgentStorageInput) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw domainError("INVALID_CONFIGURATION", "Agent Home list 响应无效");
  }
  const result = value as {
    ok?: unknown;
    entries?: unknown;
    truncated?: unknown;
    nextCursor?: unknown;
  };
  if (!Array.isArray(result.entries) || typeof result.truncated !== "boolean") {
    throw domainError("INVALID_CONFIGURATION", "Agent Home list 响应无效");
  }
  if (result.truncated && result.entries.length === 0) {
    throw domainError("INVALID_CONFIGURATION", "Agent Home list 截断响应为空");
  }
  const entries = result.entries.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw domainError("INVALID_CONFIGURATION", "Agent Home list entry 无效");
    }
    const entry = raw as Record<string, unknown>;
    const path = typeof entry.path === "string" ? entry.path : "";
    if (entry.type === "directory") {
      if (
        !AgentStorageListPathSchema.safeParse(path).success ||
        typeof entry.updatedAt !== "number" ||
        !Number.isFinite(entry.updatedAt)
      ) {
        throw domainError("INVALID_CONFIGURATION", "Agent Home directory entry 无效");
      }
      return { type: "directory" as const, path, updatedAt: entry.updatedAt };
    }
    if (entry.type !== "file" || !isAgentStorageMetadata(entry)) {
      throw domainError("INVALID_CONFIGURATION", "Agent Home file entry 无效");
    }
    return {
      type: "file" as const,
      path,
      contentType: entry.contentType,
      bytes: entry.bytes,
      etag: entry.etag,
      updatedAt: entry.updatedAt,
    };
  });
  if (result.nextCursor !== undefined && typeof result.nextCursor !== "string") {
    throw domainError("INVALID_CONFIGURATION", "Agent Home list cursor 无效");
  }
  if (result.truncated && typeof result.nextCursor !== "string") {
    throw domainError("INVALID_CONFIGURATION", "Agent Home list 缺少 nextCursor");
  }
  if (!result.truncated && result.nextCursor !== undefined) {
    throw domainError("INVALID_CONFIGURATION", "Agent Home list 未截断时不应返回 nextCursor");
  }
  if (result.nextCursor !== undefined) {
    const after = decodeCursor(result.nextCursor, {
      path: input.path?.replace(/\/+$/u, "") ?? "",
      recursive: input.recursive ?? false,
    });
    const last = entries.at(-1);
    if (!last || after !== String(last.path))
      throw domainError("INVALID_CONFIGURATION", "Agent Home list cursor 未向前推进");
    if (input.cursor !== undefined) {
      const previous = decodeCursor(input.cursor, {
        path: input.path?.replace(/\/+$/u, "") ?? "",
        recursive: input.recursive ?? false,
      });
      if (after <= previous)
        throw domainError("INVALID_CONFIGURATION", "Agent Home list cursor 未向前推进");
    }
  }
  return {
    ok: true,
    entries,
    truncated: result.truncated,
    ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
  };
}

function isAgentStorageMetadata(value: Record<string, unknown>): boolean {
  return (
    typeof value.path === "string" &&
    AgentStoragePathSchema.safeParse(value.path).success &&
    (value.contentType === "text/plain" || value.contentType === "application/json") &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0 &&
    value.bytes <= MAX_CONTENT_BYTES &&
    typeof value.etag === "string" &&
    /^[a-f0-9]{64}$/u.test(value.etag) &&
    typeof value.updatedAt === "number" &&
    Number.isFinite(value.updatedAt) &&
    value.updatedAt >= 0
  );
}

function parseGetResult(value: unknown): { file: AgentStorageFile } {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("file" in value) ||
    !isAgentStorageFile(value.file)
  ) {
    throw domainError("INVALID_CONFIGURATION", "Agent Home get 响应无效");
  }
  return { file: value.file };
}

function pageRemoteGetResult(value: unknown, offset: number, limit: number) {
  const parsed = parseGetResult(value);
  return { ok: true, file: { ...parsed.file, ...pageContent(parsed.file.content, offset, limit) } };
}

function pageContent(content: string, offset: number, limit: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.length) {
    throw domainError("INVALID_MESSAGE", "get offset 不能超过正文长度且必须为非负整数");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 65_536) {
    throw domainError("INVALID_MESSAGE", "get limit 必须为 1..65536 的整数");
  }
  let start = offset;
  if (start > 0 && start < content.length && /[\uDC00-\uDFFF]/u.test(content[start] ?? ""))
    start -= 1;
  let end = Math.min(content.length, start + limit);
  if (
    end < content.length &&
    /[\uD800-\uDBFF]/u.test(content[end - 1] ?? "") &&
    /[\uDC00-\uDFFF]/u.test(content[end] ?? "")
  )
    end += 1;
  const page = content.slice(start, end);
  return {
    content: page,
    totalChars: content.length,
    nextOffset: end < content.length ? end : null,
    eof: end >= content.length,
  };
}

function encodeCursor(path: string, query: { path?: string; recursive?: boolean } = {}) {
  return encodeURIComponent(
    JSON.stringify({ path: query.path ?? "", recursive: query.recursive ?? false, after: path }),
  );
}
function decodeCursor(value: string, query: { path?: string; recursive?: boolean } = {}) {
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as {
      path?: unknown;
      recursive?: unknown;
      after?: unknown;
    };
    if (
      typeof parsed.after !== "string" ||
      parsed.path !== (query.path ?? "") ||
      parsed.recursive !== (query.recursive ?? false)
    )
      throw new Error();
    return parsed.after;
  } catch {
    throw domainError("INVALID_MESSAGE", "Agent Home cursor 无效或与查询不匹配");
  }
}
