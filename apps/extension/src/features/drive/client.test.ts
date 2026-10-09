import { describe, expect, it, vi } from "vitest";

import { DriveClient } from "./client";

describe("DriveClient", () => {
  it("does not silently replace an existing file when its metadata has no HTTP ETag", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ files: [{ id: "one", name: "existing" }] })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "one", name: "existing", version: "123" })),
      );
    await expect(
      new DriveClient({ accessToken: async () => "fixture" }, request).uploadNamed(
        "client",
        "existing",
        new Uint8Array([1]),
      ),
    ).rejects.toMatchObject({ code: "UNCERTAIN_SIDE_EFFECT" });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });
  it("rejects incomplete or repeated-page listings before selecting a file", async () => {
    const incomplete = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ files: [], incompleteSearch: true })));
    await expect(
      new DriveClient({ accessToken: async () => "fixture" }, incomplete).listNamed(
        "client",
        "file",
      ),
    ).rejects.toMatchObject({ code: "UNCERTAIN_SIDE_EFFECT" });
    const repeated = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ files: [], nextPageToken: "same" })),
    );
    await expect(
      new DriveClient({ accessToken: async () => "fixture" }, repeated).listNamed("client", "file"),
    ).rejects.toMatchObject({ code: "UNCERTAIN_SIDE_EFFECT" });
    expect(repeated).toHaveBeenCalledTimes(2);
  });
  it("cancels an oversized download and reports a conditional HTTP conflict accurately", async () => {
    const cancel = vi.fn(),
      stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(10));
        },
        cancel,
      });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(stream))
      .mockResolvedValueOnce(new Response("conflict", { status: 412 }));
    const client = new DriveClient({ accessToken: async () => "fixture" }, request);
    await expect(client.downloadFileId("client", "one", { maxBytes: 5 })).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
    expect(cancel).toHaveBeenCalledOnce();
    await expect(client.downloadFileId("client", "two")).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
  });
  it("updates the newest exact backup file and never exposes the bearer token", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: [
              { id: "newest", name: "web-assist-backup.webassist", modifiedTime: "2026-08-21" },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "newest", name: "web-assist-backup.webassist" }), {
          status: 200,
          headers: { etag: '"revision-1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "newest", name: "web-assist-backup.webassist", size: "4" }),
          { status: 200 },
        ),
      );
    const client = new DriveClient({ accessToken: async () => "drive-secret" }, request);

    await expect(client.upload("client-id", new Uint8Array([1, 2, 3, 4]))).resolves.toMatchObject({
      id: "newest",
      bytes: 4,
    });

    const listUrl = new URL(String(request.mock.calls[0]?.[0]));
    expect(listUrl.searchParams.get("q")).toContain("name = 'web-assist-backup.webassist'");
    expect(listUrl.searchParams.get("orderBy")).toBe("modifiedTime desc");
    expect(String(request.mock.calls[2]?.[0])).toContain("/upload/drive/v3/files/newest");
    expect(request.mock.calls[2]?.[1]?.method).toBe("PATCH");
    expect(new Headers(request.mock.calls[2]?.[1]?.headers).get("If-Match")).toBe('"revision-1"');
    expect(listUrl.searchParams.get("fields")).not.toContain("etag");
    expect(new Headers(request.mock.calls[2]?.[1]?.headers).get("Authorization")).toBe(
      "Bearer drive-secret",
    );
    expect(JSON.stringify(await client.status("client-id"))).not.toContain("drive-secret");
  });

  it("downloads the newest exact backup file as opaque bytes", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: [
              { id: "latest", name: "web-assist-backup.webassist", modifiedTime: "2026-08-21" },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([7, 8, 9]), { status: 200 }));
    const client = new DriveClient({ accessToken: async () => "token" }, request);

    await expect(client.download("client-id")).resolves.toEqual(new Uint8Array([7, 8, 9]));
    expect(String(request.mock.calls[1]?.[0])).toContain("/drive/v3/files/latest?alt=media");
  });

  it("rejects duplicate exact-name resources before downloading", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          files: [
            { id: "one", name: "web-assist-backup.webassist" },
            { id: "two", name: "web-assist-backup.webassist" },
          ],
        }),
        { status: 200 },
      ),
    );
    const client = new DriveClient({ accessToken: async () => "token" }, request);

    await expect(client.download("client-id")).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("downloads a selected Drive file by immutable ID without listing by name", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([4, 5, 6]), { status: 200 }));
    const client = new DriveClient({ accessToken: async () => "token" }, request);

    await expect(client.downloadFileId("client-id", "selected-file")).resolves.toEqual(
      new Uint8Array([4, 5, 6]),
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(String(request.mock.calls[0]?.[0])).toContain("/drive/v3/files/selected-file?alt=media");
  });
});
