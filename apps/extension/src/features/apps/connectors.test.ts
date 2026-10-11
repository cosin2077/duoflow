import type { AppsConnectionSummary } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import type { AppsConnectionStore } from "./connections";
import { createGoogleDriveConnector } from "./connectors";
import { type AppsOperationRecord, AppsOperationRegistry } from "./registry";

const connection = (capabilities: string[]): AppsConnectionSummary => ({
  id: "drive-a",
  appId: "google-drive",
  label: "Drive A",
  accountId: "permission-a",
  accountLabel: "a@example.test",
  workspaceId: null,
  grantedScopes: capabilities.includes("drive.all_files")
    ? ["https://www.googleapis.com/auth/drive"]
    : ["https://www.googleapis.com/auth/drive.file"],
  enabledCapabilities: capabilities,
  status: "ready",
  createdAt: 1,
  updatedAt: 1,
});

function store(capabilities: string[]): AppsConnectionStore {
  return {
    list: async () => [connection(capabilities)],
    getRuntimeConnection: async () => ({
      public: { ...connection(capabilities), authProfileId: "profile", epoch: "epoch-a" },
      credential: {
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: Date.now() + 60_000,
        scope: [],
      },
    }),
    withConnectionToken: async (_id: string, callback: (token: string) => Promise<unknown>) =>
      callback("access"),
  } as unknown as AppsConnectionStore;
}

describe("Google Drive Apps connector", () => {
  it("matches the upstream thirteen-operation catalog", () => {
    const registry = new AppsOperationRegistry(store(["drive.all_files"]), [
      createGoogleDriveConnector(store(["drive.all_files"])),
    ]);
    expect(registry.listOperations().map(({ toolName }) => toolName)).toEqual([
      "drive_files_copy",
      "drive_files_download",
      "drive_files_get",
      "drive_files_list",
      "drive_files_move",
      "drive_files_read",
      "drive_files_rename",
      "drive_files_restore",
      "drive_files_search",
      "drive_files_trash",
      "drive_files_update_text",
      "drive_files_upload",
      "drive_folders_create",
    ]);
    expect(registry.getOperation("drive_files_trash")?.effect).toBe("trash");
    expect(registry.getOperation("drive_files_restore")?.effect).toBe("restore");
    expect(registry.getOperation("drive_files_copy")?.effect).toBe("write");
  });

  it("does not expose generic file operations to drive.file connections", async () => {
    const limited = store(["drive.app_files"]);
    const registry = new AppsOperationRegistry(limited, [createGoogleDriveConnector(limited)]);
    const discovered = await registry.discover({}, ["drive-a"]);
    expect(discovered.operations).toEqual([]);
  });

  it("pins Drive fetch to the provider origin and never follows redirects", async () => {
    const drive = store(["drive.all_files"]);
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ id: "file-1", name: "File", mimeType: "text/plain" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const connector = createGoogleDriveConnector(drive, { request: fetcher });
    const get = connector.operations.find(({ id }) => id === "drive.files.get");
    if (!get) throw new Error("get operation missing");
    const context = {
      connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
      signal: new AbortController().signal,
      operationId: "operation-get",
    };

    await get.execute(
      await get.prepare({ connectionId: "drive-a", fileId: "file-1" }, context),
      context,
    );

    expect(fetcher).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/file-1/u),
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
  });

  it("retries only safe reads for transient Drive failures and honors Retry-After", async () => {
    const drive = store(["drive.all_files"]);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "2" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "file-1", name: "File", mimeType: "text/plain" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    const delays: number[] = [];
    const connector = createGoogleDriveConnector(drive, {
      request: fetcher,
      random: () => 1,
      sleep: async (milliseconds) => {
        delays.push(milliseconds);
      },
    });
    const get = connector.operations.find(({ id }) => id === "drive.files.get");
    if (!get) throw new Error("get operation missing");
    const context = {
      connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
      signal: new AbortController().signal,
      operationId: "operation-get",
    };

    await expect(
      get.execute(
        await get.prepare({ connectionId: "drive-a", fileId: "file-1" }, context),
        context,
      ),
    ).resolves.toMatchObject({ data: { file: { id: "file-1" } } });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([2_000]);
  });

  it("maps Drive conflict and quota responses and does not retry writes", async () => {
    const drive = store(["drive.all_files"]);
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
    );
    const connector = createGoogleDriveConnector(drive, {
      request: fetcher,
      sleep: async () => undefined,
    });
    const get = connector.operations.find(({ id }) => id === "drive.files.get");
    const create = connector.operations.find(({ id }) => id === "drive.folders.create");
    if (!get || !create) throw new Error("Drive operation missing");
    const context = {
      connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
      signal: new AbortController().signal,
      operationId: "operation-test",
    };

    await expect(
      get.execute(
        await get.prepare({ connectionId: "drive-a", fileId: "file-1" }, context),
        context,
      ),
    ).rejects.toMatchObject({ code: "rate_limited", status: 403 });
    expect(fetcher).toHaveBeenCalledTimes(3);

    fetcher.mockClear();
    fetcher.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "conflict" } }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      create.execute(
        await create.prepare({ connectionId: "drive-a", name: "Folder" }, context),
        context,
      ),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
    expect(fetcher).toHaveBeenCalledTimes(1);

    fetcher.mockClear();
    fetcher.mockRejectedValue(new TypeError("transient network failure"));
    await expect(
      create.execute(
        await create.prepare({ connectionId: "drive-a", name: "Folder" }, context),
        context,
      ),
    ).rejects.toMatchObject({ code: "network_error" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("aborts a stalled Drive request at its timeout and retries only the read", async () => {
    const drive = store(["drive.all_files"]);
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!(signal instanceof AbortSignal)) throw new Error("request signal missing");
          signals.push(signal);
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            {
              once: true,
            },
          );
        }),
    );
    const connector = createGoogleDriveConnector(drive, {
      request: fetcher,
      timeoutMs: 100,
      random: () => 0,
      sleep: async () => undefined,
    });
    const get = connector.operations.find(({ id }) => id === "drive.files.get");
    if (!get) throw new Error("get operation missing");
    const context = {
      connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
      signal: new AbortController().signal,
      operationId: "operation-get-timeout",
    };

    await expect(
      get.execute(
        await get.prepare({ connectionId: "drive-a", fileId: "file-1" }, context),
        context,
      ),
    ).rejects.toMatchObject({ code: "network_error" });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("enforces byte limits while streaming responses without Content-Length", async () => {
    const drive = store(["drive.all_files"]);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "file-1", name: "File", mimeType: "text/plain" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array(10 * 1024 * 1024 + 1), {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      );
    const connector = createGoogleDriveConnector(drive, {
      request: fetcher,
      download: async () => true,
    });
    const download = connector.operations.find(({ id }) => id === "drive.files.download");
    if (!download) throw new Error("download operation missing");
    const context = {
      connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
      signal: new AbortController().signal,
      operationId: "operation-read",
    };

    await expect(
      download.execute(
        await download.prepare({ connectionId: "drive-a", fileId: "file-1" }, context),
        context,
      ),
    ).rejects.toMatchObject({ code: "too_large" });
  });

  it("builds a query-bound cursor and rejects it for another query", async () => {
    const limited = store(["drive.all_files"]);
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("/files")) throw new Error("unexpected path");
      return new Response(
        JSON.stringify({ files: [], nextPageToken: "page-2", incompleteSearch: false }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });
    const registry = new AppsOperationRegistry(limited, [
      createGoogleDriveConnector(limited, { request: fetcher }),
    ]);
    const operation = registry.getOperation("drive_files_list");
    if (!operation) throw new Error("operation missing");
    const context = {
      connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
      signal: new AbortController().signal,
      operationId: "operation-1",
    };
    const first = await operation.execute(
      await operation.prepare({ connectionId: "drive-a" }, context),
      context,
    );
    const cursor = (first.data as { nextCursor?: string }).nextCursor;
    expect(cursor).toMatch(/^wa-drive-v1\./u);
    await expect(
      operation.execute(
        await operation.prepare(
          { connectionId: "drive-a", ...(cursor ? { cursor } : {}), parentId: "different" },
          context,
        ),
        context,
      ),
    ).rejects.toMatchObject({ code: "invalid_cursor" });
  });

  it("preflights copy parents and reconciles marker-based creates", async () => {
    const drive = store(["drive.all_files"]);
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/source")) {
        return new Response(
          JSON.stringify({
            id: "source",
            name: "Source",
            mimeType: "text/plain",
            capabilities: { canCopy: true },
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith("/parent")) {
        return new Response(
          JSON.stringify({ id: "parent", name: "Parent", mimeType: "text/plain" }),
          {
            status: 200,
          },
        );
      }
      if (url.pathname.endsWith("/files")) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: "created",
                name: "Folder",
                mimeType: "application/vnd.google-apps.folder",
                parents: ["parent"],
              },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected path: ${url.pathname}`);
    });
    const connector = createGoogleDriveConnector(drive, { request: fetcher });
    const copy = connector.operations.find(({ id }) => id === "drive.files.copy");
    if (!copy) throw new Error("copy operation missing");
    const context = {
      connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
      signal: new AbortController().signal,
      operationId: "operation-copy",
    };
    await expect(
      copy.prepare({ connectionId: "drive-a", fileId: "source", parentId: "parent" }, context),
    ).rejects.toMatchObject({
      code: "invalid_target",
    });
    const create = connector.operations.find(({ id }) => id === "drive.folders.create");
    if (!create) throw new Error("create operation missing");
    const record: AppsOperationRecord = {
      id: "operation-create",
      connectionId: "drive-a",
      connectionEpoch: "epoch-a",
      operationName: "drive.folders.create",
      ownerId: "owner",
      state: "needs_verification",
      dispatched: true,
      createdAt: 1,
      updatedAt: 1,
      reconcileData: {
        targets: [],
        expected: {
          operationId: "operation-create",
          name: "Folder",
          mimeType: "application/vnd.google-apps.folder",
          parentId: "parent",
        },
      },
      result: null,
    };
    await expect(create.reconcile(record, context)).resolves.toMatchObject({
      state: "observed_applied",
      resources: [{ id: "created", kind: "file" }],
    });
  });

  it("binds content references to the Drive connection and epoch", async () => {
    const drive = store(["drive.all_files"]);
    const connector = createGoogleDriveConnector(drive, {
      resolveContentRef: async () => ({
        content: "payload",
        connectionId: "other-connection",
        epoch: "epoch-a",
      }),
    });
    const upload = connector.operations.find(({ id }) => id === "drive.files.upload");
    if (!upload) throw new Error("upload operation missing");
    await expect(
      upload.prepare(
        { connectionId: "drive-a", name: "payload.txt", contentRef: "artifact-1" },
        {
          connection: { ...connection(["drive.all_files"]), epoch: "epoch-a" },
          signal: new AbortController().signal,
          operationId: "operation-upload",
        },
      ),
    ).rejects.toMatchObject({ code: "connection_changed" });
  });
});
