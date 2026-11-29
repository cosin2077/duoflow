import { domainError, type PageSourceKind, type PageSourceResource } from "@duoflow/contracts";
import { z } from "zod";

import { classifyChromeTarget } from "../browser-control/controller";
import type { CdpLease, CdpPageController } from "../page-control/cdp/controller";
import { redactCdpValue, redactSourceText } from "../page-control/cdp/redaction";
import { type AttachedTarget, parseAttachedTarget } from "../page-control/cdp/targets";
import type { PageSourceCandidate } from "./indexer";
import { embeddedSourceMapSources, sourceMapReferences } from "./source-map";

const MAX_CAPTURE_RESOURCES = 500;
const MAX_RESOURCE_BYTES = 8 * 1024 * 1024;
const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;

const ScriptParsedSchema = z.object({ scriptId: z.string().min(1), url: z.string() }).passthrough();
const StyleSheetAddedSchema = z
  .object({
    header: z
      .object({ styleSheetId: z.string().min(1), sourceURL: z.string().optional() })
      .passthrough(),
  })
  .passthrough();
const ResponseReceivedSchema = z
  .object({
    requestId: z.string().min(1),
    response: z.object({ url: z.string(), mimeType: z.string().optional() }).passthrough(),
  })
  .passthrough();

interface ResourceTreeItem {
  frameId: string;
  url: string;
  type: string;
  mimeType: string;
}

function collectResourceTree(input: unknown): ResourceTreeItem[] {
  if (!input || typeof input !== "object") return [];
  const root = (input as Record<string, unknown>).frameTree;
  const output: ResourceTreeItem[] = [];
  const visit = (value: unknown) => {
    if (output.length >= MAX_CAPTURE_RESOURCES) return;
    if (!value || typeof value !== "object") return;
    const tree = value as Record<string, unknown>;
    const frame = tree.frame;
    const frameId =
      frame &&
      typeof frame === "object" &&
      typeof (frame as Record<string, unknown>).id === "string"
        ? String((frame as Record<string, unknown>).id)
        : "";
    if (frameId && Array.isArray(tree.resources)) {
      for (const resource of tree.resources) {
        if (output.length >= MAX_CAPTURE_RESOURCES) break;
        if (!resource || typeof resource !== "object") continue;
        const item = resource as Record<string, unknown>;
        if (typeof item.url !== "string") continue;
        output.push({
          frameId,
          url: item.url,
          type: typeof item.type === "string" ? item.type : "Other",
          mimeType: typeof item.mimeType === "string" ? item.mimeType : "text/plain",
        });
      }
    }
    if (Array.isArray(tree.childFrames)) tree.childFrames.forEach(visit);
  };
  visit(root);
  return output;
}

function kindFor(type: string, mimeType: string, url: string): PageSourceKind {
  if (/source.?map/iu.test(type) || /\.map(?:$|[?#])/iu.test(url)) return "source-map";
  if (/script/iu.test(type) || /javascript|ecmascript/iu.test(mimeType)) return "script";
  if (/style/iu.test(type) || /css/iu.test(mimeType)) return "stylesheet";
  if (/document/iu.test(type) || /html/iu.test(mimeType)) return "html";
  return "response";
}

function assertBoundedText(value: string): string {
  if (
    value.length > MAX_RESOURCE_BYTES ||
    new TextEncoder().encode(value).byteLength > MAX_RESOURCE_BYTES
  ) {
    throw new Error("resource_too_large");
  }
  return value;
}

function decodeContent(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.content === "string") {
    if (record.base64Encoded === true) {
      try {
        const padding = record.content.endsWith("==") ? 2 : record.content.endsWith("=") ? 1 : 0;
        if (Math.floor((record.content.length * 3) / 4) - padding > MAX_RESOURCE_BYTES) {
          throw new Error("resource_too_large");
        }
        return assertBoundedText(
          new TextDecoder().decode(
            Uint8Array.from(atob(record.content), (char) => char.charCodeAt(0)),
          ),
        );
      } catch {
        if (Math.floor((record.content.length * 3) / 4) > MAX_RESOURCE_BYTES) {
          throw new Error("resource_too_large");
        }
        return undefined;
      }
    }
    return assertBoundedText(record.content);
  }
  if (typeof record.scriptSource === "string") return assertBoundedText(record.scriptSource);
  if (typeof record.text === "string") return assertBoundedText(record.text);
  if (typeof record.body === "string") {
    if (record.base64Encoded === true) return undefined;
    return assertBoundedText(record.body);
  }
  return undefined;
}

function redactSourceMapText(text: string): { text: string; redacted: boolean } {
  try {
    const original: unknown = JSON.parse(text);
    const keyed = redactCdpValue(original);
    const redactStrings = (value: unknown): { value: unknown; redacted: boolean } => {
      if (typeof value === "string") {
        const result = redactSourceText(value);
        return { value: result.text, redacted: result.redacted };
      }
      if (Array.isArray(value)) {
        let redacted = false;
        const values = value.map((item) => {
          const result = redactStrings(item);
          redacted ||= result.redacted;
          return result.value;
        });
        return { value: values, redacted };
      }
      if (typeof value === "object" && value !== null) {
        let redacted = false;
        const entries = Object.entries(value).map(([key, item]) => {
          const result = redactStrings(item);
          redacted ||= result.redacted;
          return [key, result.value] as const;
        });
        return { value: Object.fromEntries(entries), redacted };
      }
      return { value, redacted: false };
    };
    const result = redactStrings(keyed);
    return {
      text: JSON.stringify(result.value),
      redacted: result.redacted || JSON.stringify(keyed) !== JSON.stringify(original),
    };
  } catch {
    return redactSourceText(text);
  }
}

function sourceMapUrl(text: string): string | undefined {
  return text.match(/(?:\/\/[#@]|\/\*[#@])\s*sourceMappingURL\s*=\s*([^\s*]+)/iu)?.[1];
}

function resolveSourceMapReference(
  resourceUrl: string,
  reference: string,
): { url: string; inlineText?: string } | undefined {
  if (/^data:/iu.test(reference)) {
    const match = reference.match(/^data:application\/json(?:;[^,]*)?,(.*)$/iu);
    if (!match?.[1]) return undefined;
    try {
      const encoded = match[1];
      const inlineText = /;base64,/iu.test(reference)
        ? new TextDecoder().decode(
            Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)),
          )
        : decodeURIComponent(encoded);
      if (new TextEncoder().encode(inlineText).byteLength > MAX_RESOURCE_BYTES) return undefined;
      const url = new URL(resourceUrl);
      url.hash = "source-map";
      return { url: url.href, inlineText };
    } catch {
      return undefined;
    }
  }
  try {
    const resolved = new URL(reference, resourceUrl);
    if (resolved.username !== "" || resolved.password !== "") return undefined;
    return /^https?:$/iu.test(resolved.protocol) ? { url: resolved.href } : undefined;
  } catch {
    return undefined;
  }
}

function sourceMapSourceKind(url: string): { kind: PageSourceKind; mimeType: string } {
  const path = url.split(/[?#]/u, 1)[0]?.toLowerCase() ?? "";
  if (path.endsWith(".css")) return { kind: "stylesheet", mimeType: "text/css" };
  if (path.endsWith(".html") || path.endsWith(".htm")) {
    return { kind: "html", mimeType: "text/html" };
  }
  if (path.endsWith(".json")) return { kind: "response", mimeType: "application/json" };
  return { kind: "script", mimeType: "text/javascript" };
}

function unavailableReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "resource_too_large") return "resource_too_large";
  if (/no resource|evict|identifier|not found/iu.test(message)) return "response_body_evicted";
  return "capture_failed";
}

function waitForSignal<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return operation;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException("Capture aborted", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export interface PageSourceCollectorDependencies {
  cdp: Pick<CdpPageController, "acquire">;
  getTab(tabId: number): Promise<{ url?: string }>;
  captureDom(tabId: number): Promise<string>;
  fetchSourceMap?(mapUrl: string, sourceUrl: string, signal?: AbortSignal): Promise<string>;
  store(input: PageSourceCandidate, signal?: AbortSignal): Promise<PageSourceResource>;
}

export class PageSourceCollector {
  constructor(private readonly dependencies: PageSourceCollectorDependencies) {}

  async capture(input: {
    tabId: number;
    documentId: string;
    signal?: AbortSignal;
  }): Promise<PageSourceResource[]> {
    input.signal?.throwIfAborted();
    const tab = await waitForSignal(this.dependencies.getTab(input.tabId), input.signal);
    input.signal?.throwIfAborted();
    const tabUrl = tab.url ?? "";
    const targetClass = classifyChromeTarget(tabUrl);
    if (targetClass === "protected" || targetClass === "extension") {
      throw domainError("PROTECTED_TARGET", "Chrome does not allow source capture for this target");
    }

    const resources: PageSourceResource[] = [];
    let capturedBytes = 0;
    const canCapture = () => resources.length < MAX_CAPTURE_RESOURCES;
    const store = async (candidate: Omit<PageSourceCandidate, "tabId" | "documentId">) => {
      input.signal?.throwIfAborted();
      if (!canCapture()) return;
      let bounded = candidate;
      if (candidate.text !== undefined) {
        const bytes = new TextEncoder().encode(candidate.text).byteLength;
        if (bytes > MAX_RESOURCE_BYTES) {
          const withoutText = { ...candidate };
          delete withoutText.text;
          bounded = {
            ...withoutText,
            unavailableReason: "resource_too_large",
          };
        } else if (capturedBytes + bytes > MAX_CAPTURE_BYTES) {
          const withoutText = { ...candidate };
          delete withoutText.text;
          bounded = {
            ...withoutText,
            unavailableReason: "capture_budget_exceeded",
          };
        } else {
          capturedBytes += bytes;
        }
      }
      resources.push(
        await this.dependencies.store(
          {
            ...bounded,
            tabId: input.tabId,
            documentId: input.documentId,
          },
          input.signal,
        ),
      );
      input.signal?.throwIfAborted();
    };
    try {
      const dom = redactSourceText(
        assertBoundedText(
          await waitForSignal(this.dependencies.captureDom(input.tabId), input.signal),
        ),
      );
      input.signal?.throwIfAborted();
      await store({
        kind: "dom",
        source: "dom",
        url: tabUrl,
        mimeType: "text/html",
        text: dom.text,
        redacted: dom.redacted,
      });
    } catch (error) {
      input.signal?.throwIfAborted();
      if (unavailableReason(error) !== "resource_too_large") throw error;
      await store({
        kind: "dom",
        source: "dom",
        url: tabUrl,
        mimeType: "text/html",
        unavailableReason: "resource_too_large",
        redacted: false,
      });
    }

    let acquiredLease: CdpLease | undefined;
    let captureFinished = false;
    let unsubscribe: () => void = () => undefined;
    const scripts = new Map<string, string>();
    const styles = new Map<string, string>();
    const responses = new Map<string, { url: string; mimeType: string }>();
    const childTargets = new Map<string, AttachedTarget>();
    const childScripts = new Map<string, { targetId: string; scriptId: string; url: string }>();
    const childStyles = new Map<string, { targetId: string; styleSheetId: string; url: string }>();
    const childResponses = new Map<
      string,
      { targetId: string; requestId: string; url: string; mimeType: string }
    >();
    const capturedSourceMaps = new Set<string>();
    const attemptedSourceMapReferences = new Set<string>();
    const attemptedSourceSources = new Set<string>();
    let loadSourceMap: (
      mapUrl: string,
      frameId: string | undefined,
      targetId: string | undefined,
      sourceUrl: string,
    ) => Promise<void> = async () => undefined;
    let readPageResource: (
      url: string,
      frameId: string | undefined,
      targetId: string | undefined,
    ) => Promise<string | undefined> = async () => undefined;
    const storeSourceMap = async (
      mapUrl: string,
      mapText: string,
      sourceUrl: string,
      frameId?: string,
      targetId?: string,
    ) => {
      const safeMap = redactSourceMapText(mapText);
      await store({
        kind: "source-map",
        source: "page",
        url: mapUrl,
        mimeType: "application/json",
        text: safeMap.text,
        redacted: safeMap.redacted,
      });
      for (const source of embeddedSourceMapSources(mapText, mapUrl)) {
        if (!canCapture()) break;
        const safeSource = redactSourceText(source.text);
        const metadata = sourceMapSourceKind(source.url);
        await store({
          ...metadata,
          source: "page",
          url: source.url,
          sourceMapUrl: mapUrl,
          text: safeSource.text,
          redacted: safeSource.redacted,
        });
      }
      for (const reference of sourceMapReferences(mapText, mapUrl)) {
        if (!canCapture()) break;
        if (reference.kind === "map") {
          await loadSourceMap(reference.url, frameId, targetId, sourceUrl);
          continue;
        }
        if (attemptedSourceSources.has(reference.url)) continue;
        attemptedSourceSources.add(reference.url);
        try {
          let sourceText = await readPageResource(reference.url, frameId, targetId);
          if (sourceText === undefined && this.dependencies.fetchSourceMap !== undefined) {
            sourceText = await this.dependencies.fetchSourceMap(
              reference.url,
              sourceUrl,
              input.signal,
            );
          }
          if (sourceText === undefined) throw new Error("Source map source is unavailable");
          const safeSource = redactSourceText(sourceText);
          await store({
            ...sourceMapSourceKind(reference.url),
            source: "page",
            url: reference.url,
            sourceMapUrl: mapUrl,
            text: safeSource.text,
            redacted: safeSource.redacted,
          });
        } catch (error) {
          input.signal?.throwIfAborted();
          await store({
            ...sourceMapSourceKind(reference.url),
            source: "page",
            url: reference.url,
            sourceMapUrl: mapUrl,
            unavailableReason: unavailableReason(error),
            redacted: false,
          });
        }
      }
    };
    const captureSourceMap = async (
      mapUrl: string,
      mapText: string,
      sourceUrl = mapUrl,
      frameId?: string,
      targetId?: string,
    ) => {
      if (capturedSourceMaps.has(mapUrl)) return;
      attemptedSourceMapReferences.add(mapUrl);
      await storeSourceMap(mapUrl, mapText, sourceUrl, frameId, targetId);
      capturedSourceMaps.add(mapUrl);
    };
    try {
      const lease = await waitForSignal(
        this.dependencies.cdp.acquire(input.tabId).then((acquired) => {
          acquiredLease = acquired;
          if (captureFinished) acquired.release();
          return acquired;
        }),
        input.signal,
      );
      input.signal?.throwIfAborted();
      loadSourceMap = async (mapUrl, frameId, targetId, sourceUrl) => {
        if (capturedSourceMaps.has(mapUrl) || attemptedSourceMapReferences.has(mapUrl)) return;
        attemptedSourceMapReferences.add(mapUrl);
        try {
          let mapText = await readPageResource(mapUrl, frameId, targetId);
          if (mapText === undefined && this.dependencies.fetchSourceMap !== undefined) {
            mapText = await this.dependencies.fetchSourceMap(mapUrl, sourceUrl, input.signal);
          }
          if (mapText === undefined) throw new Error("Source map content is unavailable");
          await storeSourceMap(mapUrl, mapText, sourceUrl, frameId, targetId);
          capturedSourceMaps.add(mapUrl);
        } catch (error) {
          input.signal?.throwIfAborted();
          await store({
            kind: "source-map",
            source: "page",
            url: mapUrl,
            mimeType: "application/json",
            unavailableReason: unavailableReason(error),
            redacted: false,
          });
        }
      };
      readPageResource = async (url, frameId, targetId) => {
        if (frameId === undefined) return undefined;
        try {
          const result = await waitForSignal(
            targetId === undefined
              ? lease.send("Page.getResourceContent", { frameId, url })
              : lease.sendToTarget(targetId, "Page.getResourceContent", { frameId, url }),
            input.signal,
          );
          return decodeContent(result);
        } catch {
          input.signal?.throwIfAborted();
          return undefined;
        }
      };
      unsubscribe = lease.subscribe((method, params, source) => {
        if (method === "Target.attachedToTarget") {
          const target = parseAttachedTarget(params);
          if (target && childTargets.size < MAX_CAPTURE_RESOURCES) {
            childTargets.set(target.targetId, target);
          }
        }
        // Script, stylesheet and request IDs are scoped to a CDP session.
        const childTarget =
          source?.sessionId === undefined
            ? undefined
            : [...childTargets.values()].find((target) => target.sessionId === source.sessionId);
        if (source?.sessionId !== undefined && childTarget === undefined) return;
        if (method === "Debugger.scriptParsed") {
          const parsed = ScriptParsedSchema.safeParse(params);
          if (parsed.success && parsed.data.url) {
            if (childTarget !== undefined) {
              const key = `${childTarget.targetId}:${parsed.data.scriptId}`;
              if (childScripts.has(key) || childScripts.size < MAX_CAPTURE_RESOURCES) {
                childScripts.set(key, {
                  targetId: childTarget.targetId,
                  scriptId: parsed.data.scriptId,
                  url: parsed.data.url,
                });
              }
            } else if (scripts.has(parsed.data.scriptId) || scripts.size < MAX_CAPTURE_RESOURCES) {
              scripts.set(parsed.data.scriptId, parsed.data.url);
            }
          }
        }
        if (method === "CSS.styleSheetAdded") {
          const parsed = StyleSheetAddedSchema.safeParse(params);
          if (parsed.success) {
            const styleSheetId = parsed.data.header.styleSheetId;
            const url = parsed.data.header.sourceURL || tabUrl;
            if (childTarget !== undefined) {
              const key = `${childTarget.targetId}:${styleSheetId}`;
              if (childStyles.has(key) || childStyles.size < MAX_CAPTURE_RESOURCES) {
                childStyles.set(key, {
                  targetId: childTarget.targetId,
                  styleSheetId,
                  url,
                });
              }
            } else if (styles.has(styleSheetId) || styles.size < MAX_CAPTURE_RESOURCES) {
              styles.set(styleSheetId, url);
            }
          }
        }
        if (method === "Network.responseReceived") {
          const parsed = ResponseReceivedSchema.safeParse(params);
          if (parsed.success) {
            const requestId = parsed.data.requestId;
            const response = {
              url: parsed.data.response.url,
              mimeType: parsed.data.response.mimeType ?? "application/octet-stream",
            };
            if (childTarget !== undefined) {
              const key = `${childTarget.targetId}:${requestId}`;
              if (childResponses.has(key) || childResponses.size < MAX_CAPTURE_RESOURCES) {
                childResponses.set(key, { targetId: childTarget.targetId, requestId, ...response });
              }
            } else if (responses.has(requestId) || responses.size < MAX_CAPTURE_RESOURCES) {
              responses.set(requestId, response);
            }
          }
        }
      });
      for (const target of lease.attachedTargets?.() ?? []) {
        if (childTargets.size >= MAX_CAPTURE_RESOURCES) break;
        childTargets.set(target.targetId, target);
      }
      await waitForSignal(lease.send("Debugger.enable"), input.signal);
      input.signal?.throwIfAborted();
      await waitForSignal(lease.send("DOM.enable"), input.signal);
      input.signal?.throwIfAborted();
      await waitForSignal(lease.send("CSS.enable"), input.signal);
      input.signal?.throwIfAborted();
      await waitForSignal(lease.send("Network.enable"), input.signal);
      input.signal?.throwIfAborted();
      await waitForSignal(lease.send("Page.enable"), input.signal);
      input.signal?.throwIfAborted();
      const tree = await waitForSignal(lease.send("Page.getResourceTree"), input.signal);
      input.signal?.throwIfAborted();
      const resourceItems = collectResourceTree(tree);
      const frameIdsByUrl = new Map(resourceItems.map(({ url, frameId }) => [url, frameId]));
      const defaultFrameId = resourceItems[0]?.frameId;
      const processSourceMapReference = async (url: string, text: string, targetId?: string) => {
        const reference = sourceMapUrl(text);
        const resolved =
          reference === undefined ? undefined : resolveSourceMapReference(url, reference);
        if (resolved?.inlineText !== undefined) {
          await captureSourceMap(
            resolved.url,
            resolved.inlineText,
            url,
            frameIdsByUrl.get(url) ?? (targetId === undefined ? defaultFrameId : undefined),
            targetId,
          );
        } else if (resolved !== undefined) {
          await loadSourceMap(
            resolved.url,
            frameIdsByUrl.get(url) ?? (targetId === undefined ? defaultFrameId : undefined),
            targetId,
            url,
          );
        }
      };

      const childCaptureTargets = new Set<string>();
      for (const target of childTargets.values()) {
        try {
          await waitForSignal(
            lease.sendToTarget(target.targetId, "Target.setAutoAttach", {
              autoAttach: true,
              waitForDebuggerOnStart: false,
              flatten: true,
            }),
            input.signal,
          );
        } catch {
          input.signal?.throwIfAborted();
        }
        let debuggerEnabled = false;
        let networkEnabled = false;
        try {
          await waitForSignal(lease.sendToTarget(target.targetId, "Debugger.enable"), input.signal);
          debuggerEnabled = true;
        } catch {
          input.signal?.throwIfAborted();
        }
        try {
          await waitForSignal(lease.sendToTarget(target.targetId, "Network.enable"), input.signal);
          networkEnabled = true;
        } catch {
          input.signal?.throwIfAborted();
        }
        if (target.type === "iframe" || target.type === "page") {
          try {
            await waitForSignal(lease.sendToTarget(target.targetId, "CSS.enable"), input.signal);
          } catch {
            input.signal?.throwIfAborted();
          }
        }
        if (debuggerEnabled || networkEnabled) {
          childCaptureTargets.add(target.targetId);
        }
      }

      for (const target of childTargets.values()) {
        if (!childCaptureTargets.has(target.targetId)) continue;
        const hasCapturedResource =
          [...childScripts.values()].some((item) => item.targetId === target.targetId) ||
          [...childStyles.values()].some((item) => item.targetId === target.targetId) ||
          [...childResponses.values()].some((item) => item.targetId === target.targetId);
        if (!hasCapturedResource) {
          await store({
            kind: "response",
            source: "debugger",
            url: target.url,
            mimeType: "application/octet-stream",
            unavailableReason: "child_target_not_captured",
            redacted: false,
          });
        }
      }
      for (const target of childTargets.values()) {
        if (childCaptureTargets.has(target.targetId)) continue;
        await store({
          kind: "response",
          source: "debugger",
          url: target.url,
          mimeType: "application/octet-stream",
          unavailableReason: "child_target_not_captured",
          redacted: false,
        });
      }

      for (const item of resourceItems) {
        if (!canCapture()) break;
        if (
          kindFor(item.type, item.mimeType, item.url) === "source-map" &&
          capturedSourceMaps.has(item.url)
        ) {
          continue;
        }
        try {
          const result = await waitForSignal(
            lease.send("Page.getResourceContent", {
              frameId: item.frameId,
              url: item.url,
            }),
            input.signal,
          );
          input.signal?.throwIfAborted();
          const text = decodeContent(result);
          if (text === undefined) throw new Error("Resource content is unavailable");
          const safe = redactSourceText(text);
          const mapReference = sourceMapUrl(safe.text);
          const resolvedMap =
            mapReference === undefined
              ? undefined
              : resolveSourceMapReference(item.url, mapReference);
          const kind = kindFor(item.type, item.mimeType, item.url);
          if (kind === "source-map") {
            await captureSourceMap(item.url, text, item.url, item.frameId);
          } else {
            await store({
              kind,
              source: "page",
              url: item.url,
              mimeType: item.mimeType,
              text: safe.text,
              ...(resolvedMap === undefined ? {} : { sourceMapUrl: resolvedMap.url }),
              redacted: safe.redacted,
            });
          }
          if (resolvedMap?.inlineText !== undefined) {
            await captureSourceMap(resolvedMap.url, resolvedMap.inlineText, item.url, item.frameId);
          } else if (resolvedMap !== undefined) {
            await loadSourceMap(resolvedMap.url, item.frameId, undefined, item.url);
          }
        } catch (error) {
          input.signal?.throwIfAborted();
          await store({
            kind: kindFor(item.type, item.mimeType, item.url),
            source: "page",
            url: item.url,
            mimeType: item.mimeType,
            unavailableReason: unavailableReason(error),
            redacted: false,
          });
        }
      }

      for (const [scriptId, url] of scripts) {
        if (!canCapture()) break;
        await this.captureCommand(lease, store, input.signal, {
          method: "Debugger.getScriptSource",
          params: { scriptId },
          kind: "script",
          source: "debugger",
          url,
          mimeType: "text/javascript",
          processSourceMap: processSourceMapReference,
        });
      }
      for (const script of childScripts.values()) {
        if (!canCapture()) break;
        await this.captureCommand(lease, store, input.signal, {
          method: "Debugger.getScriptSource",
          params: { scriptId: script.scriptId },
          kind: "script",
          source: "debugger",
          url: script.url,
          mimeType: "text/javascript",
          targetId: script.targetId,
          processSourceMap: processSourceMapReference,
        });
      }
      for (const [styleSheetId, url] of styles) {
        if (!canCapture()) break;
        await this.captureCommand(lease, store, input.signal, {
          method: "CSS.getStyleSheetText",
          params: { styleSheetId },
          kind: "stylesheet",
          source: "debugger",
          url,
          mimeType: "text/css",
          processSourceMap: processSourceMapReference,
        });
      }
      for (const style of childStyles.values()) {
        if (!canCapture()) break;
        await this.captureCommand(lease, store, input.signal, {
          method: "CSS.getStyleSheetText",
          params: { styleSheetId: style.styleSheetId },
          kind: "stylesheet",
          source: "debugger",
          url: style.url,
          mimeType: "text/css",
          targetId: style.targetId,
          processSourceMap: processSourceMapReference,
        });
      }
      for (const [requestId, response] of responses) {
        if (!canCapture()) break;
        await this.captureCommand(lease, store, input.signal, {
          method: "Network.getResponseBody",
          params: { requestId },
          kind: kindFor("response", response.mimeType, response.url),
          source: "network",
          url: response.url,
          mimeType: response.mimeType,
          processSourceMap: (url, text) =>
            kindFor("response", response.mimeType, response.url) === "source-map"
              ? captureSourceMap(url, text)
              : processSourceMapReference(url, text),
        });
      }
      for (const response of childResponses.values()) {
        if (!canCapture()) break;
        await this.captureCommand(lease, store, input.signal, {
          method: "Network.getResponseBody",
          params: { requestId: response.requestId },
          kind: kindFor("response", response.mimeType, response.url),
          source: "network",
          url: response.url,
          mimeType: response.mimeType,
          targetId: response.targetId,
          processSourceMap: (url, text) =>
            kindFor("response", response.mimeType, response.url) === "source-map"
              ? captureSourceMap(url, text)
              : processSourceMapReference(url, text),
        });
      }
      return resources;
    } finally {
      captureFinished = true;
      unsubscribe();
      acquiredLease?.release();
    }
  }

  private async captureCommand(
    lease: CdpLease,
    store: (candidate: Omit<PageSourceCandidate, "tabId" | "documentId">) => Promise<void>,
    signal: AbortSignal | undefined,
    input: {
      method: "Debugger.getScriptSource" | "CSS.getStyleSheetText" | "Network.getResponseBody";
      params: Record<string, unknown>;
      kind: PageSourceKind;
      source: "debugger" | "network";
      url: string;
      mimeType: string;
      targetId?: string;
      processSourceMap?: (url: string, text: string, targetId?: string) => Promise<void>;
    },
  ): Promise<string | undefined> {
    try {
      signal?.throwIfAborted();
      const text = decodeContent(
        await waitForSignal(
          input.targetId === undefined
            ? lease.send(input.method, input.params)
            : lease.sendToTarget(input.targetId, input.method, input.params),
          signal,
        ),
      );
      signal?.throwIfAborted();
      if (text === undefined) throw new Error("Captured content is unavailable");
      const safe = redactSourceText(text);
      if (input.kind === "source-map" && input.processSourceMap !== undefined) {
        await input.processSourceMap(input.url, text);
      } else {
        const mapReference = sourceMapUrl(safe.text);
        const resolvedMap =
          mapReference === undefined
            ? undefined
            : resolveSourceMapReference(input.url, mapReference);
        await store({
          kind: input.kind,
          source: input.source,
          url: input.url,
          mimeType: input.mimeType,
          text: safe.text,
          ...(resolvedMap === undefined ? {} : { sourceMapUrl: resolvedMap.url }),
          redacted: safe.redacted,
        });
        if (input.processSourceMap !== undefined) {
          await input.processSourceMap(input.url, text, input.targetId);
        }
      }
      return text;
    } catch (error) {
      signal?.throwIfAborted();
      await store({
        kind: input.kind,
        source: input.source,
        url: input.url,
        mimeType: input.mimeType,
        unavailableReason: unavailableReason(error),
        redacted: false,
      });
      return undefined;
    }
  }
}
