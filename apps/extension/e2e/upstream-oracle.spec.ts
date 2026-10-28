import { expect, test } from "@playwright/test";
import { ProviderFixtureServer } from "./fixtures/provider-server";
import { buildUpstreamInitScript, readUpstreamOracle, supportedGmApis } from "./oracle/upstream";

const expectedGmApis = [
  "GM_addValueChangeListener",
  "GM_cookie",
  "GM_deleteValue",
  "GM_download",
  "GM_getResourceText",
  "GM_getTab",
  "GM_getValue",
  "GM_info",
  "GM_listValues",
  "GM_notification",
  "GM_openInTab",
  "GM_removeValueChangeListener",
  "GM_saveTab",
  "GM_setClipboard",
  "GM_setValue",
  "GM_xmlhttpRequest",
];

let server: ProviderFixtureServer;

test.beforeAll(async () => {
  server = new ProviderFixtureServer();
  await server.start();
});

test.afterAll(async () => {
  await server.stop();
});

test("loads the exact upstream userscript with complete GM coverage", async () => {
  const oracle = await readUpstreamOracle();

  expect(oracle.version).toBe("0.83.0");
  expect(oracle.sha256).toMatch(/^[0-9a-f]{64}$/u);
  expect(oracle.serverVersion).toBe("0.23.0");
  expect(oracle.serverSha256).toBe(
    "ec71c0c71738b53138378356c08d4717f030be508047465bad15f71e977fed25",
  );
  expect(oracle.uiSha256).toBeNull();
  expect(oracle.grantedGmApis).toEqual(expectedGmApis);
  expect([...supportedGmApis].sort()).toEqual(expectedGmApis);
});

test("keeps supported historical and default current Oracle inputs separate", async () => {
  const historical = await readUpstreamOracle("0.75.8");
  const current = await readUpstreamOracle("0.76.8");
  const previous = await readUpstreamOracle("0.81.0");
  expect(historical.version).toBe("0.75.8");
  expect(historical.sha256).toBe(
    "c20748c4f82f3f4f6193780a4ae7e6e10e7666b4058ca1ba9d4ff09b8b858b3b",
  );
  expect(current.version).toBe("0.76.8");
  expect(current.sha256).toBe("3e6eac1a201e9966cda5044e683b3dab5a8f5dc56081341c85a148f5bc43a0c2");
  expect(historical.serverVersion).toBe("0.22.0");
  expect(current.serverVersion).toBe("0.22.0");
  expect(previous.version).toBe("0.81.0");
  expect(previous.uiSha256).toBe(
    "7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df",
  );
  expect((await readUpstreamOracle()).version).toBe("0.83.0");
});

test("provides an executable html2canvas resource fixture to the upstream loader", async ({
  page,
}) => {
  await page.addInitScript({ content: buildUpstreamInitScript("") });
  await page.goto(`${server.primaryUrl}/basic`);

  const result = await page.evaluate(() => {
    const runtime = window as typeof window & {
      GM_getResourceText?: (name: string) => string;
      __waOracle?: {
        operations: Array<{ key?: string; name: string; value?: unknown }>;
      };
    };
    const source = runtime.GM_getResourceText?.("html2canvasPro") ?? "";
    const browserGlobal = globalThis as typeof globalThis & { html2canvas?: unknown };
    const hadOwnExport = Object.hasOwn(browserGlobal, "html2canvas");
    const previousExport = browserGlobal.html2canvas;
    let executedExport: unknown;
    try {
      executedExport = Function(
        "exports",
        "module",
        "define",
        `${source}\n;return globalThis.html2canvas;`,
      )(undefined, undefined, undefined);
    } finally {
      if (hadOwnExport) browserGlobal.html2canvas = previousExport;
      else delete browserGlobal.html2canvas;
    }
    return {
      sourceLength: source.length,
      exportsHtml2canvas: /html2canvas/u.test(source),
      executedHtml2canvas: typeof executedExport === "function",
      resourceReads: runtime.__waOracle?.operations.filter(
        (operation) => operation.name === "GM_getResourceText",
      ),
    };
  });

  expect(result.sourceLength).toBeGreaterThan(1000);
  expect(result.exportsHtml2canvas).toBe(true);
  expect(result.executedHtml2canvas).toBe(true);
  expect(result.resourceReads).toEqual([
    { name: "GM_getResourceText", key: "html2canvasPro", value: { length: result.sourceLength } },
  ]);
});

test("rejects unknown upstream resources instead of silently returning empty text", async ({
  page,
}) => {
  await page.addInitScript({ content: buildUpstreamInitScript("") });
  await page.goto(`${server.primaryUrl}/basic`);

  const result = await page.evaluate(() => {
    const runtime = window as typeof window & {
      GM_getResourceText?: (name: string) => string;
      __waOracle?: { unsupportedCalls: string[] };
    };
    let error = "";
    try {
      runtime.GM_getResourceText?.("missingResource");
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    return { error, unsupportedCalls: runtime.__waOracle?.unsupportedCalls };
  });

  expect(result.error).toBe("Unsupported GM_getResourceText resource: missingResource");
  expect(result.unsupportedCalls).toEqual(["GM_getResourceText:missingResource"]);
});

test("records deterministic cookie, notification, and clipboard GM behavior", async ({ page }) => {
  await page.addInitScript({
    content: buildUpstreamInitScript("", {
      cookies: [
        {
          name: "sid",
          value: "secret",
          domain: "example.test",
          path: "/",
          session: true,
          httpOnly: true,
          secure: true,
        },
      ],
    }),
  });
  await page.goto(`${server.primaryUrl}/basic`);

  const result = await page.evaluate(async () => {
    const runtime = window as typeof window & {
      __waOracle?: {
        clipboard: string[];
        cookies: Array<{ name: string; value: string }>;
        notifications: Array<{ text: string; title?: string }>;
      };
      GM_cookie?: {
        list(
          details: { name?: string },
          callback: (cookies: unknown[], error?: unknown) => void,
        ): void;
        set(details: { name: string; value: string }, callback: (error?: unknown) => void): void;
        delete(details: { name: string }, callback: (error?: unknown) => void): void;
      };
      GM_notification?: (details: { text: string; title?: string }) => void;
      GM_setClipboard?: (text: string, type: string) => void;
    };
    const list = () => new Promise<unknown[]>((resolve) => runtime.GM_cookie?.list({}, resolve));
    await new Promise<void>((resolve) =>
      runtime.GM_cookie?.set({ name: "theme", value: "dark" }, () => resolve()),
    );
    await new Promise<void>((resolve) =>
      runtime.GM_cookie?.delete({ name: "sid" }, () => resolve()),
    );
    runtime.GM_notification?.({ title: "Web 助手", text: "任务完成" });
    runtime.GM_setClipboard?.("完整文本", "text/plain");
    return { cookies: await list(), oracle: runtime.__waOracle };
  });

  expect(result.cookies).toEqual([expect.objectContaining({ name: "theme", value: "dark" })]);
  expect(result.oracle).toMatchObject({
    clipboard: ["完整文本"],
    notifications: [{ title: "Web 助手", text: "任务完成" }],
  });
});

test("seeds and records deterministic GM storage, tab-opening, download, and network behavior", async ({
  page,
}) => {
  await page.addInitScript({
    content: buildUpstreamInitScript("", {
      storage: { seeded: { count: 1 } },
      tab: { taskId: "task_seeded" },
    }),
  });
  await page.goto(`${server.primaryUrl}/basic`);

  const result = await page.evaluate(async (requestUrl) => {
    const runtime = window as typeof window & {
      __waOracle?: {
        downloads: Array<{ name: string; url: string }>;
        openedTabs: Array<{ options: unknown; url: string }>;
        operations: Array<{ key?: string; name: string; value?: unknown }>;
        requests: Array<{
          headers: Record<string, string>;
          method: string;
          outcome?: string;
          status?: number;
          url: string;
        }>;
        storage: Record<string, unknown>;
      };
      GM_addValueChangeListener?: (
        key: string,
        listener: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
      ) => number;
      GM_download?: (options: { name?: string; url: string }) => void;
      GM_getValue?: (key: string, fallback?: unknown) => unknown;
      GM_openInTab?: (url: string, options?: unknown) => { close(): void };
      GM_setValue?: (key: string, value: unknown) => void;
      GM_xmlhttpRequest?: (options: {
        headers?: Record<string, string>;
        method?: string;
        onload?: () => void;
        url: string;
      }) => { abort(): void };
    };
    const changes: unknown[] = [];
    runtime.GM_addValueChangeListener?.("seeded", (...args) => changes.push(args));
    const seeded = runtime.GM_getValue?.("seeded") as { count: number };
    seeded.count = 99;
    runtime.GM_setValue?.("seeded", { count: 2 });
    runtime.GM_openInTab?.(`${requestUrl}/opened`, { active: false });
    runtime.GM_download?.({ name: "oracle.txt", url: `${requestUrl}/download` });
    await new Promise<void>((resolve) =>
      runtime.GM_xmlhttpRequest?.({
        headers: { "x-oracle": "deterministic" },
        method: "GET",
        onload: resolve,
        url: requestUrl,
      }),
    );
    return {
      changes,
      seededAfterMutation: runtime.GM_getValue?.("seeded"),
      state: runtime.__waOracle,
    };
  }, `${server.primaryUrl}/basic`);

  expect(result.seededAfterMutation).toEqual({ count: 2 });
  expect(result.changes).toEqual([["seeded", { count: 1 }, { count: 2 }, false]]);
  expect(result.state?.storage).toEqual({ seeded: { count: 2 } });
  expect(result.state?.openedTabs).toEqual([
    { options: { active: false }, url: `${server.primaryUrl}/basic/opened` },
  ]);
  expect(result.state?.downloads).toEqual([
    { name: "oracle.txt", url: `${server.primaryUrl}/basic/download` },
  ]);
  expect(result.state?.requests).toEqual([
    {
      headers: { "x-oracle": "deterministic" },
      method: "GET",
      outcome: "loaded",
      status: 200,
      url: `${server.primaryUrl}/basic`,
    },
  ]);
  expect(result.state?.operations.map((operation) => operation.name)).toEqual([
    "GM_addValueChangeListener",
    "GM_getValue",
    "GM_setValue",
    "GM_openInTab",
    "GM_download",
    "GM_xmlhttpRequest",
    "GM_getValue",
  ]);
});

test("renders upstream FAB, main panel and Settings in isolated Chromium", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const oracle = await readUpstreamOracle();
  await page.addInitScript({ content: buildUpstreamInitScript(oracle.source) });
  await page.goto(`${server.primaryUrl}/basic`);

  const fab = page.locator("#webassist-fab");
  await expect(page.locator("#webassist-root")).toHaveCount(1);
  await expect(fab).toBeVisible();
  await expect(fab).toHaveAttribute("data-state", "idle");
  await page.screenshot({ path: testInfo.outputPath("upstream-fab.png") });

  await fab.click();
  const panel = page.locator("#webassist-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("aria-label", "Web Agent");
  await page.screenshot({ path: testInfo.outputPath("upstream-main-empty.png") });

  await panel.getByRole("button", { name: "更多对话操作" }).click();

  await page.getByRole("menuitem", { name: "设置" }).click();
  const settings = page.locator("#pc-settings");
  await expect(settings).toBeVisible();
  await expect(settings.locator("#pc-settings-title")).toHaveText("Web Assist");
  // The 0.83.0 upstream added a settings section; keep this Oracle tied to that baseline.
  await expect(settings.locator(".pc-settings-section")).toHaveCount(10);
  await expect(settings.locator("#pc-dismiss-web-assist")).toBeAttached();
  await page.screenshot({
    path: testInfo.outputPath("upstream-settings-desktop.png"),
    fullPage: true,
  });

  const oracleState = await page.evaluate(() => {
    const state = (
      window as typeof window & {
        __waOracle?: { unsupportedCalls: string[]; requests: unknown[] };
      }
    ).__waOracle;
    return state ?? null;
  });
  expect(oracleState).not.toBeNull();
  expect(oracleState?.unsupportedCalls).toEqual([]);
});

test("emulates current GM native streams before EOF and records consumer cancellation", async ({
  page,
}) => {
  await page.addInitScript({ content: buildUpstreamInitScript("") });
  await page.goto(`${server.primaryUrl}/basic`);
  const result = await page.evaluate(async (url) => {
    const runtime = window as typeof window & {
      GM_xmlhttpRequest?: (options: {
        url: string;
        responseType: string;
        onloadstart(response: { response: ReadableStream<Uint8Array>; status: number }): void;
        onload(): void;
        onerror(error: unknown): void;
      }) => { abort(): void };
      __waOracle?: { requests: Array<{ outcome?: string }> };
    };
    let loaded = false;
    const stream = await new Promise<ReadableStream<Uint8Array>>((resolve, reject) =>
      runtime.GM_xmlhttpRequest?.({
        url,
        responseType: "stream",
        onloadstart(response) {
          resolve(response.response);
        },
        onload() {
          loaded = true;
        },
        onerror: reject,
      }),
    );
    const reader = stream.getReader();
    const first = await reader.read();
    const beforeEof = loaded;
    await reader.cancel();
    reader.releaseLock();
    return {
      first: new TextDecoder().decode(first.value),
      beforeEof,
      outcome: runtime.__waOracle?.requests.at(-1)?.outcome,
    };
  }, `${server.primaryUrl}/oracle-stream`);
  expect(result).toEqual({ first: "first", beforeEof: false, outcome: "aborted" });
});

test("exposes a streamed HTTP error body to the GM error handler without a success consumer", async ({
  page,
}) => {
  await page.addInitScript({ content: buildUpstreamInitScript("") });
  await page.goto(`${server.primaryUrl}/basic`);
  const result = await page.evaluate(async (url) => {
    const runtime = window as typeof window & {
      GM_xmlhttpRequest?: (options: {
        url: string;
        responseType: string;
        onload(response: { response: ReadableStream<Uint8Array>; status: number }): void;
        onerror(error: unknown): void;
      }) => { abort(): void };
    };
    return new Promise<{ status: number; body: string }>((resolve, reject) =>
      runtime.GM_xmlhttpRequest?.({
        url,
        responseType: "stream",
        async onload(response) {
          try {
            resolve({
              status: response.status,
              body: await new Response(response.response).text(),
            });
          } catch (error) {
            reject(error);
          }
        },
        onerror: reject,
      }),
    );
  }, `${server.primaryUrl}/oracle-missing`);
  expect(result).toEqual({ status: 404, body: "not found" });
});

test("records one GM stream abort and preserves the terminal outcome after its timeout deadline", async ({
  page,
}) => {
  await page.addInitScript({ content: buildUpstreamInitScript("") });
  await page.goto(`${server.primaryUrl}/basic`);
  const result = await page.evaluate(async (url) => {
    const runtime = window as typeof window & {
      GM_xmlhttpRequest?: (options: {
        url: string;
        responseType: string;
        timeout: number;
        onloadstart(response: { response: ReadableStream<Uint8Array> }): void;
        onabort(): void;
        ontimeout(): void;
        onerror(): void;
      }) => { abort(): void };
      __waOracle?: { requests: Array<{ outcome?: string }> };
    };
    let aborts = 0,
      timeouts = 0,
      errors = 0;
    const ready = new Promise<ReadableStream<Uint8Array>>((resolve) => {
      const request = runtime.GM_xmlhttpRequest?.({
        url,
        responseType: "stream",
        timeout: 250,
        onloadstart(response) {
          request?.abort();
          resolve(response.response);
        },
        onabort() {
          aborts++;
        },
        ontimeout() {
          timeouts++;
        },
        onerror() {
          errors++;
        },
      });
    });
    const body = await ready;
    const reader = body.getReader();
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await new Promise((resolve) => window.setTimeout(resolve, 300));
    return { aborts, timeouts, errors, outcome: runtime.__waOracle?.requests.at(-1)?.outcome };
  }, `${server.primaryUrl}/oracle-stream`);
  expect(result).toEqual({ aborts: 1, timeouts: 0, errors: 0, outcome: "aborted" });
});

test("finishes a GM Oracle reader when abort races with a transport EOF", async ({ page }) => {
  await page.addInitScript({ content: buildUpstreamInitScript("") });
  await page.goto(`${server.primaryUrl}/basic`);
  const result = await page.evaluate(async () => {
    const nativeFetch = window.fetch;
    const runtime = window as typeof window & {
      GM_xmlhttpRequest?: (options: {
        url: string;
        responseType: string;
        onloadstart(response: { response: ReadableStream<Uint8Array> }): void;
        onabort(): void;
      }) => { abort(): void };
    };
    window.fetch = async (_url, init) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
          },
        }),
      );
    let aborts = 0;
    let request: { abort(): void } | undefined;
    try {
      const body = await new Promise<ReadableStream<Uint8Array>>((resolve) => {
        request = runtime.GM_xmlhttpRequest?.({
          url: "https://fixture.invalid/controlled-eof",
          responseType: "stream",
          onloadstart(response) {
            resolve(response.response);
          },
          onabort() {
            aborts++;
          },
        });
      });
      const reader = body.getReader();
      const read = reader.read();
      request?.abort();
      let timer: number | undefined;
      try {
        const settled = await Promise.race([
          read.then((value) => ({ settled: true, done: value.done })),
          new Promise<{ settled: false; done?: boolean }>((resolve) => {
            timer = window.setTimeout(() => resolve({ settled: false }), 1000);
          }),
        ]);
        return { ...settled, aborts };
      } finally {
        if (timer !== undefined) window.clearTimeout(timer);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } finally {
      window.fetch = nativeFetch;
    }
  });
  expect(result).toEqual({ settled: true, done: true, aborts: 1 });
});
