import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  type BrowserContext,
  test as base,
  chromium,
  expect,
  type Page,
  type Worker,
} from "@playwright/test";

import { ProviderFixtureServer } from "./provider-server";

const EXTENSION_PATH = resolve(".output/chrome-mv3");

interface StoredArtifact {
  id: string;
  kind: string;
  mimeType: string;
  size: number;
  sha256: string;
}

interface StoredToolCall {
  name: string;
  status: string;
  artifactIds: string[];
  observation?: string;
}

interface StoredAnnotation {
  pageKey: string;
  note?: string;
}

export interface ExtensionHarness {
  context: BrowserContext;
  page: Page;
  id: string;
  worker(): Promise<Worker>;
  openExtensionPage(path: "options.html" | "sidepanel.html"): Promise<Page>;
  configureProvider(baseUrl: string): Promise<void>;
  enableAutomaticRecovery(): Promise<void>;
  configureDriveFixture(clientId: string): Promise<void>;
  enableEnhancedControl(): Promise<void>;
  enableUserScripts(): Promise<void>;
  runStatuses(): Promise<string[]>;
  artifacts(): Promise<StoredArtifact[]>;
  screenshotPixelStats(): Promise<Array<{ artifactId: string; coloredPixels: number }>>;
  annotations(pageUrl: string): Promise<StoredAnnotation[]>;
  toolCalls(name: string): Promise<StoredToolCall[]>;
  reload(): Promise<void>;
}

interface TestFixtures {
  extension: ExtensionHarness;
}

interface WorkerFixtures {
  providerServer: ProviderFixtureServer;
}

async function extensionWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? context.waitForEvent("serviceworker");
}

async function trustedRpc(page: Page, method: string, params: unknown): Promise<unknown> {
  return page.evaluate(
    async ({ method, params }) => {
      const response = await chrome.runtime.sendMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method,
        params,
      });
      if (!response?.ok) throw new Error(response?.error?.message ?? "Extension RPC failed");
      return response.value;
    },
    { method, params },
  );
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  providerServer: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixture dependency parameter.
    async ({}, use) => {
      const server = new ProviderFixtureServer();
      await server.start();
      try {
        await use(server);
      } finally {
        await server.stop();
      }
    },
    { scope: "worker" },
  ],
  extension: async ({ providerServer }, use) => {
    const profile = await mkdtemp(join(tmpdir(), "web-assist-e2e-"));
    const context = await chromium.launchPersistentContext(profile, {
      headless: process.env.WEB_ASSIST_E2E_HEADED !== "1",
      channel: "chromium",
      viewport: { width: 1280, height: 900 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-component-update",
      ],
    });
    const page = context.pages()[0] ?? (await context.newPage());
    const workerStarted = extensionWorker(context);
    await page.goto(`${providerServer.primaryUrl}/basic`);
    const firstWorker = await workerStarted;
    const id = new URL(firstWorker.url()).host;
    const openExtensionPage = async (path: "options.html" | "sidepanel.html") => {
      const extensionPage = await context.newPage();
      await extensionPage.goto(`chrome-extension://${id}/${path}`);
      return extensionPage;
    };
    const harness: ExtensionHarness = {
      context,
      page,
      id,
      worker: () => extensionWorker(context),
      openExtensionPage,
      async configureProvider(baseUrl) {
        const options = await openExtensionPage("options.html");
        try {
          await trustedRpc(options, "settings.provider.save", {
            profile: {
              id: "e2e",
              name: "E2E provider",
              kind: "openai-compatible",
              baseUrl: `${baseUrl}/v1`,
              model: "e2e-agent",
              apiKey: "e2e-local-key",
            },
          });
        } finally {
          await options.close();
        }
      },
      async enableAutomaticRecovery() {
        const options = await openExtensionPage("options.html");
        try {
          const snapshot = (await trustedRpc(options, "settings.get", {})) as {
            agent: Record<string, unknown>;
          };
          await trustedRpc(options, "settings.agent.save", {
            settings: { ...snapshot.agent, resumeInterruptedRuns: true },
          });
        } finally {
          await options.close();
        }
      },
      async configureDriveFixture(clientId) {
        const options = await openExtensionPage("options.html");
        try {
          const snapshot = (await trustedRpc(options, "settings.get", {})) as {
            services: {
              companion: { enabled: boolean; hostName: string };
              drive: { clientId: string; autoBackup: boolean };
            };
          };
          await trustedRpc(options, "settings.services.save", {
            settings: {
              ...snapshot.services,
              drive: { clientId, autoBackup: false },
            },
          });
          await options.evaluate(
            async ({ clientId, expiresAt }) => {
              await chrome.storage.local.set({
                "drive.auth.v1": {
                  clientId,
                  accessToken: "e2e-drive-token",
                  refreshToken: "e2e-drive-refresh",
                  expiresAt,
                  scope: "https://www.googleapis.com/auth/drive.file",
                },
              });
            },
            { clientId, expiresAt: Date.now() + 60 * 60 * 1_000 },
          );
        } finally {
          await options.close();
        }
      },
      async enableEnhancedControl() {
        const options = await openExtensionPage("options.html");
        try {
          const settings = (await trustedRpc(options, "settings.get", {})) as {
            capabilities: {
              domToolsEnabled: boolean;
              runJsEnabled: boolean;
              showUsageStats: boolean;
              pageRuntimePluginsEnabled: boolean;
            };
          };
          await trustedRpc(options, "settings.capabilities.save", {
            settings: { ...settings.capabilities, runJsEnabled: true },
          });
          await trustedRpc(options, "settings.enhanced.save", {
            settings: { enabled: true, acknowledgedAt: Date.now() },
          });
        } finally {
          await options.close();
        }
      },
      async enableUserScripts() {
        const extensions = await context.newPage();
        try {
          await extensions.goto(`chrome://extensions/?id=${id}`);
          const toggle = extensions.locator("#allow-user-scripts");
          await expect(toggle).toBeVisible();
          if ((await toggle.getAttribute("checked")) === null) {
            await toggle.click();
            await expect(toggle).toHaveAttribute("checked", "");
          }
        } finally {
          await extensions.close();
        }
        await harness.reload();
      },
      async runStatuses() {
        const sidepanel = await openExtensionPage("sidepanel.html");
        try {
          const runs = (await trustedRpc(sidepanel, "run.list", {})) as Array<{ status: string }>;
          return runs.map(({ status }) => status);
        } finally {
          await sidepanel.close();
        }
      },
      async artifacts() {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(async () => {
            const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
              const request = indexedDB.open("web-assist");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              return await new Promise<StoredArtifact[]>((resolveArtifacts, reject) => {
                const request = database.transaction("artifacts").objectStore("artifacts").getAll();
                request.onsuccess = () => resolveArtifacts(request.result as StoredArtifact[]);
                request.onerror = () => reject(request.error);
              });
            } finally {
              database.close();
            }
          });
        } finally {
          await options.close();
        }
      },
      async screenshotPixelStats() {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(async () => {
            const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
              const request = indexedDB.open("web-assist");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            const readAll = <T>(store: string) =>
              new Promise<T[]>((resolveRecords, reject) => {
                const request = database.transaction(store).objectStore(store).getAll();
                request.onsuccess = () => resolveRecords(request.result as T[]);
                request.onerror = () => reject(request.error);
              });
            try {
              const artifacts = await readAll<StoredArtifact>("artifacts");
              const blobs = await readAll<{ sha256: string; blob: Blob }>("artifactBlobs");
              const byHash = new Map(blobs.map((record) => [record.sha256, record.blob]));
              const results: Array<{ artifactId: string; coloredPixels: number }> = [];
              for (const artifact of artifacts.filter(
                ({ kind, mimeType }) => kind === "screenshot" && mimeType === "image/png",
              )) {
                const blob = byHash.get(artifact.sha256);
                if (!blob) continue;
                const bitmap = await createImageBitmap(blob);
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const context = canvas.getContext("2d");
                if (!context) continue;
                context.drawImage(bitmap, 0, 0);
                const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
                let coloredPixels = 0;
                for (let index = 0; index < pixels.length; index += 4) {
                  const red = pixels[index] ?? 255;
                  const green = pixels[index + 1] ?? 255;
                  const blue = pixels[index + 2] ?? 255;
                  const alpha = pixels[index + 3] ?? 0;
                  if (alpha > 0 && (red < 245 || green < 245 || blue < 245)) coloredPixels += 1;
                }
                results.push({ artifactId: artifact.id, coloredPixels });
                bitmap.close();
              }
              return results;
            } finally {
              database.close();
            }
          });
        } finally {
          await options.close();
        }
      },
      async annotations(pageUrl) {
        const options = await openExtensionPage("options.html");
        try {
          return (await trustedRpc(options, "research.annotation.list", {
            pageUrl,
          })) as StoredAnnotation[];
        } finally {
          await options.close();
        }
      },
      async toolCalls(name) {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(async (toolName) => {
            const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
              const request = indexedDB.open("web-assist");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              return await new Promise<StoredToolCall[]>((resolveCalls, reject) => {
                const request = database.transaction("toolCalls").objectStore("toolCalls").getAll();
                request.onsuccess = () =>
                  resolveCalls(
                    (request.result as StoredToolCall[]).filter(
                      (candidate) => candidate.name === toolName,
                    ),
                  );
                request.onerror = () => reject(request.error);
              });
            } finally {
              database.close();
            }
          }, name);
        } finally {
          await options.close();
        }
      },
      async reload() {
        const current = await extensionWorker(context);
        const cdp = await context.newCDPSession(page);
        let versionId: string | undefined;
        let runningStatus: string | undefined;
        cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
          const version = versions.find((candidate) => candidate.scriptURL === current.url());
          if (version) {
            versionId = version.versionId;
            runningStatus = version.runningStatus;
          }
        });
        try {
          await cdp.send("ServiceWorker.enable");
          await expect.poll(() => runningStatus).toBe("running");
          if (versionId === undefined)
            throw new Error("Extension service worker version is missing");
          await cdp.send("ServiceWorker.stopWorker", { versionId });
          await expect.poll(() => runningStatus).toBe("stopped");
        } finally {
          await cdp.detach();
        }
      },
    };
    try {
      await use(harness);
    } finally {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    }
  },
});

export { expect };
