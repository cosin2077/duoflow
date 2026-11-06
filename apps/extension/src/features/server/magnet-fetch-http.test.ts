// @vitest-environment node

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMagnetServer } from "../../../e2e/fixtures/magnet-server";
import { ServerClient } from "./client";
import { createMagnetIndexFetcher } from "./magnet-fetch";

describe("magnet fetch over real authenticated Server HTTP and isolated index transport", () => {
  let server: Awaited<ReturnType<typeof startMagnetServer>>;
  let fetchIndex: ReturnType<typeof createMagnetIndexFetcher>;
  beforeAll(async () => {
    server = await startMagnetServer();
    fetchIndex = createMagnetIndexFetcher(
      async () => ({
        url: server.url,
        authMode: "token",
        token: "synthetic-magnet-token",
        username: "",
        password: "",
      }),
      new ServerClient(),
    );
  });
  afterAll(async () => server?.stop());
  it("reads index HTML through config, Bearer auth, Server routing and the real gateway", async () => {
    const text = await fetchIndex("https://example.test/search?q=Fixture", new AbortController().signal);
    expect(text).toContain("Fixture release");
    expect(text).toContain("magnet:?xt=urn:btih:FIXTURE");
  });
  it("allows a 9s index hop within the adapter timeout and shared 20s task budget", async () => {
    const started = Date.now();
    await expect(
      fetchIndex("https://example.test/search?q=SLOW_FINITE", new AbortController().signal),
    ).resolves.toContain("Slow index recovered");
    expect(Date.now() - started).toBeLessThan(20_000);
  });
  it.each(["HTTP_502", "TRUNCATED"])(
    "rejects actual %s responses and succeeds on a later request",
    async (keyword) => {
      await expect(
        fetchIndex(`https://example.test/search?q=${keyword}`, new AbortController().signal),
      ).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
      expect(
        await fetchIndex("https://example.test/search?q=Recovered", new AbortController().signal),
      ).toContain("Recovered release");
    },
  );
  it("retains actual Server authentication and per-hop private-IP denial", async () => {
    const denied = createMagnetIndexFetcher(
      async () => ({
        url: server.url,
        authMode: "token",
        token: "wrong-synthetic-token",
        username: "",
        password: "",
      }),
      new ServerClient(),
    );
    await expect(
      denied("https://example.test/search?q=Fixture", new AbortController().signal),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      fetchIndex("https://example.test/search?q=REDIRECT_PRIVATE", new AbortController().signal),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      fetchIndex(`http://127.0.0.1:${server.indexPort}/private`, new AbortController().signal),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("aborts an in-flight response, then recovers with a fresh signal", async () => {
    const controller = new AbortController();
    const stats = `${server.url}/api/fixture-stats`;
    const readStats = async () => {
      const response = await fetch(stats, {
        headers: { authorization: "Bearer synthetic-magnet-token" },
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    const initial = (await readStats()).indexRequests;
    const reason = new Error("Fixture stopped");
    const result = fetchIndex("https://example.test/search?q=SLOW", controller.signal).then(
      (value) => ({ value, error: undefined }),
      (error) => ({ value: undefined, error }),
    );
    try {
      await expect.poll(async () => (await readStats()).indexRequests).toBeGreaterThan(initial);
      expect((await readStats()).activeSlowRequests).toBe(1);
      controller.abort(reason);
      expect((await result).error).toBe(reason);
      await expect.poll(async () => (await readStats()).activeSlowRequests).toBe(0);
    } finally {
      controller.abort(reason);
      await result;
    }
    expect(
      await fetchIndex("https://example.test/search?q=Recovered", new AbortController().signal),
    ).toContain("Recovered release");
  });
});
