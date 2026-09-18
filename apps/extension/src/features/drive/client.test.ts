import { describe, expect, it, vi } from "vitest";

import { DriveClient } from "./client";

describe("DriveClient", () => {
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
    expect(String(request.mock.calls[1]?.[0])).toContain("/upload/drive/v3/files/newest");
    expect(request.mock.calls[1]?.[1]?.method).toBe("PATCH");
    expect(new Headers(request.mock.calls[1]?.[1]?.headers).get("Authorization")).toBe(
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
