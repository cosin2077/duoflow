import { describe, expect, it, vi } from "vitest";
import { documentFaviconUrls, loadDocumentFavicon } from "./tab-favicon";

const sender = { tab: { id: 7 }, frameId: 0, documentId: "document-1" };
const url = "https://cdn.example.test/icon.ico";
describe("document favicon broker", () => {
  it("reads only icons inspected in the originating document, with a bounded anonymous fetch", async () => {
    const inspect = vi.fn(async () => [url]);
    const fetcher = vi.fn(
      async () =>
        new Response(new Uint8Array([0, 0, 1, 0]), {
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    expect(await loadDocumentFavicon(url, sender, inspect, fetcher)).toBe(
      "data:image/x-icon;base64,AAABAA==",
    );
    expect(inspect).toHaveBeenCalledWith(7, "document-1");
    expect(fetcher).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ credentials: "omit", signal: expect.any(AbortSignal) }),
    );
    await expect(
      loadDocumentFavicon("https://other.test/icon", sender, inspect, fetcher),
    ).rejects.toThrow("sender document");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(
      loadDocumentFavicon("file:///tmp/icon.ico", sender, inspect, fetcher),
    ).rejects.toThrow("Invalid favicon URL");
  });
  it("bounds streamed bytes and cancels the reader on overflow", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel,
    });
    await expect(
      loadDocumentFavicon(
        url,
        sender,
        async () => [url],
        vi.fn(async () => new Response(stream)),
      ),
    ).rejects.toThrow("too large");
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("rejects html and missing document identity", async () => {
    await expect(
      loadDocumentFavicon(
        url,
        sender,
        async () => [url],
        vi.fn(async () => new Response("<html>login</html>")),
      ),
    ).rejects.toThrow("Unsupported");
    await expect(
      loadDocumentFavicon(url, { ...sender, documentId: undefined }, async () => [url]),
    ).rejects.toThrow("document");
  });
  it("inspects the original icon attribute during badge ownership", () => {
    const link = document.createElement("link");
    link.rel = "icon";
    link.href = "data:image/svg+xml,badge";
    link.dataset.webAssistStatus = "running";
    link.dataset.webAssistOriginalFaviconHref = url;
    document.head.append(link);
    expect(documentFaviconUrls()).toContain(url);
    link.remove();
  });
});
