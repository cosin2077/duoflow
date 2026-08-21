import {
  AnthropicProvider,
  GeminiProvider,
  OpenAiCompatibleProvider,
} from "@web-assist/agent-core";
import { createId, ProviderProfileSchema, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { StoredArtifactSchema, WebAssistDatabase } from "../../platform/storage/database";
import type { CreateArtifactInput } from "../artifacts/service";
import { registerEnhancedControlTool } from "../enhanced-control/tool";
import { UserScriptExecutor } from "../enhanced-control/user-scripts";
import { createModelProvider, requireActiveProviderProfile } from "./providers";
import {
  type BrowserToolDependencies,
  createBrowserToolRegistry,
  createPageToolRegistry,
} from "./tools";

const target = {
  tabId: 7,
  frameId: 2,
  documentId: "document-1",
  url: "https://example.test/",
};

function navigation() {
  return {
    navigateRun: vi.fn(async () => undefined),
    openRunTab: vi.fn(async () => undefined),
    goBack: vi.fn(async () => undefined),
    waitForDocument: vi.fn(async () => undefined),
  };
}

function browserDependencies(
  overrides: {
    cdp?: BrowserToolDependencies["cdp"];
    artifacts?: BrowserToolDependencies["artifacts"];
  } = {},
): BrowserToolDependencies {
  return {
    database: new WebAssistDatabase(`web-assist-runtime-${crypto.randomUUID()}`),
    search: {
      search: vi.fn(async () => ({ provider: "fixture", tool: "search" as const, text: "" })),
      batchSearch: vi.fn(async () => ({
        provider: "fixture",
        tool: "batch_search" as const,
        text: "",
      })),
      getSubDomains: vi.fn(async () => ({
        provider: "fixture",
        tool: "get_sub_domains" as const,
        text: "",
      })),
      extract: vi.fn(async () => ({ provider: "fixture", tool: "extract" as const, text: "" })),
    },
    fetch,
    cdp: overrides.cdp ?? { acquire: vi.fn(async () => Promise.reject(new Error("unused CDP"))) },
    artifacts: overrides.artifacts ?? { create: vi.fn(), get: vi.fn() },
    runSubAgent: vi.fn(async () => ""),
    isPageModificationEnabled: vi.fn(async () => true),
  };
}

describe("agent provider selection", () => {
  it("requires an explicitly active configured profile", () => {
    expect(() => requireActiveProviderProfile({ profiles: [] })).toThrow("active provider");
    const profile = ProviderProfileSchema.parse({
      id: "gemini",
      name: "Gemini",
      kind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-model",
      apiKey: "secret",
    });
    expect(
      requireActiveProviderProfile({ profiles: [profile], activeProfileId: "gemini" }),
    ).toEqual(profile);
  });

  it("creates the matching provider adapter", () => {
    const base = {
      id: "provider",
      name: "Provider",
      baseUrl: "https://provider.example/v1",
      model: "model",
      translationModel: "",
      visionModel: "",
      contextWindow: 1_000_000,
      maxTurns: 2_000,
      apiKey: "secret",
    };
    expect(createModelProvider({ ...base, kind: "openai-compatible" })).toBeInstanceOf(
      OpenAiCompatibleProvider,
    );
    expect(createModelProvider({ ...base, kind: "anthropic" })).toBeInstanceOf(AnthropicProvider);
    expect(createModelProvider({ ...base, kind: "gemini" })).toBeInstanceOf(GeminiProvider);
  });
});

describe("page tool registry", () => {
  it("registers the exact approved browser Agent tool contract with capability metadata", () => {
    const registry = registerEnhancedControlTool(
      createBrowserToolRegistry(async () => ({}), navigation(), browserDependencies()),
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

    expect(
      registry
        .definitions()
        .map(({ name }) => name)
        .sort(),
    ).toEqual(
      [
        "add_element",
        "annotate",
        "check_element",
        "click_element",
        "create_file",
        "create_ui",
        "cross_page",
        "drag_element",
        "fetch_url",
        "get_element_text",
        "get_page_text",
        "global_store",
        "go_back",
        "hover_element",
        "inject_css",
        "input_text",
        "manage_annotations",
        "manage_memory",
        "manage_skills",
        "memorize",
        "navigate",
        "network_log",
        "page_snapshot",
        "press_key",
        "remove_element",
        "run_js",
        "save_skill",
        "scroll",
        "select_option",
        "set_style",
        "spawn_sub_agent",
        "take_screenshot",
        "upload_files",
        "var_clear",
        "var_load",
        "var_save",
        "verify_html",
        "verify_js",
        "wait",
        "web_extract",
        "web_search",
      ].sort(),
    );
    for (const definition of registry.definitions()) {
      expect(definition.capability).toEqual({
        scope: expect.any(String),
        effect: expect.any(String),
        risk: expect.any(String),
        executor: expect.any(String),
        replay: expect.any(String),
        permissions: expect.any(Array),
      });
    }
  });

  it("dispatches a schema-validated command to the bound document and frame", async () => {
    const send = vi.fn(async () => ({ title: "Example", nodes: [] }));
    const registry = createPageToolRegistry(send, navigation(), async () => true);
    const definition = registry.get("page_snapshot")?.definition;
    if (!definition) throw new Error("missing page_snapshot definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "page_snapshot",
      arguments: {},
      capability: definition.capability,
      status: "planned",
      idempotencyKey: "provider-call-1",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(
      registry.get("page_snapshot")?.execute(call, { site: target.url, target }),
    ).resolves.toEqual({ observation: '{"title":"Example","nodes":[]}' });
    expect(send).toHaveBeenCalledWith(target, { type: "snapshot" });
  });

  it("refuses a stale or missing document binding", async () => {
    const registry = createPageToolRegistry(
      async () => ({}),
      navigation(),
      async () => true,
    );
    const registered = registry.get("click_element");
    if (!registered) throw new Error("missing click_element definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "click_element",
      arguments: { index: 1, revision: 1 },
      capability: registered.definition.capability,
      status: "planned",
      idempotencyKey: "provider-call-2",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(registered.execute(call, { site: target.url })).rejects.toMatchObject({
      code: "STALE_TARGET",
    });
  });

  it("waits for a replacement document after navigation before completing the tool", async () => {
    const navigateRun = vi.fn(async () => undefined);
    const waitForDocument = vi.fn(async () => undefined);
    const registry = createBrowserToolRegistry(
      async () => ({}),
      {
        navigateRun,
        openRunTab: vi.fn(async () => undefined),
        goBack: vi.fn(async () => undefined),
        waitForDocument,
      },
      browserDependencies(),
    );
    const registered = registry.get("navigate");
    if (!registered) throw new Error("missing navigate definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "navigate",
      arguments: { url: "https://next.example/path" },
      capability: registered.definition.capability,
      status: "planned",
      idempotencyKey: "provider-call-3",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(registered.execute(call, { site: target.url, target })).resolves.toEqual({
      observation: "已导航到 https://next.example/path",
    });
    expect(navigateRun).toHaveBeenCalledWith(call.runId, "https://next.example/path");
    expect(waitForDocument).toHaveBeenCalledWith(call.runId);
  });

  it("waits for a replacement document after going back before completing the tool", async () => {
    const goBack = vi.fn(async () => undefined);
    const waitForDocument = vi.fn(async () => undefined);
    const registry = createPageToolRegistry(
      async () => ({}),
      {
        navigateRun: vi.fn(async () => undefined),
        openRunTab: vi.fn(async () => undefined),
        goBack,
        waitForDocument,
      },
      async () => true,
    );
    const registered = registry.get("go_back");
    if (!registered) throw new Error("missing go_back definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "go_back",
      arguments: {},
      capability: registered.definition.capability,
      status: "planned",
      idempotencyKey: "provider-call-back",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(registered.execute(call, { site: target.url, target })).resolves.toEqual({
      observation: "已返回上一页",
    });
    expect(goBack).toHaveBeenCalledWith(call.runId);
    expect(waitForDocument).toHaveBeenCalledWith(call.runId);
    const goBackOrder = goBack.mock.invocationCallOrder[0];
    const waitOrder = waitForDocument.mock.invocationCallOrder[0];
    if (goBackOrder === undefined || waitOrder === undefined) {
      throw new Error("navigation calls were not recorded");
    }
    expect(goBackOrder).toBeLessThan(waitOrder);
  });

  it("refuses page modification execution when the DOM tool capability is disabled", async () => {
    const send = vi.fn(async () => ({}));
    const registry = createPageToolRegistry(send, navigation(), async () => false);
    const registered = registry.get("add_element");
    if (!registered) throw new Error("missing add_element definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "add_element",
      arguments: { revision: 1, tag: "aside", text: "blocked" },
      capability: registered.definition.capability,
      status: "planned",
      idempotencyKey: "provider-call-dom-disabled",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(registered.execute(call, { site: target.url, target })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("captures a full-page PNG through CDP, stores it, and releases the lease", async () => {
    const release = vi.fn();
    const send = vi
      .fn()
      .mockResolvedValueOnce({ cssContentSize: { x: 0, y: 0, width: 1280, height: 2600 } })
      .mockResolvedValueOnce({ data: "iVBORw0KGgo=" });
    const createArtifact = vi.fn(async (input: CreateArtifactInput) => {
      expect(input).toMatchObject({ kind: "screenshot", mimeType: "image/png" });
      expect(input.blob).toBeInstanceOf(Blob);
      expect(input.blob.size).toBeGreaterThan(0);
      return StoredArtifactSchema.parse({
        id: createId("artifact"),
        kind: "screenshot",
        mimeType: "image/png",
        size: input.blob.size,
        sha256: "a".repeat(64),
        createdAt: 10,
      });
    });
    const registry = createBrowserToolRegistry(
      async () => ({}),
      navigation(),
      browserDependencies({
        cdp: { acquire: vi.fn(async () => ({ send, release })) },
        artifacts: { create: createArtifact, get: vi.fn() },
      }),
    );
    const registered = registry.get("take_screenshot");
    if (!registered) throw new Error("missing take_screenshot definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "take_screenshot",
      arguments: { fullPage: true },
      capability: registered.definition.capability,
      status: "planned",
      idempotencyKey: "provider-call-4",
      createdAt: 10,
      updatedAt: 10,
    });

    const result = await registered.execute(call, { site: target.url, target });

    expect(send).toHaveBeenNthCalledWith(1, "Page.getLayoutMetrics");
    expect(send).toHaveBeenNthCalledWith(2, "Page.captureScreenshot", {
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 1280, height: 2600, scale: 1 },
      format: "png",
    });
    expect(result.artifactIds).toHaveLength(1);
    expect(result.observation).toContain(result.artifactIds?.[0]);
    expect(createArtifact).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });
});
