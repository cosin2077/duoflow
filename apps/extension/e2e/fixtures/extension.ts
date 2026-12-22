import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import {
  type BrowserContext,
  test as base,
  chromium,
  expect,
  type Page,
  type Worker,
} from "@playwright/test";

import { DUOFLOW_VERSION } from "../../src/version";
import { assertExtensionBuild } from "./extension-build";
import { ProviderFixtureServer } from "./provider-server";

const EXTENSION_PATH = resolve(process.env.DUOFLOW_E2E_EXTENSION_PATH ?? ".output/chrome-mv3");
const COMPANION_INSTALLER = resolve("../../scripts/install-companion.mjs");
const COMPANION_BUNDLE = resolve("../companion/dist/index.js");
const execFileAsync = promisify(execFile);

export interface NativeCompanionFixture {
  root: string;
  backupRoot: string;
  home: string;
}

interface StoredArtifact {
  id: string;
  kind: string;
  mimeType: string;
  name?: string;
  size: number;
  sha256: string;
}

interface StoredToolCall {
  id: string;
  runId: string;
  name: string;
  status: string;
  idempotencyKey: string;
  artifactIds: string[];
  approvalGrantId?: string;
  definitionDigest: string;
  observation?: string;
}

interface StoredMessage {
  conversationId: string;
  role: string;
  content: string;
  artifactIds: string[];
  modelArtifactIds?: string[];
  toolResult?: { name?: string };
}

interface StoredDraft {
  conversationId: string;
  text: string;
  artifactIds: string[];
}

interface StoredAutomationState {
  conversationId: string;
  frozen: boolean;
  stopCode?: string;
}

interface StoredBackgroundTabTask {
  id: string;
  sourceRunId: string;
  childRunId?: string;
  tabId?: number;
  status: string;
  phase: string;
  delivery: string;
}

interface StoredAnnotation {
  pageKey: string;
  note?: string;
}

export interface ExtensionHarness {
  context: BrowserContext;
  page: Page;
  id: string;
  downloadsPath: string;
  worker(): Promise<Worker>;
  openExtensionPage(path: "options.html" | "sidepanel.html" | "welcome.html"): Promise<Page>;
  configureProvider(baseUrl: string): Promise<void>;
  configureServer(baseUrl: string, token: string): Promise<void>;
  enableAutomaticRecovery(): Promise<void>;
  configureDriveFixture(clientId: string): Promise<void>;
  enablePermissions(
    names: Array<
      | "remoteControl"
      | "browserControl"
      | "pageSource"
      | "enhancedControl"
      | "pageExtensions"
      | "companion"
    >,
  ): Promise<void>;
  enableEnhancedControl(): Promise<void>;
  enableUserScripts(): Promise<void>;
  runStatuses(): Promise<string[]>;
  artifacts(): Promise<StoredArtifact[]>;
  screenshotPixelStats(options?: { includeImage?: boolean }): Promise<
    Array<{
      artifactId: string;
      width: number;
      height: number;
      coloredPixels: number;
      topCenter: { red: number; green: number; blue: number };
      bottomCenter: { red: number; green: number; blue: number };
      pngBase64?: string;
    }>
  >;
  annotations(pageUrl: string): Promise<StoredAnnotation[]>;
  toolCalls(name?: string): Promise<StoredToolCall[]>;
  messages(): Promise<StoredMessage[]>;
  drafts(): Promise<StoredDraft[]>;
  automationStates(): Promise<StoredAutomationState[]>;
  backgroundTabTasks(): Promise<StoredBackgroundTabTask[]>;
  rpc<T = unknown>(method: string, params: unknown): Promise<T>;
  nativeCall<T = unknown>(method: string, params: unknown): Promise<T>;
  installCompanion(): Promise<NativeCompanionFixture>;
  reload(): Promise<void>;
  computerBinding(page?: Page): Promise<{ profile: string; browserPid: number; targetId: string }>;
}

interface TestFixtures {
  extension: ExtensionHarness;
}

interface TestOptions {
  nativeMessagingRequired: boolean;
  backForwardCacheRequired: boolean;
  classicScrollbarRequired: boolean;
}

interface WorkerFixtures {
  providerServer: ProviderFixtureServer;
}

async function extensionWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? context.waitForEvent("serviceworker");
}

async function chromiumPidForProfile(profile: string): Promise<number> {
  for (const entry of await readdir("/proc", { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/u.test(entry.name)) continue;
    try {
      const args = (await readFile(`/proc/${entry.name}/cmdline`, "utf8"))
        .split("\0")
        .filter(Boolean);
      if (
        (args[0]?.includes("chrome") || args[0]?.endsWith("/chromium")) &&
        args.includes(`--user-data-dir=${profile}`) &&
        !args.some((arg) => arg.startsWith("--type="))
      ) {
        return Number(entry.name);
      }
    } catch {
      // Processes can exit between listing /proc and reading cmdline.
    }
  }
  throw new Error(`Chromium main process for profile ${profile} is missing`);
}

export async function trustedRpc(page: Page, method: string, params: unknown): Promise<unknown> {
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

export const test = base.extend<TestFixtures & TestOptions, WorkerFixtures>({
  nativeMessagingRequired: [false, { option: true }],
  backForwardCacheRequired: [false, { option: true }],
  classicScrollbarRequired: [false, { option: true }],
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
  extension: async (
    {
      nativeMessagingRequired,
      backForwardCacheRequired,
      classicScrollbarRequired,
      providerServer,
      deviceScaleFactor,
    },
    use,
  ) => {
    await isolatedBrowser.run(
      {
        nativeMessagingRequired,
        backForwardCacheRequired,
        classicScrollbarRequired,
        providerServer,
        deviceScaleFactor,
      },
      use,
    );
  },
});

export const isolatedBrowser = {
  async run(
    {
      nativeMessagingRequired = false,
      backForwardCacheRequired = false,
      classicScrollbarRequired = false,
      providerServer,
      deviceScaleFactor,
    }: Partial<TestOptions> & WorkerFixtures & { deviceScaleFactor?: number | undefined },
    use: (extension: ExtensionHarness) => Promise<void>,
  ) {
    await assertExtensionBuild({
      extensionPath: EXTENSION_PATH,
      expectedVersion: DUOFLOW_VERSION,
    });
    const profile = await mkdtemp(join(tmpdir(), "web-assist-e2e-"));
    const nativeHome = await mkdtemp(join(tmpdir(), "web-assist-native-e2e-"));
    const downloadsPath = join(profile, "downloads");
    await mkdir(downloadsPath);
    const processEnvironment = Object.fromEntries(
      Object.entries(process.env).flatMap(([name, value]) =>
        value === undefined ||
        name === "DUOFLOW_EVAL_API_KEY" ||
        name === "DUOFLOW_EVAL_GEMINI_API_KEY" ||
        name === "GEMINI_API_KEY" ||
        name === "GOOGLE_API_KEY" ||
        name === "ANYSEARCH_API_KEY"
          ? []
          : [[name, value]],
      ),
    );
    let extensionPath = EXTENSION_PATH;
    if (nativeMessagingRequired) {
      extensionPath = join(nativeHome, "extension");
      await cp(EXTENSION_PATH, extensionPath, { recursive: true });
      const manifestPath = join(extensionPath, "manifest.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
        permissions: string[];
        optional_permissions?: string[];
        [key: string]: unknown;
      };
      manifest.permissions = [
        ...new Set([
          ...manifest.permissions,
          ...(nativeMessagingRequired ? ["nativeMessaging"] : []),
        ]),
      ];
      manifest.optional_permissions = (manifest.optional_permissions ?? []).filter(
        (permission) => permission !== "nativeMessaging",
      );
      await writeFile(manifestPath, JSON.stringify(manifest));
    }
    const customExecutable = process.env.DUOFLOW_E2E_CHROMIUM_EXECUTABLE?.trim();
    const isHeadless = process.env.DUOFLOW_E2E_HEADED !== "1";
    const context = await chromium.launchPersistentContext(profile, {
      headless: isHeadless,
      ...(customExecutable ? { executablePath: customExecutable } : { channel: "chromium" }),
      locale: "zh-CN",
      downloadsPath,
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: deviceScaleFactor ?? 1,
      ignoreDefaultArgs: [
        "--disable-extensions",
        ...(classicScrollbarRequired ? ["--hide-scrollbars"] : []),
        ...(backForwardCacheRequired ? ["--disable-back-forward-cache"] : []),
      ],
      env: { ...processEnvironment, HOME: nativeHome, LANGUAGE: "zh_CN:zh" },
      args: [
        ...(customExecutable && isHeadless ? ["--headless=new"] : []),
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        "--lang=zh-CN",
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
    const openExtensionPage = async (path: "options.html" | "sidepanel.html" | "welcome.html") => {
      if (path === "sidepanel.html") {
        // A native side panel leaves the browsing tab active. Opening our tab-based
        // harness in the foreground instead makes it follow its own privileged URL;
        // bringing the page forward afterwards races the initial conversation read.
        // Closing setup/options can reactivate the first-install welcome tab.
        await page.bringToFront();
        const url = `chrome-extension://${id}/${path}`;
        const existingPages = new Set(context.pages());
        // A first-install welcome page may open asynchronously. Match the requested URL
        // instead of assuming the first new-page event belongs to this tab.
        const opened = new Promise<Page>((resolvePage, rejectPage) => {
          const candidates = new Set<Page>();
          let timer: NodeJS.Timeout | undefined;
          const cleanup = () => {
            if (timer) clearTimeout(timer);
            context.off("page", inspectPage);
            context.off("close", contextClosed);
            for (const candidate of candidates) {
              candidate.off("framenavigated", checkPage);
              candidate.off("close", candidateClosed);
            }
          };
          const finish = (candidate: Page) => {
            cleanup();
            resolvePage(candidate);
          };
          const inspectPage = (candidate: Page) => {
            if (existingPages.has(candidate) || candidates.has(candidate)) return;
            candidates.add(candidate);
            candidate.on("framenavigated", checkPage);
            candidate.on("close", candidateClosed);
            checkPage();
          };
          const checkPage = () => {
            for (const candidate of candidates) {
              if (candidate.url() === url) {
                finish(candidate);
                return;
              }
            }
          };
          const candidateClosed = () => undefined;
          const contextClosed = () => {
            cleanup();
            rejectPage(new Error(`Browser context closed before a tab navigated to ${url}`));
          };
          context.on("page", inspectPage);
          context.on("close", contextClosed);
          timer = setTimeout(() => {
            const observed = [...candidates].map((candidate) => candidate.url());
            cleanup();
            rejectPage(
              new Error(
                `Timed out waiting for ${url}; new tabs observed: ${JSON.stringify(observed)}`,
              ),
            );
          }, 20_000);
        });
        await (await extensionWorker(context)).evaluate(async (url) => {
          await chrome.tabs.create({ url, active: false });
        }, url);
        const panel = await opened;
        await panel.waitForLoadState("load");
        return panel;
      }
      const extensionPage = await context.newPage();
      await extensionPage.goto(`chrome-extension://${id}/${path}`);
      return extensionPage;
    };
    const enablePermissions: ExtensionHarness["enablePermissions"] = async (names) => {
      const options = await openExtensionPage("options.html");
      try {
        const settings = (await trustedRpc(options, "settings.get", {})) as {
          permissions: Record<string, unknown>;
        };
        const acknowledgedAt = Date.now();
        await trustedRpc(options, "settings.permissions.save", {
          settings: Object.fromEntries(
            Object.entries(settings.permissions).map(([name, permission]) => [
              name,
              names.includes(name as Parameters<ExtensionHarness["enablePermissions"]>[0][number])
                ? { enabled: true, acknowledgedAt }
                : permission,
            ]),
          ),
        });
      } finally {
        await options.close();
      }
    };
    const harness: ExtensionHarness = {
      context,
      page,
      id,
      downloadsPath,
      worker: () => extensionWorker(context),
      openExtensionPage,
      enablePermissions,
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
      async configureServer(baseUrl, token) {
        const options = await openExtensionPage("options.html");
        try {
          const snapshot = (await trustedRpc(options, "settings.get", {})) as {
            services: Record<string, unknown>;
          };
          await trustedRpc(options, "settings.services.save", {
            settings: {
              ...snapshot.services,
              server: {
                url: baseUrl,
                authMode: "token",
                username: "",
                password: "",
                token,
              },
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
              companion: { hostName: string };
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
        await enablePermissions(["enhancedControl", "pageExtensions"]);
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
              const request = indexedDB.open("duoflow");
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
      async screenshotPixelStats({ includeImage = false } = {}) {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(
            async ({ includeImage }) => {
              const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
                const request = indexedDB.open("duoflow");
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
                const results: Array<{
                  artifactId: string;
                  width: number;
                  height: number;
                  coloredPixels: number;
                  topCenter: { red: number; green: number; blue: number };
                  bottomCenter: { red: number; green: number; blue: number };
                  pngBase64?: string;
                }> = [];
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
                  const sample = (y: number) => {
                    const offset = (y * bitmap.width + Math.floor(bitmap.width / 2)) * 4;
                    return {
                      red: pixels[offset] ?? 255,
                      green: pixels[offset + 1] ?? 255,
                      blue: pixels[offset + 2] ?? 255,
                    };
                  };
                  let pngBase64: string | undefined;
                  if (includeImage) {
                    const bytes = new Uint8Array(await blob.arrayBuffer());
                    let binary = "";
                    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
                      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
                    }
                    pngBase64 = btoa(binary);
                  }
                  results.push({
                    artifactId: artifact.id,
                    width: bitmap.width,
                    height: bitmap.height,
                    coloredPixels,
                    topCenter: sample(Math.min(300, bitmap.height - 1)),
                    bottomCenter: sample(Math.max(0, bitmap.height - 60)),
                    ...(pngBase64 === undefined ? {} : { pngBase64 }),
                  });
                  bitmap.close();
                }
                return results;
              } finally {
                database.close();
              }
            },
            { includeImage },
          );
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
              const request = indexedDB.open("duoflow");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              return await new Promise<StoredToolCall[]>((resolveCalls, reject) => {
                const request = database.transaction("toolCalls").objectStore("toolCalls").getAll();
                request.onsuccess = () =>
                  resolveCalls(
                    (request.result as StoredToolCall[]).filter(
                      (candidate) => toolName === undefined || candidate.name === toolName,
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
      async messages() {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(async () => {
            const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
              const request = indexedDB.open("duoflow");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              return await new Promise<StoredMessage[]>((resolveMessages, reject) => {
                const request = database.transaction("messages").objectStore("messages").getAll();
                request.onsuccess = () => resolveMessages(request.result as StoredMessage[]);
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
      async drafts() {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(async () => {
            const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
              const request = indexedDB.open("duoflow");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              return await new Promise<StoredDraft[]>((resolveDrafts, reject) => {
                const request = database
                  .transaction("conversationDrafts")
                  .objectStore("conversationDrafts")
                  .getAll();
                request.onsuccess = () => resolveDrafts(request.result as StoredDraft[]);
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
      async automationStates() {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(async () => {
            const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
              const request = indexedDB.open("duoflow");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              return await new Promise<StoredAutomationState[]>((resolveStates, reject) => {
                const request = database
                  .transaction("conversationAutomationStates")
                  .objectStore("conversationAutomationStates")
                  .getAll();
                request.onsuccess = () => resolveStates(request.result as StoredAutomationState[]);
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
      async backgroundTabTasks() {
        const options = await openExtensionPage("options.html");
        try {
          return await options.evaluate(async () => {
            const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
              const request = indexedDB.open("duoflow");
              request.onsuccess = () => resolveDatabase(request.result);
              request.onerror = () => reject(request.error);
            });
            try {
              return await new Promise<StoredBackgroundTabTask[]>((resolveTasks, reject) => {
                const request = database
                  .transaction("backgroundTabTasks")
                  .objectStore("backgroundTabTasks")
                  .getAll();
                request.onsuccess = () => resolveTasks(request.result as StoredBackgroundTabTask[]);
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
      async rpc<T = unknown>(method: string, params: unknown) {
        const options = await openExtensionPage("options.html");
        try {
          return (await trustedRpc(options, method, params)) as T;
        } finally {
          await options.close();
        }
      },
      async nativeCall<T = unknown>(method: string, params: unknown) {
        const options = await openExtensionPage("options.html");
        try {
          return (await options.evaluate(
            async ({ method, params }) => {
              const id = `request_${crypto.randomUUID()}`;
              return await new Promise<unknown>((resolveResponse, reject) => {
                const port = chrome.runtime.connectNative("com.duoflow.companion");
                const timer = window.setTimeout(() => {
                  port.disconnect();
                  reject(new Error("Native Companion E2E request timed out"));
                }, 10_000);
                port.onDisconnect.addListener(() => {
                  window.clearTimeout(timer);
                  reject(
                    new Error(chrome.runtime.lastError?.message ?? "Native host disconnected"),
                  );
                });
                port.onMessage.addListener((response: unknown) => {
                  if (
                    typeof response !== "object" ||
                    response === null ||
                    !("id" in response) ||
                    response.id !== id
                  ) {
                    return;
                  }
                  window.clearTimeout(timer);
                  port.disconnect();
                  if (
                    "ok" in response &&
                    response.ok === false &&
                    "error" in response &&
                    typeof response.error === "object" &&
                    response.error !== null &&
                    "code" in response.error &&
                    typeof response.error.code === "string" &&
                    "message" in response.error &&
                    typeof response.error.message === "string"
                  ) {
                    reject(
                      new Error(
                        `Native Companion E2E request failed: ${response.error.code}: ${response.error.message}`,
                      ),
                    );
                    return;
                  }
                  if (!("ok" in response) || response.ok !== true || !("value" in response)) {
                    reject(new Error("Native Companion E2E request failed"));
                    return;
                  }
                  resolveResponse(response.value);
                });
                port.postMessage({ version: 1, id, method, params });
              });
            },
            { method, params },
          )) as T;
        } finally {
          await options.close();
        }
      },
      async installCompanion() {
        const root = join(nativeHome, "workspace");
        const backupRoot = join(nativeHome, "backups");
        await Promise.all([mkdir(root), mkdir(backupRoot)]);
        const installed = await execFileAsync(
          process.execPath,
          [
            COMPANION_INSTALLER,
            "--extension-id",
            id,
            "--host-bundle",
            COMPANION_BUNDLE,
            "--browser",
            "chrome-for-testing",
            "--root",
            `workspace=${root}`,
            "--backup-root",
            backupRoot,
          ],
          { env: { ...processEnvironment, HOME: nativeHome } },
        );
        const paths = JSON.parse(installed.stdout) as { manifest: string };
        const profileManifestDirectory = join(profile, "NativeMessagingHosts");
        await mkdir(profileManifestDirectory, { recursive: true });
        await cp(paths.manifest, join(profileManifestDirectory, "com.duoflow.companion.json"));
        return { root, backupRoot, home: nativeHome };
      },
      async reload() {
        const pageUrl = page.url();
        if (pageUrl !== "about:blank") await page.goto("about:blank");
        try {
          const current = await extensionWorker(context);
          const cdp = await context.newCDPSession(page);
          let versionId: string | undefined;
          let runningStatus: string | undefined;
          let stopRequested = false;
          let observedStop = false;
          cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
            const version = versions.find((candidate) => candidate.scriptURL === current.url());
            if (version) {
              versionId = version.versionId;
              runningStatus = version.runningStatus;
              if (stopRequested && version.runningStatus === "stopped") observedStop = true;
            }
          });
          try {
            await cdp.send("ServiceWorker.enable");
            await expect.poll(() => runningStatus).toBe("running");
            if (versionId === undefined)
              throw new Error("Extension service worker version is missing");
            stopRequested = true;
            await cdp.send("ServiceWorker.stopWorker", { versionId });
            // MV3 alarms may immediately wake another worker; require the stop event, not an idle interval.
            await expect.poll(() => observedStop).toBe(true);
          } finally {
            await cdp.detach();
          }
          // Stopping an MV3 worker does not itself create another worker. Wake it
          // with the same extension RPC the application uses, and wait for that
          // request to complete before the next test action.
          const wakePage = await openExtensionPage("options.html");
          try {
            await expect
              .poll(
                async () => {
                  try {
                    await trustedRpc(wakePage, "run.list", {});
                    return true;
                  } catch (error) {
                    if (
                      error instanceof Error &&
                      /Could not establish connection|Receiving end does not exist/.test(
                        error.message,
                      )
                    ) {
                      return false;
                    }
                    throw error;
                  }
                },
                { timeout: 12_000, intervals: [25, 50, 100, 250] },
              )
              .toBe(true)
              .catch(async (error) => {
                const states = await Promise.all(
                  context.serviceWorkers().map(async (worker) => {
                    try {
                      return {
                        url: worker.url(),
                        runtime: await worker.evaluate(() => ({
                          id: chrome.runtime.id,
                          userScripts: typeof chrome.userScripts,
                          onMessage: chrome.runtime.onMessage.hasListeners(),
                        })),
                      };
                    } catch {
                      return { url: worker.url(), unavailable: true };
                    }
                  }),
                );
                throw new Error(
                  `MV3 wake handshake failed: ${JSON.stringify({ runningStatus, versionId, observedStop, states })}`,
                  { cause: error },
                );
              });
          } finally {
            await wakePage.close();
          }
        } finally {
          if (pageUrl !== "about:blank" && !page.isClosed()) {
            await page.goto(pageUrl, { waitUntil: "commit" });
          }
        }
      },
      async computerBinding(targetPage = page) {
        const browserPid = await chromiumPidForProfile(profile);
        const session = await context.newCDPSession(targetPage);
        try {
          const result = await session.send("Target.getTargetInfo");
          return { profile, browserPid, targetId: result.targetInfo.targetId };
        } finally {
          await session.detach();
        }
      },
    };
    try {
      await use(harness);
    } finally {
      await context.close();
      await Promise.all([
        rm(profile, { recursive: true, force: true }),
        rm(nativeHome, { recursive: true, force: true }),
      ]);
    }
  },
};

export { expect };
