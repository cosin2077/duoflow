import { PRODUCT_NAME } from "@duoflow/brand";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

const acceptanceBackend = process.env.DUOFLOW_E2E_EXTENSION_PATH?.endsWith("chrome-mv3-dev")
  ? "playwright-live-wxt-dev"
  : "playwright-live-wxt-production";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, acceptanceBackend);
  await check();
});

for (const field of ["method", "headers", "body", "inherited"] as const) {
  test(`preserves actual native fetch consumption and HTTP with ${field} options`, async ({
    extension,
    providerServer,
  }) => {
    const marker = `passive-${field}-${crypto.randomUUID()}`;
    await extension.configureProvider(providerServer.primaryUrl);
    await expect(
      extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }),
    ).toBeVisible();
    const result = await extension.page.evaluate(
      async ({ field, marker }) => {
        const iframe = document.createElement("iframe");
        document.body.append(iframe);
        try {
          const nativeWindow = iframe.contentWindow;
          if (!nativeWindow || !Reflect.get(nativeWindow, "fetch"))
            throw Error("Native comparison frame unavailable");
          const rawFetch = Reflect.get(nativeWindow, "fetch") as typeof fetch;
          if (!Function.prototype.toString.call(rawFetch).includes("[native code]"))
            throw Error("Comparison fetch is not native");
          function params() {
            let reads = 0;
            const data: RequestInit = {
              method: "POST",
              body: "fixture body",
              headers: { "x-fixture": "first" },
            };
            if (field !== "inherited")
              Object.defineProperty(data, field, {
                enumerable: true,
                get() {
                  reads++;
                  return field === "method"
                    ? reads === 1
                      ? "POST"
                      : "GET"
                    : field === "body"
                      ? reads === 1
                        ? "fixture body"
                        : "changed body"
                      : { "x-fixture": reads === 1 ? "first" : "changed" };
                },
              });
            return {
              init: field === "inherited" ? (Object.create(data) as RequestInit) : data,
              reads: () => reads,
            };
          }
          const base = params(),
            observed = params();
          const url = (kind: string) =>
            `${location.origin}/network-passive?marker=${marker}-${kind}`;
          const baseline = await (
            await Reflect.apply(rawFetch, nativeWindow, [url("baseline"), base.init])
          ).json();
          const actual = await (await fetch(url("observed"), observed.init)).json();
          return { baseline, actual, baseReads: base.reads(), observedReads: observed.reads() };
        } finally {
          iframe.remove();
        }
      },
      { field, marker },
    );
    expect(result.actual).toEqual(result.baseline);
    expect(result.actual).toEqual({ method: "POST", body: "fixture body", header: "first" });
    expect(result.observedReads).toBe(result.baseReads);
    expect(providerServer.passiveRequests.get(`${marker}-baseline`)).toMatchObject({
      count: 1,
      method: "POST",
      body: "fixture body",
      header: "first",
    });
    expect(providerServer.passiveRequests.get(`${marker}-observed`)).toMatchObject({
      count: 1,
      method: "POST",
      body: "fixture body",
      header: "first",
    });
    await extension.configureProvider(providerServer.primaryUrl);
    providerServer.agentResponder = ({ prompt, messages }) => {
      if (prompt !== marker) return undefined;
      const user = messages.findLastIndex(
        (message) => message.role === "user" && message.content === marker,
      );
      return messages.slice(user + 1).some((message) => message.role === "tool")
        ? { content: "Passive contract verified" }
        : { name: "network_log", args: { limit: 100 } };
    };
    try {
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(marker);
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      await expect(
        extension.page.getByText("Passive contract verified", { exact: true }),
      ).toBeVisible();
      const call = (await extension.toolCalls("network_log")).findLast(
        (call) => call.status === "committed",
      );
      if (!call?.observation) throw Error("Network result missing");
      const entries = (
        JSON.parse(call.observation) as {
          entries: Array<{
            url?: string;
            phase?: string;
            method?: string;
            note?: string;
            summary?: string;
            requestBytes?: number;
            headers?: Record<string, string>;
          }>;
        }
      ).entries;
      const request = entries.find(
        (entry) => entry.url?.includes(`${marker}-observed`) && entry.phase === "request",
      );
      if (!request) throw Error("Observed request missing");
      if (field === "method") {
        expect(request.method).toBeUndefined();
        expect(request.note).toBe("request method, headers, body unavailable");
      }
      if (field === "headers") {
        expect(request.headers).toBeUndefined();
        expect(request.note).toBe("request method, headers, body unavailable");
      }
      if (field === "body") {
        expect(request.summary).toBeUndefined();
        expect(request.requestBytes).toBeUndefined();
        expect(request.note).toBe("request method, headers, body unavailable");
      }
      expect(request.method).toBeUndefined();
      const nativeHttp = (
        JSON.parse(call.observation) as {
          nativeHttp: {
            api: string;
            entries: Array<{
              url: string;
              phase: string;
              method: string;
              summary?: string;
              headers?: Record<string, string>;
            }>;
          };
        }
      ).nativeHttp;
      expect(nativeHttp.api).toBe("unknown");
      const actualRequest = nativeHttp.entries.find(
        (row) => row.url.includes(`${marker}-observed`) && row.phase === "request",
      );
      expect(actualRequest).toMatchObject({ method: "POST", summary: "fixture body" });
      expect(actualRequest?.headers?.["x-fixture"]).toBe("first");
    } finally {
      delete providerServer.agentResponder;
    }
  });
}

test("preserves real XHR header coercion and host extra arguments", async ({
  extension,
  providerServer,
}) => {
  const marker = `passive-xhr-${crypto.randomUUID()}`;
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  const result = await extension.page.evaluate(async (marker) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/network-passive?marker=${marker}`);
    let reads = 0;
    const value = {
      toString() {
        reads++;
        return reads === 1 ? "first" : "changed";
      },
    };
    const extra = { fixture: "extra" };
    const completed = new Promise<{ method: string; body: string; header?: string }>(
      (resolve, reject) => {
        xhr.addEventListener("load", () => resolve(JSON.parse(xhr.responseText)), { once: true });
        xhr.addEventListener("error", () => reject(Error("XHR fixture failed")), { once: true });
      },
    );
    const returned = Reflect.apply(XMLHttpRequest.prototype.setRequestHeader, xhr, [
      "x-fixture",
      value,
      extra,
    ]);
    xhr.send("fixture body");
    return { payload: await completed, reads, returned: returned === undefined };
  }, marker);
  expect(result).toEqual({
    payload: { method: "POST", body: "fixture body", header: "first" },
    reads: 1,
    returned: true,
  });
  expect(providerServer.passiveRequests.get(marker)).toMatchObject({
    count: 1,
    method: "POST",
    body: "fixture body",
    header: "first",
  });
});

test("preserves real XHR.open object conversion and request state", async ({
  extension,
  providerServer,
}) => {
  const marker = `passive-open-${crypto.randomUUID()}`;
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  const actual = await extension.page.evaluate(async (marker) => {
    const xhr = new XMLHttpRequest();
    let conversions = 0;
    const method = {
      toString() {
        if (++conversions > 1) xhr.abort();
        return "POST";
      },
    };
    Reflect.apply(XMLHttpRequest.prototype.open, xhr, [
      method,
      `/network-passive?marker=${marker}`,
    ]);
    xhr.setRequestHeader("x-fixture", "first");
    const complete = new Promise((resolve, reject) => {
      xhr.addEventListener("load", () => resolve(JSON.parse(xhr.responseText)), { once: true });
      xhr.addEventListener("error", () => reject(Error("XHR open fixture error")), { once: true });
    });
    xhr.send("fixture body");
    return { payload: await complete, conversions };
  }, marker);
  expect(actual).toEqual({
    payload: { method: "POST", body: "fixture body", header: "first" },
    conversions: 1,
  });
  expect(providerServer.passiveRequests.get(marker)).toMatchObject({
    count: 1,
    method: "POST",
    body: "fixture body",
    header: "first",
  });
});

test("normal MV3 preserves Proxy HTTP and native diagnostics across Worker restart and clear", async ({
  extension,
  providerServer,
}) => {
  const marker = `native-product-${crypto.randomUUID()}`;
  await extension.configureProvider(providerServer.primaryUrl);
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  const actual = await extension.page.evaluate(async (marker) => {
    const controller = new AbortController();
    let reflection = 0;
    const init = new Proxy(
      { body: "fixture body", headers: { "x-fixture": "first" }, signal: controller.signal },
      {
        get(target, key, receiver) {
          return key === "method" ? "POST" : Reflect.get(target, key, receiver);
        },
        getOwnPropertyDescriptor(target, key) {
          reflection++;
          controller.abort();
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
        getPrototypeOf(target) {
          reflection++;
          controller.abort();
          return Reflect.getPrototypeOf(target);
        },
      },
    );
    const response = await fetch(`/network-passive?marker=${marker}`, init);
    return { data: await response.json(), reflection, aborted: controller.signal.aborted };
  }, marker);
  expect(actual).toEqual({
    data: { method: "POST", body: "fixture body", header: "first" },
    reflection: 0,
    aborted: false,
  });
  expect(providerServer.passiveRequests.get(marker)?.count).toBe(1);
  await extension.configureProvider(providerServer.primaryUrl);
  let clear = false;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (
      prompt !== marker &&
      prompt !== `${marker}-second` &&
      prompt !== `${marker}-clear` &&
      prompt !== `${marker}-after-clear`
    )
      return undefined;
    const start = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(start + 1).some((message) => message.role === "tool")
      ? { content: `${prompt} done` }
      : { name: "network_log", args: { limit: 100, ...(clear ? { clear: true } : {}) } };
  };
  const send = async (prompt: string) => {
    const before = new Set((await extension.toolCalls("network_log")).map((call) => call.id));
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByText(`${prompt} done`, { exact: true })).toBeVisible();
    const call = (await extension.toolCalls("network_log")).find(
      (call) => call.status === "committed" && !before.has(call.id),
    );
    if (!call?.observation) throw Error("Native product log missing");
    return JSON.parse(call.observation) as {
      cleared?: number;
      nativeHttp?: {
        source: string;
        api: string;
        entries: Array<{
          url: string;
          phase: string;
          method: string;
          requestId: string;
          summary?: string;
          headers?: Record<string, string>;
        }>;
      };
    };
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const first = await send(marker);
    const requests = first.nativeHttp?.entries.filter((row) => row.url.includes(marker)) ?? [];
    expect(first.nativeHttp).toMatchObject({ source: "chrome.webRequest", api: "unknown" });
    expect(requests.find((row) => row.phase === "request")).toMatchObject({
      method: "POST",
      summary: "fixture body",
      headers: expect.objectContaining({ "x-fixture": "first" }),
    });
    expect(requests.some((row) => row.phase === "response")).toBe(true);
    expect(new Set(requests.map((row) => row.requestId)).size).toBe(1);
    await stopExtensionWorkerWithoutNavigating(extension);
    const second = await send(`${marker}-second`);
    expect(second.nativeHttp?.entries.filter((row) => row.url.includes(marker))).toEqual(requests);
    clear = true;
    expect((await send(`${marker}-clear`)).cleared).toBeGreaterThan(0);
    clear = false;
    const cleared = await send(`${marker}-after-clear`);
    expect(cleared.nativeHttp?.entries.some((row) => row.url.includes(marker))).toBe(false);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("never reads Proxy Response metadata or damages its original streaming body", async ({
  extension,
  providerServer,
}) => {
  const marker = crypto.randomUUID();
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.context.addInitScript(() => {
    const hostFetch = window.fetch;
    window.fetch = async function (...args) {
      const response = await Reflect.apply(hostFetch, this, args);
      if (typeof args[0] !== "string" || !args[0].includes("/network-metrics-hold/"))
        return response;
      const state = { traps: 0 };
      Reflect.set(window, "proxyResponseState", state);
      const controller = Reflect.get(window, "proxyResponseController") as AbortController;
      const proxy = new Proxy(response, {
        get(target, key) {
          if (["headers", "status", "clone", "body"].includes(String(key))) {
            state.traps++;
            controller.abort();
          }
          if (key === "text") return target.text.bind(target);
          return Reflect.get(target, key, target);
        },
        getOwnPropertyDescriptor(target, key) {
          state.traps++;
          controller.abort();
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
        getPrototypeOf(target) {
          state.traps++;
          controller.abort();
          return Reflect.getPrototypeOf(target);
        },
      });
      Reflect.set(window, "hostProxyResponse", proxy);
      return proxy;
    };
  });
  await extension.page.reload();
  try {
    const result = await extension.page.evaluate(async (marker) => {
      const controller = new AbortController();
      Reflect.set(window, "proxyResponseController", controller);
      const response = await fetch(`/network-metrics-hold/${marker}`, {
        method: "POST",
        body: "你😀",
        signal: controller.signal,
      });
      Reflect.set(window, "returnedProxyResponse", response);
      return {
        same: response === Reflect.get(window, "hostProxyResponse"),
        traps: Reflect.get(window, "proxyResponseState").traps,
        aborted: controller.signal.aborted,
      };
    }, marker);
    expect(result).toEqual({ same: true, traps: 0, aborted: false });
    expect(providerServer.metricsHeld(marker)).toBe(true);
    providerServer.releaseMetrics(marker);
    expect(
      await extension.page.evaluate(async () =>
        Reflect.get(window, "returnedProxyResponse").text(),
      ),
    ).toBe("响应😀");
    expect(providerServer.metricRequests.get(marker)?.count).toBe(1);
    expect(
      await extension.page.evaluate(() => Reflect.get(window, "proxyResponseState").traps),
    ).toBe(0);
  } finally {
    if (providerServer.metricsHeld(marker)) providerServer.releaseMetrics(marker);
  }
});

test("keeps a native Chrome Response complete after an oversized diagnostic sample", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.context.addInitScript(() => {
    const hostFetch = window.fetch;
    window.fetch = async function (...args) {
      if (typeof args[0] !== "string" || !args[0].includes("/native-huge-response"))
        return Reflect.apply(hostFetch, this, args);
      const bytes = new Uint8Array(5 * 1024 * 1024 + 1);
      bytes[0] = 11;
      bytes[bytes.length - 1] = 22;
      const response = new Response(bytes);
      Reflect.set(window, "originalHugeResponse", response);
      return response;
    };
  });
  await extension.page.reload();
  const result = await extension.page.evaluate(async () => {
    const url = `${location.origin}/native-huge-response`;
    const sampled = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener("message", listener);
        reject(Error("Oversized sample result unavailable"));
      }, 5000);
      const listener = (event: MessageEvent) => {
        if (
          event.data?.channel === "duoflow-page-observer.v1" &&
          event.data.entry?.url === url &&
          event.data.entry?.note?.includes("5 MiB")
        ) {
          clearTimeout(timer);
          window.removeEventListener("message", listener);
          resolve();
        }
      };
      window.addEventListener("message", listener);
    });
    const response = await fetch(url);
    await sampled;
    const untouched = !response.bodyUsed;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      untouched,
      same: response === Reflect.get(window, "originalHugeResponse"),
      length: bytes.length,
      preserved: bytes.every(
        (value, index) => value === (index === 0 ? 11 : index === bytes.length - 1 ? 22 : 0),
      ),
    };
  });
  expect(result).toEqual({
    untouched: true,
    same: true,
    length: 5 * 1024 * 1024 + 1,
    preserved: true,
  });
});
