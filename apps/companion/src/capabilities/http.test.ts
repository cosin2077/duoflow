import { createServer, type Server } from "node:http";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { batchFailureText, HttpCapability, type HttpTransport, requestPinnedAddress } from "./http";

const PUBLIC_IPV4 = "93.184.216.34";

type Resolver = () => Promise<Array<{ address: string; family: number }>>;

function capability(fetchImpl: HttpTransport = vi.fn<HttpTransport>(), resolveHost?: Resolver) {
  return new HttpCapability({
    resolveHost: vi.fn(resolveHost ?? (async () => [{ address: PUBLIC_IPV4, family: 4 }])),
    fetch: fetchImpl,
  });
}

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server did not bind");
  return address.port;
}

// 校验阶段放行公网地址，传输层再钉到本机测试服务器；这样走的是真实 http.ts 全链路。
function loopbackTransport(url: URL, options: Parameters<HttpTransport>[1]): Promise<Response> {
  return requestPinnedAddress(url, {
    ...options,
    addresses: [{ address: "127.0.0.1", family: 4 }],
  });
}

const ENCODERS = [
  ["gzip", (input: Buffer) => gzipSync(input)],
  ["deflate", (input: Buffer) => deflateSync(input)],
  ["br", (input: Buffer) => brotliCompressSync(input)],
] as const;

const COMPRESSED_PAYLOAD = "hello compressed world ".repeat(40);

describe("HttpCapability", () => {
  it.each([204, 205, 304])("constructs a null body for status %i", async (status) => {
    const port = await listen((_request, response) => {
      response.writeHead(status);
      response.end();
    });
    const response = await requestPinnedAddress(new URL(`http://fixture.test:${port}/`), {
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
      addresses: [{ address: "127.0.0.1", family: 4 }],
    });
    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
  });

  it.each([
    "http://[2001:0:808:808:0:0:80ff:fffe]/",
    "http://[2001:0:7f00:1:0:0:f7f7:f7f7]/",
    "http://[2001:4860:0:0:0:5efe:7f00:1]/",
    "http://[2001:4860:0:0:200:5efe:a9fe:a9fe]/",
    "http://[100::1]/",
    "http://[100:0:0:1::1]/",
    "http://[2001:db8::1]/",
    "http://[3fff::1]/",
    "http://[5f00::1]/",
    "http://localhost./",
    "http://sub.localhost./",
    "http://192.88.99.1/",
  ])("rejects private or reserved target %s", async (url) => {
    const transport = vi.fn<HttpTransport>();
    await expect(capability(transport).fetch({ url })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(transport).not.toHaveBeenCalled();
  });
  it("fetches bounded public text without following redirects", async () => {
    const fetchImpl = vi.fn<HttpTransport>(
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
      expect.objectContaining({
        redirect: "manual",
        addresses: [{ address: PUBLIC_IPV4, family: 4 }],
      }),
    );
  });

  it("rejects private targets before making a request", async () => {
    const fetchImpl = vi.fn<HttpTransport>();
    const service = capability(fetchImpl);

    await expect(service.fetch({ url: "http://127.0.0.1:8080/health" })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // 修复前 isPrivateIpv4 只认 10/172.16-31/192.168/127/169.254/0，这些保留段全部被放行。
  it.each([
    ["CGNAT lower bound", "http://100.64.0.0/"],
    ["CGNAT Tailscale address", "http://100.64.0.1/"],
    ["CGNAT upper bound", "http://100.127.255.255/"],
    ["benchmark lower bound", "http://198.18.0.0/"],
    ["benchmark upper bound", "http://198.19.255.255/"],
    ["IETF protocol assignments", "http://192.0.0.1/"],
    ["TEST-NET-1", "http://192.0.2.1/"],
    ["TEST-NET-2", "http://198.51.100.1/"],
    ["TEST-NET-3", "http://203.0.113.1/"],
    ["multicast lower bound", "http://224.0.0.1/"],
    ["multicast upper bound", "http://239.255.255.255/"],
    ["reserved lower bound", "http://240.0.0.1/"],
    ["broadcast", "http://255.255.255.255/"],
  ])("rejects reserved IPv4 literal: %s", async (_label, url) => {
    const fetchImpl = vi.fn<HttpTransport>();
    const service = capability(fetchImpl);

    await expect(service.fetch({ url })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // 边界另一侧：区间写宽（例如把 100.64/10 写成 100/8、198.18/15 写成 198/8）会误伤公网地址。
  it.each([
    ["public Teredo", "http://[2001:0:808:808::f7f7:f7f7]/"],
    ["public ISATAP", "http://[2001:4860::5efe:808:808]/"],
    ["below CGNAT", "http://100.63.255.255/"],
    ["above CGNAT", "http://100.128.0.0/"],
    ["below benchmark", "http://198.17.255.255/"],
    ["above benchmark", "http://198.20.0.0/"],
    ["below multicast", "http://223.255.255.255/"],
    ["below 172.16/12", "http://172.15.255.255/"],
    ["above 172.16/12", "http://172.32.0.0/"],
    ["adjacent to 192.0.0.0/24", "http://192.0.1.1/"],
    ["adjacent to 192.0.2.0/24", "http://192.0.3.1/"],
    ["adjacent to 198.51.100.0/24", "http://198.51.101.1/"],
    ["adjacent to 203.0.113.0/24", "http://203.0.114.1/"],
  ])("still allows public IPv4 literal: %s", async (_label, url) => {
    const fetchImpl = vi.fn<HttpTransport>(async () => new Response("ok"));
    const service = capability(fetchImpl);

    await expect(service.fetch({ url })).resolves.toMatchObject({ ok: true });
  });

  // 内嵌 IPv4 的三条路径都递归调 isPrivateIpv4，补段后必须一并生效。
  it.each([
    ["IPv4-mapped CGNAT", "http://[::ffff:100.64.0.1]/"],
    ["IPv4-compatible CGNAT", "http://[::100.64.0.1]/"],
    ["NAT64 to CGNAT", "http://[64:ff9b::6440:1]/"],
    ["6to4 wrapped CGNAT", "http://[2002:6440:1::]/"],
    ["6to4 wrapped TEST-NET-1", "http://[2002:c000:201::]/"],
  ])("rejects private IPv6 literal after the IPv4 range fix: %s", async (_label, url) => {
    const fetchImpl = vi.fn<HttpTransport>();
    const service = capability(fetchImpl);

    await expect(service.fetch({ url })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // 修复前这些地址 isIP 返回 6 且不命中任何字符串前缀，因此会被放行。
  it.each([
    ["IPv4-mapped loopback", "http://[::ffff:127.0.0.1]/"],
    ["IPv4-mapped cloud metadata", "http://[::ffff:169.254.169.254]/"],
    ["IPv4-mapped hex form", "http://[::ffff:7f00:1]/"],
    ["IPv4-compatible loopback", "http://[::7f00:1]/"],
    ["IPv4-compatible dotted form", "http://[::127.0.0.1]/"],
    ["NAT64 well-known prefix to metadata", "http://[64:ff9b::a9fe:a9fe]/"],
    ["6to4 wrapped loopback", "http://[2002:7f00:1::]/"],
    ["loopback", "http://[::1]/"],
    ["unspecified", "http://[::]/"],
    ["ULA", "http://[fd00::1]/"],
    ["link-local", "http://[fe80::1]/"],
  ])("rejects private IPv6 literal: %s", async (_label, url) => {
    const fetchImpl = vi.fn<HttpTransport>();
    const service = capability(fetchImpl);

    await expect(service.fetch({ url })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a public hostname that resolves to an IPv4-mapped private address", async () => {
    const fetchImpl = vi.fn<HttpTransport>();
    const service = capability(fetchImpl, async () => [
      { address: PUBLIC_IPV4, family: 4 },
      { address: "::ffff:7f00:1", family: 6 },
    ]);

    await expect(service.fetch({ url: "https://rebind.test/data" })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still allows IPv6 targets that are genuinely public", async () => {
    const fetchImpl = vi.fn<HttpTransport>(async () => new Response("ok"));
    const service = capability(fetchImpl);

    await expect(service.fetch({ url: "https://[2606:4700:4700::1111]/" })).resolves.toMatchObject({
      ok: true,
    });
    await expect(service.fetch({ url: "http://[::ffff:808:808]/" })).resolves.toMatchObject({
      ok: true,
    });
  });

  // DNS rebinding：校验与连接必须使用同一次解析结果。
  it("resolves the hostname exactly once and pins the validated address", async () => {
    let calls = 0;
    const resolveHost = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? [{ address: PUBLIC_IPV4, family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    });
    const fetchImpl = vi.fn<HttpTransport>(async () => new Response("ok"));
    const service = new HttpCapability({ resolveHost, fetch: fetchImpl });

    await expect(service.fetch({ url: "http://rebind.test/data" })).resolves.toMatchObject({
      ok: true,
    });
    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("http://rebind.test/data"),
      expect.objectContaining({ addresses: [{ address: PUBLIC_IPV4, family: 4 }] }),
    );
  });

  it("connects to the pinned address instead of re-resolving the hostname", async () => {
    const port = await listen((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("pinned");
    });
    // rebind.test 在 DNS 中不存在：若传输层二次解析主机名，这里必然 ENOTFOUND。
    const response = await requestPinnedAddress(new URL(`http://rebind.test:${port}/data`), {
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
      addresses: [{ address: "127.0.0.1", family: 4 }],
    });

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("pinned");
  });

  it("does not follow redirects in the pinned transport", async () => {
    const port = await listen((_request, response) => {
      response.writeHead(302, { location: "http://evil.test/" });
      response.end("moved");
    });
    const response = await requestPinnedAddress(new URL(`http://rebind.test:${port}/data`), {
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
      addresses: [{ address: "127.0.0.1", family: 4 }],
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://evil.test/");
  });

  it("enforces the byte limit on the response body", async () => {
    const fetchImpl = vi.fn<HttpTransport>(
      async () =>
        new Response("x".repeat(4096), {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const service = capability(fetchImpl);

    await expect(
      service.fetch({ url: "https://example.test/large", maxBytes: 64 }),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  // end-to-end：响应体卡住时 abort 必须让 fetch 退出，而不是等 30s 超时。
  it("aborts fetch while the response body is still streaming", async () => {
    const port = await listen((_request, response) => {
      // 只发头 + 一段 body 后不结束，让请求停在 readLimited 的 reader.read()。
      response.writeHead(200, { "content-type": "text/plain" });
      response.write("partial");
    });
    const service = new HttpCapability({
      // 校验阶段返回公网地址以免被私网判定拦下；传输层再指向本机测试服务器。
      resolveHost: async () => [{ address: PUBLIC_IPV4, family: 4 }],
      fetch: (url, options) =>
        requestPinnedAddress(url, { ...options, addresses: [{ address: "127.0.0.1", family: 4 }] }),
    });
    const controller = new AbortController();
    const pending = service.fetch({ url: `http://rebind.test:${port}/data` }, controller.signal);
    setTimeout(() => controller.abort(), 50);

    // 保持 DOMException AbortError，router 才能映射成 ABORTED 而不是 INTERNAL。
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("propagates cancellation through the pinned transport", async () => {
    const port = await listen((_request, response) => {
      // 响应体不结束，确保只有 abort 能让请求退出。
      response.writeHead(200, { "content-type": "text/plain" });
      response.write("partial");
    });
    const controller = new AbortController();
    const pending = requestPinnedAddress(new URL(`http://rebind.test:${port}/data`), {
      redirect: "manual",
      signal: controller.signal,
      addresses: [{ address: "127.0.0.1", family: 4 }],
    });
    setTimeout(() => controller.abort(), 20);

    // 头部已到、响应体仍未结束：abort 必须打断正在读取的 body。
    const response = await pending;
    await expect(response.text()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("returns per-url failures for batch requests", async () => {
    const fetchImpl = vi.fn<HttpTransport>(async (input) => {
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

  it("reports transport failures as stable codes instead of raw socket text", async () => {
    const fetchImpl = vi.fn<HttpTransport>(async () => {
      const failure = new Error("getaddrinfo ENOTFOUND internal.corp.example");
      Object.assign(failure, { code: "ENOTFOUND" });
      throw failure;
    });
    const service = new HttpCapability({
      resolveHost: vi.fn(async () => [{ address: PUBLIC_IPV4, family: 4 }]),
      fetch: fetchImpl,
    });

    const result = await service.fetchBatch({ urls: ["https://example.test/x"] });
    expect(result.results).toEqual([{ ok: false, error: "DNS_FAILED" }]);
  });

  it("sanitizes unexpected internal failures in a batch", () => {
    expect(batchFailureText(new Error("socket hang up at 10.0.0.7:8443"))).toBe("REQUEST_FAILED");
  });
});

describe("pinned transport content encoding", () => {
  // 回归：undici 会自动解压，换成 node:http 后必须自己解压，否则正文是乱码。
  it.each(ENCODERS)("decodes %s responses to plain text", async (encoding, encode) => {
    const body = encode(Buffer.from(COMPRESSED_PAYLOAD, "utf8"));
    const port = await listen((_request, response) => {
      response.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-encoding": encoding,
        "content-length": String(body.byteLength),
      });
      response.end(body);
    });
    const service = new HttpCapability({
      resolveHost: async () => [{ address: PUBLIC_IPV4, family: 4 }],
      fetch: loopbackTransport,
    });

    const result = await service.fetch({ url: `http://rebind.test:${port}/data` });

    expect(result.text).toBe(COMPRESSED_PAYLOAD);
    // 解压后的字节数，而不是压缩后的。
    expect(result.bytes).toBe(Buffer.byteLength(COMPRESSED_PAYLOAD, "utf8"));
  });

  it("applies maxBytes to the decoded body, not the compressed wire bytes", async () => {
    const raw = "z".repeat(64 * 1024);
    const body = gzipSync(Buffer.from(raw, "utf8"));
    // 压缩后远小于 maxBytes：若上限作用在压缩字节上，下面的断言会通过成 ok。
    expect(body.byteLength).toBeLessThan(4096);
    const port = await listen((_request, response) => {
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-encoding": "gzip",
        "content-length": String(body.byteLength),
      });
      response.end(body);
    });
    const service = new HttpCapability({
      resolveHost: async () => [{ address: PUBLIC_IPV4, family: 4 }],
      fetch: loopbackTransport,
    });

    await expect(
      service.fetch({ url: `http://rebind.test:${port}/bomb`, maxBytes: 4096 }),
    ).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  it("reports a clear error when a compressed body is corrupt", async () => {
    const port = await listen((_request, response) => {
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-encoding": "gzip",
      });
      response.end(Buffer.from("this is definitely not gzip", "utf8"));
    });
    const service = new HttpCapability({
      resolveHost: async () => [{ address: PUBLIC_IPV4, family: 4 }],
      fetch: loopbackTransport,
    });

    // 不能静默返回乱码，也不能伪装成成功：必须以明确原因失败（router 会落成 INTERNAL）。
    const failure = await service
      .fetch({ url: `http://rebind.test:${port}/corrupt` })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/content-encoding "gzip" could not be decoded/i);
  });

  it("closes the upstream connection when a redirect body is cancelled", async () => {
    let closed: () => void = () => {};
    const connectionClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const port = await listen((request, response) => {
      request.on("close", closed);
      response.writeHead(302, { location: "http://evil.test/", "content-type": "text/html" });
      // 故意不 end：连接只能因为客户端取消而关闭。
      response.write("<html>redirecting</html>");
    });
    const service = new HttpCapability({
      resolveHost: async () => [{ address: PUBLIC_IPV4, family: 4 }],
      fetch: loopbackTransport,
    });

    await expect(service.fetch({ url: `http://rebind.test:${port}/data` })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    // 30s 的超时窗口内必须立刻断开，否则每个跳转都会泄漏一个 socket。
    await expect(
      Promise.race([
        connectionClosed,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("upstream connection was not closed")), 2_000);
        }),
      ]),
    ).resolves.toBeUndefined();
  });
});
