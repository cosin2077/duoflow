import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

import {
  ArchiveManifestSchema,
  createArchivePart,
  readArchivePart,
  validateArchiveBundle,
} from "./archive";
import {
  type ArchiveAdapter,
  downloadArchive,
  listArchiveSnapshots,
  serializeArchiveUpload,
  uploadArchive,
  uploadArchiveAgainstLatest,
} from "./archive-transfer";
import { createServerArchiveAdapter } from "./server-archive";

async function bundle() {
  const chunks = new Map<string, string>();
  const globals = await createArchivePart(
    { settings: {}, siteData: {}, sharedStore: { data: {}, memos: {} } },
    chunks,
  );
  const site = await createArchivePart(
    {
      origin: "https://example.test",
      url: "https://example.test/",
      convData: { conversations: { one: { id: "one", messages: [] } } },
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
    createdAt: 1,
    device: { id: `device_${"b".repeat(32)}`, name: "Test" },
    globals,
    sites: [
      {
        origin: "https://example.test",
        revision: "c".repeat(32),
        updatedAt: 1,
        data: site,
        counts: { conversations: 1, annotations: 0, attachments: 0, tasks: 0 },
        history: {
          url: "https://example.test/",
          conversations: [{ id: "one", title: "未命名会话", createdAt: 0, updatedAt: 0 }],
        },
      },
    ],
    coverage: { knownOrigins: ["https://example.test"], missingOrigins: [], limitations: [] },
  });
  return { manifest, chunks };
}

describe("archive v1 integrity", () => {
  it("requires the Agent Home part for archive v2", async () => {
    const { manifest } = await bundle();
    expect(ArchiveManifestSchema.safeParse({ ...manifest, version: 2 }).success).toBe(false);
  });

  it("passes the frozen upstream Client validator with the same manifest and chunks", async () => {
    const { manifest, chunks } = await bundle();
    const source = await readFile(
      resolve(
        import.meta.dirname,
        "../../../../../../web-assist-server/userscript/tampermonkey.web-assist.js",
      ),
      "utf8",
    );
    const start = source.indexOf("  function normalizePageAnnotationArchive(");
    const end = source.indexOf("  function createArchiveTransfer(", start);
    const byteStart = source.indexOf("  function serializedGmValueBytes(");
    const byteEnd = source.indexOf("  function setGmValue(", byteStart);
    const helperStart = source.indexOf('  const GM_SHARED_STORE = "wa_shared_store";');
    const helperEnd = source.indexOf("  function createSharedStore(", helperStart);
    if (
      start < 0 ||
      end < start ||
      byteStart < 0 ||
      byteEnd < byteStart ||
      helperStart < 0 ||
      helperEnd < helperStart
    ) {
      throw new Error("Upstream archive entrypoints changed");
    }
    const context = vm.createContext({
      TextEncoder,
      TextDecoder,
      Uint8Array,
      DataView,
      URL,
      crypto: webcrypto,
      manifestText: JSON.stringify(manifest),
      chunkText: JSON.stringify(Object.fromEntries(chunks)),
      PA_MAX_ORIGIN_ITEMS: 5_000,
      ARCHIVE_HISTORY_MAX_CHUNKS: 10_000,
      ARCHIVE_HISTORY_MAX_BYTES: 256 * 1024 * 1024,
      ARCHIVE_GLOBAL_MAX_BYTES: 256 * 1024 * 1024,
    });
    vm.runInContext(
      `${source.slice(start, end)}\n${source.slice(byteStart, byteEnd)}\n${source.slice(helperStart, helperEnd)}`,
      context,
    );
    const verified: unknown = await vm.runInContext(
      `
      const archive = createAgentArchive({ get: (key, fallback) => fallback, crypto });
      const chunks = JSON.parse(chunkText);
      archive.validateSnapshot(JSON.parse(manifestText), async (hash) => chunks[hash]);
    `,
      context,
    );
    expect(verified).toMatchObject({ sites: [{ data: { origin: "https://example.test" } }] });
  });

  it("splits Unicode JSON within the upstream UTF-8 chunk limit and round-trips it", async () => {
    const value = { text: "中文🧑‍💻".repeat(100_000) };
    const chunks = new Map<string, string>();
    const part = await createArchivePart(value, chunks);
    expect(part.chunks.length).toBeGreaterThan(1);
    for (const ref of part.chunks) {
      expect(ref.hash).toMatch(/^[a-f0-9]{64}$/);
      expect(ref.bytes).toBeLessThanOrEqual(512 * 1024);
      expect(ref.bytes).toBe(new TextEncoder().encode(chunks.get(ref.hash)).byteLength);
    }
    await expect(readArchivePart(part, async (hash) => chunks.get(hash))).resolves.toEqual(value);
  });

  it("validates both content and actual per-site counts", async () => {
    const { manifest, chunks } = await bundle();
    const verified = await validateArchiveBundle(manifest, async (hash) => chunks.get(hash));
    expect(verified.sites[0]?.data.origin).toBe("https://example.test");
    const site = manifest.sites[0];
    if (!site) throw new Error("Missing fixture site");
    site.counts.conversations = 2;
    await expect(
      validateArchiveBundle(manifest, async (hash) => chunks.get(hash)),
    ).rejects.toThrow();
  });

  it.each(["missing", "corrupt", "bytes"])("rejects %s chunks", async (failure) => {
    const { manifest, chunks } = await bundle();
    const ref = manifest.globals.chunks[0];
    if (!ref) throw new Error("Missing fixture chunk");
    if (failure === "missing") chunks.delete(ref.hash);
    if (failure === "corrupt") chunks.set(ref.hash, "corrupted");
    if (failure === "bytes") ref.bytes += 1;
    await expect(
      validateArchiveBundle(manifest, async (hash) => chunks.get(hash)),
    ).rejects.toThrow();
  });

  it("rejects inconsistent totals and resource limits before fetching chunks", async () => {
    const { manifest } = await bundle();
    let reads = 0;
    const read = async () => {
      reads += 1;
      return "";
    };
    await expect(validateArchiveBundle(manifest, read, { maxBytes: 1 })).rejects.toThrow();
    expect(reads).toBe(0);
    manifest.globals.bytes += 1;
    await expect(validateArchiveBundle(manifest, read)).rejects.toThrow();
    expect(reads).toBe(0);
  });

  it("rejects duplicate origins and impossible coverage", async () => {
    const { manifest } = await bundle();
    expect(
      ArchiveManifestSchema.safeParse({
        ...manifest,
        sites: [...manifest.sites, ...manifest.sites],
      }).success,
    ).toBe(false);
    expect(
      ArchiveManifestSchema.safeParse({
        ...manifest,
        coverage: { ...manifest.coverage, missingOrigins: ["https://example.test"] },
      }).success,
    ).toBe(false);
  });

  it("does not accept matching hashes with the wrong site identity or conversation IDs", async () => {
    const { manifest, chunks } = await bundle();
    const site = manifest.sites[0];
    if (!site) throw new Error("Missing fixture site");
    site.data = await createArchivePart(
      {
        origin: "https://other.test",
        convData: { conversations: {} },
        inlineConversations: [],
        runtimeTasks: [],
      },
      chunks,
    );
    await expect(
      validateArchiveBundle(manifest, async (hash) => chunks.get(hash)),
    ).rejects.toThrow();
    site.data = await createArchivePart(
      {
        origin: "https://example.test",
        convData: { conversations: { one: { id: "two", messages: [] } } },
        inlineConversations: [],
        runtimeTasks: [],
      },
      chunks,
    );
    await expect(
      validateArchiveBundle(manifest, async (hash) => chunks.get(hash)),
    ).rejects.toThrow();
  });

  it("requires archive v4 anchor bindings and rejects embedded messages", async () => {
    const { manifest, chunks } = await bundle();
    const site = manifest.sites[0];
    if (!site) throw new Error("Missing fixture site");
    const invalidData = await createArchivePart(
      {
        origin: "https://example.test",
        url: "https://example.test/",
        convData: { conversations: { one: { id: "one", messages: [] } } },
        anchorConversations: [{ id: "anchor", messages: [] }],
        runtimeTasks: [],
        annotationsV3: { schemaVersion: 3, annotations: [] },
      },
      chunks,
    );
    site.data = invalidData;
    await expect(
      validateArchiveBundle(manifest, async (hash) => chunks.get(hash)),
    ).rejects.toThrow();
  });

  it("rejects the legacy inlineConversations field in archive v4", async () => {
    const { manifest, chunks } = await bundle();
    const site = manifest.sites[0];
    if (!site) throw new Error("Missing fixture site");
    site.data = await createArchivePart(
      {
        origin: "https://example.test",
        url: "https://example.test/",
        convData: { conversations: { one: { id: "one", messages: [] } } },
        inlineConversations: [],
        runtimeTasks: [],
        annotationsV3: { schemaVersion: 3, annotations: [] },
        anchorConversations: [],
      },
      chunks,
    );
    await expect(validateArchiveBundle(manifest, async (hash) => chunks.get(hash))).rejects.toThrow(
      "inlineConversations",
    );
  });

  it("preserves unknown native extension fields and checks cancellation after a late chunk", async () => {
    const { manifest, chunks } = await bundle();
    manifest.globals = await createArchivePart(
      { settings: {}, siteData: {}, nativeExtension: { version: 1, records: ["extra"] } },
      chunks,
    );
    const verified = await validateArchiveBundle(manifest, async (hash) => chunks.get(hash));
    expect(verified.globals.nativeExtension).toEqual({ version: 1, records: ["extra"] });
    const controller = new AbortController();
    const reason = new Error("cancelled by fixture");
    await expect(
      validateArchiveBundle(
        manifest,
        async (hash) => {
          controller.abort(reason);
          return chunks.get(hash);
        },
        { signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});

describe("archive transfer", () => {
  function remote() {
    const stored = new Map<string, string>();
    const snapshots = new Map<string, unknown>();
    const uploads: string[] = [];
    const adapter: ArchiveAdapter = {
      async hasChunks(hashes) {
        return hashes.filter((hash) => !stored.has(hash));
      },
      async putChunk(hash, data) {
        stored.set(hash, data);
        uploads.push(hash);
      },
      async getChunk(hash) {
        return stored.get(hash);
      },
      async putSnapshot(manifest) {
        snapshots.set(manifest.id, structuredClone(manifest));
      },
      async getSnapshot(id) {
        return snapshots.get(id);
      },
      async listSnapshots() {
        return { snapshots: [...snapshots.values()], nextCursor: null };
      },
    };
    return { stored, snapshots, uploads, adapter };
  }

  it("uploads only missing chunks, publishes last, and resumes after a chunk failure", async () => {
    const { manifest, chunks } = await bundle();
    const server = remote();
    const put = server.adapter.putChunk;
    let failed = false;
    server.adapter.putChunk = async (hash, data, signal) => {
      if (server.uploads.length === 1 && !failed) {
        failed = true;
        throw new Error("offline");
      }
      await put(hash, data, signal);
    };
    await expect(
      uploadArchive(server.adapter, manifest, async (hash) => chunks.get(hash)),
    ).rejects.toThrow("offline");
    expect(server.snapshots.size).toBe(0);
    await uploadArchive(server.adapter, manifest, async (hash) => chunks.get(hash));
    expect(server.uploads.length).toBe(chunks.size);
    expect(server.snapshots.size).toBe(1);
    const restored = await downloadArchive(server.adapter, manifest.id);
    expect(restored.manifest).toEqual(manifest);
    expect(restored.chunks).toEqual(chunks);
  });

  it("accepts an empty first page when the remote cursor is null", async () => {
    const server = remote();
    await expect(listArchiveSnapshots(server.adapter)).resolves.toEqual([]);
  });

  it("serializes publication for the same provider target", async () => {
    const order: string[] = [];
    let release: (() => void) | undefined;
    const first = serializeArchiveUpload("server:one", async () => {
      order.push("first-start");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      order.push("first-end");
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    const second = serializeArchiveUpload("server:one", async () => {
      order.push("second");
    });

    expect(order).toEqual(["first-start"]);
    release?.();
    await Promise.all([first, second]);
    expect(order).toEqual(["first-start", "first-end", "second"]);
  });

  it("uses Web Locks to serialize uploads across extension contexts", async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
    const request = vi.fn(async (_name: string, callback: () => Promise<unknown>) => callback());
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request },
    });

    try {
      await expect(serializeArchiveUpload("drive:client", async () => "uploaded")).resolves.toBe(
        "uploaded",
      );
      expect(request).toHaveBeenCalledWith(
        "web-assist:archive-upload:drive:client",
        expect.any(Function),
      );
    } finally {
      if (previous === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", previous);
    }
  });

  it("rebuilds a snapshot when the remote target changes before publication", async () => {
    const server = remote();
    const external = await bundle();
    external.manifest.id = `snapshot_${"c".repeat(32)}`;
    external.manifest.createdAt = 2;
    const putChunk = server.adapter.putChunk;
    let injected = false;
    server.adapter.putChunk = async (hash, data, signal) => {
      if (!injected) {
        injected = true;
        server.snapshots.set(external.manifest.id, external.manifest);
      }
      await putChunk(hash, data, signal);
    };
    let builds = 0;
    const result = await uploadArchiveAgainstLatest(server.adapter, async () => {
      builds += 1;
      const next = await bundle();
      next.manifest.id = `snapshot_${builds === 1 ? "d" : "e"}`.padEnd(41, "0");
      return next;
    });

    expect(builds).toBe(2);
    expect(result.manifest.createdAt).toBe(3);
    expect(server.snapshots.has(result.manifest.id)).toBe(true);
  });

  it("rejects extra or repeated missing hashes before uploading or publishing", async () => {
    const { manifest, chunks } = await bundle();
    const server = remote();
    for (const missing of [
      ["f".repeat(64)],
      [manifest.globals.chunks[0]?.hash ?? "", manifest.globals.chunks[0]?.hash ?? ""],
    ]) {
      server.adapter.hasChunks = async () => missing;
      await expect(
        uploadArchive(server.adapter, manifest, async (hash) => chunks.get(hash)),
      ).rejects.toThrow();
    }
    expect(server.uploads).toEqual([]);
    expect(server.snapshots.size).toBe(0);
  });

  it("validates every local chunk before the first write and refuses cancelled publication", async () => {
    const { manifest, chunks } = await bundle();
    const server = remote();
    await expect(uploadArchive(server.adapter, manifest, async () => "corrupt")).rejects.toThrow();
    expect(server.uploads).toEqual([]);
    const controller = new AbortController();
    server.adapter.putChunk = async () => {
      controller.abort(new Error("stopped"));
    };
    await expect(
      uploadArchive(server.adapter, manifest, async (hash) => chunks.get(hash), {
        signal: controller.signal,
      }),
    ).rejects.toThrow("stopped");
    expect(server.snapshots.size).toBe(0);
  });

  it("rechecks a chunk read after the preflight validation", async () => {
    const { manifest, chunks } = await bundle();
    const server = remote();
    const original = chunks.get(manifest.globals.chunks[0]?.hash ?? "");
    let reads = 0;
    await expect(
      uploadArchive(server.adapter, manifest, async (hash) => {
        reads += 1;
        return reads > 1 ? "changed" : chunks.get(hash);
      }),
    ).rejects.toThrow("完整性校验失败");
    expect(original).toBeDefined();
    expect(server.uploads).toEqual([]);
    expect(server.snapshots.size).toBe(0);
  });

  it("does not accept a different snapshot ID or corrupted remote chunk", async () => {
    const { manifest, chunks } = await bundle();
    const server = remote();
    await uploadArchive(server.adapter, manifest, async (hash) => chunks.get(hash));
    server.adapter.getSnapshot = async () => manifest;
    await expect(downloadArchive(server.adapter, `snapshot_${"d".repeat(32)}`)).rejects.toThrow();
    server.adapter.getChunk = async () => "corrupted";
    await expect(downloadArchive(server.adapter, manifest.id)).rejects.toThrow();
  });
});

describe("Server archive adapter", () => {
  it("uses archive v1 routes and validates response identities", async () => {
    const calls: Array<[string, string]> = [];
    const client = {
      async json(_settings: unknown, endpoint: string) {
        calls.push(["POST", endpoint]);
        if (endpoint.endsWith("/check")) return { ok: true, missing: [] };
        if (endpoint.includes("/chunks/")) return { ok: true, hash: "a".repeat(64), bytes: 3 };
        return { ok: true, id: `snapshot_${"a".repeat(32)}` };
      },
      async getJson(_settings: unknown, endpoint: string) {
        calls.push(["GET", endpoint]);
        if (endpoint.includes("/chunks/")) return { ok: true, data: "abc" };
        return { ok: true, manifest: (await bundle()).manifest, snapshots: [], nextCursor: null };
      },
    };
    const adapter = createServerArchiveAdapter(client, {
      url: "https://server.test",
      authMode: "token",
      token: "",
      username: "",
      password: "",
    });
    await expect(adapter.hasChunks(["a".repeat(64)])).resolves.toEqual([]);
    await expect(adapter.putChunk("a".repeat(64), "abc")).resolves.toBeUndefined();
    await expect(adapter.getChunk("a".repeat(64))).resolves.toBe("abc");
    const { manifest } = await bundle();
    await expect(adapter.putSnapshot(manifest)).resolves.toBeUndefined();
    await expect(adapter.getSnapshot(manifest.id)).resolves.toEqual(manifest);
    await expect(adapter.listSnapshots()).resolves.toMatchObject({ nextCursor: null });
    expect(calls.map(([method, endpoint]) => `${method} ${endpoint}`)).toEqual([
      "POST /backups/chunks/check",
      `POST /backups/chunks/${"a".repeat(64)}`,
      `GET /backups/chunks/${"a".repeat(64)}`,
      "POST /backups/snapshots",
      `GET /backups/snapshots/${manifest.id}`,
      "GET /backups/snapshots?detail=full&limit=100",
    ]);
  });
});
