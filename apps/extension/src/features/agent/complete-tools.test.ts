import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import "fake-indexeddb/auto";

import { Blob as NodeBlob } from "node:buffer";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { runInNewContext } from "node:vm";
import {
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  SettingsSnapshotSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { WebAssistDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import { ArtifactService } from "../artifacts/service";
import { registerEnhancedControlTool } from "../enhanced-control/tool";
import { UserScriptExecutor } from "../enhanced-control/user-scripts";
import type { PageSourceWorkspaceApi } from "../page-source/source";
import type { SearchProvider } from "../search/provider";
import type { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { ModelProcessingService } from "./model-processing";
import type { PageCommandSender } from "./page-tools";
import { ScriptManagementService } from "./script-management";
import { ScriptStore } from "./script-store";
import { skillGuideStorageKey } from "./skill-guides";
import { ToolStateService } from "./state-tools";
import type { BrowserToolDependencies } from "./tools";
import { createBrowserToolRegistry } from "./tools";

// Legacy state sanitation/migration is exercised directly; obsolete Agent descriptors are retired.
async function executeLegacySkillState(
  database: WebAssistDatabase,
  name: string,
  arguments_: Record<string, unknown>,
  _runId?: unknown,
  _signal?: unknown,
  site = "https://example.test/article",
  _approval?: unknown,
  conversationId?: string,
) {
  const state = new ToolStateService(database);
  const result =
    name === "save_skill"
      ? await state.saveSkill(
          {
            parameters: {},
            scope: "site",
            connect_origins: [],
            confirmed: false,
            ...arguments_,
          } as never,
          site,
        )
      : name === "save_skill_draft"
        ? await state.saveSkillDraft(
            { scope: "site", sourceKind: "manual", confirmed: false, ...arguments_ } as never,
            site,
            conversationId,
          )
        : name === "manage_skills"
          ? await state.manageSkills(
              { scope: "global", confirmed: false, ...arguments_ } as never,
              site,
            )
          : (() => {
              throw new Error(`unexpected legacy service ${name}`);
            })();
  return { observation: JSON.stringify(result) };
}
const databases: WebAssistDatabase[] = [];
const originalFetch = globalThis.fetch;
let restoreScreenshotRasterizer: (() => void) | undefined;
let screenshotDrawImage = vi.fn();

function stubScreenshotRasterizer() {
  screenshotDrawImage = vi.fn();
  const globals = globalThis as unknown as Record<string, unknown>;
  const keys = ["OffscreenCanvas", "createImageBitmap"] as const;
  const originals = new Map(
    keys.map((key) => [key, { had: Object.hasOwn(globals, key), value: globals[key] }]),
  );
  class TestOffscreenCanvas {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}

    getContext() {
      return { drawImage: screenshotDrawImage } as unknown as OffscreenCanvasRenderingContext2D;
    }

    async convertToBlob() {
      return new Blob(["fixture screenshot"], { type: "image/png" });
    }
  }
  Object.defineProperty(globals, "OffscreenCanvas", {
    configurable: true,
    writable: true,
    value: TestOffscreenCanvas,
  });
  Object.defineProperty(globals, "createImageBitmap", {
    configurable: true,
    writable: true,
    value: async () => ({ width: 480, height: 640, close: vi.fn() }),
  });
  restoreScreenshotRasterizer = () => {
    for (const key of keys) {
      const original = originals.get(key);
      if (original?.had)
        Object.defineProperty(globals, key, {
          configurable: true,
          writable: true,
          value: original.value,
        });
      else Reflect.deleteProperty(globals, key);
    }
    restoreScreenshotRasterizer = undefined;
  };
}

beforeAll(() => vi.stubGlobal("Blob", NodeBlob));
afterAll(() => vi.unstubAllGlobals());

afterEach(async () => {
  restoreScreenshotRasterizer?.();
  vi.stubGlobal("fetch", originalFetch);
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function createRegistry(
  database: WebAssistDatabase,
  overrides: {
    fetch?: typeof fetch;
    send?: PageCommandSender;
    download?: (options: {
      url: string;
      filename?: string;
      conflictAction: "uniquify" | "overwrite" | "prompt";
      saveAs: boolean;
    }) => Promise<number>;
    cancelDownload?: (downloadId: number) => Promise<void>;
    search?: SearchProvider;
    cdp?: BrowserToolDependencies["cdp"];
    withScreenshotUiHidden?: BrowserToolDependencies["withScreenshotUiHidden"];
    interpretScreenshot?: BrowserToolDependencies["interpretScreenshot"];
    captureVisibleViewport?: BrowserToolDependencies["captureVisibleViewport"];
    openBackgroundTask?: BrowserToolDependencies["openBackgroundTask"];
    crossTab?: BrowserToolDependencies["crossTab"];
    pageSource?: Pick<
      PageSourceWorkspaceApi,
      "capture" | "search" | "read" | "list" | "applyOverlay" | "removeOverlay" | "listOverlays"
    >;
    safeFetchText?: BrowserToolDependencies["safeFetchText"];
    legacyAnnotationTools?: boolean;
    modelProcessing?: BrowserToolDependencies["modelProcessing"];
    artifacts?: BrowserToolDependencies["artifacts"];
    fileSystem?: BrowserToolDependencies["fileSystem"];
    resolveAnnotationTarget?: BrowserToolDependencies["resolveAnnotationTarget"];
    renderAnnotations?: BrowserToolDependencies["renderAnnotations"];
    onAnnotationsChanged?: BrowserToolDependencies["onAnnotationsChanged"];
    agentConfig?: BrowserToolDependencies["agentConfig"];
    scripts?: BrowserToolDependencies["scripts"];
  } = {},
) {
  const artifacts = overrides.artifacts ?? new ArtifactService(database, () => 10);
  return createBrowserToolRegistry(
    overrides.send ??
      vi.fn(async (_target: unknown, command: { type?: string }) =>
        command.type === "prepareUploadTarget" ? { uploadTargetToken: "test-upload-target" } : {},
      ),
    {
      navigateRun: vi.fn(async () => undefined),
      openRunTab: vi.fn(async () => undefined),
      goBack: vi.fn(async () => undefined),
      waitForDocument: vi.fn(async () => undefined),
    },
    {
      database,
      ...(overrides.agentConfig ? { agentConfig: overrides.agentConfig } : {}),
      ...(overrides.scripts ? { scripts: overrides.scripts } : {}),
      search: overrides.search ?? {
        search: vi.fn(async () => ({
          provider: "fixture",
          tool: "search" as const,
          text: "搜索结果",
        })),
        batchSearch: vi.fn(async () => ({
          provider: "fixture",
          tool: "batch_search" as const,
          text: "批量搜索结果",
        })),
        getSubDomains: vi.fn(async () => ({
          provider: "fixture",
          tool: "get_sub_domains" as const,
          text: "垂直领域列表",
        })),
        extract: vi.fn(async () => ({
          provider: "fixture",
          tool: "extract" as const,
          text: "提取结果",
        })),
      },
      fetch: overrides.fetch ?? vi.fn(),
      ...(overrides.safeFetchText === undefined ? {} : { safeFetchText: overrides.safeFetchText }),
      ...(overrides.captureVisibleViewport === undefined
        ? {}
        : { captureVisibleViewport: overrides.captureVisibleViewport }),
      ...(overrides.withScreenshotUiHidden === undefined
        ? {}
        : { withScreenshotUiHidden: overrides.withScreenshotUiHidden }),
      ...(overrides.modelProcessing === undefined
        ? {}
        : { modelProcessing: overrides.modelProcessing }),
      ...(overrides.fileSystem === undefined ? {} : { fileSystem: overrides.fileSystem }),
      ...(overrides.resolveAnnotationTarget === undefined
        ? {}
        : { resolveAnnotationTarget: overrides.resolveAnnotationTarget }),
      ...(overrides.renderAnnotations === undefined
        ? {}
        : { renderAnnotations: overrides.renderAnnotations }),
      ...(overrides.onAnnotationsChanged === undefined
        ? {}
        : { onAnnotationsChanged: overrides.onAnnotationsChanged }),
      cdp: overrides.cdp ?? { acquire: vi.fn(), consoleLogs: vi.fn(() => []) },
      downloads: {
        download: overrides.download ?? vi.fn(async () => 1),
        ...(overrides.cancelDownload === undefined ? {} : { cancel: overrides.cancelDownload }),
      },
      clearConsoleLogs: vi.fn(async () => undefined),
      flushConsoleLogs: vi.fn(async () => undefined),
      artifacts,
      runSubAgent: vi.fn(async () => "子任务结果"),
      ...(overrides.interpretScreenshot === undefined
        ? {}
        : { interpretScreenshot: overrides.interpretScreenshot }),
      requestCompaction: vi.fn(async () => ({ throughMessageId: createId("message") })),
      nativeBrowser: {
        cookies: {
          getAll: vi.fn(async () => []),
          set: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
        },
        notifications: { create: vi.fn(async (id) => id), clear: vi.fn(async () => false) },
        clipboard: { writeText: vi.fn(async () => undefined) },
        runtime: { getURL: (path) => `chrome-extension://test/${path}` },
      },
      ...(overrides.openBackgroundTask === undefined
        ? {}
        : { openBackgroundTask: overrides.openBackgroundTask }),
      ...(overrides.pageSource === undefined ? {} : { pageSource: overrides.pageSource }),
      ...(overrides.crossTab === undefined ? {} : { crossTab: overrides.crossTab }),
      legacyAnnotationTools: overrides.legacyAnnotationTools ?? false,
      isPageModificationEnabled: vi.fn(async () => true),
    },
  );
}

async function execute(
  registry: ToolRegistry,
  name: string,
  args: Record<string, unknown>,
  runId = createId("run"),
  signal?: AbortSignal,
  site = "https://example.test/article",
  approvalGranted = false,
  conversationId?: string,
) {
  const registered = registry.get(name);
  if (!registered) throw new Error(`missing tool ${name}`);
  const call = ToolCallSchema.parse({
    id: createId("tool"),
    runId,
    name,
    arguments: args,
    capability: registered.definition.capability,
    definitionDigest: "0".repeat(64),
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
  return registered.execute(call, {
    approvalGranted,
    site,
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "document-1",
      url: site,
    },
    ...(signal === undefined ? {} : { signal }),
    ...(conversationId === undefined ? {} : { conversationId }),
  });
}

function createAnnotationChangeForToolTest() {
  return {
    itemId: "render-failure-item",
    op: "create" as const,
    target: { kind: "text" as const, anchor: { exact: "Example" } },
    presentation: { style: "highlight" as const, color: "yellow" as const },
  };
}

const upstreamToolAuditSchema = z.object({
  client: z.object({
    tools: z.array(z.string()),
    toolContracts: z.array(
      z.object({
        name: z.string(),
        properties: z.array(z.string()),
        required: z.array(z.string()),
        enums: z.record(z.string(), z.array(z.string())),
      }),
    ),
  }),
});

async function loadUpstreamToolAudit() {
  const workspaceRoot = path.resolve(process.cwd(), "../..");
  const index = JSON.parse(
    await readFile(path.join(workspaceRoot, "docs/upstream-surface-index.json"), "utf8"),
  ) as { tools: Array<{ name: string }> };
  return upstreamToolAuditSchema.parse({
    client: { tools: index.tools.map(({ name }) => name), toolContracts: index.tools },
  }).client;
}

async function loadUpstreamDownloadTool() {
  const raw = await tryReadUpstreamFile();
  if (!raw) return undefined;
  const source = raw.toString("utf8");
  const pathMatch = source.match(/^ {2}function normalizeDownloadPath\b[\s\S]*?^ {2}\}\n/m);
  if (!pathMatch || pathMatch.index === undefined) {
    throw new Error("Current upstream download path normalizer is missing");
  }
  const downloadMatch = source
    .slice(pathMatch.index + pathMatch[0].length)
    .match(/^ {4}async download_file\(args = \{\}(?:, ctx = \{\})?\) \{[\s\S]*?\n {4}\},\n/m);
  if (!downloadMatch) throw new Error("Current upstream download_file tool is missing");
  const body = downloadMatch[0]
    .replace(/^ {4}async download_file\(args = \{\}(?:, ctx = \{\})?\) \{\n/, "")
    .replace(/\n {4}\},\n$/, "")
    .replace(/^( {6})/gm, "    ");
  const bundle = `${pathMatch[0]}\nconst download_file = async (args = {}, ctx = {}) => {\n${body}\n};`;
  const calls: Array<Record<string, unknown>> = [];
  const GM_download = (options: Record<string, unknown> & { onload?: () => void }) => {
    calls.push(options);
    options.onload?.();
    return { abort() {} };
  };
  const api = runInNewContext(`${bundle}\n({ download_file })`, {
    DOWNLOAD_INACTIVITY_TIMEOUT_MS: 300_000,
    DOMException,
    GM_download,
    GM_info: { downloadMode: "browser", scriptHandler: "Tampermonkey", version: "5.5" },
    clearTimeout,
    setTimeout,
  }) as {
    download_file(args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
  return { api, calls };
}

function createUpstreamToolRegistry(database: WebAssistDatabase) {
  let snapshot = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
  let hooks: unknown[] = [];
  const settings = new SettingsStore({
    get: async (key) => ({ [key]: snapshot }),
    set: async (values) => {
      snapshot = SettingsSnapshotSchema.parse(Object.values(values)[0]);
    },
    remove: async () => undefined,
    setAccessLevel: async () => undefined,
  });
  const scripts = new ScriptManagementService(
    new ScriptStore({
      get: async (key) => ({ [key]: hooks }),
      set: async (values) => {
        hooks = Object.values(values)[0] as unknown[];
      },
    }),
  );
  return registerEnhancedControlTool(
    createRegistry(database, {
      legacyAnnotationTools: false,
      agentConfig: {
        load: () => settings.getSnapshot(),
        updateSnapshot: (update, beforeCommit) =>
          settings.updateSnapshotForAgentConfig(update, beforeCommit),
        saveAgent: (value) => settings.saveDomain("agent", value),
        saveProvider: (value) => settings.saveProviderProfile(value),
        saveCapabilities: (value) => settings.saveDomain("capabilities", value),
        saveExtensions: (value) => settings.saveDomain("extensions", value),
        saveServices: (value) => settings.saveDomain("services", value),
      },
      scripts: { manager: scripts, execute: vi.fn(async () => ({ observation: "null" })) },
      fileSystem: new FileSystemService(database),
      modelProcessing: new ModelProcessingService({
        loadProfile: async () => {
          throw new Error("tool contract fixture must not load a provider profile");
        },
        createProvider: () => {
          throw new Error("tool contract fixture must not create a provider");
        },
      }),
    }),
    new UserScriptExecutor(
      {
        getScripts: vi.fn(async () => []),
        execute: vi.fn(async () => []),
        register: vi.fn(async () => undefined),
        unregister: vi.fn(async () => undefined),
      },
      async () => ({ enabled: true, acknowledgedAt: 1 }),
    ),
  );
}

describe("complete browser Agent tools", () => {
  it("matches upstream download path and browser options through Chrome's native download adapter", async () => {
    const loaded = await loadUpstreamDownloadTool();
    if (!loaded) return;
    const { api, calls } = loaded;
    const input = {
      url: "https://8.8.8.8/report.pdf",
      filename: "report.pdf",
      path: "reports/2026",
      saveAs: true,
      conflictAction: "prompt",
    };
    const upstreamResult = await api.download_file(input);
    const upstreamDownload = calls[0];
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const downloads = vi.fn(
      async (_options: {
        url: string;
        filename?: string;
        conflictAction: "uniquify" | "overwrite" | "prompt";
        saveAs: boolean;
      }) => 42,
    );
    const fetchStub = vi.fn<typeof fetch>(
      async () =>
        new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { "content-type": "application/pdf", "content-length": "4" },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download: downloads,
    });
    const extensionResult = await execute(registry, "download_file", input);
    const extensionObservation = JSON.parse(extensionResult.observation) as Record<string, unknown>;

    expect(upstreamResult).toMatchObject({
      ok: true,
      url: input.url,
      path: "reports/2026",
      filename: "report.pdf",
      saveAs: true,
      conflictAction: "prompt",
    });
    expect(upstreamDownload).toMatchObject({
      name: "reports/2026/report.pdf",
      saveAs: true,
      conflictAction: "prompt",
    });
    expect(extensionObservation).toMatchObject({
      url: input.url,
      filename: "report.pdf",
      downloadId: 42,
      status: "accepted_by_chrome",
      accepted: true,
      completionUnknown: true,
      saveAs: true,
      conflictAction: "prompt",
    });
    expect(downloads).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "reports/2026/report.pdf",
        saveAs: true,
        conflictAction: "prompt",
      }),
    );
  });

  it("adds an approval gate for cross-origin download headers and keeps values out of results", async () => {
    const secret = "Bearer direct-download-secret";
    const loaded = await loadUpstreamDownloadTool();
    if (!loaded) return;
    const { api, calls } = loaded;
    const upstreamResult = await api.download_file({
      url: "https://8.8.8.8/private.pdf",
      headers: { Authorization: secret },
    });
    expect(upstreamResult).toMatchObject({ ok: true, headerNames: ["Authorization"] });
    expect(calls[0]?.headers).toEqual({ Authorization: secret });
    expect(JSON.stringify(upstreamResult)).not.toContain(secret);

    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const downloads = vi.fn(async () => 43);
    const fetchStub = vi.fn<typeof fetch>(
      async () =>
        new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { "content-type": "application/pdf", "content-length": "4" },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download: downloads,
    });
    const input = { url: "https://8.8.8.8/private.pdf", headers: { Authorization: secret } };

    await expect(execute(registry, "download_file", input)).rejects.toMatchObject({
      code: "APPROVAL_REQUIRED",
    });
    expect(fetchStub).not.toHaveBeenCalled();
    expect(downloads).not.toHaveBeenCalled();

    const extensionResult = await execute(
      registry,
      "download_file",
      input,
      createId("run"),
      undefined,
      "https://example.test/article",
      true,
    );
    const extensionObservation = JSON.parse(extensionResult.observation) as Record<string, unknown>;
    expect(extensionObservation.headers).toEqual({ Authorization: "[redacted]" });
    expect(JSON.stringify(extensionObservation)).not.toContain(secret);
    expect(new Headers(fetchStub.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(secret);
    expect(downloads).toHaveBeenCalledOnce();
  });

  it("registers every built-in tool from the pinned upstream baseline", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createUpstreamToolRegistry(database);
    const upstream = await loadUpstreamToolAudit();
    const registered = new Set(registry.definitions().map(({ name }) => name));
    expect(upstream.tools.filter((name) => !registered.has(name))).toEqual([]);
    expect(registered.has("manage_lifecycle_hooks")).toBe(false);
    expect(registered.has("save_skill")).toBe(false);
    expect(registered.has("annotate")).toBe(false);
    expect(registered.has("manage_reading_aids")).toBe(false);
  });

  it("registers reading aid management with dispatcher-controlled writes", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target: unknown, command: { type?: string; text?: string }) => {
      if (command.type === "resolveTextQuote" && command.text) {
        return {
          exact: command.text,
          prefix: "",
          suffix: "",
          start: 0,
          end: command.text.length,
        };
      }
      return {};
    });
    const registry = createRegistry(database, { send, legacyAnnotationTools: true });
    const definition = registry.get("manage_reading_aids")?.definition;
    expect(definition?.capability).toMatchObject({ scope: "page", executor: "background" });
    expect(definition?.parameters).toMatchObject({
      properties: {
        action: { enum: ["preview_batch", "apply_batch", "list", "update", "delete"] },
      },
    });

    await expect(
      execute(registry, "manage_reading_aids", {
        action: "apply_batch",
        confirmed: true,
        items: [
          {
            kind: "explanation",
            text: "Example",
            explanation: "用于测试的解释",
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });

    const preview = await execute(registry, "manage_reading_aids", {
      action: "preview_batch",
      items: [{ kind: "explanation", text: "Example", explanation: "用于测试的解释" }],
    });
    expect(preview.observation).toContain('"ready":1');

    const applied = await execute(
      registry,
      "manage_reading_aids",
      {
        action: "apply_batch",
        confirmed: false,
        items: [{ kind: "explanation", text: "Example", explanation: "用于测试的解释" }],
      },
      createId("run"),
      undefined,
      "https://example.test/article",
      true,
    );
    expect(applied.observation).toContain('"saved":1');
  });

  it("guides coordinate clicks toward snapshot-backed DOM targets", () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const definition = createRegistry(database).get("click_at")?.definition;

    expect(definition?.description).toMatch(/优先.*page_snapshot.*click_element/u);
    expect(definition?.description).toMatch(/canvas|地图/u);
  });

  it("matches current registered upstream tool properties and required fields", async () => {
    const upstream = await loadUpstreamToolAudit();
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createUpstreamToolRegistry(database);
    const gaps: string[] = [];
    for (const upstreamTool of upstream.toolContracts) {
      const definition = registry.get(upstreamTool.name)?.definition;
      if (!definition) {
        gaps.push(`${upstreamTool.name}: missing tool`);
        continue;
      }
      const parameters = z
        .object({
          properties: z.record(z.string(), z.unknown()),
          required: z.array(z.string()).optional(),
        })
        .passthrough()
        .parse(definition.parameters);
      for (const property of upstreamTool.properties) {
        if (property === "confirmed") continue;
        if (!(property in parameters.properties))
          gaps.push(`${upstreamTool.name}.${property}: missing`);
      }
      for (const [property, values] of Object.entries(upstreamTool.enums)) {
        const schema = z
          .object({ enum: z.array(z.string()).optional() })
          .passthrough()
          .safeParse(parameters.properties[property]);
        const actual = schema.success ? (schema.data.enum ?? []) : [];
        const missing = values.filter((value) => !actual.includes(value));
        if (missing.length > 0)
          gaps.push(`${upstreamTool.name}.${property}: enum ${missing.join("|")}`);
      }
      const upstreamRequired = upstreamTool.required
        .filter((property) => property !== "confirmed")
        .sort();
      const nativeRequired = [...(parameters.required ?? [])].sort();
      if (JSON.stringify(upstreamRequired) !== JSON.stringify(nativeRequired)) {
        gaps.push(
          `${upstreamTool.name}.required: expected ${upstreamRequired.join("|")}, received ${nativeRequired.join("|")}`,
        );
      }
    }
    expect(gaps).toEqual([]);
  });

  it("exposes llm_process source and output constraints in its JSON Schema", () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const object = (value: unknown) => z.record(z.string(), z.unknown()).parse(value);
    const parameters = object(createRegistry(database).get("llm_process")?.definition.parameters);
    const properties = object(parameters.properties);
    const contextItems = object(object(properties.context).items);
    const itemsSchema = object(object(properties.items).items);
    const itemProperties = object(itemsSchema.properties);
    const inputItems = object(object(itemProperties.input).items);
    const bindingTarget = object(object(object(itemProperties.binding).properties).target);
    const outputSchema = object(properties.outputSchema);
    const definitions = object(parameters.definitions);
    const outputDefinition = object(definitions.__schema0);
    const conditionals = outputDefinition.allOf as unknown[];

    expect(contextItems.oneOf).toHaveLength(3);
    expect(inputItems.oneOf).toHaveLength(3);
    expect(bindingTarget.oneOf).toHaveLength(2);
    expect(outputSchema.$ref).toBe("#/definitions/__schema0");
    expect(conditionals).toHaveLength(5);
    const objectConditional = object(conditionals[0]);
    const objectBranches = objectConditional.anyOf as unknown[];
    expect(objectBranches).toHaveLength(2);
    expect(object(objectBranches[1])).toMatchObject({
      required: ["properties", "additionalProperties"],
      properties: { additionalProperties: { const: false } },
    });
  });

  it("paginates get_page_text output into the conversation FileSystem", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fileSystem = new FileSystemService(database);
    let page = 0;
    const send = vi.fn(async () => {
      page += 1;
      return page === 1
        ? {
            text: "第一页\n",
            nextCursor: "cursor-1",
            complete: false,
            coverage: { complete: true },
          }
        : { text: "第二页", complete: true, coverage: { complete: true } };
    });
    const registry = createRegistry(database, { send, fileSystem });
    const conversationId = createId("conversation");

    const result = await execute(
      registry,
      "get_page_text",
      { output: { path: "captures/page.txt" } },
      createId("run"),
      undefined,
      "https://example.test/article",
      false,
      conversationId,
    );

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({ type: "getPageText", cursor: "cursor-1" }),
      undefined,
    );
    expect(result.observation).toContain('"paginationComplete":true');
    await expect(
      fileSystem.execute(
        { action: "read", path: "captures/page.txt" },
        { workspaceId: `origin:https://example.test:conversation:${conversationId}` },
      ),
    ).resolves.toMatchObject({ content: "第一页\n第二页" });
  });

  it("maps upstream indexed page arguments to native content commands", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) =>
      command.type === "prepareUploadTarget"
        ? { uploadTargetToken: "test-upload-target" }
        : { type: command.type },
    );
    const registry = createRegistry(database, { send });

    await execute(registry, "click_element", { idx: 2 });
    await execute(registry, "click_at", {
      x: 120.5,
      y: 640.25,
      space: "element",
      origin_x: 400,
      origin_y: 500,
      button: "right",
      clickCount: 2,
      modifiers: ["ctrl"],
    });
    await execute(registry, "input_text", { idx: 3, text: "Web Assist" });
    await execute(registry, "press_key", { key: "Enter", modifiers: ["ctrl"] });
    await execute(registry, "select_option", { idx: 4, value: "China" });
    await execute(registry, "drag_element", {
      from_idx: 5,
      to_idx: 6,
      dx: 8,
      dy: 9,
      mode: "mouse",
    });
    await execute(registry, "upload_files", {
      idx: 7,
      files: [{ name: "notes.txt", content: "hello" }, { name: "empty.csv" }],
    });
    await execute(registry, "scroll", { idx: 8, revision: 9, direction: "down" });
    await expect(execute(registry, "scroll", { idx: 8, revision: 9 })).rejects.toThrow();
    await execute(registry, "scroll", { direction: "down" });

    const commands = send.mock.calls.map(([, command]) => command);
    expect(commands).toEqual([
      {
        type: "click",
        index: 2,
        commitApproved: false,
        button: "left",
        clickCount: 1,
        modifiers: [],
      },
      {
        type: "clickAt",
        x: 120.5,
        y: 640.25,
        space: "element",
        originX: 400,
        originY: 500,
        button: "right",
        clickCount: 2,
        modifiers: ["ctrl"],
      },
      { type: "input", index: 3, value: "Web Assist" },
      { type: "pressKey", commitApproved: false, key: "Enter", modifiers: ["ctrl"] },
      { type: "selectOption", index: 4, values: ["China"] },
      {
        type: "drag",
        sourceIndex: 5,
        targetIndex: 6,
        deltaX: 8,
        deltaY: 9,
        mode: "mouse",
      },
      {
        type: "prepareUploadTarget",
        index: 7,
      },
      {
        type: "uploadFiles",
        uploadTargetToken: "test-upload-target",
        files: [
          { name: "notes.txt", mimeType: "text/plain;charset=utf-8", base64: "aGVsbG8=" },
          { name: "empty.csv", mimeType: "text/csv;charset=utf-8", base64: "" },
        ],
      },
      { type: "scroll", index: 8, revision: 9, direction: "down", x: 0, y: 0 },
      { type: "scroll", direction: "down", x: 0, y: 0 },
    ]);
  });

  it("uploads original bytes only from a user attachment in the current conversation", async () => {
    const database = new WebAssistDatabase(`complete-tools-upload-${crypto.randomUUID()}`);
    databases.push(database);
    const artifacts = new ArtifactService(database, () => 10);
    const bytes = new Uint8Array([0, 255, 16, 128]);
    const artifact = await artifacts.create({
      kind: "file",
      name: "report.bin",
      mimeType: "application/octet-stream",
      blob: new Blob([bytes], { type: "application/octet-stream" }),
    });
    const conversationId = createId("conversation");
    await database.messages.add(
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "Upload report.bin",
        artifactIds: [artifact.id],
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const send = vi.fn(async (_target, command) =>
      command.type === "prepareUploadTarget"
        ? { uploadTargetToken: "test-upload-target" }
        : { type: command.type },
    );
    const registry = createRegistry(database, { send, artifacts });
    const tool = registry.get("upload_files");

    expect(tool?.definition.capability).toMatchObject({
      effect: "external-write",
      risk: "high",
      replay: "never",
    });
    await execute(
      registry,
      "upload_files",
      { target: { name: "documents" }, files: [{ fileRef: artifact.id }] },
      createId("run"),
      undefined,
      "https://example.test/article",
      false,
      conversationId,
    );

    expect(send.mock.calls[0]?.[1]).toEqual({
      type: "prepareUploadTarget",
      target: { name: "documents" },
    });
    expect(send.mock.calls[1]?.[1]).toMatchObject({
      type: "uploadFiles",
      uploadTargetToken: "test-upload-target",
      files: [
        {
          name: "report.bin",
          mimeType: "application/octet-stream",
          base64: "AP8QgA==",
          fileRef: artifact.id,
          revision: artifact.sha256,
        },
      ],
    });

    await expect(
      execute(
        registry,
        "upload_files",
        { idx: 1, files: [{ fileRef: artifact.id }] },
        createId("run"),
        undefined,
        "https://example.test/article",
        false,
        createId("conversation"),
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    await expect(
      execute(
        registry,
        "upload_files",
        {
          idx: 1,
          files: Array.from({ length: 11 }, (_, index) => ({
            name: `file-${index}.txt`,
            content: "",
          })),
        },
        createId("run"),
        undefined,
        "https://example.test/article",
        false,
        conversationId,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_MESSAGE",
      message: expect.stringContaining("最多上传 10 个文件"),
    });
    expect(send.mock.calls.map(([, command]) => command.type)).toEqual([
      "prepareUploadTarget",
      "uploadFiles",
      "prepareUploadTarget",
      "releaseUploadTarget",
    ]);
  });

  it("saves stopped demo recordings into the current conversation FileSystem", async () => {
    const database = new WebAssistDatabase(`complete-tools-recording-${crypto.randomUUID()}`);
    databases.push(database);
    const conversationId = createId("conversation");
    const fileSystem = new FileSystemService(database, {
      makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
    });
    const recordingState: Record<string, unknown> = {
      id: "skill_demo_test",
      goal: "导出报表",
      conversationId,
      origin: "https://example.test",
      pageUrl: "https://example.test/reports",
      status: "stopped",
      startedAt: 1,
      stoppedAt: 2,
      steps: [{ action: "click", instruction: "点击导出" }],
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    };
    const send = vi.fn(async (_target, command) => {
      expect(command).toMatchObject({ type: "manageSkillRecording", conversationId });
      if (command.type !== "manageSkillRecording") throw new Error("unexpected page command");
      if (command.action === "setArtifact") {
        recordingState.artifact = command.artifact;
        return { ok: true, state: structuredClone(recordingState) };
      }
      if (command.action === "status" || command.action === "stop") {
        return { ok: true, state: structuredClone(recordingState) };
      }
      if (command.action === "cancel") return { ok: true };
      throw new Error(`unexpected recording action: ${command.action}`);
    });
    const registry = createRegistry(database, { send, fileSystem });

    const result = await execute(
      registry,
      "manage_skill_recording",
      { action: "stop" },
      createId("run"),
      undefined,
      "https://example.test/reports",
      false,
      conversationId,
    );
    const workspaceId = `origin:https://example.test:conversation:${conversationId}`;
    const stored = (await fileSystem.execute(
      { action: "read", path: "skills/recordings/skill_demo_test.json" },
      { workspaceId, ownerConvId: conversationId },
    )) as { content: string | null; file: { sourceRef?: unknown } };

    expect(JSON.parse(result.observation)).toMatchObject({
      ok: true,
      artifact: { path: "skills/recordings/skill_demo_test.json" },
    });
    expect(JSON.parse(stored.content ?? "null")).toMatchObject({
      id: "skill_demo_test",
      goal: "导出报表",
      steps: [{ action: "click", instruction: "点击导出" }],
    });

    const savedArtifact = structuredClone(recordingState.artifact);
    recordingState.artifact = {
      ...(savedArtifact as Record<string, unknown>),
      revision: "stale-revision",
    };
    const cancel = () =>
      execute(
        registry,
        "manage_skill_recording",
        { action: "cancel" },
        createId("run"),
        undefined,
        "https://example.test/reports",
        false,
        conversationId,
      );
    await expect(cancel()).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(
      send.mock.calls.some(
        ([, command]) => command.type === "manageSkillRecording" && command.action === "cancel",
      ),
    ).toBe(false);

    recordingState.artifact = savedArtifact;
    await expect(cancel()).resolves.toMatchObject({
      observation: expect.stringContaining('"ok":true'),
    });
    await expect(
      fileSystem.execute(
        { action: "read", path: "skills/recordings/skill_demo_test.json" },
        { workspaceId, ownerConvId: conversationId },
      ),
    ).rejects.toMatchObject({ code: "file_not_found" });
  });

  it("retries a stopped recording idempotently after FileSystem save succeeds but binding fails", async () => {
    const database = new WebAssistDatabase(`complete-tools-recording-retry-${crypto.randomUUID()}`);
    databases.push(database);
    const conversationId = createId("conversation");
    const fileSystem = new FileSystemService(database, {
      makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
    });
    const recordingState: Record<string, unknown> = {
      id: "skill_demo_retry",
      goal: "恢复保存",
      conversationId,
      origin: "https://example.test",
      pageUrl: "https://example.test/reports",
      status: "stopped",
      startedAt: 1,
      stoppedAt: 2,
      steps: [{ action: "click", instruction: "点击导出" }],
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    };
    let failBinding = true;
    const send = vi.fn(async (_target, command) => {
      if (command.type !== "manageSkillRecording") throw new Error("unexpected page command");
      if (command.action === "setArtifact") {
        if (failBinding) {
          failBinding = false;
          return { ok: false, error: "session storage full" };
        }
        recordingState.artifact = command.artifact;
        return { ok: true, state: structuredClone(recordingState) };
      }
      if (command.action === "status" || command.action === "stop") {
        return { ok: true, state: structuredClone(recordingState) };
      }
      throw new Error(`unexpected recording action: ${command.action}`);
    });
    const executeFileSystem = fileSystem.execute.bind(fileSystem);
    const write = vi
      .spyOn(fileSystem, "execute")
      .mockImplementation(async (...args) => executeFileSystem(...args));
    const registry = createRegistry(database, { send, fileSystem });

    await expect(
      execute(
        registry,
        "manage_skill_recording",
        { action: "stop" },
        createId("run"),
        undefined,
        "https://example.test/reports",
        false,
        conversationId,
      ),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    expect(recordingState).not.toHaveProperty("artifact");

    await expect(
      execute(
        registry,
        "manage_skill_recording",
        { action: "retry_save" },
        createId("run"),
        undefined,
        "https://example.test/reports",
        false,
        conversationId,
      ),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"ok":true') });

    const workspaceId = `origin:https://example.test:conversation:${conversationId}`;
    expect(
      (await database.fileSystemVersions.toArray()).filter(
        ({ workspaceId: recordWorkspaceId }) => recordWorkspaceId === workspaceId,
      ),
    ).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(recordingState.artifact).toMatchObject({
      path: "skills/recordings/skill_demo_retry.json",
    });
  });

  it("cleans only a matching orphan recording artifact when cancelling a pending save", async () => {
    const database = new WebAssistDatabase(
      `complete-tools-recording-cancel-${crypto.randomUUID()}`,
    );
    databases.push(database);
    const conversationId = createId("conversation");
    const workspaceId = `origin:https://example.test:conversation:${conversationId}`;
    const fileSystem = new FileSystemService(database);
    const recordingState: Record<string, unknown> = {
      id: "skill_demo_orphan",
      goal: "检查孤儿文件",
      conversationId,
      origin: "https://example.test",
      pageUrl: "https://example.test/reports",
      status: "stopped",
      startedAt: 1,
      stoppedAt: 2,
      steps: [{ action: "click", instruction: "点击导出", at: 2 }],
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    };
    let cancelled = false;
    const send = vi.fn(async (_target, command) => {
      if (command.type !== "manageSkillRecording") throw new Error("unexpected page command");
      if (command.action === "status") return { ok: true, state: structuredClone(recordingState) };
      if (command.action === "cancel") {
        cancelled = true;
        return { ok: true };
      }
      throw new Error(`unexpected recording action: ${command.action}`);
    });
    const registry = createRegistry(database, { send, fileSystem });
    const path = "skills/recordings/skill_demo_orphan.json";
    const fileContext = { workspaceId, ownerConvId: conversationId };
    const payload = JSON.stringify({
      schemaVersion: 1,
      id: recordingState.id,
      goal: recordingState.goal,
      origin: recordingState.origin,
      sourceUrl: recordingState.pageUrl,
      startedAt: recordingState.startedAt,
      stoppedAt: recordingState.stoppedAt,
      steps: recordingState.steps,
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    });

    await fileSystem.execute(
      { action: "write", path, content: '"another file"', mode: "create" },
      fileContext,
    );
    await expect(
      execute(
        registry,
        "manage_skill_recording",
        { action: "cancel" },
        createId("run"),
        undefined,
        "https://example.test/reports",
        false,
        conversationId,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(cancelled).toBe(false);
    await expect(fileSystem.execute({ action: "read", path }, fileContext)).resolves.toMatchObject({
      content: '"another file"',
    });

    const occupiedFile = (await fileSystem.execute({ action: "stat", path }, fileContext)) as {
      file?: { revision?: unknown };
    };
    const occupiedRevision = occupiedFile.file?.revision;
    if (typeof occupiedRevision !== "string") throw new Error("FileSystem revision is missing");
    await fileSystem.execute(
      { action: "remove", path, expectedRevision: occupiedRevision },
      fileContext,
    );
    await fileSystem.execute(
      { action: "write", path, content: payload, mode: "create" },
      fileContext,
    );
    await expect(
      execute(
        registry,
        "manage_skill_recording",
        { action: "cancel" },
        createId("run"),
        undefined,
        "https://example.test/reports",
        false,
        conversationId,
      ),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"ok":true') });
    expect(cancelled).toBe(true);
    await expect(fileSystem.execute({ action: "stat", path }, fileContext)).rejects.toMatchObject({
      code: "file_not_found",
    });
  });

  it("restores recordings when cancellation fails and uses a fresh remove operation per retry", async () => {
    const database = new WebAssistDatabase(
      `complete-tools-recording-cancel-recovery-${crypto.randomUUID()}`,
    );
    databases.push(database);
    const conversationId = createId("conversation");
    const workspaceId = `origin:https://example.test:conversation:${conversationId}`;
    const fileSystem = new FileSystemService(database, {
      makeId: (prefix) => `${prefix}_${crypto.randomUUID()}`,
    });
    const recordingState: Record<string, unknown> = {
      id: "skill_demo_cancel_recovery",
      goal: "恢复取消失败的录制",
      conversationId,
      origin: "https://example.test",
      pageUrl: "https://example.test/reports",
      status: "stopped",
      startedAt: 1,
      stoppedAt: 2,
      steps: [{ action: "click", instruction: "点击导出" }],
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    };
    let cancelAttempts = 0;
    let startAttempts = 0;
    const send = vi.fn(async (_target, command) => {
      if (command.type !== "manageSkillRecording") throw new Error("unexpected page command");
      if (command.action === "status") return { ok: true, state: structuredClone(recordingState) };
      if (command.action === "setArtifact") {
        recordingState.artifact = command.artifact;
        return { ok: true, state: structuredClone(recordingState) };
      }
      if (command.action === "cancel") {
        cancelAttempts += 1;
        return cancelAttempts < 3
          ? { ok: false, code: "storage_failed", error: "session storage full" }
          : { ok: true };
      }
      if (command.action === "start") {
        startAttempts += 1;
        return { ok: true };
      }
      throw new Error(`unexpected recording action: ${command.action}`);
    });
    const registry = createRegistry(database, { send, fileSystem });
    const path = "skills/recordings/skill_demo_cancel_recovery.json";
    const fileContext = { workspaceId, ownerConvId: conversationId };
    const payload = JSON.stringify({
      schemaVersion: 1,
      id: recordingState.id,
      goal: recordingState.goal,
      origin: recordingState.origin,
      sourceUrl: recordingState.pageUrl,
      startedAt: recordingState.startedAt,
      stoppedAt: recordingState.stoppedAt,
      steps: recordingState.steps,
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    });
    await fileSystem.execute(
      { action: "write", path, content: payload, mode: "create" },
      fileContext,
    );

    let releaseRemove = () => {};
    let markRemoveStarted = () => {};
    const removeStarted = new Promise<void>((resolve) => {
      markRemoveStarted = resolve;
    });
    const removeGate = new Promise<void>((resolve) => {
      releaseRemove = resolve;
    });
    let holdFirstRemove = true;
    const executeFileSystem = fileSystem.execute.bind(fileSystem);
    const executeSpy = vi.spyOn(fileSystem, "execute").mockImplementation(async (...args) => {
      if (args[0].action === "remove" && holdFirstRemove) {
        holdFirstRemove = false;
        markRemoveStarted();
        await removeGate;
      }
      return executeFileSystem(...args);
    });
    const run = (action: "cancel" | "start") =>
      execute(
        registry,
        "manage_skill_recording",
        action === "start" ? { action, goal: "不应启动" } : { action },
        createId("run"),
        undefined,
        "https://example.test/reports",
        false,
        conversationId,
      );

    const firstCancel = run("cancel");
    await removeStarted;
    await expect(run("start")).resolves.toMatchObject({
      observation: expect.stringContaining('"code":"recording_cancel_pending"'),
    });
    expect(startAttempts).toBe(0);
    releaseRemove();

    const firstResult = await firstCancel;
    expect(JSON.parse(firstResult.observation)).toMatchObject({
      ok: false,
      code: "storage_failed",
      artifactRestored: true,
      artifactBound: true,
    });
    await expect(fileSystem.execute({ action: "read", path }, fileContext)).resolves.toMatchObject({
      content: payload,
    });

    await expect(run("cancel")).resolves.toMatchObject({
      observation: expect.stringContaining('"artifactRestored":true'),
    });
    await expect(run("cancel")).resolves.toMatchObject({
      observation: expect.stringContaining('"ok":true'),
    });
    const removeOperationIds = executeSpy.mock.calls
      .filter(([operation]) => operation.action === "remove")
      .map(([, context]) => context?.operationId);
    expect(removeOperationIds).toHaveLength(3);
    expect(new Set(removeOperationIds).size).toBe(3);
    await expect(fileSystem.execute({ action: "stat", path }, fileContext)).rejects.toMatchObject({
      code: "file_not_found",
    });
  });

  it("restores the artifact and skips cancellation when recording state changes after removal", async () => {
    const database = new WebAssistDatabase(
      `complete-tools-recording-cancel-state-${crypto.randomUUID()}`,
    );
    databases.push(database);
    const conversationId = createId("conversation");
    const workspaceId = `origin:https://example.test:conversation:${conversationId}`;
    const fileSystem = new FileSystemService(database);
    const recordingState: Record<string, unknown> = {
      id: "skill_demo_cancel_state",
      goal: "保留变化中的录制",
      conversationId,
      origin: "https://example.test",
      pageUrl: "https://example.test/reports",
      status: "stopped",
      startedAt: 1,
      stoppedAt: 2,
      steps: [{ action: "click", instruction: "点击导出" }],
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    };
    let cancelAttempts = 0;
    const send = vi.fn(async (_target, command) => {
      if (command.type !== "manageSkillRecording") throw new Error("unexpected page command");
      if (command.action === "status") return { ok: true, state: structuredClone(recordingState) };
      if (command.action === "cancel") {
        cancelAttempts += 1;
        return { ok: true };
      }
      throw new Error(`unexpected recording action: ${command.action}`);
    });
    const registry = createRegistry(database, { send, fileSystem });
    const path = "skills/recordings/skill_demo_cancel_state.json";
    const fileContext = { workspaceId, ownerConvId: conversationId };
    const payload = JSON.stringify({
      schemaVersion: 1,
      id: recordingState.id,
      goal: recordingState.goal,
      origin: recordingState.origin,
      sourceUrl: recordingState.pageUrl,
      startedAt: recordingState.startedAt,
      stoppedAt: recordingState.stoppedAt,
      steps: recordingState.steps,
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
    });
    await fileSystem.execute(
      { action: "write", path, content: payload, mode: "create" },
      fileContext,
    );
    const executeFileSystem = fileSystem.execute.bind(fileSystem);
    vi.spyOn(fileSystem, "execute").mockImplementation(async (...args) => {
      const result = await executeFileSystem(...args);
      if (args[0].action === "remove") recordingState.status = "recording";
      return result;
    });

    const result = await execute(
      registry,
      "manage_skill_recording",
      { action: "cancel" },
      createId("run"),
      undefined,
      "https://example.test/reports",
      false,
      conversationId,
    );
    expect(JSON.parse(result.observation)).toMatchObject({
      ok: false,
      code: "recording_changed",
      artifactRestored: true,
      artifactBound: false,
    });
    expect(cancelAttempts).toBe(0);
    await expect(fileSystem.execute({ action: "read", path }, fileContext)).resolves.toMatchObject({
      content: payload,
    });
  });

  it("accepts the upstream wait duration field", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await expect(execute(registry, "wait", { ms: 0 })).resolves.toEqual({
      observation: "已等待 0 毫秒",
    });
  });

  it("maps upstream DOM modification arguments to owner-scoped native commands", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => ({ type: command.type }));
    const registry = createRegistry(database, { send });
    const uiRunId = createId("run");
    const uiConversationId = createId("conversation");

    await execute(registry, "add_element", {
      html: '<aside data-kind="note">Agent note</aside>',
      anchor: "2",
      position: "after",
    });
    await execute(registry, "remove_element", { idx: 3 });
    await execute(registry, "set_style", { idx: 4, prop: "color", value: "red" });
    await execute(
      registry,
      "create_ui",
      {
        spec: { tag: "button", text: "Run" },
        anchor: "main > article",
        position: "prepend",
      },
      uiRunId,
      undefined,
      undefined,
      false,
      uiConversationId,
    );

    expect(send.mock.calls.map(([, command]) => command)).toEqual([
      {
        type: "addHtml",
        html: '<aside data-kind="note">Agent note</aside>',
        anchorIndex: 2,
        position: "after",
        ownerId: expect.any(String),
      },
      { type: "removeElement", index: 3, ownerId: expect.any(String) },
      { type: "setStyle", index: 4, styles: { color: "red" }, ownerId: expect.any(String) },
      {
        type: "createUi",
        spec: { tag: "button", text: "Run" },
        anchorSelector: "main > article",
        position: "prepend",
        ownerId: uiRunId,
        ownerConversationId: uiConversationId,
        ownerRunId: uiRunId,
      },
    ]);
  });

  it("requires explicit confirmation for persistent page automation changes", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => ({ type: command.type }));
    const registry = createRegistry(database, { send });
    const rule = {
      name: "Hide fixture banner",
      scope: { origins: ["https://example.test"], paths: ["/*"] },
      triggers: ["dom_ready"],
      match: { selectors: [".fixture-banner"] },
      action: { type: "hide" },
    };

    const confirmation = await execute(registry, "manage_page_automations", {
      action: "create",
      rule,
    });
    expect(JSON.parse(confirmation.observation)).toMatchObject({
      ok: false,
      code: "confirmation_required",
      need_confirmation: true,
      summary: { name: "Hide fixture banner", selectors: [".fixture-banner"] },
    });
    expect(send).not.toHaveBeenCalled();

    await execute(registry, "manage_page_automations", {
      action: "create",
      rule,
      confirmed: true,
    });
    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "managePageAutomations",
        command: expect.objectContaining({
          action: "create",
          confirmed: true,
          rule: expect.objectContaining({ name: "Hide fixture banner" }),
        }),
      }),
      undefined,
    );
  });

  it("searches a selected magnet index and returns bounded magnet candidates", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const safeFetchText = vi.fn(
      async () =>
        '<table class="torrent-table"><tr><td class="col-name"><a>SAMPLE-049 -UC</a></td><td class="col-size">1.5 GiB</td><td class="col-date">2026-08-23</td><td><a href="magnet:?xt=urn:btih:ABC123">Magnet</a></td></tr></table>',
    );
    const browserFetch = vi.fn();
    const registry = createRegistry(database, { fetch: browserFetch, safeFetchText });

    const result = await execute(registry, "search_magnet", {
      keyword: "SAMPLE-049",
      sites: ["sukebei"],
      limit: 5,
    });

    expect(JSON.parse(result.observation)).toEqual({
      ok: true,
      keyword: "SAMPLE-049",
      found: [
        {
          site: "sukebei",
          label: "example.test",
          ok: true,
          count: 1,
          items: [
            {
              title: "SAMPLE-049 -UC",
              sizeMB: 1536,
              date: "2026-08-23",
              magnet: "magnet:?xt=urn:btih:ABC123",
            },
          ],
        },
      ],
    });
    expect(safeFetchText).toHaveBeenCalledWith(
      "https://example.test/?f=0&c=0_0&q=SAMPLE-049",
      expect.any(AbortSignal),
    );
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it("parses u3c3 fixed columns and excludes recommendation rows by title", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const safeFetchText = vi.fn(async (url: string) => {
      if (url === "https://example.test/") return '<script>var nmefafej = "current-token";</script>';
      return [
        '<table><tr><td>1</td><td>SAMPLE-050 release</td><td>12</td><td>1.5 GiB</td><td>2026-09-24</td><td><a href="magnet:?xt=urn:btih:DEF456">磁力</a></td></tr>',
        '<tr><td>2</td><td>unrelated recommendation</td><td>9</td><td>700 MiB</td><td>2026-09-23</td><td><a href="magnet:?xt=urn:btih:BAD000">磁力</a></td></tr></table>',
      ].join("");
    });
    const registry = createRegistry(database, { safeFetchText });

    const result = await execute(registry, "search_magnet", {
      keyword: "SAMPLE-050",
      sites: ["u3c3"],
    });

    expect(JSON.parse(result.observation)).toMatchObject({
      found: [
        {
          site: "u3c3",
          ok: true,
          count: 1,
          items: [
            {
              title: "SAMPLE-050 release",
              sizeMB: 1536,
              date: "2026-09-24",
              magnet: "magnet:?xt=urn:btih:DEF456",
            },
          ],
        },
      ],
    });
  });

  it("preserves wuji candidates when an individual detail page fails", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const safeFetchText = vi.fn(async (url: string) => {
      if (url === "https://example.test/search?q=SAMPLE-051") {
        return [
          '<table class="file-list"><tr><td class="result-title"><a href="/file/failed">SAMPLE-051 failed detail</a></td><td class="result-meta"><div>1 GiB</div><span class="result-date">2026-09-24</span></td></tr>',
          '<tr><td class="result-title"><a href="/file/ok">SAMPLE-051 available</a></td><td class="result-meta"><div>2 GiB</div><span class="result-date">2026-09-23</span></td></tr></table>',
        ].join("");
      }
      if (url.endsWith("/file/failed")) throw new Error("HTTP 502");
      return '<a href="magnet:?xt=urn:btih:GOOD123">Magnet</a>';
    });
    const registry = createRegistry(database, { safeFetchText });

    const result = await execute(registry, "search_magnet", {
      keyword: "SAMPLE-051",
      sites: ["wuji"],
    });

    expect(JSON.parse(result.observation)).toMatchObject({
      found: [
        {
          site: "wuji",
          ok: true,
          count: 2,
          items: [
            { title: "SAMPLE-051 failed detail", error: "HTTP 502" },
            { title: "SAMPLE-051 available", magnet: "magnet:?xt=urn:btih:GOOD123" },
          ],
        },
      ],
    });
  });

  it("registers compact_history as a deferred workflow request", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await expect(execute(registry, "compact_history", {})).resolves.toMatchObject({
      observation: expect.stringContaining("scheduled"),
    });
  });

  it("downloads a public file and reads or clears filtered CDP console logs", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 42);
    const clearConsoleLogs = vi.fn(async () => undefined);
    const flushConsoleLogs = vi.fn(async () => undefined);
    const send = vi.fn(async () => ({}));
    const release = vi.fn();
    const consoleLogs = vi.fn(
      (_tabId: number, options: { level?: string; limit: number; clear?: boolean }) =>
        options.clear
          ? []
          : [{ level: "error", text: "Fixture error", source: "javascript", timestamp: 10 }],
    );
    const controlledFetch = vi.fn(
      async () =>
        new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { "content-type": "application/pdf", "content-length": "4" },
        }),
    );
    vi.stubGlobal("fetch", controlledFetch);
    const artifacts = new ArtifactService(database, () => 10);
    const registry = createBrowserToolRegistry(
      vi.fn(async () => ({})),
      {
        navigateRun: vi.fn(async () => undefined),
        openRunTab: vi.fn(async () => undefined),
        goBack: vi.fn(async () => undefined),
        waitForDocument: vi.fn(async () => undefined),
      },
      {
        database,
        search: {
          search: vi.fn(),
          batchSearch: vi.fn(),
          getSubDomains: vi.fn(),
          extract: vi.fn(),
        },
        fetch: controlledFetch,
        cdp: {
          acquire: vi.fn(async () => ({ send, release })),
          consoleLogs,
        },
        downloads: { download },
        clearConsoleLogs,
        flushConsoleLogs,
        artifacts,
        runSubAgent: vi.fn(),
        requestCompaction: vi.fn(async () => ({ throughMessageId: createId("message") })),
        isPageModificationEnabled: vi.fn(async () => true),
      },
    );

    await expect(
      execute(registry, "download_file", {
        url: "https://8.8.8.8/report.pdf",
        filename: "reports/report.pdf",
      }),
    ).resolves.toEqual({
      observation:
        '{"downloadId":42,"status":"accepted_by_chrome","accepted":true,"completionUnknown":true,"url":"https://8.8.8.8/report.pdf","filename":"reports/report.pdf"}',
    });
    await expect(execute(registry, "console_logs", { level: "error", limit: 20 })).resolves.toEqual(
      {
        observation:
          '{"count":1,"logs":[{"level":"error","text":"Fixture error","source":"javascript","timestamp":10}]}',
      },
    );
    await expect(execute(registry, "console_logs", { clear: true })).resolves.toEqual({
      observation: '{"ok":true,"cleared":true}',
    });
    expect(download).toHaveBeenCalledWith({
      url: "data:application/pdf;base64,JVBERg==",
      filename: "reports/report.pdf",
      conflictAction: "uniquify",
      saveAs: false,
    });
    expect(controlledFetch).toHaveBeenCalledWith(
      new URL("https://8.8.8.8/report.pdf"),
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );
    expect(send).toHaveBeenCalledWith("Console.enable");
    expect(consoleLogs).toHaveBeenCalledWith(1, { level: "error", limit: 20, clear: false });
    expect(clearConsoleLogs).toHaveBeenCalledWith(1);
    expect(flushConsoleLogs).toHaveBeenCalledWith(1);
    expect(send).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it("maps native saveAs and conflictAction download options", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 43);
    const fetchStub = vi.fn<typeof fetch>(
      async () =>
        new Response(new Uint8Array([1]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch, download });

    await expect(
      execute(registry, "download_file", {
        url: "https://8.8.8.8/report.bin",
        saveAs: true,
        conflictAction: "overwrite",
      }),
    ).resolves.toEqual({
      observation:
        '{"downloadId":43,"status":"accepted_by_chrome","accepted":true,"completionUnknown":true,"url":"https://8.8.8.8/report.bin","filename":"report.bin","saveAs":true,"conflictAction":"overwrite"}',
    });
    expect(download).toHaveBeenCalledWith(
      expect.objectContaining({ saveAs: true, conflictAction: "overwrite" }),
    );
  });

  it("requires approval for download headers and redacts accepted sensitive values", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 44);
    const fetchStub = vi.fn<typeof fetch>(
      async () =>
        new Response(new Uint8Array([1]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch, download });
    const args = {
      url: "https://8.8.8.8/private.bin",
      headers: {
        Authorization: "Bearer secret",
        Referer: "https://example.test/library",
        "X-Trace": "trace-1",
        Empty: "",
        Ignored: null,
        Numeric: 42,
      },
    };

    await expect(execute(registry, "download_file", args)).rejects.toMatchObject({
      code: "APPROVAL_REQUIRED",
    });
    await expect(
      execute(
        registry,
        "download_file",
        args,
        createId("run"),
        undefined,
        "https://example.test/article",
        true,
      ),
    ).resolves.toEqual({
      observation:
        '{"downloadId":44,"status":"accepted_by_chrome","accepted":true,"completionUnknown":true,"url":"https://8.8.8.8/private.bin","filename":"private.bin","headers":{"Authorization":"[redacted]","Referer":"https://example.test/library","X-Trace":"trace-1","Numeric":"42"}}',
    });
    const requestInit = fetchStub.mock.calls[0]?.[1];
    const requestHeaders = new Headers(requestInit?.headers);
    expect(requestHeaders.get("authorization")).toBe("Bearer secret");
    expect(requestHeaders.get("x-trace")).toBe("trace-1");
    expect(requestHeaders.get("numeric")).toBe("42");
    expect(requestInit?.referrer).toBe("https://example.test/library");
    expect(download).toHaveBeenCalledOnce();
  });

  it.each(["Cookie", "Host", "Origin", "Sec-Fetch-Site", "Proxy-Authorization"])(
    "rejects the managed %s download header even with approval",
    async (header) => {
      const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
      databases.push(database);
      const download = vi.fn(async () => 45);
      const fetchStub = vi.fn();
      const registry = createRegistry(database, { fetch: fetchStub as typeof fetch, download });

      await expect(
        execute(
          registry,
          "download_file",
          { url: "https://8.8.8.8/private.bin", headers: { [header]: "secret" } },
          createId("run"),
          undefined,
          "https://example.test/article",
          true,
        ),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      expect(fetchStub).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
    },
  );

  it("waits for page state and accesses page storage through content commands", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => ({ type: command.type }));
    const registry = createRegistry(database, { send });

    await execute(registry, "wait_for", {
      selector: "[data-ready]",
      state: "clickable",
      timeout: 2_000,
      poll: 100,
    });
    await execute(registry, "storage", {
      area: "sessionStorage",
      action: "set",
      key: "step",
      value: "ready",
    });

    expect(send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ documentId: "document-1" }),
      {
        type: "waitFor",
        selector: "[data-ready]",
        state: "clickable",
        timeout: 2_000,
        poll: 100,
      },
      undefined,
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ documentId: "document-1" }),
      {
        type: "storage",
        area: "sessionStorage",
        action: "set",
        key: "step",
        value: "ready",
      },
      undefined,
    );
  });

  it("persists conversation variables, global values, and executable skills", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const runId = createId("run");
    const nextRunId = createId("run");
    const conversationId = createId("conversation");
    const first = createRegistry(database);

    await expect(
      execute(
        first,
        "var_save",
        { name: "result", value: { ok: true } },
        runId,
        undefined,
        undefined,
        false,
        conversationId,
      ),
    ).resolves.toEqual({
      observation: '{"ok":true,"name":"result","size":11,"evicted":[]}',
    });
    await expect(
      execute(
        first,
        "var_save",
        { name: "  ", value: true },
        runId,
        undefined,
        undefined,
        false,
        conversationId,
      ),
    ).resolves.toEqual({ observation: '{"ok":false,"error":"缺少 name"}' });
    await expect(
      execute(
        first,
        "var_save",
        { name: "bad.name", value: true },
        runId,
        undefined,
        undefined,
        false,
        conversationId,
      ),
    ).resolves.toEqual({
      observation: '{"ok":false,"error":"变量名需字母或下划线开头，仅含字母数字下划线"}',
    });
    await expect(
      execute(
        first,
        "var_save",
        { name: "  normalized  ", value: true },
        runId,
        undefined,
        undefined,
        false,
        conversationId,
      ),
    ).resolves.toEqual({
      observation: '{"ok":true,"name":"normalized","size":4,"evicted":[]}',
    });
    await execute(
      first,
      "var_clear",
      { name: "normalized" },
      runId,
      undefined,
      undefined,
      false,
      conversationId,
    );
    await execute(
      first,
      "global_store",
      { action: "set", key: "theme", value: "dark", expectedRevision: null, confirmed: true },
      runId,
      undefined,
      undefined,
      true,
      conversationId,
    );
    await executeLegacySkillState(
      database,
      "save_skill",
      {
        name: "summarize",
        description: "摘要",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
          additionalProperties: false,
        },
        implementation: "async ({ text }) => text.slice(0, 20)",
        scope: "site",
        connect_origins: ["https://api.example.test"],
        confirmed: true,
      },
      runId,
    );

    const restored = createRegistry(database);
    await expect(
      execute(
        restored,
        "var_load",
        { name: "result" },
        nextRunId,
        undefined,
        undefined,
        false,
        conversationId,
      ),
    ).resolves.toEqual({
      observation: '{"ok":true,"found":true,"name":"result","value":{"ok":true}}',
    });
    await expect(
      execute(restored, "var_load", {}, nextRunId, undefined, undefined, false, conversationId),
    ).resolves.toEqual({
      observation: '{"ok":true,"found":true,"keys":["result"],"values":{"result":{"ok":true}}}',
    });
    await expect(
      execute(
        restored,
        "var_clear",
        { name: "result" },
        nextRunId,
        undefined,
        undefined,
        false,
        conversationId,
      ),
    ).resolves.toEqual({
      observation: '{"ok":true,"cleared":1,"name":"result"}',
    });
    await expect(
      execute(
        restored,
        "var_clear",
        { name: "result" },
        nextRunId,
        undefined,
        undefined,
        false,
        conversationId,
      ),
    ).resolves.toEqual({ observation: '{"ok":true,"cleared":0}' });
    await expect(
      execute(restored, "global_store", { action: "get", key: "theme" }, runId),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"value":"dark"') });
    const skills = await executeLegacySkillState(
      database,
      "manage_skills",
      { action: "list" },
      runId,
    );
    expect(skills.observation).toContain('"name":"summarize"');
    expect(skills.observation).toContain('"scope":"site"');
    expect(skills.observation).toContain(
      '"implementation":"async ({ text }) => text.slice(0, 20)"',
    );
    expect(skills.observation).toContain('"connectOrigins":["https://api.example.test"]');
  });

  it("updates annotations, memory, and skills with upstream management fields", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) =>
      command.type === "resolveTextQuote"
        ? { exact: "Example", prefix: "", suffix: "", start: 0, end: 7 }
        : {},
    );
    const registry = createRegistry(database, { send, legacyAnnotationTools: true });
    await execute(registry, "annotate", { text: "Example", color: "yellow" });
    const listedAnnotations = JSON.parse(
      (await execute(registry, "manage_annotations", { action: "list" })).observation,
    ) as { items: Array<{ id: string; revision: number }> };
    await execute(registry, "manage_annotations", {
      action: "apply_batch",
      requestKey: "test-update-annotation",
      changes: [
        {
          itemId: "update-annotation",
          op: "update",
          id: listedAnnotations.items[0]?.id,
          expectedRevision: listedAnnotations.items[0]?.revision,
          patch: {
            presentation: { style: "note", color: "pink" },
            content: { sections: [{ markdown: "updated" }] },
          },
        },
      ],
    });
    const updatedAnnotations = await execute(registry, "manage_annotations", { action: "list" });
    expect(updatedAnnotations.observation).toContain('"color":"pink"');
    expect(updatedAnnotations.observation).toContain('"markdown":"updated"');

    await execute(registry, "memorize", {
      scope: "global",
      content: "global keep",
      provenance: "test",
      confirmed: true,
    });
    await execute(registry, "memorize", {
      scope: "site",
      content: "site remove keyword",
      provenance: "test",
      confirmed: true,
    });
    await execute(registry, "memorize", {
      content: "site default keyword",
      provenance: "test",
      confirmed: true,
    });
    const siteMemory = await execute(registry, "manage_memory", { action: "list", scope: "site" });
    expect(siteMemory.observation).toContain("site remove keyword");
    expect(siteMemory.observation).toContain("site default keyword");
    expect(siteMemory.observation).not.toContain("global keep");
    await execute(
      registry,
      "manage_memory",
      {
        action: "delete",
        scope: "site",
        contains: "remove",
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    await expect(
      execute(registry, "manage_memory", { action: "list", scope: "site" }),
    ).resolves.toEqual({ observation: expect.stringContaining("site default keyword") });

    const allMemory = await execute(registry, "manage_memory", { action: "list" });
    expect(allMemory.observation).toContain('"scope":"global"');
    expect(allMemory.observation).toContain('"scope":"site"');
    await execute(
      registry,
      "manage_memory",
      {
        action: "delete",
        contains: "keyword",
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    const afterCombinedDelete = await execute(registry, "manage_memory", { action: "list" });
    expect(afterCombinedDelete.observation).not.toContain("keyword");

    await executeLegacySkillState(database, "save_skill", {
      name: "summarize",
      description: "old",
      implementation: "async () => 'old'",
      confirmed: true,
    });
    await executeLegacySkillState(database, "manage_skills", {
      action: "update",
      name: "summarize",
      scope: "site",
      newDescription: "new",
      newImplementation: "async () => 'new'",
      newConnectOrigins: ["https://api.example.test"],
      confirmed: true,
    });
    const skills = await executeLegacySkillState(database, "manage_skills", { action: "list" });
    expect(skills.observation).toContain('"scope":"site"');
    expect(skills.observation).toContain('"description":"new"');
    expect(skills.observation).toContain('"connectOrigins":["https://api.example.test"]');
  });

  it("keeps skill guides inert until confirmed and published, then returns sanitized steps", async () => {
    const database = new WebAssistDatabase(`complete-tools-guide-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);
    const conversationId = createId("conversation");
    const draftInput = {
      name: "export_report",
      description: "导出当前报表",
      sourceKind: "page",
      parameters: {
        type: "object",
        properties: {
          report_id: {
            type: "string",
            description: "Optional report identifier",
            minLength: 3,
            default: "private@example.com",
            enum: [
              "csv",
              "json",
              "2026-09-29",
              "private@example.com",
              "OTP 314159",
              "+8613812345678",
              "123456",
              "4111111111111111",
              "1e21",
              "A".repeat(40),
            ],
          },
          filters: {
            type: "array",
            items: { type: "object", properties: { enabled: { type: "boolean" } } },
          },
        },
      },
      steps: [
        {
          action: "input",
          target: { label: "邮箱", idx: 12 },
          value: "private@example.com",
          instruction: "输入验证码 314159",
        },
        { action: "note", instruction: "One-time code is 731942; password is hunter2" },
        { action: "click", target: { role: "button", name: "导出" } },
      ],
      preconditions: ["已登录"],
      successCriteria: ["页面显示导出完成"],
    };

    const preview = await executeLegacySkillState(
      database,
      "save_skill_draft",
      draftInput,
      createId("run"),
      undefined,
      "https://example.test/reports",
      false,
      conversationId,
    );
    const savePreview = JSON.parse(preview.observation);
    expect(savePreview).toMatchObject({
      need_confirmation: true,
      preview: {
        parameters: { properties: expect.objectContaining({ param1: expect.any(Object) }) },
        preconditions: ["已登录"],
        successCriteria: ["页面显示导出完成"],
      },
    });
    expect(preview.observation).not.toMatch(/314159|731942|hunter2|private@example\.com/u);
    expect(
      (await executeLegacySkillState(database, "manage_skills", { action: "list" })).observation,
    ).not.toContain("export_report");

    const saved = await executeLegacySkillState(
      database,
      "save_skill_draft",
      { ...draftInput, confirmed: true },
      createId("run"),
      undefined,
      "https://example.test/reports",
      true,
      conversationId,
    );
    expect(JSON.parse(saved.observation)).toMatchObject({ status: "draft", version: 1 });
    const listed = JSON.parse(
      (await executeLegacySkillState(database, "manage_skills", { action: "list" })).observation,
    ) as Array<{
      name: string;
      status: string;
      validation: { level: string };
      parameters: { properties: Record<string, Record<string, unknown>>; required?: string[] };
      steps: Array<{ instruction?: string }>;
    }>;
    const guide = listed.find((item) => item.name === "export_report");
    expect(guide).toMatchObject({ status: "draft", validation: { level: "none" } });
    expect(guide?.parameters.properties).toHaveProperty("param1");
    expect(guide?.parameters.required ?? []).toContain("param1");
    expect(guide?.parameters.properties).toMatchObject({
      report_id: {
        type: "string",
        minLength: 3,
        enum: ["csv", "json", "2026-09-29"],
      },
      filters: {
        type: "array",
        items: { type: "object", properties: { enabled: { type: "boolean" } } },
      },
    });
    expect(guide?.parameters.properties.report_id).not.toHaveProperty("default");
    expect(guide?.parameters.properties.report_id?.enum).toEqual(["csv", "json", "2026-09-29"]);
    expect(guide?.steps[0]?.instruction).toContain("[敏感值已省略]");
    expect(JSON.stringify(guide)).not.toContain("private@example.com");
    expect(JSON.stringify(guide)).not.toMatch(/314159|731942|hunter2/u);
    expect(JSON.stringify(guide)).not.toContain('"idx":12');

    await expect(
      executeLegacySkillState(
        database,
        "save_skill_draft",
        {
          name: "unsafe_enum_only",
          description: "拒绝只含敏感值的枚举",
          sourceKind: "manual",
          parameters: {
            type: "object",
            properties: { code: { type: "string", enum: ["OTP 314159"] } },
          },
          steps: [{ action: "note", instruction: "待人工检查" }],
        },
        createId("run"),
        undefined,
        "https://example.test/reports",
      ),
    ).rejects.toThrow("参数 schema 的 enum 至少保留一个可安全使用的选项");

    await expect(
      executeLegacySkillState(
        database,
        "save_skill_draft",
        {
          name: "empty_enum",
          description: "拒绝空枚举",
          sourceKind: "manual",
          parameters: { type: "object", properties: { code: { type: "string", enum: [] } } },
          steps: [{ action: "note", instruction: "待人工检查" }],
        },
        createId("run"),
        undefined,
        "https://example.test/reports",
      ),
    ).rejects.toThrow("参数 schema 的 enum 至少保留一个可安全使用的选项");

    await expect(
      executeLegacySkillState(
        database,
        "save_skill_draft",
        {
          name: "too_many_enum_options",
          description: "拒绝过多安全枚举项",
          sourceKind: "manual",
          parameters: {
            type: "object",
            properties: {
              format: {
                type: "string",
                enum: Array.from({ length: 21 }, (_, index) => `format-${index}`),
              },
            },
          },
          steps: [{ action: "note", instruction: "待人工检查" }],
        },
        createId("run"),
        undefined,
        "https://example.test/reports",
      ),
    ).rejects.toThrow("参数 enum 最多保留 20 个安全选项");

    await expect(
      executeLegacySkillState(
        database,
        "save_skill_draft",
        {
          name: "too_many_candidates",
          description: "拒绝过多枚举候选",
          sourceKind: "manual",
          parameters: {
            type: "object",
            properties: {
              format: {
                type: "string",
                enum: Array.from({ length: 101 }, (_, index) => `format-${index}`),
              },
            },
          },
          steps: [{ action: "note", instruction: "待人工检查" }],
        },
        createId("run"),
        undefined,
        "https://example.test/reports",
      ),
    ).rejects.toThrow("参数 enum 最多包含 100 个候选选项");

    const verified = JSON.parse(
      (
        await executeLegacySkillState(database, "manage_skills", {
          action: "verify",
          name: "export_report",
          scope: "site",
        })
      ).observation,
    ) as Record<string, unknown>;
    expect(verified).toMatchObject({
      valid: true,
      executed: false,
      validationLevel: "structure_only",
    });
    await executeLegacySkillState(database, "manage_skills", {
      action: "publish",
      name: "export_report",
      scope: "site",
      confirmed: true,
    });
    const publishedGuideKey = skillGuideStorageKey("site", "example.test", "export_report");
    const publishedGuide = await database.globalState.get(publishedGuideKey);
    if (!publishedGuide) throw new Error("published guide fixture is missing");
    const publishedGuideValue = publishedGuide.value as Record<string, unknown>;
    const parameters = publishedGuideValue.parameters as {
      properties: Record<string, { enum?: unknown[] }>;
    };
    await database.globalState.put({
      ...publishedGuide,
      value: {
        ...publishedGuideValue,
        parameters: {
          ...parameters,
          properties: {
            ...parameters.properties,
            report_id: { ...parameters.properties.report_id, enum: ["OTP 271828", "csv"] },
          },
        },
      },
    });
    const republished = await executeLegacySkillState(database, "manage_skills", {
      action: "publish",
      name: "export_report",
      scope: "site",
      confirmed: true,
    });
    expect(JSON.parse(republished.observation)).toMatchObject({
      status: "published",
      message: "技能已发布",
    });
    const sanitizedPublishedGuide = await database.globalState.get(publishedGuideKey);
    expect(sanitizedPublishedGuide?.value).toMatchObject({
      status: "published",
      parameters: { properties: { report_id: { enum: ["csv"] } } },
    });
    expect(JSON.stringify(sanitizedPublishedGuide)).not.toContain("271828");
    const republishSnapshot = structuredClone(sanitizedPublishedGuide);
    await executeLegacySkillState(database, "manage_skills", {
      action: "publish",
      name: "export_report",
      scope: "site",
      confirmed: true,
    });
    expect(await database.globalState.get(publishedGuideKey)).toEqual(republishSnapshot);

    const guideRun = await execute(registry, "run_skill_guide", {
      name: "export_report",
      parameters: { param1: "ops@example.test", report_id: "csv" },
    });
    expect(JSON.parse(guideRun.observation)).toEqual(
      expect.objectContaining({
        type: "user-guide",
        steps: expect.arrayContaining([
          expect.objectContaining({
            index: 1,
            parameter: "param1",
            runtimeValue: "ops@example.test",
          }),
        ]),
      }),
    );
    await expect(
      execute(registry, "run_skill_guide", {
        name: "export_report",
        parameters: { report_id: "private@example.com" },
      }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });

    const updateInput = {
      action: "update",
      name: "export_report",
      scope: "site",
      expectedVersion: 1,
      newSteps: [
        {
          action: "input",
          parameter: "query",
          target: { label: "查询词" },
          instruction: "输入查询词",
        },
      ],
      newParameters: {
        type: "object",
        properties: {
          month: { type: "string", description: "月份" },
          report_id: { type: "string", description: "Optional report identifier" },
        },
      },
      newPreconditions: ["已登录"],
      newSuccessCriteria: ["页面显示导出完成"],
    };
    const updatePreview = JSON.parse(
      (await executeLegacySkillState(database, "manage_skills", updateInput)).observation,
    );
    expect(updatePreview).toMatchObject({
      need_confirmation: true,
      preview: {
        parameters: {
          properties: expect.objectContaining({
            month: expect.any(Object),
            query: expect.any(Object),
          }),
          required: expect.arrayContaining(["query"]),
        },
        preconditions: ["已登录"],
        successCriteria: ["页面显示导出完成"],
      },
    });
    expect(updatePreview.preview.parameters.properties).not.toHaveProperty("param1");

    const updated = await executeLegacySkillState(database, "manage_skills", {
      ...updateInput,
      confirmed: true,
    });
    expect(JSON.parse(updated.observation)).toMatchObject({ version: 2, status: "draft" });
    const afterUpdate = JSON.parse(
      (await executeLegacySkillState(database, "manage_skills", { action: "list" })).observation,
    ) as Array<{
      name: string;
      parameters: { properties: Record<string, unknown>; required?: string[] };
    }>;
    const updatedGuide = afterUpdate.find(({ name }) => name === "export_report");
    expect(updatedGuide?.parameters.properties).toHaveProperty("report_id");
    expect(updatedGuide?.parameters.properties).toHaveProperty("month");
    expect(updatedGuide?.parameters.properties).toHaveProperty("query");
    expect(updatedGuide?.parameters.properties).not.toHaveProperty("param1");
    expect(updatedGuide?.parameters.required ?? []).not.toContain("param1");
    await expect(
      execute(registry, "run_skill_guide", { name: "export_report" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const guideKey = skillGuideStorageKey("site", "example.test", "export_report");
    const storedGuide = await database.globalState.get(guideKey);
    expect(storedGuide).toBeDefined();
    await database.globalState.put({
      ...(storedGuide as NonNullable<typeof storedGuide>),
      value: {
        ...(storedGuide?.value as Record<string, unknown>),
        status: "published",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", enum: ["OTP 314159", "private@example.com"] },
          },
          required: ["query"],
        },
      },
    });
    const invalidStoredGuide = JSON.parse(
      (
        await executeLegacySkillState(database, "manage_skills", {
          action: "verify",
          name: "export_report",
          scope: "site",
        })
      ).observation,
    ) as Record<string, unknown>;
    expect(invalidStoredGuide).toMatchObject({
      valid: false,
      errors: expect.arrayContaining(["参数 schema 的 enum 至少保留一个可安全使用的选项"]),
    });
    await expect(
      executeLegacySkillState(database, "manage_skills", { action: "list" }),
    ).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
    await expect(
      execute(registry, "run_skill_guide", {
        name: "export_report",
        parameters: { query: "private" },
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
  });

  it("advertises only annotation colors the store can keep to the model", () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database, { legacyAnnotationTools: true });
    const definition = registry.definitions().find(({ name }) => name === "annotate");
    if (!definition) throw new Error("annotate tool is not registered");
    const parameters = z
      .object({
        properties: z
          .object({ color: z.object({ enum: z.array(z.string()) }).passthrough() })
          .passthrough(),
      })
      .passthrough()
      .parse(definition.parameters);

    // The schema is what the model reads before it acts: offering "red" there makes every attempt
    // fail at the write edge, so the excluded value has to disappear from the contract too.
    expect(parameters.properties.color.enum).toEqual(["yellow", "pink", "blue", "green"]);
    expect(parameters.properties.color.enum).not.toContain("red");
  });

  it("refuses to update or delete an annotation from another page", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({
      exact: "Example",
      prefix: "",
      suffix: "",
      start: 0,
      end: 7,
    }));
    const registry = createRegistry(database, { send, legacyAnnotationTools: true });
    await execute(registry, "annotate", { text: "Example" });
    const annotations = JSON.parse(
      (await execute(registry, "manage_annotations", { action: "list" })).observation,
    ) as { items: Array<{ id: string; revision: number }> };
    const annotation = annotations.items[0];

    await expect(
      execute(
        registry,
        "manage_annotations",
        {
          action: "apply_batch",
          requestKey: "wrong-page-update",
          changes: [
            {
              itemId: "wrong-page-update",
              op: "update",
              id: annotation?.id,
              expectedRevision: annotation?.revision,
              patch: { purpose: "wrong page" },
            },
          ],
        },
        createId("run"),
        undefined,
        "https://example.test/other",
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  });

  it("materializes changesRef targets from the bound page resource and rejects forged model targets", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const modelProcessing = {
      readRawResult: vi
        .fn()
        .mockReturnValueOnce([
          {
            id: "item-1",
            status: "completed" as const,
            attempts: 1,
            inputRefs: ["text-1"],
            binding: { target: { kind: "text" as const, textRef: "text-1" } },
            value: {
              presentation: { style: "highlight", color: "yellow" },
              content: { sections: [{ markdown: "说明" }] },
            },
          },
        ])
        .mockReturnValueOnce([
          {
            id: "item-1",
            status: "completed" as const,
            attempts: 1,
            inputRefs: ["text-1"],
            binding: { target: { kind: "text" as const, textRef: "text-1" } },
            value: { target: { kind: "text", anchor: { exact: "forged" } } },
          },
        ]),
    } as unknown as BrowserToolDependencies["modelProcessing"];
    const resolveAnnotationTarget = vi.fn(async () => ({
      kind: "text" as const,
      anchor: { exact: "bound text", prefix: "", suffix: "" },
    }));
    const registry = createRegistry(database, { modelProcessing, resolveAnnotationTarget });

    const result = await execute(registry, "manage_annotations", {
      action: "apply_batch",
      requestKey: "changes-ref-bound-target",
      changesRef: { resultRef: "model-result-1" },
    });

    expect(resolveAnnotationTarget).toHaveBeenCalledWith(
      { kind: "text", textRef: "text-1" },
      expect.objectContaining({ pageUrl: "https://example.test/article" }),
    );
    expect(result.observation).toContain('"saved":true');
    const stored = JSON.parse(
      (await execute(registry, "manage_annotations", { action: "list" })).observation,
    ) as { items: Array<{ target: unknown }> };
    expect(stored.items[0]?.target).toEqual({
      kind: "text",
      anchor: { exact: "bound text", prefix: "", suffix: "" },
    });
    expect(stored.items[0]?.target).not.toEqual(
      expect.objectContaining({ anchor: expect.objectContaining({ exact: "forged" }) }),
    );
    await expect(
      execute(registry, "manage_annotations", {
        action: "apply_batch",
        requestKey: "changes-ref-forged-target",
        changesRef: { resultRef: "model-result-1" },
      }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("reports storage success separately when V3 page rendering is unavailable", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const renderAnnotations = vi.fn(async () => {
      throw new Error("content renderer disconnected");
    });
    const registry = createRegistry(database, { renderAnnotations });
    const result = await execute(registry, "manage_annotations", {
      action: "apply_batch",
      requestKey: "render-failure",
      changes: [createAnnotationChangeForToolTest()],
    });
    const body = JSON.parse(result.observation) as {
      saved: boolean;
      rendering: {
        ok: boolean;
        coverage: { storage: boolean; dom: boolean };
        error: { code: string };
      };
    };
    expect(body.saved).toBe(true);
    expect(body.rendering).toMatchObject({
      ok: false,
      coverage: { storage: true, dom: false },
      error: { code: "RENDER_FAILED" },
    });
  });

  it("reconciles the full active annotation set after batch writes, undo, reveal, and subset checks", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const renderAnnotations = vi.fn<NonNullable<BrowserToolDependencies["renderAnnotations"]>>(
      async () => ({ ok: true, coverage: { storage: true, dom: true } }),
    );
    const onAnnotationsChanged = vi.fn(async () => undefined);
    const registry = createRegistry(database, { renderAnnotations, onAnnotationsChanged });
    const renderedIds = () =>
      renderAnnotations.mock.calls
        .at(-1)?.[1]
        .records?.map((record) => record.id)
        .sort() ?? [];
    const apply = async (requestKey: string, changes: Array<{ itemId: string; exact: string }>) =>
      JSON.parse(
        (
          await execute(
            registry,
            "manage_annotations",
            {
              action: "apply_batch",
              requestKey,
              changes: changes.map(({ itemId, exact }) => ({
                itemId,
                op: "create",
                target: { kind: "text", anchor: { exact } },
                presentation: { style: "highlight", color: "yellow" },
              })),
            },
            createId("run"),
            undefined,
            undefined,
            true,
          )
        ).observation,
      ) as { operationId: string; items: Array<{ id: string }> };

    const first = await apply("render-full-set-first", [
      { itemId: "first", exact: "First annotation" },
      { itemId: "second", exact: "Second annotation" },
    ]);
    const initialIds = first.items.map((item) => item.id).sort();
    expect(renderedIds()).toEqual(initialIds);

    const third = await apply("render-full-set-third", [
      { itemId: "third", exact: "Third annotation" },
    ]);
    const allIds = [...initialIds, ...third.items.map((item) => item.id)].sort();
    expect(renderedIds()).toEqual(allIds);

    await execute(registry, "manage_annotations", {
      action: "reconcile",
      ids: [initialIds[0]],
    });
    expect(renderedIds()).toEqual(allIds);

    await execute(registry, "manage_annotations", {
      action: "reveal",
      id: initialIds[0],
    });
    expect(renderedIds()).toEqual(allIds);

    await execute(
      registry,
      "manage_annotations",
      { action: "undo", operationId: third.operationId },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    expect(renderedIds()).toEqual(initialIds);
    expect(onAnnotationsChanged).toHaveBeenCalledTimes(3);
    expect(onAnnotationsChanged).toHaveBeenCalledWith("https://example.test/article", "document-1");
  });

  it("delegates the current upstream cross_page contract to the browser-level runtime", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const crossTab = { execute: vi.fn(async () => ({ ok: true, peers: [] })) };
    const registry = createRegistry(database, { crossTab });
    const runId = createId("run");

    await expect(execute(registry, "cross_page", { action: "peers" }, runId)).resolves.toEqual({
      observation: '{"ok":true,"peers":[]}',
    });
    expect(crossTab.execute).toHaveBeenCalledWith(
      runId,
      { action: "peers" },
      { source: expect.objectContaining({ tabId: 1, documentId: "document-1" }) },
    );
  });

  it("persists annotations and site memory through tool operations", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => {
      if (command.type === "resolveTextQuote") {
        return { exact: "Example", prefix: "", suffix: " text", start: 0, end: 7 };
      }
      return {};
    });
    const registry = createRegistry(database, { send, legacyAnnotationTools: true });
    await execute(registry, "annotate", {
      text: "Example",
      color: "yellow",
      note: "重点",
    });
    await execute(registry, "memorize", {
      scope: "site",
      content: "该页面用于测试",
      provenance: "用户要求",
      confirmed: true,
    });

    const annotations = await execute(registry, "manage_annotations", { action: "list" });
    const memories = await execute(registry, "manage_memory", { action: "list", scope: "site" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ documentId: "document-1" }), {
      type: "resolveTextQuote",
      text: "Example",
    });
    expect(annotations.observation).toContain('"markdown":"重点"');
    expect(memories.observation).toContain('"site":"example.test"');
  });

  it("searches, reads and revises scoped memory metadata with explicit confirmation", async () => {
    const database = new WebAssistDatabase(`complete-tools-memory-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);
    const pending = await execute(registry, "memorize", {
      scope: "global",
      content: "跨站搜索锚点：先核对记录",
      provenance: "user-request",
    });
    expect(pending.observation).toContain('"needsConfirmation":true');
    await expect(database.memories.count()).resolves.toBe(0);

    await execute(
      registry,
      "memorize",
      {
        scope: "global",
        content: "跨站搜索锚点：先核对记录",
        provenance: "user-request",
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    const [memory] = await database.memories.toArray();
    if (!memory) throw new Error("Expected saved memory");

    const search = await execute(registry, "manage_memory", {
      action: "search",
      query: "搜索锚点",
    });
    expect(JSON.parse(search.observation)).toMatchObject({
      items: [{ id: memory.id, title: "跨站搜索锚点：先核对记录", preview: memory.content }],
    });
    const fetched = await execute(registry, "manage_memory", {
      action: "get",
      id: memory.id,
    });
    expect(JSON.parse(fetched.observation)).toMatchObject({
      ok: true,
      record: { id: memory.id, content: memory.content },
    });

    await expect(
      execute(registry, "manage_memory", {
        action: "update",
        id: memory.id,
        title: "核验后的标题",
      }),
    ).rejects.toThrow("审批");
    const updated = await execute(
      registry,
      "manage_memory",
      {
        action: "update",
        id: memory.id,
        title: "核验后的标题",
        expected_revision: 1,
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    expect(JSON.parse(updated.observation)).toMatchObject({
      ok: true,
      record: { title: "核验后的标题", revision: 2 },
    });
    const conflict = await execute(
      registry,
      "manage_memory",
      {
        action: "update",
        id: memory.id,
        active: false,
        expected_revision: 1,
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    expect(JSON.parse(conflict.observation)).toEqual({
      ok: false,
      code: "memory_conflict",
      revision: 2,
    });
    await execute(
      registry,
      "manage_memory",
      {
        action: "update",
        id: memory.id,
        active: false,
        expected_revision: 2,
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    await expect(
      execute(registry, "manage_memory", {
        action: "search",
        query: "核验后的标题",
        includeInactive: true,
      }),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"active":false') });
    await execute(
      registry,
      "manage_memory",
      {
        action: "update",
        id: memory.id,
        active: true,
        expected_revision: 3,
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    await execute(
      registry,
      "manage_memory",
      {
        action: "delete",
        scope: "global",
        contains: "搜索锚点",
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    await expect(database.memories.count()).resolves.toBe(0);
  });

  it("persists titled cross-site memos separately from injected long-term memory", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await execute(
      registry,
      "memo",
      {
        action: "save",
        title: "站点交接",
        description: "下一页继续",
        content: "已经完成登录前检查，接下来核对订单。",
        expectedRevision: null,
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );
    const listed = await execute(registry, "memo", { action: "list" });
    const loaded = await execute(registry, "memo", { action: "get", title: "站点交接" });
    const loadedResult = JSON.parse(loaded.observation) as { revision: string };
    const deleted = await execute(
      registry,
      "memo",
      {
        action: "delete",
        title: "站点交接",
        expectedRevision: loadedResult.revision,
        confirmed: true,
      },
      createId("run"),
      undefined,
      undefined,
      true,
    );

    expect(listed.observation).toContain('"title":"站点交接"');
    expect(listed.observation).not.toContain("已经完成登录前检查");
    expect(loaded.observation).toContain("已经完成登录前检查");
    expect(deleted.observation).toContain('"deleted":true');
    await expect(execute(registry, "memo", { action: "get", title: "站点交接" })).resolves.toEqual({
      observation: '{"ok":true,"found":false,"title":"站点交接"}',
    });
  });

  it("creates artifacts and parses direct HTML and JavaScript source", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);
    const html = await execute(registry, "create_file", {
      filename: "unsafe.html",
      content: '<a href="javascript:alert(1)">link</a>',
    });
    const script = await execute(registry, "create_file", {
      filename: "broken.js",
      content: "const = ;",
    });
    expect(html.artifactIds).toHaveLength(1);
    expect(script.artifactIds).toHaveLength(1);
    const htmlResult = await execute(registry, "verify_html", {
      html: '<a href="javascript:alert(1)">link</a>',
    });
    const scriptResult = await execute(registry, "verify_js", { code: "const = ;" });
    expect(htmlResult.observation).toContain('"valid":false');
    expect(scriptResult.observation).toContain('"valid":false');
  });

  it("accepts upstream direct file and verification source arguments", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => {
      if (command.type === "verifyCode") return { errors: [], timedOut: false };
      return {};
    });
    const registry = createRegistry(database, { send });

    expect(registry.get("verify_html")?.definition.parameters).toMatchObject({
      properties: { timeout: { default: 5_000 } },
    });
    expect(registry.get("verify_js")?.definition.parameters).toMatchObject({
      properties: { timeout: { default: 8_000 } },
    });

    const created = await execute(registry, "create_file", {
      filename: "report.md",
      content: "# Report",
    });
    const artifactId = created.artifactIds?.[0];
    if (!artifactId) throw new Error("artifact fixture is missing");
    const artifact = await new ArtifactService(database, () => 10).get(
      ArtifactIdSchema.parse(artifactId),
    );
    expect(artifact).toMatchObject({ name: "report.md", mimeType: "text/markdown;charset=utf-8" });
    await expect(
      execute(registry, "verify_html", {
        html: "<!doctype html><main>Ready</main>",
        width: 800,
        height: 600,
      }),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"valid":true') });
    await expect(
      execute(registry, "verify_js", { code: "const ready = true;" }),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"valid":true') });
    expect(send).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      {
        type: "verifyCode",
        kind: "html",
        source: "<!doctype html><main>Ready</main>",
        timeout: 5_000,
        visual: false,
        width: 800,
        height: 600,
      },
      undefined,
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      {
        type: "verifyCode",
        kind: "javascript",
        source: "const ready = true;",
        timeout: 8_000,
        visual: false,
      },
      undefined,
    );
  });

  it("rejects non-classic-script syntax before sandbox execution for the pinned upstream", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({ errors: [], timedOut: false }));
    const registry = createRegistry(database, { send });
    for (const code of [
      "return 1;",
      "new.target;",
      "await Promise.resolve();",
      "export const value = 1;",
    ]) {
      const result = await execute(registry, "verify_js", { code });
      expect(JSON.parse(result.observation)).toMatchObject({
        valid: false,
        errors: [expect.any(String)],
      });
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("compares classic-script acceptance with the pinned parser without evaluating code", async () => {
    const commit = "7ad6548e6678b47423d71118936c59d99dd37b89";
    const raw = await tryReadUpstreamFile(
      "userscript/tampermonkey.web-assist.js",
      process.cwd(),
      commit,
    );
    if (!raw) return;
    const source = raw.toString("utf8");
    const start = source.indexOf("  function parseJavaScriptSyntax(");
    const end = source.indexOf("\n  }", start) + 4;
    if (start < 0 || end < 4) throw new Error("Pinned parser missing");
    const parser = source.slice(start, end);
    const parserModuleStart = source.indexOf("  const JS_SYNTAX_PARSER =");
    if (parserModuleStart < 0 || parserModuleStart >= start)
      throw new Error("Pinned Acorn parser missing");
    const parserModule = source.slice(parserModuleStart, start);
    expect(createHash("sha256").update(parserModule).digest("hex")).toBe(
      "344fc79394cdb0fee24e0db34cc214e66e8853593336e35a3784799f9511c731",
    );
    expect(createHash("sha256").update(parser).digest("hex")).toBe(
      "81ae25a1c7d0f11f59efc4267ed65cb3165dea7c539c3209c59e7c1366651c84",
    );
    const upstream = runInNewContext(
      `${parserModule}\n${parser}; (source) => { try { parseJavaScriptSyntax(source); return true; } catch { return false; } }`,
      {
        extensionError: (code: string, message: string) =>
          Object.assign(new Error(message), { code }),
      },
    ) as (source: string) => boolean;
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({ errors: [], timedOut: false }));
    const registry = createRegistry(database, { send });
    for (const code of [
      "return 1;",
      "new.target;",
      "await Promise.resolve();",
      "export const x=1;",
      "import x from 'fixture';",
      "const x=1;",
      "(async()=>await Promise.resolve())();",
      "function f(){return new.target;}",
      "globalThis.parserFixtureWasExecuted = true;",
    ]) {
      const native = JSON.parse((await execute(registry, "verify_js", { code })).observation);
      expect(native.valid).toBe(upstream(code));
    }
    expect(Reflect.get(globalThis, "parserFixtureWasExecuted")).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(4);
  });
  it.each(["verify_html", "verify_js"])(
    "%s propagates an unavailable verification bridge",
    async (name) => {
      const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
      databases.push(database);
      const send = vi.fn(async () => ({
        errors: [
          {
            type: "verification-unavailable",
            severity: "error",
            message: "verification bridge unavailable",
          },
        ],
        timedOut: false,
      }));
      const registry = createRegistry(database, { send });
      const result = await execute(
        registry,
        name,
        name === "verify_html" ? { html: "<main>Fixture</main>" } : { code: "void 0;" },
      );
      expect(JSON.parse(result.observation)).toMatchObject({
        valid: false,
        errors: ["verification bridge unavailable"],
      });
    },
  );
  it("reports empty HTML bodies and external image or script dependencies", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database, {
      send: vi.fn(async () => ({ errors: [], timedOut: false })),
    });

    const empty = await execute(registry, "verify_html", { html: "<html><body> </body></html>" });
    const dependent = await execute(registry, "verify_html", {
      html: '<body><img src="https://cdn.example.test/image.png"><script src="/app.js"></script></body>',
    });

    expect(JSON.parse(empty.observation).warnings).toContain(
      "Empty body: no visible text or media elements were found",
    );
    expect(JSON.parse(dependent.observation).information).toEqual([
      "External dependencies: 1 image(s), 1 script(s); rendering may be incomplete when unavailable",
    ]);
  });

  it("rejects JavaScript URLs, warns on inline handlers, and reports parse warnings separately", async () => {
    const database = new WebAssistDatabase(`verification-html-static-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({ errors: [], timedOut: false }));
    const registry = createRegistry(database, { send });

    const unsafe = await execute(registry, "verify_html", {
      html: '<html><body><a href="javascript:alert(1)" onclick="alert(1)">link</a></body></html>',
    });
    expect(JSON.parse(unsafe.observation)).toMatchObject({
      valid: false,
      errors: ["Unsafe JavaScript URL in href"],
      warnings: expect.arrayContaining(["Inline event attribute: onclick"]),
    });
    expect(send).not.toHaveBeenCalled();

    const parseWarning = await execute(registry, "verify_html", {
      html: "<html><body><p>Missing doctype</body></html>",
    });
    expect(JSON.parse(parseWarning.observation)).toMatchObject({
      valid: true,
      warnings: [expect.stringContaining("missing-doctype at 1:1")],
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it("treats an HTML parsererror element as a parse failure like the upstream DOMParser check", async () => {
    const database = new WebAssistDatabase(`verification-parsererror-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({ errors: [], timedOut: false }));
    const registry = createRegistry(database, { send });

    const result = await execute(registry, "verify_html", {
      html: "<!doctype html><html><body><parsererror>fixture parse error</parsererror></body></html>",
    });

    expect(JSON.parse(result.observation)).toEqual({
      valid: false,
      errors: ["fixture parse error"],
      warnings: [],
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("preserves static HTML findings when sandbox transport fails, then recovers on retry", async () => {
    const database = new WebAssistDatabase(`verification-transport-${crypto.randomUUID()}`);
    databases.push(database);
    let disconnected = true;
    const send = vi.fn(async () => {
      if (disconnected) throw new Error("target document disconnected");
      return { errors: [], timedOut: false };
    });
    const registry = createRegistry(database, { send });

    const failed = await execute(registry, "verify_html", {
      html: '<!doctype html><html><body> <script src="/fixture.js"></script></body></html>',
    });
    expect(JSON.parse(failed.observation)).toMatchObject({
      valid: false,
      errors: ["Sandbox verification failed: target document disconnected"],
      warnings: ["Empty body: no visible text or media elements were found"],
      information: [expect.stringContaining("1 script(s)")],
    });

    disconnected = false;
    const recovered = await execute(registry, "verify_html", {
      html: '<!doctype html><html><body> <script src="/fixture.js"></script></body></html>',
    });
    expect(JSON.parse(recovered.observation)).toMatchObject({ valid: true });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("reports JavaScript sandbox transport failure and recovers on retry", async () => {
    const database = new WebAssistDatabase(`verification-js-transport-${crypto.randomUUID()}`);
    databases.push(database);
    let disconnected = true;
    const send = vi.fn(async () => {
      if (disconnected) throw new Error("target document navigated");
      return { errors: [], timedOut: false };
    });
    const registry = createRegistry(database, { send });

    const failed = await execute(registry, "verify_js", { code: "void 0;" });
    expect(JSON.parse(failed.observation)).toMatchObject({
      valid: false,
      errors: ["Sandbox verification failed: target document navigated"],
    });

    disconnected = false;
    const recovered = await execute(registry, "verify_js", { code: "void 0;" });
    expect(JSON.parse(recovered.observation)).toMatchObject({ valid: true, errors: [] });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("matches upstream HTML and JavaScript empty-input and source-size guards", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({ errors: [], timedOut: false }));
    const registry = createRegistry(database, { send });

    for (const html of [undefined, "", "   "]) {
      const result = await execute(registry, "verify_html", html === undefined ? {} : { html });
      expect(JSON.parse(result.observation)).toEqual({
        valid: false,
        errors: ["缺少 html 内容（参数 html：要验证的完整 HTML）"],
      });
    }
    for (const code of [undefined, "", "   "]) {
      const result = await execute(registry, "verify_js", code === undefined ? {} : { code });
      expect(JSON.parse(result.observation)).toEqual({
        valid: false,
        errors: ["缺少 code 内容（参数 code：要验证的 JS 源码）"],
      });
    }
    expect(send).not.toHaveBeenCalled();

    const htmlWithinLimit = `<body>ok</body>${" ".repeat(500_000 - "<body>ok</body>".length)}`;
    const jsWithinLimit = `void 0;${" ".repeat(500_000 - "void 0;".length)}`;
    await expect(
      execute(registry, "verify_html", { html: htmlWithinLimit }),
    ).resolves.toMatchObject({
      observation: expect.stringContaining('"valid":true'),
    });
    await expect(execute(registry, "verify_js", { code: jsWithinLimit })).resolves.toMatchObject({
      observation: expect.stringContaining('"valid":true'),
    });
    expect(send).toHaveBeenCalledTimes(2);

    const htmlOverLimit = `<body>ok</body>${" ".repeat(500_001 - "<body>ok</body>".length)}`;
    const jsOverLimit = `void 0;${" ".repeat(500_001 - "void 0;".length)}`;
    await expect(execute(registry, "verify_html", { html: htmlOverLimit })).resolves.toMatchObject({
      observation: expect.stringContaining(
        '"errors":["HTML 内容过大（500001 字符 > 500000），请缩小后再验证"]',
      ),
    });
    await expect(execute(registry, "verify_js", { code: jsOverLimit })).resolves.toMatchObject({
      observation: expect.stringContaining(
        '"errors":["代码内容过大（500001 字符 > 500000），请缩小后再验证"]',
      ),
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("requires high-risk approval for HTML and JavaScript sandbox execution", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    expect(registry.get("verify_html")?.definition.capability).toMatchObject({
      effect: "read",
      risk: "critical",
    });
    expect(registry.get("verify_js")?.definition.capability).toMatchObject({
      effect: "read",
      risk: "critical",
    });
  });

  it("runs syntactically valid artifacts in an isolated page sandbox", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({
      errors: [{ type: "js-error", severity: "error", message: "runtime boom" }],
      timedOut: false,
    }));
    const registry = createRegistry(database, { send });
    const created = await execute(registry, "create_file", {
      filename: "runtime-error.js",
      content: 'throw new Error("runtime boom")',
    });
    expect(created.artifactIds).toHaveLength(1);

    const result = await execute(registry, "verify_js", {
      code: 'throw new Error("runtime boom")',
      timeout: 2_000,
    });

    expect(JSON.parse(result.observation)).toEqual({
      valid: false,
      errors: ["runtime boom"],
      runtime: {
        errors: [{ type: "js-error", severity: "error", message: "runtime boom" }],
        timedOut: false,
      },
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "document-1" }),
      {
        type: "verifyCode",
        kind: "javascript",
        source: 'throw new Error("runtime boom")',
        timeout: 2_000,
        visual: false,
      },
      undefined,
    );
  });

  it("captures and interprets an isolated HTML render when visual verification is requested", async () => {
    stubScreenshotRasterizer();
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => {
      if (command.type === "verifyCode") {
        return {
          errors: [],
          timedOut: false,
          preview: {
            id: "verification-1",
            rect: { x: 12, y: 18, width: 480, height: 640 },
          },
        };
      }
      if (command.type === "scrollVerification")
        return { scrolled: true, left: command.left, top: command.top };
      return { closed: true };
    });
    const cdpSend = vi.fn(async () => ({ data: "cG5n" }));
    const release = vi.fn();
    const interpretScreenshot = vi.fn(async () => "布局正常，主要区块完整");
    const registry = createRegistry(database, {
      send,
      cdp: {
        acquire: vi.fn(async () => ({ send: cdpSend, release })),
        consoleLogs: vi.fn(() => []),
      },
      interpretScreenshot,
    });
    const created = await execute(registry, "create_file", {
      filename: "report.html",
      content: "<main><h1>Report</h1></main>",
    });
    expect(created.artifactIds).toHaveLength(1);

    const result = await execute(registry, "verify_html", {
      html: "<main><h1>Report</h1></main>",
      visual: true,
      timeout: 2_000,
    });

    expect(result.artifactIds).toHaveLength(1);
    expect(result.observation).toContain("布局正常，主要区块完整");
    expect(cdpSend).toHaveBeenCalledWith("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
      clip: { x: 12, y: 18, width: 480, height: 640, scale: 1 },
    });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: "document-1" }), {
      type: "closeVerification",
      id: "verification-1",
    });
    expect(interpretScreenshot).toHaveBeenCalledWith(
      expect.objectContaining({ question: expect.stringContaining("HTML") }),
    );
    expect(release).toHaveBeenCalledOnce();
  });

  it("crops screenshot tiles using the sandbox's actual scroll position", async () => {
    stubScreenshotRasterizer();
    const database = new WebAssistDatabase(`verification-actual-scroll-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn<PageCommandSender>(async (_target, command) => {
      if (command.type === "verifyCode")
        return {
          errors: [],
          timedOut: false,
          preview: {
            id: "actual-scroll-preview",
            rect: { x: 0, y: 0, width: 480, height: 640 },
            contentWidth: 900,
            contentHeight: 640,
            contentTruncated: false,
          },
        };
      if (command.type === "scrollVerification")
        return { scrolled: true, left: command.left === 0 ? 0 : 430, top: command.top };
      return { closed: true };
    });
    const registry = createRegistry(database, {
      send,
      cdp: {
        acquire: vi.fn(async () => ({
          send: vi.fn(async () => ({ data: "cG5n" })),
          release: vi.fn(),
        })),
        consoleLogs: vi.fn(() => []),
      },
      interpretScreenshot: vi.fn(async () => "stitched"),
    });

    const result = await execute(registry, "verify_html", {
      html: "<main>Wide fixture</main>",
      visual: true,
    });

    expect(JSON.parse(result.observation)).toHaveProperty("visualArtifactId");
    expect(screenshotDrawImage).toHaveBeenCalledTimes(2);
    expect(screenshotDrawImage.mock.calls[1]).toMatchObject([
      expect.any(Object),
      50,
      0,
      420,
      640,
      480,
      0,
      420,
      640,
    ]);
  });

  it("keeps the verification report and truncation warning when the 256-tile cap blocks capture", async () => {
    stubScreenshotRasterizer();
    const database = new WebAssistDatabase(`verification-tile-cap-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn<PageCommandSender>(async (_target, command) =>
      command.type === "verifyCode"
        ? {
            errors: [],
            timedOut: false,
            preview: {
              id: "tile-cap-preview",
              rect: { x: 0, y: 0, width: 480, height: 320 },
              contentWidth: 16_384,
              contentHeight: 16_384,
              contentTruncated: true,
            },
          }
        : { closed: true },
    );
    const cdpSend = vi.fn(async () => ({ data: "unused" }));
    const release = vi.fn();
    const registry = createRegistry(database, {
      send,
      cdp: {
        acquire: vi.fn(async () => ({ send: cdpSend, release })),
        consoleLogs: vi.fn(() => []),
      },
      interpretScreenshot: vi.fn(async () => "unreachable"),
    });

    const result = await execute(registry, "verify_html", {
      html: "<main>Oversized fixture</main>",
      visual: true,
    });
    const report = JSON.parse(result.observation);

    expect(report).toMatchObject({
      valid: true,
      runtime: { preview: { contentWidth: 16_384, contentHeight: 16_384, contentTruncated: true } },
      visualError: expect.stringContaining("256-segment capture limit"),
    });
    expect(result.artifactIds).toBeUndefined();
    expect(cdpSend).not.toHaveBeenCalled();
    expect(send.mock.calls.some(([, command]) => command.type === "scrollVerification")).toBe(
      false,
    );
    expect(send).toHaveBeenLastCalledWith(expect.any(Object), {
      type: "closeVerification",
      id: "tile-cap-preview",
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it.each(["acquire", "capture", "persist", "interpret", "close", "release"] as const)(
    "keeps HTML verification results when visual %s fails and can run again",
    async (failure) => {
      stubScreenshotRasterizer();
      const database = new WebAssistDatabase(`verification-failure-${crypto.randomUUID()}`);
      databases.push(database);
      let failing = true;
      const artifacts = new ArtifactService(database);
      if (failure === "persist")
        vi.spyOn(artifacts, "create").mockRejectedValueOnce(
          new Error("artifact storage unavailable"),
        );
      const release = vi.fn(() => {
        if (failing && failure === "release") throw new Error("release unavailable");
      });
      const send = vi.fn<PageCommandSender>(async (_target, command) => {
        if (command.type === "verifyCode")
          return {
            errors: [{ type: "js-error", severity: "error", message: "original runtime error" }],
            timedOut: false,
            preview: {
              id: "verification-failure",
              rect: { x: 12, y: 18, width: 480, height: 640 },
            },
          };
        if (command.type === "scrollVerification")
          return { scrolled: true, left: command.left, top: command.top };
        if (command.type === "closeVerification" && failing && failure === "close")
          throw new Error("cleanup unavailable");
        return { closed: true };
      });
      const cdpSend = vi.fn(async () => {
        if (failing && failure === "capture") throw new Error("capture unavailable");
        return { data: "cG5n" };
      });
      const registry = createRegistry(database, {
        send,
        artifacts,
        cdp: {
          acquire: vi.fn(async () => {
            if (failing && failure === "acquire") throw new Error("debugger unavailable");
            return { send: cdpSend, release };
          }),
          consoleLogs: vi.fn(() => []),
        },
        interpretScreenshot: vi.fn(async () => {
          if (failing && failure === "interpret") throw new Error("vision unavailable");
          return "rendered fixture";
        }),
      });
      const result = await execute(registry, "verify_html", {
        html: "<main>Fixture</main>",
        visual: true,
      });
      expect(JSON.parse(result.observation)).toMatchObject({
        valid: false,
        errors: ["original runtime error"],
        ...(failure === "close" || failure === "release"
          ? { cleanupError: failure === "close" ? "cleanup unavailable" : "release unavailable" }
          : { visualError: expect.stringContaining("unavailable") }),
      });
      expect(
        send.mock.calls.filter(([, command]) => command.type === "closeVerification"),
      ).toHaveLength(1);
      expect(release).toHaveBeenCalledTimes(failure === "acquire" ? 0 : 1);
      if (failure === "interpret") expect(result.artifactIds).toHaveLength(1);
      if (failure === "persist") expect(result.artifactIds).toBeUndefined();
      failing = false;
      const recovered = JSON.parse(
        (await execute(registry, "verify_html", { html: "<main>Fixture</main>", visual: true }))
          .observation,
      );
      expect(recovered).toMatchObject({
        interpretation: "rendered fixture",
        errors: ["original runtime error"],
      });
      expect(recovered).not.toHaveProperty("visualError");
      expect(recovered).not.toHaveProperty("cleanupError");
    },
  );

  it("does not capture or persist a late HTML preview after cancellation, and closes it once", async () => {
    const database = new WebAssistDatabase(`verification-cancel-${crypto.randomUUID()}`);
    databases.push(database);
    const controller = new AbortController();
    let complete: ((value: unknown) => void) | undefined;
    const send = vi.fn<PageCommandSender>(async (_target, command) => {
      if (command.type === "verifyCode")
        return new Promise((resolve) => {
          complete = resolve;
        });
      return { closed: true };
    });
    const acquire = vi.fn(async () => ({ send: vi.fn(), release: vi.fn() }));
    const artifacts = new ArtifactService(database);
    const create = vi.spyOn(artifacts, "create");
    const registry = createRegistry(database, {
      send,
      cdp: { acquire, consoleLogs: vi.fn(() => []) },
      artifacts,
    });
    const pending = execute(
      registry,
      "verify_html",
      { html: "<main>Fixture</main>", visual: true },
      createId("run"),
      controller.signal,
    );
    const rejected = expect(pending).rejects.toThrow("Fixture stopped");
    expect(complete).toBeTypeOf("function");
    controller.abort(new DOMException("Fixture stopped", "AbortError"));
    complete?.({
      errors: [],
      timedOut: false,
      preview: { id: "late-preview", rect: { x: 1, y: 1, width: 480, height: 640 } },
    });
    await rejected;
    expect(acquire).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith(expect.any(Object), {
      type: "closeVerification",
      id: "late-preview",
    });
    expect(send.mock.calls[0]?.[2]).toBe(controller.signal);
  });

  it("does not persist a screenshot that finishes after HTML verification cancellation", async () => {
    stubScreenshotRasterizer();
    const database = new WebAssistDatabase(`verification-capture-cancel-${crypto.randomUUID()}`);
    databases.push(database);
    const controller = new AbortController();
    const release = vi.fn();
    const send = vi.fn<PageCommandSender>(async (_target, command) =>
      command.type === "verifyCode"
        ? {
            errors: [],
            timedOut: false,
            preview: { id: "capture-preview", rect: { x: 1, y: 1, width: 480, height: 640 } },
          }
        : command.type === "scrollVerification"
          ? { scrolled: true, left: command.left, top: command.top }
          : { closed: true },
    );
    const artifacts = new ArtifactService(database);
    const create = vi.spyOn(artifacts, "create");
    const registry = createRegistry(database, {
      send,
      artifacts,
      cdp: {
        acquire: vi.fn(async () => ({
          release,
          send: vi.fn(async () => {
            controller.abort(new DOMException("Capture stopped", "AbortError"));
            return { data: "cG5n" };
          }),
        })),
        consoleLogs: vi.fn(() => []),
      },
    });
    await expect(
      execute(
        registry,
        "verify_html",
        { html: "<main>Fixture</main>", visual: true },
        createId("run"),
        controller.signal,
      ),
    ).rejects.toThrow("Capture stopped");
    expect(create).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith(expect.any(Object), {
      type: "closeVerification",
      id: "capture-preview",
    });
  });

  it.each(["verify_html", "verify_js"] as const)(
    "does not start pre-cancelled %s",
    async (name) => {
      const database = new WebAssistDatabase(`verification-pre-cancel-${crypto.randomUUID()}`);
      databases.push(database);
      const send = vi.fn<PageCommandSender>();
      const registry = createRegistry(database, { send });
      const controller = new AbortController();
      controller.abort(new DOMException("Already stopped", "AbortError"));
      await expect(
        execute(
          registry,
          name,
          name === "verify_html" ? { html: "<main>Fixture</main>" } : { code: "void 0;" },
          createId("run"),
          controller.signal,
        ),
      ).rejects.toThrow("Already stopped");
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("runs search and sub-agent reads while refusing private fetch targets", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);

    await expect(execute(registry, "web_search", { query: "Chrome MV3" })).resolves.toEqual({
      observation: "搜索结果",
    });
    await expect(execute(registry, "spawn_sub_agent", { task: "总结" })).resolves.toEqual({
      observation: "子任务结果",
    });
    await expect(
      execute(registry, "spawn_sub_agent", {
        task: "总结",
        resourceRefs: ["snapshot_parent", "snapshot_parent"],
      }),
    ).rejects.toThrow();
    await expect(
      execute(registry, "fetch_url", { url: "http://127.0.0.1/private" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("accepts at most 32 scoped file references for a sub-agent", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database);
    const fileRefs = Array.from({ length: 32 }, (_, index) => `file_ref_${index}`);

    await expect(
      execute(registry, "spawn_sub_agent", { task: "读取这些文件", fileRefs }),
    ).resolves.toEqual({ observation: "子任务结果" });
    await expect(
      execute(registry, "spawn_sub_agent", {
        task: "读取这些文件",
        fileRefs: [...fileRefs, "file_ref_32"],
      }),
    ).rejects.toThrow();
  });

  it("maps upstream search, extraction, fetch, and network-log arguments", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const search = vi.fn<SearchProvider["search"]>(async () => ({
      provider: "fixture",
      tool: "search",
      text: "搜索结果",
    }));
    const extract = vi.fn<SearchProvider["extract"]>(async () => ({
      provider: "fixture",
      tool: "extract",
      text: "0123456789",
    }));
    const send = vi.fn(async (_target, command) => ({ type: command.type, masked: true }));
    const fetch = vi.fn(async () => new Response("abcdefghij", { status: 200 }));
    const registry = createRegistry(database, {
      search: {
        search,
        extract,
        batchSearch: vi.fn(),
        getSubDomains: vi.fn(),
      },
      send,
      fetch,
    });

    await execute(registry, "web_search", {
      query: "Chrome",
      content_types: "news,image",
      max_results: 5,
    });
    await expect(
      execute(registry, "web_extract", { url: "https://example.test", max_chars: 6 }),
    ).resolves.toEqual({ observation: "012345" });
    const fetched = await execute(registry, "fetch_url", {
      url: "https://8.8.8.8/raw",
      max_chars: 4,
    });
    await execute(registry, "network_log", { clear: true, mask: false, limit: 12 });

    expect(search).toHaveBeenCalledWith(
      { query: "Chrome", contentTypes: ["news", "image"], maxResults: 5 },
      expect.any(AbortSignal),
    );
    expect(fetched.observation).toContain('"text":"abcd"');
    expect(send).toHaveBeenCalledWith(expect.anything(), {
      type: "networkLog",
      action: "clear",
      limit: 12,
    });
    expect(registry.get("network_log")?.definition.description).toContain(
      "mask=false 不会显示敏感值",
    );
    expect(registry.get("network_log")?.definition.parameters).toMatchObject({
      properties: { mask: { description: expect.stringContaining("始终脱敏") } },
    });
  });

  it("accepts vertical web_search arguments and forwards the active run signal", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const search = vi.fn<SearchProvider["search"]>(async () => ({
      provider: "fixture",
      tool: "search",
      text: "垂直结果",
    }));
    const registry = createRegistry(database, {
      search: {
        search,
        extract: vi.fn(),
        batchSearch: vi.fn(),
        getSubDomains: vi.fn(),
      },
    });
    const controller = new AbortController();

    await execute(
      registry,
      "web_search",
      {
        query: "CVE-2026-0001",
        domain: "security",
        subDomain: "security.cve",
        subDomainParams: { cve_id: "CVE-2026-0001" },
      },
      createId("run"),
      controller.signal,
    );

    expect(search).toHaveBeenCalledWith(
      {
        query: "CVE-2026-0001",
        domain: "security",
        subDomain: "security.cve",
        subDomainParams: { cve_id: "CVE-2026-0001" },
      },
      expect.any(AbortSignal),
    );
    const forwarded = search.mock.calls[0]?.[1];
    controller.abort();
    expect(forwarded?.aborted).toBe(true);
  });

  it("rejects cleartext hostname fetches that can DNS-rebind to a private address", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fetchStub = vi.fn(async () => new Response("must not be fetched"));
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    await expect(
      execute(registry, "fetch_url", { url: "http://public.example.test/resource" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("captures an upstream element screenshot with native CDP scaling", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async (_target, command) => {
      if (command.type === "getElementRect") {
        return { x: 10, y: 20, width: 640, height: 480 };
      }
      return {};
    });
    const cdpSend = vi.fn(async () => ({ data: "cG5n" }));
    const release = vi.fn();
    const registry = createRegistry(database, {
      send,
      cdp: {
        acquire: vi.fn(async () => ({ send: cdpSend, release })),
        consoleLogs: vi.fn(() => []),
      },
    });

    const result = await execute(registry, "take_screenshot", {
      area: "element",
      idx: 2,
      maxWidth: 320,
    });
    expect(result).toMatchObject({
      artifactIds: [expect.any(String)],
      observation: expect.stringContaining("origin_x=10; origin_y=20"),
    });
    expect(send).toHaveBeenCalledWith(expect.anything(), { type: "getElementRect", index: 2 });
    expect(cdpSend).toHaveBeenNthCalledWith(1, "Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 10, y: 20, width: 640, height: 480, scale: 0.5 },
    });
    expect(cdpSend).toHaveBeenNthCalledWith(2, "Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 10, y: 20, width: 640, height: 480, scale: 1 },
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it("captures a viewport screenshot without the debugger when the tab is visible", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const acquire = vi.fn();
    const captureVisibleViewport = vi.fn(async () => ({
      blob: new Blob(["png"], { type: "image/png" }),
      coordScale: 1.5,
    }));
    const registry = createRegistry(database, {
      cdp: { acquire, consoleLogs: vi.fn(() => []) } as never,
      captureVisibleViewport,
    });

    const result = await execute(registry, "take_screenshot", { area: "viewport", maxWidth: 800 });

    expect(result).toMatchObject({
      artifactIds: [expect.any(String)],
      observation: expect.stringContaining("coord_scale=1.5; coord_space=viewport"),
    });
    expect(captureVisibleViewport).toHaveBeenCalledWith(expect.any(Number), 800);
    expect(acquire).not.toHaveBeenCalled();
  });

  it("keeps the saved visible screenshot when optional vision interpretation fails", async () => {
    const database = new WebAssistDatabase(
      `complete-tools-screenshot-vision-failure-${crypto.randomUUID()}`,
    );
    databases.push(database);
    const events: string[] = [];
    const captureVisibleViewport = vi.fn(async () => {
      events.push("capture");
      return { blob: new Blob(["png"], { type: "image/png" }), coordScale: 1 };
    });
    const interpretScreenshot = vi.fn(async () => {
      events.push("interpret");
      throw new Error("vision unavailable Bearer synthetic-screenshot-canary");
    });
    const withScreenshotUiHidden = vi.fn(async (_target, _signal, capture) => {
      events.push("hide");
      try {
        return await capture();
      } finally {
        events.push("restore");
      }
    });
    const registry = createRegistry(database, {
      captureVisibleViewport,
      withScreenshotUiHidden,
      interpretScreenshot,
    });

    const result = await execute(registry, "take_screenshot", {
      area: "viewport",
      analyze: true,
      question: "页面顶部有什么？",
    });

    expect(result.observation).toContain("视觉模型解读失败：vision unavailable Bearer ***");
    expect(result.observation).not.toContain("synthetic-screenshot-canary");
    expect(result.artifactIds).toHaveLength(1);
    expect(result.modelArtifactIds).toEqual(result.artifactIds);
    expect(events).toEqual(["hide", "capture", "restore", "interpret"]);
  });

  it("reports missing vision configuration without losing a CDP screenshot artifact", async () => {
    const database = new WebAssistDatabase(
      `complete-tools-screenshot-no-vision-${crypto.randomUUID()}`,
    );
    databases.push(database);
    const cdpSend = vi.fn(async (method: string) =>
      method === "Page.getLayoutMetrics"
        ? { cssContentSize: { x: 0, y: 0, width: 800, height: 600 } }
        : { data: "cG5n" },
    );
    const release = vi.fn();
    const interpretScreenshot = vi.fn(async () => undefined);
    const registry = createRegistry(database, {
      cdp: {
        acquire: vi.fn(async () => ({ send: cdpSend, release })),
        consoleLogs: vi.fn(() => []),
      },
      withScreenshotUiHidden: async (_target, _signal, capture) => capture(),
      interpretScreenshot,
    });

    const result = await execute(registry, "take_screenshot", {
      area: "fullpage",
      analyze: true,
    });

    expect(result.observation).toContain("视觉模型解读失败：未配置可用的视觉模型");
    expect(result.artifactIds).toHaveLength(1);
    expect(result.modelArtifactIds).toEqual(result.artifactIds);
    expect(interpretScreenshot).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it("falls back to CDP when the visible viewport screenshot API fails", async () => {
    const database = new WebAssistDatabase(
      `complete-tools-screenshot-fallback-${crypto.randomUUID()}`,
    );
    databases.push(database);
    const captureVisibleViewport = vi.fn(async () => {
      throw new Error("visible capture unavailable");
    });
    const cdpSend = vi.fn(async (method: string) => {
      if (method === "Page.getLayoutMetrics") {
        return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } };
      }
      return { data: "cG5n" };
    });
    const release = vi.fn();
    const registry = createRegistry(database, {
      captureVisibleViewport,
      cdp: {
        acquire: vi.fn(async () => ({ send: cdpSend, release })),
        consoleLogs: vi.fn(() => []),
      },
    });

    const result = await execute(registry, "take_screenshot", { area: "viewport" });

    expect(captureVisibleViewport).toHaveBeenCalledOnce();
    expect(cdpSend).toHaveBeenCalledWith("Page.getLayoutMetrics");
    expect(cdpSend).toHaveBeenCalledWith("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    expect(result).toMatchObject({ artifactIds: [expect.any(String)] });
    expect(release).toHaveBeenCalledOnce();
  });

  it("does not persist a CDP screenshot canceled while capture is in flight", async () => {
    const database = new WebAssistDatabase(
      `complete-tools-screenshot-cancel-${crypto.randomUUID()}`,
    );
    databases.push(database);
    let markCaptureStarted!: () => void;
    const captureStarted = new Promise<void>((resolve) => {
      markCaptureStarted = resolve;
    });
    let unblockCapture!: () => void;
    const captureGate = new Promise<void>((resolve) => {
      unblockCapture = resolve;
    });
    const cdpSend = vi.fn(async (method: string) => {
      if (method === "Page.getLayoutMetrics") {
        return { cssContentSize: { x: 0, y: 0, width: 800, height: 600 } };
      }
      markCaptureStarted();
      await captureGate;
      return { data: "cG5n" };
    });
    const release = vi.fn();
    const createArtifact = vi.fn();
    const registry = createRegistry(database, {
      cdp: {
        acquire: vi.fn(async () => ({ send: cdpSend, release })),
        consoleLogs: vi.fn(() => []),
      },
      artifacts: { create: createArtifact, get: vi.fn() },
    });
    const controller = new AbortController();
    try {
      const capture = execute(
        registry,
        "take_screenshot",
        { area: "fullpage" },
        undefined,
        controller.signal,
      );
      await captureStarted;
      controller.abort(new DOMException("Stopped by user", "AbortError"));
      unblockCapture();

      await expect(capture).rejects.toMatchObject({ name: "AbortError" });
      expect(createArtifact).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    } finally {
      unblockCapture();
    }
  });

  it("dispatches open_tab through the background task service with validated options", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const openBackgroundTask = vi.fn(async () => ({
      status: "dispatched",
      runId: createId("run"),
      tabId: 9,
    }));
    const registry = createRegistry(database, { openBackgroundTask });
    const sourceRunId = createId("run");

    expect(registry.get("open_tab")?.definition.parameters).not.toHaveProperty(
      "properties.close_on_done",
    );
    await expect(
      execute(
        registry,
        "open_tab",
        {
          url: "https://child.example/task",
          instruction: "完成签到",
          close_on_done: false,
        },
        sourceRunId,
      ),
    ).rejects.toBeInstanceOf(z.ZodError);
    expect(openBackgroundTask).not.toHaveBeenCalled();

    await expect(
      execute(
        registry,
        "open_tab",
        {
          url: "https://child.example/task",
          instruction: "完成签到",
          wait: true,
        },
        sourceRunId,
      ),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"status":"dispatched"') });
    expect(openBackgroundTask).toHaveBeenCalledWith(sourceRunId, {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: true,
    });
  });

  it("exposes AnySearch batch queries and vertical-domain discovery to the Agent", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const batchSearch = vi.fn<SearchProvider["batchSearch"]>(async () => ({
      provider: "fixture",
      tool: "batch_search",
      text: "批量结果",
    }));
    const getSubDomains = vi.fn<SearchProvider["getSubDomains"]>(async () => ({
      provider: "fixture",
      tool: "get_sub_domains",
      text: "领域结果",
    }));
    const registry = createRegistry(database, {
      search: {
        search: vi.fn(),
        batchSearch,
        getSubDomains,
        extract: vi.fn(),
      },
    });

    await expect(
      execute(registry, "web_search_batch", {
        queries: [
          { query: "MV3" },
          { query: "CVE", domain: "security", subDomain: "security.cve" },
        ],
      }),
    ).resolves.toEqual({ observation: "批量结果" });
    await expect(
      execute(registry, "web_search_domains", { domains: ["code", "security"] }),
    ).resolves.toEqual({ observation: "领域结果" });
    expect(batchSearch).toHaveBeenCalledWith(
      {
        queries: [
          { query: "MV3" },
          { query: "CVE", domain: "security", subDomain: "security.cve" },
        ],
      },
      expect.any(AbortSignal),
    );
    expect(getSubDomains).toHaveBeenCalledWith(
      { domains: ["code", "security"] },
      expect.any(AbortSignal),
    );
  });

  it("searches local conversation text and retrieves a bounded recent history", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const conversationId = createId("conversation");
    const firstMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "Plan the Chrome extension architecture",
      createdAt: 10,
      updatedAt: 10,
    });
    const secondMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "assistant",
      content: "Use a persistent MV3 service worker checkpoint.",
      createdAt: 20,
      updatedAt: 20,
    });
    await database.conversations.put(
      ConversationSchema.parse({
        id: conversationId,
        title: "浏览器重构",
        messageIds: [firstMessage.id, secondMessage.id],
        createdAt: 10,
        updatedAt: 20,
        revision: 2,
      }),
    );
    await database.messages.bulkPut([firstMessage, secondMessage]);
    const registry = createRegistry(database);

    const search = await execute(registry, "conversation_search", {
      query: "chrome extension",
      maxResults: 5,
    });
    expect(JSON.parse(search.observation)).toEqual({
      query: "chrome extension",
      count: 1,
      results: [
        {
          conversationId,
          title: "浏览器重构",
          updatedAt: 20,
          match: "message",
          snippet: "Plan the Chrome extension architecture",
        },
      ],
    });

    const history = await execute(registry, "conversation_get", {
      conversationId,
      maxMessages: 1,
      maxChars: 2_000,
    });
    expect(JSON.parse(history.observation)).toEqual({
      conversation: {
        id: conversationId,
        title: "浏览器重构",
        createdAt: 10,
        updatedAt: 20,
        revision: 2,
      },
      messageCount: 2,
      returnedMessageCount: 1,
      truncated: true,
      messages: [
        {
          id: secondMessage.id,
          role: "assistant",
          content: "Use a persistent MV3 service worker checkpoint.",
          status: "complete",
          createdAt: 20,
        },
      ],
    });
  });

  it("rejects a fetch redirect before the browser follows it", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fetchStub = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      if (init?.redirect === "error") throw new TypeError("redirect rejected by browser");
      return new Response("private response that must never be reached");
    });
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    await expect(
      execute(registry, "fetch_url", { url: "http://93.184.216.34/start" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(fetchStub).toHaveBeenCalledOnce();
  });

  it("fetches a public response with browser-enforced redirect rejection", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fetchStub = vi.fn(
      async () =>
        new Response("public body", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    await expect(
      execute(registry, "fetch_url", { url: "http://93.184.216.34/start" }),
    ).resolves.toMatchObject({ observation: expect.stringContaining("public body") });
    expect(fetchStub).toHaveBeenCalledWith(
      new URL("http://93.184.216.34/start"),
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );
  });

  it("extracts HTML body text before applying the fetch_url character limit", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const fetchStub = vi.fn(
      async () =>
        new Response(
          `<script>${"ignored".repeat(1_000)}</script><style>body{display:block}</style><body><main>Useful body text</main><iframe>ignored frame</iframe></body>`,
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    );
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    const result = await execute(registry, "fetch_url", {
      url: "http://93.184.216.34/article",
      max_chars: 16,
    });

    expect(JSON.parse(result.observation)).toMatchObject({ text: "Useful body text" });
  });

  it("stops reading fetch_url after its bounded response budget", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 100) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(16 * 1024).fill(97));
      },
    });
    const fetchStub = vi.fn(async () => new Response(body, { status: 200 }));
    const registry = createRegistry(database, { fetch: fetchStub as typeof fetch });

    await execute(registry, "fetch_url", {
      url: "https://8.8.8.8/resource",
      max_chars: 10,
    });

    expect(pulls).toBeLessThan(100);
  });

  it("rejects download redirects before invoking Chrome downloads", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 7);
    const fetchStub = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      if (init?.redirect === "error") throw new TypeError("redirect rejected by browser");
      return new Response("private response that must never be reached");
    });
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });

    await expect(
      execute(registry, "download_file", { url: "https://8.8.8.8/report.pdf" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(download).not.toHaveBeenCalled();
  });

  it("rejects oversized downloads before reading the response body", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 7);
    const fetchStub = vi.fn(
      async () =>
        new Response("not read", {
          status: 200,
          headers: { "content-length": String(20 * 1024 * 1024 + 1) },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });

    await expect(
      execute(registry, "download_file", { url: "https://8.8.8.8/large.bin" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(download).not.toHaveBeenCalled();
  });

  it("stops a download stream that exceeds the size limit without a length header", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const download = vi.fn(async () => 7);
    const fetchStub = vi.fn(
      async () =>
        new Response(new Uint8Array(20 * 1024 * 1024 + 1), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });

    await expect(
      execute(registry, "download_file", { url: "https://8.8.8.8/stream.bin" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(download).not.toHaveBeenCalled();
  });

  it("cancels an in-flight download stream when the Agent run stops", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const started = Promise.withResolvers<void>();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          started.resolve();
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const fetchStub = vi.fn(async () => new Response(body, { status: 200 }));
    vi.stubGlobal("fetch", fetchStub);
    const download = vi.fn(async () => 7);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });
    const controller = new AbortController();

    const pending = execute(
      registry,
      "download_file",
      { url: "https://8.8.8.8/pending.bin" },
      createId("run"),
      controller.signal,
    );
    await started.promise;
    controller.abort(new DOMException("Agent stopped", "AbortError"));

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    // Let the cancelled reader's completion continuation run; it must not schedule
    // a Chrome download after the dispatcher has already returned ABORTED.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(download).not.toHaveBeenCalled();
  });

  it("does not launch a Chrome download when cancellation wins the response handoff", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const controller = new AbortController();
    const download = vi.fn(async () => 7);
    const fetchStub = vi.fn(async () => {
      controller.abort(new DOMException("Agent stopped after response", "AbortError"));
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub as typeof fetch,
      download,
    });

    await expect(
      execute(
        registry,
        "download_file",
        { url: "https://8.8.8.8/empty.bin" },
        createId("run"),
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchStub).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
  });

  it("cancels the Chrome download if stop arrives before its identifier is returned", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const started = Promise.withResolvers<void>();
    const returned = Promise.withResolvers<number>();
    const controller = new AbortController();
    const download = vi.fn(() => {
      started.resolve();
      return returned.promise;
    });
    const cancelDownload = vi.fn(async () => undefined);
    const fetchStub = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub,
      download,
      cancelDownload,
    });

    const pending = execute(
      registry,
      "download_file",
      { url: "https://8.8.8.8/slow.bin" },
      createId("run"),
      controller.signal,
    );
    await started.promise;
    controller.abort(new DOMException("Agent stopped after Chrome accepted", "AbortError"));
    returned.resolve(47);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelDownload).toHaveBeenCalledWith(47);
  });

  it("leaves a Chrome-accepted download running after its receipt is handed off", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const controller = new AbortController();
    const cancelDownload = vi.fn(async () => undefined);
    const fetchStub = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchStub);
    const registry = createRegistry(database, {
      fetch: fetchStub,
      download: vi.fn(async () => 48),
      cancelDownload,
    });

    await expect(
      execute(
        registry,
        "download_file",
        { url: "https://8.8.8.8/already-accepted.bin" },
        createId("run"),
        controller.signal,
      ),
    ).resolves.toMatchObject({
      observation: expect.stringContaining('"status":"accepted_by_chrome"'),
    });

    controller.abort(new DOMException("Result delivery stopped", "AbortError"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cancelDownload).not.toHaveBeenCalled();
  });

  it("registers Page Source tools when the native workspace is available", () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = createRegistry(database, {
      pageSource: {
        capture: vi.fn<PageSourceWorkspaceApi["capture"]>(),
        search: vi.fn<PageSourceWorkspaceApi["search"]>(),
        read: vi.fn<PageSourceWorkspaceApi["read"]>(),
        list: vi.fn<PageSourceWorkspaceApi["list"]>(),
        listOverlays: vi.fn<PageSourceWorkspaceApi["listOverlays"]>(),
        applyOverlay: vi.fn<PageSourceWorkspaceApi["applyOverlay"]>(),
        removeOverlay: vi.fn<PageSourceWorkspaceApi["removeOverlay"]>(),
      },
    });

    expect(registry.get("page_source_capture")?.definition.capability).toMatchObject({
      executor: "cdp",
      effect: "read",
    });
    expect(registry.get("page_source_overlay_apply")?.definition.capability).toMatchObject({
      effect: "external-write",
      risk: "critical",
      replay: "never",
    });
  });

  it("registers mouse activity as a low-risk page read and delegates a bounded limit", async () => {
    const database = new WebAssistDatabase(`complete-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const send = vi.fn(async () => ({ trail: { count: 0 }, segments: [] }));
    const registry = createRegistry(database, { send });

    const registered = registry.get("get_mouse_activity");
    expect(registered?.definition.capability).toEqual({
      scope: "page",
      effect: "read",
      risk: "low",
      executor: "content",
      replay: "safe",
      permissions: [],
    });
    expect(registered?.definition.runtime).toEqual({
      outputTrust: "page",
      timeoutMs: 30_000,
      surfaces: ["agent", "page-ui"],
    });

    await expect(execute(registry, "get_mouse_activity", { limit: 12 })).resolves.toEqual({
      observation: JSON.stringify({ trail: { count: 0 }, segments: [] }),
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "document-1" }),
      {
        type: "getMouseActivity",
        limit: 12,
      },
      undefined,
    );
  });
});
