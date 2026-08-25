import { describe, expect, it, vi } from "vitest";

import { HttpCapability } from "./http";

function capability(fetchImpl = vi.fn<typeof fetch>()) {
  return new HttpCapability({
    resolveHost: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
    fetch: fetchImpl,
  });
}

describe("HttpCapability", () => {
  it("fetches bounded public text without following redirects", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response("hello", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const service = capability(fetchImpl);

    await expect(service.fetch({ url: "https://example.test/data" })).resolves.toEqual({
      ok: true,
      status: 200,
      url: "https://example.test/data",
      contentType: "text/plain",
      text: "hello",
      bytes: 5,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("https://example.test/data"),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("rejects private targets before making a request", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const service = capability(fetchImpl);

    await expect(service.fetch({ url: "http://127.0.0.1:8080/health" })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns per-url failures for batch requests", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes("bad")) return new Response("", { status: 302 });
      return new Response("ok");
    });
    const service = capability(fetchImpl);

    await expect(
      service.fetchBatch({ urls: ["https://example.test/good", "https://example.test/bad"] }),
    ).resolves.toMatchObject({
      results: [
        { ok: true, text: "ok" },
        { ok: false, error: "HTTP redirects are not allowed" },
      ],
    });
  });
});
