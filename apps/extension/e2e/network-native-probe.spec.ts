import { expect, test } from "./fixtures/extension";

test.use({ nativeNetworkProbe: true });

test("native Chrome events capture a Proxy's actual request without reflecting page arguments", async ({
  extension,
  providerServer,
}) => {
  const marker = `native-probe-${crypto.randomUUID()}`;
  const worker = await extension.worker();
  await worker.evaluate((marker) => {
    const rows: Array<{
      phase: string;
      id: string;
      method: string;
      url: string;
      tabId: number;
      frameId: number;
      documentId?: string;
      type: string;
      body?: string;
      headers?: Record<string, string>;
      status?: number;
    }> = [];
    const filter = {
      urls: ["<all_urls>"],
      types: ["xmlhttprequest"] as chrome.webRequest.ResourceType[],
    };
    const before = (d: chrome.webRequest.OnBeforeRequestDetails) => {
      if (!d.url.includes(marker)) return;
      const raw = d.requestBody?.raw;
      const bytes = raw?.flatMap((part) => (part.bytes ? [...new Uint8Array(part.bytes)] : []));
      rows.push({
        phase: "request",
        id: d.requestId,
        method: d.method,
        url: d.url,
        tabId: d.tabId,
        frameId: d.frameId,
        ...(d.documentId === undefined ? {} : { documentId: d.documentId }),
        type: d.type,
        ...(bytes ? { body: new TextDecoder().decode(new Uint8Array(bytes)) } : {}),
      });
      return undefined;
    };
    const sent = (d: chrome.webRequest.OnSendHeadersDetails) => {
      if (d.url.includes(marker))
        rows.push({
          phase: "headers",
          id: d.requestId,
          method: d.method,
          url: d.url,
          tabId: d.tabId,
          frameId: d.frameId,
          ...(d.documentId === undefined ? {} : { documentId: d.documentId }),
          type: d.type,
          headers: Object.fromEntries(
            (d.requestHeaders ?? [])
              .filter((h) => h.name.toLowerCase() === "x-fixture")
              .map((h) => [h.name.toLowerCase(), h.value ?? ""]),
          ),
        });
    };
    const response = (d: chrome.webRequest.OnResponseStartedDetails) => {
      if (d.url.includes(marker))
        rows.push({
          phase: "response",
          id: d.requestId,
          method: d.method,
          url: d.url,
          tabId: d.tabId,
          frameId: d.frameId,
          ...(d.documentId === undefined ? {} : { documentId: d.documentId }),
          type: d.type,
          status: d.statusCode,
        });
    };
    chrome.webRequest.onBeforeRequest.addListener(before, filter, ["requestBody"]);
    chrome.webRequest.onSendHeaders.addListener(sent, filter, ["requestHeaders"]);
    chrome.webRequest.onResponseStarted.addListener(response, filter);
    Reflect.set(globalThis, "nativeNetworkProbeRows", rows);
    Reflect.set(globalThis, "nativeNetworkProbeCleanup", () => {
      chrome.webRequest.onBeforeRequest.removeListener(before);
      chrome.webRequest.onSendHeaders.removeListener(sent);
      chrome.webRequest.onResponseStarted.removeListener(response);
    });
  }, marker);
  try {
    await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
    const actual = await extension.page.evaluate(async (marker) => {
      const controller = new AbortController();
      let reflection = 0;
      const input = new Proxy(
        { body: "fixture body", headers: { "x-fixture": "first" }, signal: controller.signal },
        {
          get(target, key, receiver) {
            if (key === "method") return "POST";
            return Reflect.get(target, key, receiver);
          },
          getOwnPropertyDescriptor(target, key) {
            reflection++;
            controller.abort();
            return Reflect.getOwnPropertyDescriptor(target, key);
          },
        },
      );
      const response = await fetch(`/network-passive?marker=${marker}`, input);
      return { data: await response.json(), reflection, aborted: controller.signal.aborted };
    }, marker);
    expect(actual).toEqual({
      data: { method: "POST", body: "fixture body", header: "first" },
      reflection: 0,
      aborted: false,
    });
    expect(providerServer.passiveRequests.get(marker)).toMatchObject({
      count: 1,
      method: "POST",
      body: "fixture body",
      header: "first",
    });
    const rows = await worker.evaluate(
      () =>
        Reflect.get(globalThis, "nativeNetworkProbeRows") as Array<{
          phase: string;
          id: string;
          method: string;
          tabId: number;
          frameId: number;
          documentId?: string;
          type: string;
          body?: string;
          headers?: Record<string, string>;
          status?: number;
        }>,
    );
    expect(rows.map((row) => row.phase)).toEqual(["request", "headers", "response"]);
    expect(rows[0]).toMatchObject({
      method: "POST",
      body: "fixture body",
      frameId: 0,
      type: "xmlhttprequest",
    });
    expect(rows[1]?.headers).toEqual({ "x-fixture": "first" });
    expect(rows[2]?.status).toBe(200);
    expect(new Set(rows.map((row) => row.id)).size).toBe(1);
    const frame = await worker.evaluate(
      async (tabId) => chrome.webNavigation.getFrame({ tabId, frameId: 0 }),
      rows[0]?.tabId ?? -1,
    );
    expect(rows.map((row) => row.documentId)).toEqual(rows.map(() => frame?.documentId));
  } finally {
    await worker.evaluate(() => {
      Reflect.get(globalThis, "nativeNetworkProbeCleanup")?.();
      Reflect.deleteProperty(globalThis, "nativeNetworkProbeRows");
      Reflect.deleteProperty(globalThis, "nativeNetworkProbeCleanup");
    });
  }
});
