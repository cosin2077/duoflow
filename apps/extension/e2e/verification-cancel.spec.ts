import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

test("disconnecting the live development command port destroys its in-flight sandbox", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const worker = await extension.worker();
  await worker.evaluate(
    async ({ origin }) => {
      const tab = (await chrome.tabs.query({ url: `${origin}/*` }))[0];
      if (!tab?.id) throw new Error("Verification target tab missing");
      const frame = (await chrome.webNavigation.getAllFrames({ tabId: tab.id }))?.find(
        (item) => item.frameId === 0,
      );
      if (!frame?.documentId) throw new Error("Chrome document binding missing");
      let identityResponse: { value?: { documentId?: unknown } } | undefined;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        try {
          identityResponse = await chrome.tabs.sendMessage(
            tab.id,
            {
              version: 1,
              id: `request_${crypto.randomUUID()}`,
              method: "document.identity",
              params: {},
            },
            { frameId: 0 },
          );
          break;
        } catch (error) {
          if (!String(error).includes("Receiving end does not exist")) throw error;
          if (attempt === 29) {
            const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
            throw new Error(
              `document identity response unavailable: ${JSON.stringify({ tab: { url: tab.url, id: tab.id }, frames, error: String(error) })}`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const documentId = identityResponse?.value?.documentId;
      if (typeof documentId !== "string")
        throw new Error(`Content document identity missing: ${JSON.stringify(identityResponse)}`);
      const port = chrome.tabs.connect(tab.id, { name: "web-assist.page-command", frameId: 0 });
      (
        globalThis as typeof globalThis & { __waVerificationCancelPort?: chrome.runtime.Port }
      ).__waVerificationCancelPort = port;
      port.postMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method: "page.execute",
        params: {
          documentId,
          command: {
            type: "verifyCode",
            kind: "javascript",
            source: 'setTimeout(() => console.error("late sandbox work"), 9000);',
            timeout: 10_000,
            visual: false,
          },
        },
      });
    },
    { origin: new URL(providerServer.primaryUrl).origin },
  );
  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(1);
  await worker.evaluate(() => {
    const state = globalThis as typeof globalThis & {
      __waVerificationCancelPort?: chrome.runtime.Port;
    };
    state.__waVerificationCancelPort?.disconnect();
    delete state.__waVerificationCancelPort;
  });
  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0, {
    timeout: 1000,
  });
  const screenshot = test.info().outputPath("cancelled-verification-sandbox-removed.png");
  await extension.page.screenshot({ path: screenshot });
  await test.info().attach("cancelled-verification-sandbox-removed", { path: screenshot });

  const recovered = await worker.evaluate(
    async ({ origin }) => {
      const tab = (await chrome.tabs.query({ url: `${origin}/*` }))[0];
      if (!tab?.id) throw new Error("Verification retry target tab missing");
      const frame = (await chrome.webNavigation.getAllFrames({ tabId: tab.id }))?.find(
        (item) => item.frameId === 0,
      );
      if (!frame?.documentId)
        throw new Error("Verification retry browser document binding missing");
      const identityResponse = await chrome.tabs.sendMessage(
        tab.id,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "document.identity",
          params: {},
        },
        { frameId: 0 },
      );
      const documentId = identityResponse?.value?.documentId;
      if (typeof documentId !== "string")
        throw new Error("Verification retry content binding missing");
      const id = `request_${crypto.randomUUID()}`;
      const port = chrome.tabs.connect(tab.id, { name: "web-assist.page-command", frameId: 0 });
      try {
        return await new Promise<{ errors: unknown[]; timedOut: boolean }>((resolve, reject) => {
          const messages: unknown[] = [];
          const timer = setTimeout(
            () =>
              reject(
                new Error(`Verification retry timed out; received ${JSON.stringify(messages)}`),
              ),
            5000,
          );
          port.onDisconnect.addListener(() => {
            clearTimeout(timer);
            reject(
              new Error(
                `Verification retry port disconnected: ${chrome.runtime.lastError?.message ?? "no runtime error"}`,
              ),
            );
          });
          const receive = (message: unknown) => {
            messages.push(message);
            if (typeof message !== "object" || message === null || !("id" in message)) return;
            if (message.id !== id) return;
            clearTimeout(timer);
            port.onMessage.removeListener(receive);
            const response = message as {
              ok?: boolean;
              value?: { errors: unknown[]; timedOut: boolean };
              error?: { message?: string };
            };
            if (!response.ok || response.value === undefined) {
              reject(new Error(response.error?.message ?? "Verification retry failed"));
              return;
            }
            port.postMessage({ ack: id });
            resolve(response.value);
          };
          port.onMessage.addListener(receive);
          port.postMessage({
            version: 1,
            id,
            method: "page.execute",
            params: {
              documentId,
              command: {
                type: "verifyCode",
                kind: "javascript",
                source: "void 0;",
                timeout: 1000,
                visual: false,
              },
            },
          });
        });
      } finally {
        port.disconnect();
      }
    },
    { origin: new URL(providerServer.primaryUrl).origin },
  );
  expect(recovered).toEqual({ errors: [], timedOut: false });
  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
});

test("disconnecting a live screenshot-scroll command aborts its sandbox wait", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const worker = await extension.worker();
  const preview = await worker.evaluate(
    async ({ origin }) => {
      const tab = (await chrome.tabs.query({ url: `${origin}/*` }))[0];
      if (!tab?.id) throw new Error("Screenshot-scroll target tab missing");
      let identity: { value?: { documentId?: unknown } } | undefined;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        try {
          identity = await chrome.tabs.sendMessage(
            tab.id,
            {
              version: 1,
              id: `request_${crypto.randomUUID()}`,
              method: "document.identity",
              params: {},
            },
            { frameId: 0 },
          );
          break;
        } catch (error) {
          if (!String(error).includes("Receiving end does not exist") || attempt === 29)
            throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const documentId = identity?.value?.documentId;
      if (typeof documentId !== "string") throw new Error("Screenshot-scroll document missing");
      const id = `request_${crypto.randomUUID()}`;
      const port = chrome.tabs.connect(tab.id, { name: "web-assist.page-command", frameId: 0 });
      const result = await new Promise<{ preview?: { id: string } }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Sandbox preview timed out")), 5000);
        const receive = (message: unknown) => {
          if (typeof message !== "object" || message === null || !("id" in message)) return;
          if (message.id !== id) return;
          clearTimeout(timer);
          port.onMessage.removeListener(receive);
          const response = message as {
            ok?: boolean;
            value?: { preview?: { id: string } };
            error?: { message?: string };
          };
          if (!response.ok || response.value === undefined) {
            reject(new Error(response.error?.message ?? "Sandbox preview failed"));
            return;
          }
          port.postMessage({ ack: id });
          port.disconnect();
          resolve(response.value);
        };
        port.onMessage.addListener(receive);
        port.postMessage({
          version: 1,
          id,
          method: "page.execute",
          params: {
            documentId,
            command: {
              type: "verifyCode",
              kind: "html",
              source: `<script>window.requestAnimationFrame=()=>0</script><main style="width:900px;height:900px">Scrollable fixture</main>`,
              timeout: 2000,
              visual: true,
              width: 400,
              height: 300,
            },
          },
        });
      });
      if (!result.preview?.id) throw new Error("Sandbox preview id missing");

      const scrollPort = chrome.tabs.connect(tab.id, {
        name: "web-assist.page-command",
        frameId: 0,
      });
      const scrollId = `request_${crypto.randomUUID()}`;
      let disconnected = false;
      let response: unknown;
      scrollPort.onDisconnect.addListener(() => {
        disconnected = true;
      });
      scrollPort.onMessage.addListener((message) => {
        if (typeof message === "object" && message !== null && "id" in message)
          if (message.id === scrollId) response = message;
      });
      scrollPort.postMessage({
        version: 1,
        id: scrollId,
        method: "page.execute",
        params: {
          documentId,
          command: {
            type: "scrollVerification",
            id: result.preview.id,
            left: 0,
            top: 300,
          },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (disconnected || response !== undefined) {
        scrollPort.disconnect();
        throw new Error(
          `Screenshot scroll did not remain pending: ${JSON.stringify({ disconnected, response })}`,
        );
      }
      (
        globalThis as typeof globalThis & { __waScrollCommandPort?: chrome.runtime.Port }
      ).__waScrollCommandPort = scrollPort;
      return { tabId: tab.id, documentId, previewId: result.preview.id, pending: true };
    },
    { origin: new URL(providerServer.primaryUrl).origin },
  );

  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(1);
  expect(preview.pending).toBe(true);
  await worker.evaluate(() => {
    const state = globalThis as typeof globalThis & {
      __waScrollCommandPort?: chrome.runtime.Port;
    };
    state.__waScrollCommandPort?.disconnect();
    delete state.__waScrollCommandPort;
  });

  const close = await worker.evaluate(async ({ tabId, documentId, previewId }) => {
    const id = `request_${crypto.randomUUID()}`;
    return chrome.tabs.sendMessage(
      tabId,
      {
        version: 1,
        id,
        method: "page.execute",
        params: { documentId, command: { type: "closeVerification", id: previewId } },
      },
      { frameId: 0 },
    );
  }, preview);
  expect(close).toMatchObject({ ok: true, value: { closed: true } });
  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
});
