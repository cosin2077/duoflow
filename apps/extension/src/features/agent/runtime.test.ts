import {
  AnthropicProvider,
  GeminiProvider,
  OpenAiCompatibleProvider,
} from "@web-assist/agent-core";
import { createId, ProviderProfileSchema, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { createModelProvider, requireActiveProviderProfile } from "./providers";
import { createBrowserToolRegistry, createPageToolRegistry } from "./tools";

const target = {
  tabId: 7,
  frameId: 2,
  documentId: "document-1",
  url: "https://example.test/",
};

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
  it("dispatches a schema-validated command to the bound document and frame", async () => {
    const send = vi.fn(async () => ({ title: "Example", nodes: [] }));
    const registry = createPageToolRegistry(send);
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
    const registry = createPageToolRegistry(async () => ({}));
    const registered = registry.get("page_click");
    if (!registered) throw new Error("missing page_click definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "page_click",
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
        waitForDocument,
      },
      {
        cdp: { acquire: vi.fn() },
        artifacts: { create: vi.fn() },
      },
    );
    const registered = registry.get("browser_navigate");
    if (!registered) throw new Error("missing browser_navigate definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "browser_navigate",
      arguments: { url: "https://next.example/path" },
      capability: registered.definition.capability,
      status: "planned",
      idempotencyKey: "provider-call-3",
      createdAt: 10,
      updatedAt: 10,
    });

    await expect(registered.execute(call, { site: target.url, target })).resolves.toEqual({
      observation: "Navigation completed: https://next.example/path",
    });
    expect(navigateRun).toHaveBeenCalledWith(call.runId, "https://next.example/path");
    expect(waitForDocument).toHaveBeenCalledWith(call.runId);
  });

  it("captures a full-page PNG through CDP, stores it, and releases the lease", async () => {
    const release = vi.fn();
    const send = vi
      .fn()
      .mockResolvedValueOnce({ cssContentSize: { x: 0, y: 0, width: 1280, height: 2600 } })
      .mockResolvedValueOnce({ data: "iVBORw0KGgo=" });
    const createArtifact = vi.fn(
      async (input: { kind: string; mimeType: string; name?: string; blob: Blob }) => {
        expect(input).toMatchObject({ kind: "screenshot", mimeType: "image/png" });
        expect(input.blob).toBeInstanceOf(Blob);
        expect(input.blob.size).toBeGreaterThan(0);
        return {
          id: createId("artifact"),
          kind: "screenshot" as const,
          mimeType: "image/png",
          size: input.blob.size,
          sha256: "a".repeat(64),
          createdAt: 10,
        };
      },
    );
    const registry = createBrowserToolRegistry(
      async () => ({}),
      {
        navigateRun: vi.fn(async () => undefined),
        openRunTab: vi.fn(async () => undefined),
        waitForDocument: vi.fn(async () => undefined),
      },
      {
        cdp: { acquire: vi.fn(async () => ({ send, release })) },
        artifacts: { create: createArtifact },
      },
    );
    const registered = registry.get("cdp_capture_screenshot");
    if (!registered) throw new Error("missing cdp_capture_screenshot definition");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "cdp_capture_screenshot",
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
