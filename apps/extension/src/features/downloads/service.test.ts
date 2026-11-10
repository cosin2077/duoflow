import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingDownloadRecord } from "../../platform/storage/database";
import { PersistentDownloadService, sanitizeDownloadFilename } from "./service";

function createFixture(records: PendingDownloadRecord[] = []) {
  const rows = new Map(records.map((record) => [record.id, structuredClone(record)]));
  const items = new Map<
    number,
    { id: number; state: "in_progress" | "complete" | "interrupted"; url: string }
  >();
  let nextId = 10;
  let listener: ((delta: { id: number; state?: { current?: string } }) => void) | undefined;
  const table = {
    get: vi.fn(async (id: string) => rows.get(id)),
    put: vi.fn(async (record: PendingDownloadRecord) => {
      rows.set(record.id, { ...record });
    }),
    update: vi.fn(async (id: string, changes: Partial<PendingDownloadRecord>) => {
      const record = rows.get(id);
      if (!record) return 0;
      rows.set(id, { ...record, ...changes });
      return 1;
    }),
    delete: vi.fn(async (id: string) => {
      rows.delete(id);
    }),
    toArray: vi.fn(async () => [...rows.values()]),
    where: vi.fn((index: "downloadId" | "objectUrl") => ({
      equals: (value: number | string) => ({
        first: async () =>
          [...rows.values()].find((row) =>
            index === "downloadId" ? row.downloadId === value : row.objectUrl === value,
          ),
      }),
    })),
  };
  const downloads = {
    download: vi.fn(async ({ url }: { url: string }) => {
      const downloadId = nextId++;
      items.set(downloadId, { id: downloadId, state: "in_progress", url });
      return downloadId;
    }),
    search: vi.fn(async (query: { id?: number; url?: string }) =>
      [...items.values()].filter(
        (item) =>
          (query.id === undefined || item.id === query.id) &&
          (query.url === undefined || item.url === query.url),
      ),
    ),
    onChanged: {
      addListener: vi.fn((next: typeof listener) => {
        listener = next;
      }),
    },
  };
  const coordinator = {
    acquirePersistent: vi.fn(async () => vi.fn(async () => undefined)),
    finishPersistent: vi.fn(async (id: string) => {
      for (const [key, item] of items) if (item.url.includes(id)) items.delete(key);
    }),
    reconcilePersistent: vi.fn(async () => undefined),
  };
  const runtime = {
    sendMessage: vi.fn(async (message: Record<string, unknown>) => {
      if (message.type === "web-assist.offscreen.download.prepare") {
        const id = String(message.downloadId);
        const url = `blob:chrome-extension://test-extension/${id}`;
        await table.update(id, { objectUrl: url });
        return { ok: true, url };
      }
      return { ok: true };
    }),
  };
  const service = new PersistentDownloadService({
    pendingDownloads: table,
    downloads,
    coordinator,
    runtime,
    now: () => 100,
    createId: () => "download-new",
  });
  return {
    service,
    table,
    rows,
    downloads,
    items,
    coordinator,
    runtime,
    getListener: () => listener,
  };
}

describe("PersistentDownloadService", () => {
  beforeEach(() => vi.clearAllMocks());

  it("persists a Blob, launches it through Chrome downloads, and cleans up on terminal state", async () => {
    const native = createFixture();
    const id = await native.service.download(new Blob(["archive"]), "trace.zip");

    expect(id).toBe(10);
    expect(native.table.put).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "download-new",
        filename: "trace.zip",
        blob: expect.any(Blob),
      }),
    );
    expect(native.downloads.download).toHaveBeenCalledWith({
      url: expect.stringMatching(/^blob:/u),
      filename: "trace.zip",
      saveAs: false,
      conflictAction: "uniquify",
    });
    expect(native.rows.get("download-new")).toMatchObject({
      objectUrl: expect.any(String),
      downloadId: 10,
    });

    native.items.set(10, {
      id: 10,
      state: "complete",
      url: "blob:chrome-extension://test-extension/download-new",
    });
    native.getListener()?.({ id: 10, state: { current: "complete" } });
    await vi.waitFor(() => expect(native.rows.has("download-new")).toBe(false));
    expect(native.runtime.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "web-assist.offscreen.download.revoke",
        downloadId: "download-new",
      }),
    );
    expect(native.coordinator.finishPersistent).toHaveBeenCalledWith("download-new");
  });

  it("retains the Crypto receiver when using the default download ID factory", async () => {
    const native = createFixture();
    const service = new PersistentDownloadService({
      pendingDownloads: native.table,
      downloads: native.downloads,
      coordinator: native.coordinator,
      runtime: native.runtime,
    });
    const random = vi.spyOn(crypto, "randomUUID").mockImplementation(function (this: Crypto) {
      if (this !== crypto) throw new TypeError("Illegal invocation");
      return "00000000-0000-4000-8000-000000000000";
    });
    try {
      await expect(service.download(new Blob(["native id"]), "actual.txt")).resolves.toBe(10);
      expect(native.table.put).toHaveBeenCalledWith(
        expect.objectContaining({ id: "00000000-0000-4000-8000-000000000000" }),
      );
    } finally {
      random.mockRestore();
    }
  });

  it("recovers an accepted download after the service worker has restarted", async () => {
    const blob = new Blob(["archive"]);
    const native = createFixture([
      {
        id: "download-old",
        filename: "trace.zip",
        blob,
        createdAt: 50,
        objectUrl: "blob:old",
        downloadId: 7,
      },
    ]);
    native.items.set(7, { id: 7, state: "in_progress", url: "blob:old" });

    await native.service.start();

    expect(native.downloads.download).not.toHaveBeenCalled();
    expect(native.rows.get("download-old")?.downloadId).toBe(7);
    expect(native.coordinator.acquirePersistent).toHaveBeenCalledWith("download-old");
  });

  it("retries an unaccepted launch after rebuilding its offscreen object URL", async () => {
    const blob = new Blob(["archive"]);
    const native = createFixture([
      { id: "download-old", filename: "trace.zip", blob, createdAt: 50, objectUrl: "blob:old" },
    ]);

    await native.service.start();

    expect(native.downloads.download).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "trace.zip" }),
    );
    expect(native.rows.get("download-old")?.downloadId).toBe(10);
  });

  it("sanitizes traversal segments and limits the saved filename", async () => {
    const native = createFixture();
    await native.service.download(new Blob(["x"]), "../../unsafe.zip");
    expect(native.downloads.download).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "unsafe.zip" }),
    );
  });

  it("flattens path separators so a page filename cannot create subdirectories", () => {
    expect(sanitizeDownloadFilename("a/b/c.zip")).toBe("a_b_c.zip");
    expect(sanitizeDownloadFilename("..\\..\\etc\\passwd")).toBe("etc_passwd");
    expect(sanitizeDownloadFilename("dir/")).toBe("dir");
  });

  it("strips control characters and never splits a surrogate pair", () => {
    expect(sanitizeDownloadFilename("na\u0000me\u001f.txt")).toBe("name.txt");
    // 255 code points, i.e. 510 UTF-16 units: a unit-based slice would leave a
    // lone high surrogate at the end of the name.
    expect(Array.from(sanitizeDownloadFilename("\u{1f600}".repeat(400)))).toHaveLength(255);
    expect(sanitizeDownloadFilename("a" + "\u{1f600}".repeat(400))).toBe(
      "a" + "\u{1f600}".repeat(254),
    );
  });

  it("falls back when nothing usable survives sanitization", () => {
    expect(sanitizeDownloadFilename("///")).toBe("download");
    expect(sanitizeDownloadFilename("..")).toBe("download");
  });
});

it.each(["complete", "interrupted"])(
  "keeps URL ownership during a slow download and releases only on %s",
  async (state) => {
    vi.useFakeTimers();
    try {
      const native = createFixture();
      await native.service.download(new Blob(["slow bytes"]), "slow.txt");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(native.rows.has("download-new")).toBe(true);
      expect(native.runtime.sendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "web-assist.offscreen.download.revoke" }),
      );
      native.getListener()?.({ id: 10, state: { current: state } });
      await vi.waitFor(() => expect(native.rows.has("download-new")).toBe(false));
      expect(native.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "web-assist.offscreen.download.revoke",
          downloadId: "download-new",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  },
);
