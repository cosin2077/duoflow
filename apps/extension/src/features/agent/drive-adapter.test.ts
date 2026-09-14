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
});
