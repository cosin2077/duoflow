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
  });

  it("does not expose generic file operations to drive.file connections", async () => {
    const limited = store(["drive.app_files"]);
    const registry = new AppsOperationRegistry(limited, [createGoogleDriveConnector(limited)]);
    const discovered = await registry.discover({}, ["drive-a"]);
    expect(discovered.operations).toEqual([]);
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
