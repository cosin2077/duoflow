import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

const shots = resolve("../../docs/reviews/r7-p3");

/**
 * The tab-based sidepanel harness cannot hold a real editor port (see r4c-queue), so this spec
 * injects one: the page inside the panel answers the handshake and the test can push the
 * background's own owner/presence/released messages. Everything else stays real.
 */
async function fakeEditorPort(page: Page) {
  await page.context().addInitScript(() => {
    if (!location.pathname.endsWith("sidepanel.html")) return;
    const connect = chrome.runtime.connect.bind(chrome.runtime);
    const target = window as unknown as {
      __emitEditor?: (message: unknown) => void;
      __editorOwners?: unknown[];
    };
    target.__editorOwners = [];
    chrome.runtime.connect = ((info: { name?: string }) => {
      if (info.name !== "web-assist.conversation-editors") return connect(info);
      const listeners = new Set<(message: unknown) => void>();
      const emit = (message: unknown) =>
        queueMicrotask(() => {
          for (const listener of listeners) listener(message);
        });
      target.__emitEditor = emit;
      return {
        name: info.name,
        onMessage: {
          addListener: (listener: (message: unknown) => void) => listeners.add(listener),
          removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
        },
        onDisconnect: { addListener() {}, removeListener() {} },
        disconnect() {},
        postMessage(message: {
          type: string;
          windowId?: number;
          requestId?: string;
          editing?: boolean;
          owner?: unknown;
        }) {
          if (message.type === "hello") emit({ type: "welcome", windowId: message.windowId ?? 1 });
          else if (message.type === "select" && message.owner)
            target.__editorOwners?.push(message.owner);
          else if (message.requestId)
            emit({ type: "result", requestId: message.requestId, ok: true });
        },
      };
    }) as typeof chrome.runtime.connect;
  });
}

async function handoffState(panel: Page) {
  // The extension UI lives in a shadow root, so query through it (Playwright's locators pierce
  // it, but `document.querySelector` does not).
  return panel.locator(".wa-handoff-card").evaluate((element) => {
    const root = element.getRootNode() as Document | ShadowRoot;
    const scope = root instanceof ShadowRoot ? root : document;
    const card = element as HTMLElement;
    const composer = scope.querySelector<HTMLElement>(".wa-chat-composer-content");
    return {
      label: card.getAttribute("aria-label"),
      text: card.innerText,
      buttons: [...card.querySelectorAll("button")].map((button) => button.textContent),
      dismiss: [...card.querySelectorAll("button")].some((button) =>
        /关闭|收起/u.test(button.getAttribute("aria-label") ?? ""),
      ),
      bottom: card.getBoundingClientRect().bottom,
      height: card.getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth > innerWidth,
      composerVisible: composer ? getComputedStyle(composer).display !== "none" : false,
      chip: scope.querySelector(".wa-sync-viewer-chip")?.textContent ?? null,
      stops: [...scope.querySelectorAll("button")].filter((button) =>
        /^停止/u.test(button.getAttribute("aria-label") ?? ""),
      ).length,
    };
  });
}

for (const { width, dark } of [
  { width: 360, dark: false },
  { width: 320, dark: false },
  { width: 600, dark: false },
  { width: 360, dark: true },
]) {
  test(`read-only follow card replaces the composer at ${width}px${dark ? " dark" : ""}`, async ({
    extension,
    providerServer,
  }) => {
    test.setTimeout(120_000);
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
    const close = extension.page.getByRole("button", { name: "关闭 Web Assist" });
    if (await close.isVisible()) await close.click();
    await fakeEditorPort(extension.page);
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width, height: 720 });
    await panel.emulateMedia({ colorScheme: dark ? "dark" : "light" });

    const input = panel.locator(".wa-composer textarea");
    await input.fill("检查这个页面的表单");
    await input.press("Enter");
    await expect
      .poll(async () => (await extension.runStatuses()).length, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const conversationId = await panel.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((done, fail) => {
        const request = indexedDB.open("web-assist");
        request.onsuccess = () => done(request.result);
        request.onerror = () => fail(request.error);
      });
      const store = db.transaction("conversations").objectStore("conversations");
      const rows = await new Promise<Array<{ id?: string }>>((done) => {
        const request = store.getAll();
        request.onsuccess = () => done(request.result as Array<{ id?: string }>);
        request.onerror = () => done([]);
      });
      return rows.at(-1)?.id;
    });
    expect(conversationId).toBeTruthy();

    await panel.evaluate(
      (id) =>
        (window as unknown as { __emitEditor: (message: unknown) => void }).__emitEditor({
          type: "owner",
          owner: { surface: "page", windowId: 1, tabId: 1, conversationId: id, transferId: "r7" },
        }),
      conversationId,
    );

    await expect(panel.locator(".wa-handoff-card")).toBeVisible();
    // The card renders through the owner hand-off; under a loaded worker the stop control
    // can appear one frame before the read-only progress row settles, so poll the settled
    // shape instead of snapshotting mid-transition.
    await expect
      .poll(async () => (await handoffState(panel)).stops, { timeout: 10_000 })
      .toBeLessThanOrEqual(1);
    const state = await handoffState(panel);
    expect(state.label).toBe("正在网页面板中输入");
    expect(state.text).toContain("草稿会自动同步；回复与进度在这里实时显示。");
    expect(state.buttons).toEqual(["在侧栏输入"]);
    // D3: not dismissible, and stopping stays a single entry.
    expect(state.dismiss).toBe(false);
    expect(state.overflow).toBe(false);
    expect(state.bottom).toBeGreaterThan(600);

    await mkdir(shots, { recursive: true });
    await panel.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    await panel.screenshot({
      path: resolve(shots, `handoff-${width}${dark ? "-dark" : ""}.png`),
    });

    // The owner closes: the background clears ownership and the panel types again.
    await panel.evaluate(
      (id) =>
        (window as unknown as { __emitEditor: (message: unknown) => void }).__emitEditor({
          type: "released",
          conversationId: id,
        }),
      conversationId,
    );
    await expect(panel.locator(".wa-handoff-card")).toHaveCount(0);
    await expect(panel.locator(".wa-composer textarea")).toBeEnabled({ timeout: 10_000 });
    await panel.close();
  });
}
