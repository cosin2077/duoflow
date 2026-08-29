import { createId, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { ToolRegistry } from "../tools/registry";
import type { PageSourceWorkspaceApi } from "./source";
import { registerPageSourceTools } from "./tools";

function toolCall(registry: ToolRegistry, name: string, arguments_: Record<string, unknown>) {
  const definition = registry.get(name)?.definition;
  if (!definition) throw new Error(`Missing tool: ${name}`);
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name,
    arguments: arguments_,
    capability: definition.capability,
    definitionDigest: "0".repeat(64),
    status: "dispatched",
    idempotencyKey: `key-${name}`,
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("page source tools", () => {
  it("uses the bound tab and document and returns only bounded source observations", async () => {
    const resource = {
      id: "source-1",
      tabId: 4,
      documentId: "document-1",
      kind: "dom" as const,
      source: "dom" as const,
      url: "https://example.test/",
      mimeType: "text/html",
      size: 4,
      sha256: "a".repeat(64),
      capturedAt: 1,
      availability: "available" as const,
      redacted: false,
      truncated: false,
    };
    const workspace = {
      capture: vi.fn(async () => [resource]),
      search: vi.fn(async () => [
        {
          resourceId: "source-1",
          kind: "dom" as const,
          url: "https://example.test/",
          line: 3,
          snippet: "fixture",
        },
      ]),
      read: vi.fn(async () => ({
        resource,
        text: "line",
        startLine: 3,
        endLine: 3,
        hasMore: false,
      })),
      list: vi.fn(async () => [resource]),
      listOverlays: vi.fn(async () => []),
      applyOverlay: vi.fn<PageSourceWorkspaceApi["applyOverlay"]>(),
      removeOverlay: vi.fn<PageSourceWorkspaceApi["removeOverlay"]>(),
    } satisfies Pick<
      PageSourceWorkspaceApi,
      "capture" | "search" | "read" | "list" | "applyOverlay" | "removeOverlay" | "listOverlays"
    >;
    const registry = registerPageSourceTools(new ToolRegistry(), workspace);
    const context = {
      site: "https://example.test",
      target: { tabId: 4, frameId: 0, documentId: "document-1", url: "https://example.test/" },
    };

    const capture = await registry
      .get("page_source_capture")
      ?.execute(toolCall(registry, "page_source_capture", {}), context);
    const search = await registry
      .get("page_source_search")
      ?.execute(toolCall(registry, "page_source_search", { text: "fixture" }), context);

    expect(workspace.capture).toHaveBeenCalledWith({ tabId: 4, documentId: "document-1" });
    expect(JSON.parse(capture?.observation ?? "{}")).toMatchObject({ resources: 1 });
    expect(JSON.parse(search?.observation ?? "{}").hits).toHaveLength(1);
  });

  it("requires a bound target and classifies arbitrary JavaScript as non-replayable", async () => {
    const registry = registerPageSourceTools(new ToolRegistry(), {
      capture: vi.fn<PageSourceWorkspaceApi["capture"]>(),
      search: vi.fn<PageSourceWorkspaceApi["search"]>(),
      read: vi.fn<PageSourceWorkspaceApi["read"]>(),
      list: vi.fn<PageSourceWorkspaceApi["list"]>(),
      listOverlays: vi.fn<PageSourceWorkspaceApi["listOverlays"]>(),
      applyOverlay: vi.fn<PageSourceWorkspaceApi["applyOverlay"]>(),
      removeOverlay: vi.fn<PageSourceWorkspaceApi["removeOverlay"]>(),
    });
    expect(registry.get("page_source_overlay_apply")?.definition.capability).toMatchObject({
      effect: "external-write",
      risk: "critical",
      replay: "never",
    });
    await expect(
      registry
        .get("page_source_capture")
        ?.execute(toolCall(registry, "page_source_capture", {}), { site: "https://example.test" }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
  });

  it("refuses to read a resource captured from another document", async () => {
    const staleResource = {
      id: "source-stale",
      tabId: 4,
      documentId: "document-old",
      kind: "dom" as const,
      source: "dom" as const,
      url: "https://old.example/",
      mimeType: "text/html",
      size: 4,
      sha256: "a".repeat(64),
      capturedAt: 1,
      availability: "available" as const,
      redacted: false,
      truncated: false,
    };
    const read = vi.fn<PageSourceWorkspaceApi["read"]>();
    const registry = registerPageSourceTools(new ToolRegistry(), {
      capture: vi.fn<PageSourceWorkspaceApi["capture"]>(),
      search: vi.fn<PageSourceWorkspaceApi["search"]>(),
      read,
      list: vi.fn(async () => []),
      listOverlays: vi.fn<PageSourceWorkspaceApi["listOverlays"]>(),
      applyOverlay: vi.fn<PageSourceWorkspaceApi["applyOverlay"]>(),
      removeOverlay: vi.fn<PageSourceWorkspaceApi["removeOverlay"]>(),
    });
    const context = {
      site: "https://example.test",
      target: { tabId: 4, frameId: 0, documentId: "document-new", url: "https://example.test/" },
    };

    await expect(
      registry
        .get("page_source_read")
        ?.execute(
          toolCall(registry, "page_source_read", { resource_id: staleResource.id }),
          context,
        ),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses to remove an overlay outside the bound page scope", async () => {
    const removeOverlay = vi.fn(async () => true);
    const registry = registerPageSourceTools(new ToolRegistry(), {
      capture: vi.fn<PageSourceWorkspaceApi["capture"]>(),
      search: vi.fn<PageSourceWorkspaceApi["search"]>(),
      read: vi.fn<PageSourceWorkspaceApi["read"]>(),
      list: vi.fn<PageSourceWorkspaceApi["list"]>(),
      applyOverlay: vi.fn<PageSourceWorkspaceApi["applyOverlay"]>(),
      removeOverlay,
      listOverlays: vi.fn(async () => [
        {
          id: "overlay-other-origin",
          tabId: 9,
          documentId: "document-other",
          origin: "https://other.example",
          urlPattern: "https://other.example/*",
          kind: "css" as const,
          code: "body { color: red; }",
          persistent: true,
          enabled: true,
          applications: [{ tabId: 9, documentId: "document-other" }],
          createdAt: 1,
          updatedAt: 1,
        },
      ]),
    });
    const context = {
      site: "https://example.test",
      target: {
        tabId: 4,
        frameId: 0,
        documentId: "document-current",
        url: "https://example.test/page",
      },
    };

    await expect(
      registry
        .get("page_source_overlay_remove")
        ?.execute(
          toolCall(registry, "page_source_overlay_remove", { id: "overlay-other-origin" }),
          context,
        ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(removeOverlay).not.toHaveBeenCalled();
  });
});
