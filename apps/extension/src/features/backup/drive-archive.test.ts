import { describe, expect, it } from "vitest";

import { ArchiveManifestSchema, archiveHash, createArchivePart } from "./archive";
import { listArchiveSnapshots } from "./archive-transfer";
import { createDriveArchiveAdapter } from "./drive-archive";

async function fixture(createdAt: number) {
  const chunks = new Map<string, string>();
  const globals = await createArchivePart({ settings: {}, siteData: {}, memo: null }, chunks);
  const site = await createArchivePart(
    {
      origin: "https://example.test",
      url: "https://example.test/",
      convData: { conversations: {} },
      anchorConversations: [],
      runtimeTasks: [],
      annotationsV3: { schemaVersion: 3, annotations: [] },
    },
    chunks,
  );
  const manifest = ArchiveManifestSchema.parse({
    app: "web-assist-archive",
    version: 5,
    id: `snapshot_${"a".repeat(32)}`,
    createdAt,
    device: { id: `device_${"b".repeat(32)}`, name: "Test" },
    globals,
    sites: [
      {
        origin: "https://example.test",
        revision: "c".repeat(32),
        updatedAt: createdAt,
        data: site,
        counts: { conversations: 0, annotations: 0, attachments: 0, tasks: 0 },
        history: { url: "https://example.test/", conversations: [] },
      },
    ],
    coverage: { knownOrigins: ["https://example.test"], missingOrigins: [], limitations: [] },
  });
  return { manifest, chunks };
}

describe("Drive archive object identity", () => {
  it("lists and restores duplicate logical IDs by the selected Drive file ID", async () => {
    const first = await fixture(1);
    const second = { ...first, manifest: { ...first.manifest, createdAt: 2 } };
    const files = [
      { id: "drive-first", name: `web-assist-archive-snapshot-${first.manifest.id}.json` },
      { id: "drive-second", name: `web-assist-archive-snapshot-${second.manifest.id}.json` },
    ];
    const payloads = new Map([
      ["drive-first", JSON.stringify(first.manifest)],
      ["drive-second", JSON.stringify(second.manifest)],
    ]);
    const client = {
      async listNamed(_clientId: string, name: string) {
        return files.filter((file) => file.name === name);
      },
      async listPrefix() {
        return files;
      },
      async uploadNamed() {
        return { id: "uploaded", name: "uploaded", bytes: 0 };
      },
      async downloadNamed() {
        throw new Error("ambiguous named download should not be used for selected restore");
      },
      async downloadFileId(_clientId: string, id: string) {
        const payload = payloads.get(id);
        if (!payload) throw new Error("missing file");
        return new TextEncoder().encode(payload);
      },
    };
    const adapter = createDriveArchiveAdapter(client, "client");
    const listed = await listArchiveSnapshots(adapter);
    expect(listed.map((item) => (item as { sourceId?: string }).sourceId)).toEqual([
      "drive-second",
      "drive-first",
    ]);
    const selected = await adapter.getSnapshot(first.manifest.id, { sourceId: "drive-first" });
    expect(selected).toEqual(first.manifest);
  });

  it("uses the userscript archive names and chunk envelope while reading legacy raw chunks", async () => {
    const chunks = new Map<string, Uint8Array>();
    const client = {
      async listNamed(_clientId: string, name: string) {
        return chunks.has(name) ? [{ id: name, name }] : [];
      },
      async listPrefix() {
        return [];
      },
      async uploadNamed(_clientId: string, name: string, data: Uint8Array) {
        chunks.set(name, data);
        return { id: name, name, bytes: data.byteLength };
      },
      async downloadNamed(_clientId: string, name: string) {
        const value = chunks.get(name);
        if (!value) throw new Error("missing chunk");
        return value;
      },
      async downloadFileId(_clientId: string, id: string) {
        const value = chunks.get(id);
        if (!value) throw new Error("missing chunk");
        return value;
      },
    };
    const adapter = createDriveArchiveAdapter(client, "client");
    const data = "chunk body";
    const hash = await archiveHash(data);
    await adapter.putChunk(hash, data);
    expect([...chunks.keys()]).toEqual([`wa-archive-chunk-${hash}.json`]);
    expect(JSON.parse(new TextDecoder().decode(chunks.values().next().value))).toEqual({ data });
    await expect(adapter.getChunk(hash)).resolves.toBe(data);

    const legacyHash = await archiveHash("legacy body");
    chunks.set(
      `web-assist-archive-chunk-${legacyHash}.json`,
      new TextEncoder().encode("legacy body"),
    );
    await expect(adapter.getChunk(legacyHash)).resolves.toBe("legacy body");
  });
});
