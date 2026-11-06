import "fake-indexeddb/auto";
import { domainError } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { type AgentStorageAdapter, AgentStorageService } from "./agent-storage";

const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function create() {
  const database = new WebAssistDatabase(`agent-storage-${crypto.randomUUID()}`);
  databases.push(database);
  return new AgentStorageService(database);
}

describe("AgentStorageService", () => {
  it("支持默认 provider 的 put/get/list/delete 与 etag 条件写", async () => {
    const service = create();
    const put = await service.execute({
      action: "put",
      path: "notes/a.json",
      contentType: "application/json",
      content: '{"ok":true}',
      ifNoneMatch: true,
    });
    expect(put).toMatchObject({
      ok: true,
      file: { path: "notes/a.json", contentType: "application/json" },
    });
    const etag = (put as { file: { etag: string } }).file.etag;
    await expect(
      service.execute({
        action: "put",
        path: "notes/a.json",
        contentType: "application/json",
        content: "{}",
        ifNoneMatch: true,
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    const get = await service.execute({ action: "get", path: "notes/a.json" });
    expect(get).toMatchObject({ file: { content: '{"ok":true}', etag } });
    expect(await service.execute({ action: "list", path: "notes" })).toMatchObject({
      entries: [{ path: "notes/a.json" }],
    });
    await service.execute({ action: "delete", path: "notes/a.json", ifMatch: etag });
    await expect(service.execute({ action: "get", path: "notes/a.json" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("拒绝非法路径、非法 JSON 与只读写入", async () => {
    const service = create();
    await expect(
      service.execute({
        action: "put",
        path: "../secret",
        contentType: "text/plain",
        content: "x",
      }),
    ).rejects.toThrow();
    await expect(
      service.execute({
        action: "put",
        path: "state.json",
        contentType: "application/json",
        content: "not-json",
      }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(
      service.execute(
        { action: "put", path: "state.txt", contentType: "text/plain", content: "x" },
        { readOnly: true },
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("支持默认 provider catalog 导出、删除后导入并恢复正文和 etag", async () => {
    const service = create();
    await service.execute({
      action: "put",
      path: "catalog/a.txt",
      contentType: "text/plain",
      content: "alpha",
    });
    await service.execute({
      action: "put",
      path: "catalog/b.json",
      contentType: "application/json",
      content: '{"ok":true}',
    });
    const catalog = await service.exportCatalog("default");
    expect(catalog).toMatchObject({
      version: 1,
      files: [
        { provider: "default", path: "catalog/a.txt", content: "alpha" },
        { provider: "default", path: "catalog/b.json", contentType: "application/json" },
      ],
    });
    await service.execute({ action: "delete", path: "catalog/a.txt" });
    await service.execute({ action: "delete", path: "catalog/b.json" });
    await expect(service.importCatalog(catalog)).resolves.toEqual({ imported: 2, total: 2 });
    await expect(service.execute({ action: "get", path: "catalog/a.txt" })).resolves.toMatchObject({
      file: { content: "alpha", etag: expect.stringMatching(/^[a-f0-9]{64}$/u) },
    });
  });

  it("通过远端 adapter 分页导出并导入，保持 provider 身份", async () => {
    const files = new Map<
      string,
      {
        content: string;
        contentType: "text/plain" | "application/json";
        etag: string;
        updatedAt: number;
      }
    >();
    const remote: AgentStorageAdapter = {
      async list(input) {
        const paths = [...files.keys()]
          .sort()
          .filter((path) => !input.cursor || path > input.cursor);
        const page = paths.slice(0, input.limit ?? 50);
        return {
          ok: true,
          entries: page.map((path) => {
            const file = files.get(path);
            if (!file) throw new Error("missing test file");
            return {
              type: "file",
              path,
              contentType: file.contentType,
              bytes: new TextEncoder().encode(file.content).byteLength,
              etag: file.etag,
              updatedAt: file.updatedAt,
            };
          }),
          truncated: paths.length > page.length,
          ...(paths.length > page.length && page.at(-1)
            ? {
                nextCursor: encodeURIComponent(
                  JSON.stringify({ path: "", recursive: true, after: page.at(-1) }),
                ),
              }
            : {}),
        };
      },
      async get(input) {
        const file = files.get(String(input.path));
        if (!file) throw domainError("NOT_FOUND", "not found");
        return {
          ok: true,
          file: {
            type: "file",
            path: String(input.path),
            ...file,
            bytes: new TextEncoder().encode(file.content).byteLength,
          },
        };
      },
      async put(input) {
        const path = String(input.path);
        if (input.ifNoneMatch && files.has(path)) throw new Error("conflict");
        if (input.ifMatch && files.get(path)?.etag !== input.ifMatch) throw new Error("conflict");
        const content = String(input.content ?? "");
        const record = {
          content,
          contentType: input.contentType ?? "text/plain",
          etag: "a".repeat(64),
          updatedAt: 1,
        } as const;
        files.set(path, record);
        return {
          ok: true,
          file: {
            type: "file",
            path,
            contentType: record.contentType,
            etag: record.etag,
            updatedAt: record.updatedAt,
            bytes: new TextEncoder().encode(content).byteLength,
          },
        };
      },
      async delete(input) {
        files.delete(String(input.path));
        return { ok: true, path: String(input.path), deleted: true };
      },
    };
    const database = new WebAssistDatabase(`agent-storage-remote-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new AgentStorageService(database, { server: remote });
    await service.execute({
      action: "put",
      provider: "server",
      path: "remote/a.txt",
      contentType: "text/plain",
      content: "remote",
    });
    const catalog = await service.exportCatalog("server");
    expect(catalog.files).toEqual([
      expect.objectContaining({ provider: "server", path: "remote/a.txt", content: "remote" }),
    ]);
    await service.execute({ action: "delete", provider: "server", path: "remote/a.txt" });
    await service.importCatalog(catalog);
    await expect(
      service.execute({ action: "get", provider: "server", path: "remote/a.txt" }),
    ).resolves.toMatchObject({ file: { content: "remote" } });
  });

  it("rolls back remote catalog writes after an interrupted Worker restore", async () => {
    const files = new Map<
      string,
      {
        content: string;
        contentType: "text/plain" | "application/json";
        etag: string;
        updatedAt: number;
      }
    >();
    const etagFor = (content: string) =>
      content === "before" ? "a".repeat(64) : content === "after" ? "b".repeat(64) : "c".repeat(64);
    files.set("remote/a.txt", {
      content: "before",
      contentType: "text/plain",
      etag: etagFor("before"),
      updatedAt: 1,
    });
    const remote: AgentStorageAdapter = {
      async list() {
        return {
          ok: true,
          truncated: false,
          entries: [...files.entries()].map(([path, file]) => ({
            type: "file" as const,
            path,
            contentType: file.contentType,
            bytes: new TextEncoder().encode(file.content).byteLength,
            etag: file.etag,
            updatedAt: file.updatedAt,
          })),
        };
      },
      async get(input) {
        const file = files.get(String(input.path));
        if (!file) throw domainError("NOT_FOUND", "not found");
        return {
          ok: true,
          file: {
            type: "file" as const,
            path: String(input.path),
            ...file,
            bytes: new TextEncoder().encode(file.content).byteLength,
          },
        };
      },
      async put(input) {
        const path = String(input.path);
        const previous = files.get(path);
        if (input.ifNoneMatch && previous) throw domainError("REVISION_CONFLICT", "exists");
        if (input.ifMatch !== undefined && previous?.etag !== input.ifMatch)
          throw domainError("REVISION_CONFLICT", "etag changed");
        const content = String(input.content ?? "");
        const file = {
          content,
          contentType: input.contentType ?? "text/plain",
          etag: etagFor(content),
          updatedAt: Date.now(),
        } as const;
        files.set(path, file);
        return {
          ok: true,
          file: {
            type: "file" as const,
            path,
            ...file,
            bytes: new TextEncoder().encode(content).byteLength,
          },
        };
      },
      async delete(input) {
        const path = String(input.path);
        const previous = files.get(path);
        if (input.ifMatch !== undefined && previous?.etag !== input.ifMatch)
          throw domainError("REVISION_CONFLICT", "etag changed");
        files.delete(path);
        return { ok: true, path, deleted: true };
      },
    };
    const database = new WebAssistDatabase(`agent-storage-crash-rollback-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new AgentStorageService(database, { server: remote });
    const catalog = {
      version: 1 as const,
      files: [
        {
          provider: "server" as const,
          path: "remote/a.txt",
          contentType: "text/plain" as const,
          content: "after",
        },
        {
          provider: "server" as const,
          path: "remote/new.txt",
          contentType: "text/plain" as const,
          content: "created",
        },
      ],
    };
    const rollback = await service.captureImportRollback(catalog);

    await service.importCatalog(catalog, rollback);
    await service.rollbackImport(rollback);

    await expect(
      service.execute({ action: "get", provider: "server", path: "remote/a.txt" }),
    ).resolves.toMatchObject({ file: { content: "before" } });
    await expect(
      service.execute({ action: "get", provider: "server", path: "remote/new.txt" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const staleRollback = await service.captureImportRollback(catalog);
    files.set("remote/a.txt", {
      content: "changed elsewhere",
      contentType: "text/plain",
      etag: "d".repeat(64),
      updatedAt: Date.now(),
    });
    await expect(service.rollbackImport(staleRollback)).rejects.toMatchObject({
      code: "UNCERTAIN_SIDE_EFFECT",
    });
    expect(files.get("remote/a.txt")?.content).toBe("changed elsewhere");
  });

  it("远端恢复写入失败且补偿也失败时报告不确定副作用", async () => {
    const database = new WebAssistDatabase(`agent-storage-rollback-${crypto.randomUUID()}`);
    databases.push(database);
    let writes = 0;
    const remote: AgentStorageAdapter = {
      async list() {
        return { ok: true, entries: [], truncated: false };
      },
      async get(input) {
        if (writes === 0 || String(input.path) !== "one.txt")
          throw domainError("NOT_FOUND", "not found");
        return {
          ok: true,
          file: {
            path: "one.txt",
            content: "1",
            contentType: "text/plain" as const,
            bytes: 1,
            etag: "a".repeat(64),
            updatedAt: 1,
          },
        };
      },
      async put(input) {
        writes += 1;
        if (writes >= 2) throw new Error("provider offline");
        return {
          ok: true,
          file: {
            path: String(input.path),
            content: String(input.content),
            contentType: input.contentType ?? "text/plain",
            bytes: 1,
            etag: "a".repeat(64),
            updatedAt: 1,
          },
        };
      },
      async delete() {
        throw new Error("provider offline");
      },
    };
    const service = new AgentStorageService(database, { server: remote });
    await expect(
      service.importCatalog({
        version: 1,
        files: [
          { provider: "server", path: "one.txt", contentType: "text/plain", content: "1" },
          { provider: "server", path: "two.txt", contentType: "text/plain", content: "2" },
        ],
      }),
    ).rejects.toMatchObject({ code: "UNCERTAIN_SIDE_EFFECT" });
  });
});
