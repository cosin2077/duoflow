import {
  domainError,
  type PageTarget,
  type RunId,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import { createRpcClient } from "../../platform/messaging/client";
import type { CreateArtifactInput } from "../artifacts/service";
import type { CdpLease } from "../page-control/cdp/controller";
import type { PageCommand } from "../page-control/types";
import { ToolRegistry } from "../tools/registry";

export type PageCommandSender = (target: PageTarget, command: PageCommand) => Promise<unknown>;

const SnapshotArgumentsSchema = z.object({}).strict();
const ClickArgumentsSchema = z
  .object({ index: z.number().int().positive(), revision: z.number().int().positive() })
  .strict();
const InputArgumentsSchema = ClickArgumentsSchema.extend({ value: z.string() }).strict();
const UrlArgumentsSchema = z
  .object({
    url: z
      .url()
      .refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "HTTP(S) required"),
  })
  .strict();
const ScreenshotArgumentsSchema = z.object({ fullPage: z.boolean().default(false) }).strict();
const CdpSizeSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
  })
  .passthrough();
const LayoutMetricsSchema = z
  .object({
    cssContentSize: CdpSizeSchema.optional(),
    contentSize: CdpSizeSchema.optional(),
  })
  .passthrough();
const ScreenshotResultSchema = z.object({ data: z.string().min(1) }).passthrough();

const pageSnapshot = ToolDefinitionSchema.parse({
  name: "page_snapshot",
  description: "Read the visible interactive structure, URL, and title of the current page",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
});

const pageClick = ToolDefinitionSchema.parse({
  name: "page_click",
  description: "Click an element from the latest page snapshot",
  parameters: {
    type: "object",
    properties: {
      index: { type: "integer", minimum: 1 },
      revision: { type: "integer", minimum: 1 },
    },
    required: ["index", "revision"],
    additionalProperties: false,
  },
  capability: {
    scope: "page",
    effect: "reversible-write",
    risk: "medium",
    executor: "content",
    replay: "reconcile",
    permissions: [],
  },
});

const pageInput = ToolDefinitionSchema.parse({
  name: "page_input",
  description: "Set a non-sensitive input value from the latest page snapshot",
  parameters: {
    type: "object",
    properties: {
      index: { type: "integer", minimum: 1 },
      revision: { type: "integer", minimum: 1 },
      value: { type: "string" },
    },
    required: ["index", "revision", "value"],
    additionalProperties: false,
  },
  capability: {
    scope: "page",
    effect: "reversible-write",
    risk: "medium",
    executor: "content",
    replay: "reconcile",
    permissions: [],
  },
});

const browserNavigate = ToolDefinitionSchema.parse({
  name: "browser_navigate",
  description: "Navigate the current run's tab to an HTTP(S) URL and wait for the new document",
  parameters: {
    type: "object",
    properties: { url: { type: "string", format: "uri" } },
    required: ["url"],
    additionalProperties: false,
  },
  capability: {
    scope: "browser",
    effect: "reversible-write",
    risk: "medium",
    executor: "background",
    replay: "reconcile",
    permissions: ["tabs"],
  },
});

const browserOpenTab = ToolDefinitionSchema.parse({
  name: "browser_open_tab",
  description: "Open an HTTP(S) URL in a new tab, bind the run, and wait for its document",
  parameters: browserNavigate.parameters,
  capability: {
    scope: "browser",
    effect: "reversible-write",
    risk: "medium",
    executor: "background",
    replay: "reconcile",
    permissions: ["tabs"],
  },
});

const cdpCaptureScreenshot = ToolDefinitionSchema.parse({
  name: "cdp_capture_screenshot",
  description: "Capture the current page as a PNG artifact through Chrome DevTools Protocol",
  parameters: {
    type: "object",
    properties: { fullPage: { type: "boolean", default: false } },
    additionalProperties: false,
  },
  capability: {
    scope: "page",
    effect: "read",
    risk: "medium",
    executor: "background",
    replay: "safe",
    permissions: ["debugger"],
  },
});

function requireTarget(target: PageTarget | undefined): PageTarget & { documentId: string } {
  if (!target?.documentId) throw domainError("STALE_TARGET", "The target document is not bound");
  return { ...target, documentId: target.documentId };
}

function observation(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function createPageToolRegistry(send: PageCommandSender): ToolRegistry {
  return new ToolRegistry()
    .register(pageSnapshot, async (call, context) => {
      SnapshotArgumentsSchema.parse(call.arguments);
      const result = await send(requireTarget(context.target), { type: "snapshot" });
      return { observation: observation(result) };
    })
    .register(pageClick, async (call, context) => {
      const args = ClickArgumentsSchema.parse(call.arguments);
      const result = await send(requireTarget(context.target), { type: "click", ...args });
      return { observation: observation(result) };
    })
    .register(pageInput, async (call, context) => {
      const args = InputArgumentsSchema.parse(call.arguments);
      const result = await send(requireTarget(context.target), { type: "input", ...args });
      return { observation: observation(result) };
    });
}

export interface BrowserNavigationExecutor {
  navigateRun(runId: RunId, url: string): Promise<unknown>;
  openRunTab(runId: RunId, url: string): Promise<unknown>;
  waitForDocument(runId: RunId): Promise<unknown>;
}

export interface BrowserCdpDependencies {
  cdp: {
    acquire(tabId: number): Promise<Pick<CdpLease, "release" | "send">>;
  };
  artifacts: {
    create(input: CreateArtifactInput): Promise<{ id: string }>;
  };
}

export function createBrowserToolRegistry(
  send: PageCommandSender,
  navigation: BrowserNavigationExecutor,
  cdpDependencies: BrowserCdpDependencies,
): ToolRegistry {
  return createPageToolRegistry(send)
    .register(browserNavigate, async (call) => {
      const { url } = UrlArgumentsSchema.parse(call.arguments);
      await navigation.navigateRun(call.runId, url);
      await navigation.waitForDocument(call.runId);
      return { observation: `Navigation completed: ${url}` };
    })
    .register(browserOpenTab, async (call) => {
      const { url } = UrlArgumentsSchema.parse(call.arguments);
      await navigation.openRunTab(call.runId, url);
      await navigation.waitForDocument(call.runId);
      return { observation: `New tab opened: ${url}` };
    })
    .register(cdpCaptureScreenshot, async (call, context) => {
      const target = requireTarget(context.target);
      const { fullPage } = ScreenshotArgumentsSchema.parse(call.arguments);
      const lease = await cdpDependencies.cdp.acquire(target.tabId);
      try {
        let clip:
          | { x: number; y: number; width: number; height: number; scale: number }
          | undefined;
        if (fullPage) {
          const metrics = LayoutMetricsSchema.parse(await lease.send("Page.getLayoutMetrics"));
          const contentSize = metrics.cssContentSize ?? metrics.contentSize;
          if (!contentSize) throw domainError("INTERNAL", "CDP did not return the page dimensions");
          clip = {
            x: contentSize.x,
            y: contentSize.y,
            width: Math.ceil(contentSize.width),
            height: Math.ceil(contentSize.height),
            scale: 1,
          };
        }
        const captured = ScreenshotResultSchema.parse(
          await lease.send("Page.captureScreenshot", {
            format: "png",
            captureBeyondViewport: fullPage,
            ...(clip === undefined ? {} : { clip }),
          }),
        );
        const artifact = await cdpDependencies.artifacts.create({
          kind: "screenshot",
          mimeType: "image/png",
          name: fullPage ? "full-page.png" : "viewport.png",
          blob: new Blob([decodeBase64(captured.data)], { type: "image/png" }),
        });
        return {
          observation: `Screenshot saved as artifact ${artifact.id}`,
          artifactIds: [artifact.id],
        };
      } finally {
        lease.release();
      }
    });
}

export const chromePageCommandSender: PageCommandSender = (target, command) =>
  createRpcClient((request) =>
    chrome.tabs.sendMessage(target.tabId, request, { frameId: target.frameId }),
  ).call("page.execute", { documentId: target.documentId, command });
