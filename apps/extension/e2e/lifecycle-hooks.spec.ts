import { expect, test } from "./fixtures/extension";

test("runs a persisted lifecycle hook asynchronously in its exact-origin MAIN world", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  const hook = {
    schemaVersion: 1,
    id: "hook_chromium_e2e",
    name: "Chromium 生命周期验证",
    scope: { type: "origin", origin: new URL(pageUrl).origin },
    triggers: ["document_start"],
    source: `async ({ window, pageWindow, event, log }) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      window.__webAssistLifecycleE2E = {
        trigger: event.type,
        sharedWindow: pageWindow === window,
      };
      log("chromium lifecycle complete");
      return { completed: true };
    }`,
    options: { debounceMs: 50, timeoutMs: 2_000, maxRunsPerDocument: 5 },
    enabled: true,
    revision: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.evaluate(async (value) => {
      await chrome.storage.local.set({ "lifecycle-hooks.v1": [value] });
    }, hook);
  } finally {
    await options.close();
  }
  expect(await extension.rpc<Array<{ id: string }>>("settings.lifecycle-hooks.load", {})).toEqual([
    expect.objectContaining({ id: hook.id }),
  ]);
  await extension.page.goto(`${providerServer.secondaryUrl}/basic`);
  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect
    .poll(() =>
      extension.page.evaluate(
        () => (window as Window & { __webAssistLifecycleE2E?: unknown }).__webAssistLifecycleE2E,
      ),
    )
    .toBeUndefined();

  await extension.page.goto(pageUrl);
  await expect
    .poll(() =>
      extension.page.evaluate(
        () =>
          (
            window as Window & {
              __webAssistLifecycleE2E?: { trigger: string; sharedWindow: boolean };
            }
          ).__webAssistLifecycleE2E,
      ),
    )
    .toEqual({ trigger: "document_start", sharedWindow: true });
  await extension.page.reload();
  await expect
    .poll(() =>
      extension.page.evaluate(
        () =>
          (
            window as Window & {
              __webAssistLifecycleE2E?: { trigger: string; sharedWindow: boolean };
            }
          ).__webAssistLifecycleE2E,
      ),
    )
    .toEqual({ trigger: "document_start", sharedWindow: true });
});

test("brokers isolated Hook storage, notifications, and exact-origin gmFetch", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  const requestUrl = `${providerServer.secondaryUrl}/lifecycle-hook-data`;
  const origin = new URL(pageUrl).origin;
  const source = `async ({ document, hook, gm, gmFetch, notify }) => {
    await gm.setValue("probe", hook.id);
    const stored = await gm.getValue("probe");
    const keys = await gm.listValues();
    const response = await gmFetch(${JSON.stringify(requestUrl)});
    const payload = await response.json();
    await notify({ title: "Lifecycle Hook E2E", text: hook.id });
    document.documentElement.setAttribute("data-" + hook.id, JSON.stringify({
      stored,
      keys,
      status: response.status,
      payload,
    }));
  }`;
  const hookIds = ["hook_isolated_e2e_a", "hook_isolated_e2e_b"] as const;
  const hooks = hookIds.map((id) => ({
    schemaVersion: 1,
    id,
    name: id,
    scope: { type: "origin", origin },
    triggers: ["document_start"],
    source,
    executionWorld: "USER_SCRIPT",
    connectOrigins: [new URL(requestUrl).origin],
    options: { debounceMs: 50, timeoutMs: 5_000, maxRunsPerDocument: 1 },
    enabled: true,
    revision: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }));
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.evaluate(async (value) => {
      await chrome.storage.local.set({ "lifecycle-hooks.v1": value });
    }, hooks);
  } finally {
    await options.close();
  }

  try {
    await extension.page.goto(pageUrl, { waitUntil: "commit" });
    for (const hook of hooks) {
      await expect(extension.page.locator("html")).toHaveAttribute(
        `data-${hook.id}`,
        expect.stringContaining('"status":200'),
      );
    }
    const results = await extension.page.locator("html").evaluate(
      (element, ids) =>
        Object.fromEntries(
          ids.map((id) => [id, JSON.parse(element.getAttribute(`data-${id}`) ?? "null")]),
        ),
      hooks.map(({ id }) => id),
    );
    for (const hook of hooks) {
      expect(results[hook.id]).toEqual({
        stored: hook.id,
        keys: ["probe"],
        status: 200,
        payload: { source: "extension-broker" },
      });
    }
    await expect
      .poll(
        async () =>
          await (await extension.worker()).evaluate(async () => {
            const items = await new Promise<Record<string, boolean>>((resolve) =>
              chrome.notifications.getAll(resolve),
            );
            return Object.keys(items).filter((id) => id.startsWith("lifecycle-hook:")).length;
          }),
      )
      .toBeGreaterThan(0);
    const pageFetchBlocked = await extension.page.evaluate(async (url) => {
      try {
        await fetch(url);
        return false;
      } catch {
        return true;
      }
    }, requestUrl);
    expect(pageFetchBlocked).toBe(true);

    const stored = await (await extension.worker()).evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      return Object.entries(all).filter(([key]) =>
        key.startsWith("__wa_lifecycle_hook_storage_v1__:"),
      );
    });
    expect(stored).toEqual(
      expect.arrayContaining([
        [expect.stringContaining(hookIds[0]), hookIds[0]],
        [expect.stringContaining(hookIds[1]), hookIds[1]],
      ]),
    );
  } finally {
    const worker = await extension.worker();
    await worker.evaluate(async () => {
      await chrome.storage.local.remove("lifecycle-hooks.v1");
      const notifications = await chrome.notifications.getAll();
      await Promise.all(Object.keys(notifications).map((id) => chrome.notifications.clear(id)));
    });
  }
});

test("revokes an isolated Hook capability when its execution times out", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  const hook = {
    schemaVersion: 1,
    id: "hook_timeout_revoke_e2e",
    name: "隔离 Hook 超时撤权",
    scope: { type: "origin", origin: new URL(pageUrl).origin },
    triggers: ["document_start"],
    source: `async ({ document, gm }) => {
      document.documentElement.dataset.hookTimeoutStarted = "true";
      await new Promise((resolve) => setTimeout(resolve, 350));
      await gm.setValue("late", "must-not-save");
    }`,
    executionWorld: "USER_SCRIPT",
    connectOrigins: [],
    options: { debounceMs: 50, timeoutMs: 100, maxRunsPerDocument: 1 },
    enabled: true,
    revision: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.evaluate(async (value) => {
      await chrome.storage.local.set({ "lifecycle-hooks.v1": [value] });
    }, hook);
  } finally {
    await options.close();
  }

  try {
    await extension.page.goto(pageUrl, { waitUntil: "commit" });
    await expect(extension.page.locator("html")).toHaveAttribute(
      "data-hook-timeout-started",
      "true",
    );
    await extension.page.waitForTimeout(500);
    const stored = await (await extension.worker()).evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      return Object.entries(all).filter(([key]) =>
        key.startsWith("__wa_lifecycle_hook_storage_v1__:"),
      );
    });
    expect(stored).toEqual([]);
  } finally {
    await (await extension.worker()).evaluate(async () => {
      await chrome.storage.local.remove("lifecycle-hooks.v1");
    });
  }
});

test("requires per-call approval before an isolated Hook can run a browser tool", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const pageUrl = `${providerServer.primaryUrl}/basic`;
  const hook = {
    schemaVersion: 1,
    id: "hook_tool_approval_e2e",
    name: "审批后读取页面",
    scope: { type: "origin", origin: new URL(pageUrl).origin },
    triggers: ["dom_ready"],
    source: `async ({ document, callTool }) => {
      document.documentElement.dataset.hookToolStarted = "true";
      try {
        const result = await callTool("get_page_text", { scope: "main", segment: "paragraph", maxChars: 1000 });
        document.documentElement.dataset.hookToolResult = result.observation;
      } catch (error) {
        document.documentElement.dataset.hookToolError = JSON.stringify({
          name: error && error.name,
          code: error && error.code,
          message: error && error.message,
        });
      }
    }`,
    executionWorld: "USER_SCRIPT",
    connectOrigins: [],
    allowedToolNames: ["get_page_text"],
    options: { debounceMs: 50, timeoutMs: 30_000, maxRunsPerDocument: 1 },
    enabled: true,
    revision: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await extension.rpc("settings.lifecycle-hooks.save", { hooks: [hook], deletedIds: [] });
  expect(
    await extension.rpc<Array<{ id: string; allowedToolNames: string[] }>>(
      "settings.lifecycle-hooks.load",
      {},
    ),
  ).toEqual([expect.objectContaining({ id: hook.id, allowedToolNames: ["get_page_text"] })]);

  try {
    await extension.page.goto(pageUrl, { waitUntil: "commit" });
    await expect(extension.page.locator("html")).toHaveAttribute("data-hook-tool-started", "true");
    const approvalHost = extension.page.locator("[data-web-assist-hook-approval]");
    await expect(approvalHost).toHaveAttribute("data-state", "pending");
    await expect
      .poll(() =>
        extension.page.evaluate(() => {
          const host = document.querySelector<HTMLElement>("[data-web-assist-hook-approval]");
          return host !== null && host.shadowRoot === null;
        }),
      )
      .toBe(true);
    await expect
      .poll(() =>
        extension.page.evaluate(() =>
          document.activeElement?.matches("[data-web-assist-hook-approval]"),
        ),
      )
      .toBe(true);
    await extension.page.keyboard.press("Enter");
    await expect(approvalHost).toHaveAttribute("data-state", "idle");
    await expect
      .poll(() => extension.page.locator("html").getAttribute("data-hook-tool-error"))
      .toContain("用户拒绝");
    await expect
      .poll(async () =>
        extension.rpc<Array<{ outcome: string; toolName: string }>>(
          "settings.lifecycle-hooks.audit",
          { hookId: hook.id },
        ),
      )
      .toEqual([expect.objectContaining({ outcome: "denied", toolName: "get_page_text" })]);

    await extension.page.goto(pageUrl, { waitUntil: "commit" });
    await expect(extension.page.locator("html")).toHaveAttribute("data-hook-tool-started", "true");
    await expect(approvalHost).toHaveAttribute("data-state", "pending");
    // Focus starts on the safe default (deny); Tab reaches allow and Enter is a trusted input.
    await extension.page.keyboard.press("Tab");
    await extension.page.keyboard.press("Enter");
    await expect(approvalHost).toHaveAttribute("data-state", "idle");
    await expect
      .poll(() => extension.page.locator("html").getAttribute("data-hook-tool-result"))
      .toContain("Web Assist E2E");
    await expect
      .poll(async () =>
        extension.rpc<Array<{ outcome: string; toolName: string }>>(
          "settings.lifecycle-hooks.audit",
          { hookId: hook.id },
        ),
      )
      .toEqual([
        expect.objectContaining({ outcome: "succeeded", toolName: "get_page_text" }),
        expect.objectContaining({ outcome: "approved", toolName: "get_page_text" }),
        expect.objectContaining({ outcome: "denied", toolName: "get_page_text" }),
      ]);
  } finally {
    await (await extension.worker()).evaluate(async () => {
      await chrome.storage.local.remove("lifecycle-hooks.v1");
    });
  }
});
