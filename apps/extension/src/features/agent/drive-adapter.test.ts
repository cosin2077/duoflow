import { describe, expect, it } from "vitest";

import { createDriveAgentStorageAdapter } from "./drive-adapter";

describe("Drive Agent Home adapter", () => {
  it("persists verifiable sidecar metadata and binds cursors to the query", async () => {
    const files = new Map<string, Uint8Array>();
    const client = {
      async listPrefix(_clientId: string, prefix: string) {
        return [...files.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({
            id: name,
            name,
            modifiedTime: new Date(1).toISOString(),
            size: String(files.get(name)?.byteLength ?? 0),
          }));
      },
      async uploadNamed(_clientId: string, name: string, data: Uint8Array) {
        files.set(name, new Uint8Array(data));
        return { id: name, name, bytes: data.byteLength };
      },
      async downloadNamed(_clientId: string, name: string) {
        const data = files.get(name);
        if (!data) throw Object.assign(new Error("missing"), { code: "NOT_FOUND" });
        return new Uint8Array(data);
      },
      async deleteNamed(_clientId: string, name: string) {
        files.delete(name);
      },
    };
    const adapter = createDriveAgentStorageAdapter(client, "client");
    await adapter.put({
      path: "notes.json",
      content: '{"ok":true}',
      contentType: "application/json",
      recursive: false,
      limit: 50,
      offset: 0,
    });
    const page = await adapter.list({ recursive: false, limit: 1, offset: 0 });
    expect(page).toMatchObject({
      ok: true,
      truncated: false,
      entries: [{ path: "notes.json", contentType: "application/json" }],
    });
    const file = await adapter.get({ path: "notes.json", recursive: false, limit: 50, offset: 0 });
    expect(file).toMatchObject({
      ok: true,
      file: { content: '{"ok":true}', contentType: "application/json" },
    });
    await expect(
      adapter.list({
        recursive: false,
        limit: 1,
        offset: 0,
        cursor: encodeURIComponent(
          JSON.stringify({ path: "other", recursive: false, after: "notes.json" }),
        ),
      }),
    ).rejects.toThrow("INVALID_CURSOR");
    await adapter.delete({ path: "notes.json", recursive: false, limit: 50, offset: 0 });
    expect(files.size).toBe(0);
  });

  it("rejects duplicate Drive paths instead of choosing the first resource", async () => {
    const client = {
      async listPrefix() {
        return [
          { id: "one", name: "web-assist-agent-notes.json", modifiedTime: "1970-01-01" },
          { id: "two", name: "web-assist-agent-notes.json", modifiedTime: "1970-01-01" },
        ];
      },
      async downloadNamed() {
        return new TextEncoder().encode(
          JSON.stringify({
            bytes: 1,
            etag: "a".repeat(64),
            contentType: "text/plain",
            updatedAt: 1,
          }),
        );
      },
      async uploadNamed() {
        return { id: "one", name: "one", bytes: 1 };
      },
      async deleteNamed() {},
    };
    const adapter = createDriveAgentStorageAdapter(client, "client");
    await expect(adapter.list({ recursive: true, limit: 50, offset: 0 })).rejects.toThrow(
      "DUPLICATE_PATH",
    );
  });

  it("compensates a content upload when sidecar upload fails", async () => {
    const files = new Map<string, Uint8Array>();
    let failSidecar = false;
    const client = {
      async listPrefix(_clientId: string, prefix: string) {
        return [...files.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ id: name, name, modifiedTime: new Date(1).toISOString() }));
      },
      async uploadNamed(_clientId: string, name: string, data: Uint8Array) {
        if (failSidecar && name.endsWith(".wa-meta.json")) throw new Error("sidecar failed");
        files.set(name, new Uint8Array(data));
        return { id: name, name, bytes: data.byteLength };
      },
      async downloadNamed(_clientId: string, name: string) {
        const data = files.get(name);
        if (!data) throw Object.assign(new Error("missing"), { code: "NOT_FOUND" });
        return new Uint8Array(data);
      },
      async deleteNamed(_clientId: string, name: string) {
        files.delete(name);
      },
    };
    const adapter = createDriveAgentStorageAdapter(client, "client");
    await adapter.put({ path: "notes.txt", content: "before", contentType: "text/plain" });
    failSidecar = true;
    await expect(
      adapter.put({ path: "notes.txt", content: "after", contentType: "text/plain" }),
    ).rejects.toThrow("sidecar failed");
    expect(new TextDecoder().decode(files.get("web-assist-agent-notes.txt"))).toBe("before");
  });

  it("does not treat an untyped Drive read failure as a missing file", async () => {
    const client = {
      async listPrefix() {
        return [];
      },
      async downloadNamed() {
        throw new Error("missing");
      },
      async uploadNamed() {
        return { id: "id", name: "name", bytes: 1 };
      },
      async deleteNamed() {},
    };
    const adapter = createDriveAgentStorageAdapter(client, "client");

    await expect(adapter.put({ path: "notes.txt", content: "new" })).rejects.toThrow("missing");
  });

  it("propagates provider failures while downloading an existing sidecar", async () => {
    const bodyName = "web-assist-agent-notes.txt";
    const sidecarName = `${bodyName}.wa-meta.json`;
    const client = {
      async listPrefix() {
        return [
          { id: "body", name: bodyName, modifiedTime: "1970-01-01" },
          { id: "sidecar", name: sidecarName, modifiedTime: "1970-01-01" },
        ];
      },
      async downloadNamed(_clientId: string, name: string) {
        if (name === bodyName) return new TextEncoder().encode("before");
        throw Object.assign(new Error("Drive temporarily unavailable"), {
          code: "PROVIDER_ERROR",
        });
      },
      async uploadNamed() {
        return { id: "id", name: "name", bytes: 1 };
      },
      async deleteNamed() {},
    };
    const adapter = createDriveAgentStorageAdapter(client, "client");

    await expect(adapter.get({ path: "notes.txt" })).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      message: "Drive temporarily unavailable",
    });
  });

  it("restores the content when sidecar deletion fails", async () => {
    const bodyName = "web-assist-agent-notes.txt";
    const sidecarName = `${bodyName}.wa-meta.json`;
    const files = new Map<string, Uint8Array>([
      [bodyName, new TextEncoder().encode("before")],
      [
        sidecarName,
        new TextEncoder().encode(
          JSON.stringify({
            bytes: 6,
            etag: "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
            contentType: "text/plain",
            updatedAt: 1,
          }),
        ),
      ],
    ]);
    const client = {
      async listPrefix(_clientId: string, prefix: string) {
        return [...files.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ id: name, name, etag: `${name}-etag` }));
      },
      async downloadNamed(_clientId: string, name: string) {
        const data = files.get(name);
        if (!data) throw Object.assign(new Error("missing"), { code: "NOT_FOUND" });
        return new Uint8Array(data);
      },
      async uploadNamed(_clientId: string, name: string, data: Uint8Array) {
        files.set(name, new Uint8Array(data));
        return { id: name, name, bytes: data.byteLength, etag: `${name}-etag-new` };
      },
      async deleteNamed(_clientId: string, name: string) {
        if (name === sidecarName) throw new Error("sidecar delete failed");
        files.delete(name);
      },
    };
    const adapter = createDriveAgentStorageAdapter(client, "client");

    await expect(adapter.delete({ path: "notes.txt" })).rejects.toThrow("sidecar delete failed");
    expect(new TextDecoder().decode(files.get(bodyName))).toBe("before");
  });
});
