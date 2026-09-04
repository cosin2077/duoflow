import { expect, test } from "@playwright/test";
import { ProviderFixtureServer } from "./fixtures/provider-server";
import { buildUpstreamInitScript, readUpstreamOracle, supportedGmApis } from "./oracle/upstream";

const expectedGmApis = [
  "GM_addValueChangeListener",
  "GM_cookie",
  "GM_deleteValue",
  "GM_download",
  "GM_getTab",
  "GM_getValue",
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

  expect(oracle.version).toBe("0.37.2");
  expect(oracle.sha256).toBe("e56389592735e4c816e40196d5bc5bc9f2990bbad4449140384ab0b689bf31dd");
  expect(oracle.serverVersion).toBe("0.8.2");
  expect(oracle.serverSha256).toBe(
    "dadf2368e0cf658fcb0144015ec2097118fb3b6e2925a06d4a85f6e4f778cc39",
  );
  expect(oracle.uiSha256).toBe("7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df");
  expect(oracle.grantedGmApis).toEqual(expectedGmApis);
  expect([...supportedGmApis].sort()).toEqual(expectedGmApis);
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

test("seeds and records deterministic GM storage, tab and network behavior", async ({ page }) => {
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
        operations: Array<{ key?: string; name: string; value?: unknown }>;
        requests: Array<{
          headers: Record<string, string>;
          method: string;
          outcome?: string;
          status?: number;
          url: string;
        }>;
        storage: Record<string, unknown>;
        tab: Record<string, unknown>;
      };
      GM_addValueChangeListener?: (
        key: string,
        listener: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
      ) => number;
      GM_getTab?: (callback: (tab: Record<string, unknown>) => void) => void;
      GM_getValue?: (key: string, fallback?: unknown) => unknown;
      GM_saveTab?: (tab: Record<string, unknown>, callback?: () => void) => void;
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
    await new Promise<void>((resolve) =>
      runtime.GM_getTab?.((tab) => {
        runtime.GM_saveTab?.({ ...tab, claimed: true }, resolve);
      }),
    );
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
  expect(result.state?.tab).toEqual({ taskId: "task_seeded", claimed: true });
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
    "GM_getTab",
    "GM_saveTab",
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
  await expect(fab).toHaveAttribute("aria-label", "打开 Web Agent");
  await page.screenshot({ path: testInfo.outputPath("upstream-fab.png") });

  await fab.click();
  const panel = page.locator("#webassist-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("aria-label", "Web Agent");
  await page.screenshot({ path: testInfo.outputPath("upstream-main-empty.png") });

  await panel.locator('button[title="设置"]').click();
  const settings = page.locator("#pc-settings");
  await expect(settings).toBeVisible();
  await expect(settings.locator("#pc-settings-title")).toHaveText("Web Assist");
  await expect(settings.locator(".pc-settings-section")).toHaveCount(6);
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
