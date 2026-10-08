import { expect, test } from "./fixtures/extension";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

for (const field of ["method", "headers", "body", "inherited"] as const) {
  test(`preserves actual native fetch consumption and HTTP with ${field} options`, async ({
    extension,
    providerServer,
  }) => {
    const marker = `passive-${field}-${crypto.randomUUID()}`;
    await extension.configureProvider(providerServer.primaryUrl);
    await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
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
      await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
      await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(marker);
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
  await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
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
  await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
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
  await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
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
    if (prompt !== marker && prompt !== `${marker}-second` && prompt !== `${marker}-clear`)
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
    await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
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
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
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
    const cleared = await send(`${marker}-second`);
    expect(cleared.nativeHttp?.entries.some((row) => row.url.includes(marker))).toBe(false);
  } finally {
    delete providerServer.agentResponder;
  }
});
