import { domainError, matchesExcludedSitePattern, type RpcRequest } from "@duoflow/contracts";
import { z } from "zod";
import { redactNetworkUrl, redactObservationSummary } from "../../content/network-observer";
import type { BackgroundMessageSender } from "../../platform/messaging/background-handler";
import { type CaptureOwner, CaptureOwnerSchema } from "../trajectory/observations";

const STORAGE_KEY = "duoflow.native-http.v1";
const MAX_ENTRIES = 1000;
const MAX_CHARS = 8_000_000;
const MAX_BODY_BYTES = 65_536;
const EntrySchema = z
  .object({
    tabId: z.number().int().nonnegative(),
    documentId: z.string().min(1),
    requestId: z.string().max(160),
    networkId: z.string().max(200),
    phase: z.enum(["request", "response", "redirect", "complete", "error"]),
    timestamp: z.number().finite().nonnegative(),
    method: z.string().max(20),
    url: z.string().max(4000),
    headers: z.record(z.string(), z.string()).optional(),
    summary: z.string().max(16_000).optional(),
    requestBytes: z.number().int().nonnegative().optional(),
    status: z.number().optional(),
    contentType: z.string().max(100).optional(),
    responseBytes: z.number().int().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
    note: z.string().max(200).optional(),
  })
  .strict();
export type NativeHttpEntry = z.infer<typeof EntrySchema>;
type Entry = NativeHttpEntry;
export interface NativeHttpSnapshot {
  entries: Array<Omit<Entry, "tabId" | "documentId">>;
  total: number;
  shown: number;
  api: "unknown";
  source: "chrome.webRequest";
  bufferDiscarded: number;
  pendingDiscarded: number;
}
export interface NativeHttpSource {
  read(limit: number): Promise<NativeHttpSnapshot>;
  clear(): Promise<{ cleared: number }>;
}
interface HttpEvent {
  requestId: string;
  tabId: number;
  frameId: number;
  documentId?: string | undefined;
  documentLifecycle?: string;
  initiator?: string | undefined;
  type: string;
  url: string;
  method: string;
  timeStamp: number;
  statusCode?: number;
  error?: string;
  requestHeaders?: chrome.webRequest.HttpHeader[];
  responseHeaders?: chrome.webRequest.HttpHeader[];
  requestBody?: chrome.webRequest.OnBeforeRequestDetails["requestBody"];
}
interface RequestState {
  entry: Omit<Entry, "documentId"> & { documentId?: string | undefined };
  hop: number;
  owner?: CaptureOwner | undefined;
}
const StateSchema = z
  .object({
    entries: z.array(EntrySchema).max(MAX_ENTRIES),
    bufferDiscarded: z.number().int().nonnegative().default(0),
    pendingDiscarded: z.number().int().nonnegative().default(0),
    pending: z
      .array(
        z
          .object({
            entry: EntrySchema.omit({ documentId: true }).extend({
              documentId: z.string().optional(),
            }),
            hop: z.number().int().nonnegative(),
            owner: CaptureOwnerSchema.optional(),
          })
          .strict(),
      )
      .max(256),
  })
  .strict();
function headers(
  items: chrome.webRequest.HttpHeader[] | undefined,
): Record<string, string> | undefined {
  if (!items) return undefined;
  const values = Object.fromEntries(
    items
      .slice(0, 100)
      .map((item) => [
        item.name.slice(0, 100),
        (item.value ?? "[binary header omitted]").slice(0, 500),
      ]),
  );
  try {
    return JSON.parse(redactObservationSummary(JSON.stringify(values))) as Record<string, string>;
  } catch {
    return undefined;
  }
}
function bodySummary(
  body: HttpEvent["requestBody"],
): Pick<Entry, "summary" | "requestBytes" | "note"> {
  if (!body) return {};
  if (body.error) return { note: "request body unavailable" };
  if (body.formData) {
    const fields = Object.fromEntries(
      Object.entries(body.formData)
        .slice(0, 50)
        .map(([key, values]) => [
          key.slice(0, 100),
          values
            .slice(0, 10)
            .map((value) =>
              typeof value === "string" ? value.slice(0, 1000) : "[binary form field omitted]",
            ),
        ]),
    );
    return {
      summary: redactObservationSummary(JSON.stringify(fields)),
      note: "form fields; upload bytes unavailable",
    };
  }
  if (!body.raw?.length) return { note: "request body unavailable" };
  if (body.raw.length > 32) return { note: "request body exceeds observation budget" };
  let bytes = 0;
  for (const part of body.raw) {
    if (part.file || !part.bytes) return { note: "file or streaming body omitted" };
    bytes += part.bytes.byteLength;
    if (bytes > MAX_BODY_BYTES) return { note: "request body exceeds observation budget" };
  }
  try {
    const value = new Uint8Array(bytes);
    let offset = 0;
    for (const part of body.raw) {
      value.set(new Uint8Array(part.bytes!), offset);
      offset += part.bytes!.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(value);
    for (const character of text) {
      const code = character.charCodeAt(0);
      if (code <= 8 || (code >= 14 && code <= 31))
        return { note: "binary request body omitted", requestBytes: bytes };
    }
    return { summary: redactObservationSummary(text), requestBytes: bytes };
  } catch {
    return { note: "binary request body omitted", requestBytes: bytes };
  }
}

export interface NativeHttpObservationPolicy {
  shouldObserve(event: { url: string; initiator?: string | undefined; tabId: number }): boolean;
}

export function createNativeHttpObservationPolicy(
  getState: () => { extensionEnabled: boolean; excludedSitePatterns: readonly string[] },
  getTabUrl?: (tabId: number) => string | undefined,
): NativeHttpObservationPolicy {
  return {
    shouldObserve(event) {
      const state = getState();
      if (!state.extensionEnabled) return false;
      const patterns = state.excludedSitePatterns;
      if (patterns.length === 0) return true;
      if (event.url && matchesExcludedSitePattern(event.url, patterns)) return false;
      if (event.initiator && matchesExcludedSitePattern(event.initiator, patterns)) return false;
      const tabUrl = getTabUrl?.(event.tabId);
      if (tabUrl && matchesExcludedSitePattern(tabUrl, patterns)) return false;
      return true;
    },
  };
}

/** Browser-owned metadata only: never reads, converts or reflects page arguments. */
export class NativeHttpObserver {
  private entries: Entry[] = [];
  private pending = new Map<string, RequestState>();
  private loaded = false;
  private bufferChars = 0;
  private chain: Promise<void> = Promise.resolve();
  private dirty = false;
  private bufferDiscarded = 0;
  private pendingDiscarded = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private storage: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    },
    private capture?: {
      owner(tabId: number, documentId: string | undefined): CaptureOwner | undefined;
      record(owner: CaptureOwner, entry: NativeHttpEntry): void;
      gap?(owner: CaptureOwner): void;
    },
    private policy?: NativeHttpObservationPolicy,
  ) {}
  private async load(): Promise<void> {
    if (this.loaded) return;
    const data = await this.storage.get(STORAGE_KEY);
    const result = StateSchema.safeParse(data[STORAGE_KEY]);
    if (data[STORAGE_KEY] !== undefined && !result.success)
      throw domainError("INVALID_MESSAGE", "Native HTTP history is invalid");
    if (result.success) {
      this.entries = result.data.entries;
      this.bufferChars = this.entries.reduce((total, row) => total + JSON.stringify(row).length, 0);
      this.bufferDiscarded = result.data.bufferDiscarded;
      this.pendingDiscarded = result.data.pendingDiscarded;
      this.pending = new Map(result.data.pending.map((row) => [row.entry.requestId, row]));
    }
    this.loaded = true;
    if (this.trim()) this.saveSoon();
  }
  private work<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(() => this.load()).then(fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  private saveSoon() {
    this.dirty = true;
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.work(() => this.persist()).catch(() => undefined);
    }, 2_000);
  }
  private async persist() {
    if (!this.dirty) return;
    this.trim();
    await this.storage.set({
      [STORAGE_KEY]: {
        entries: this.entries,
        bufferDiscarded: this.bufferDiscarded,
        pendingDiscarded: this.pendingDiscarded,
        pending: [...this.pending.values()],
      },
    });
    this.dirty = false;
  }
  private append(entry: Entry, owner?: CaptureOwner) {
    if (owner) {
      try {
        this.capture?.record(owner, entry);
      } catch {
        /* Diagnostics never affect transport. */
      }
    }
    this.entries.push(entry);
    this.bufferChars += JSON.stringify(entry).length;
    this.trim();
    this.saveSoon();
  }
  private trim(): number {
    let removedCount = 0;
    while (this.entries.length > MAX_ENTRIES || this.bufferChars > MAX_CHARS) {
      const removed = this.entries.shift();
      if (removed) {
        this.bufferChars -= JSON.stringify(removed).length;
        this.bufferDiscarded++;
        removedCount++;
      }
    }
    return removedCount;
  }
  accept(phase: Entry["phase"] | "headers", event: HttpEvent): Promise<void> {
    // No blocking/auth callbacks, extension traffic, subframes, excluded sites, or paused state.
    if (
      event.type !== "xmlhttprequest" ||
      event.tabId < 0 ||
      event.frameId !== 0 ||
      event.initiator?.startsWith("chrome-extension://") ||
      !/^https?:/u.test(event.url) ||
      (this.policy &&
        !this.policy.shouldObserve({
          url: event.url,
          initiator: event.initiator,
          tabId: event.tabId,
        }))
    )
      return Promise.resolve();
    // Sanitize before asynchronous storage; raw headers/body never enter persistent state.
    const safeUrl = redactNetworkUrl(event.url, event.url);
    const safeHeaders = headers(
      phase === "request" || phase === "headers" ? event.requestHeaders : event.responseHeaders,
    );
    const safeBody = phase === "request" ? bodySummary(event.requestBody) : {};
    let observedOwner: CaptureOwner | undefined;
    try {
      if (phase === "request") observedOwner = this.capture?.owner(event.tabId, event.documentId);
    } catch {
      /* Ownership lookup cannot affect browser traffic. */
    }
    return this.work(() => {
      let state = this.pending.get(event.requestId);
      if (
        phase === "headers" &&
        (!state ||
          state.entry.tabId !== event.tabId ||
          (state.entry.documentId !== undefined && event.documentId !== state.entry.documentId))
      )
        return;
      if (phase === "request" || phase === "headers") {
        if (
          phase === "request" &&
          (!state || state.entry.url !== safeUrl || state.entry.phase === "redirect")
        ) {
          const hop = state ? state.hop + 1 : 0;
          state = {
            hop,
            owner: state?.owner ?? (hop === 0 ? observedOwner : undefined),
            entry: {
              requestId: event.requestId,
              networkId: `http_${event.requestId}_${hop}`,
              tabId: event.tabId,
              ...(event.documentId ? { documentId: event.documentId } : {}),
              phase: "request",
              url: safeUrl,
              method: event.method.slice(0, 20),
              timestamp: event.timeStamp,
              ...safeBody,
            },
          };
          this.pending.set(event.requestId, state);
          if (this.pending.size > 256) {
            const first = this.pending.keys().next().value ?? "";
            const discarded = this.pending.get(first);
            this.pending.delete(first);
            this.pendingDiscarded++;
            if (discarded?.owner) {
              try {
                this.capture?.gap?.(discarded.owner);
              } catch {
                /* Recording is best effort. */
              }
            }
          }
          if (state.entry.documentId) this.append(EntrySchema.parse(state.entry), state.owner);
        }
        if (!state) return;
        if (state.entry.documentId === undefined && event.documentId) {
          state.entry.documentId = event.documentId;
          this.append(EntrySchema.parse(state.entry), state.owner);
        }
        if (safeHeaders && state.entry.documentId) {
          // Update the same request row once real transmitted headers are available.
          const row = this.entries.findLast(
            (entry) => entry.networkId === state?.entry.networkId && entry.phase === "request",
          );
          if (row) {
            const before = JSON.stringify(row).length;
            row.headers = safeHeaders;
            this.bufferChars += JSON.stringify(row).length - before;
            this.trim();
          }
        }
        this.saveSoon();
        return;
      }
      if (
        !state ||
        !event.documentId ||
        (state.entry.documentId !== undefined && state.entry.documentId !== event.documentId) ||
        state.entry.tabId !== event.tabId
      )
        return;
      if (!state.entry.documentId) {
        state.entry.documentId = event.documentId;
        this.append(EntrySchema.parse(state.entry), state.owner);
      }
      const ct = event.responseHeaders?.find(
        (item) => item.name.toLowerCase() === "content-type",
      )?.value;
      const length = event.responseHeaders?.find(
        (item) => item.name.toLowerCase() === "content-length",
      )?.value;
      const size = length && /^\d+$/u.test(length.trim()) ? Number(length) : undefined;
      const {
        summary: _summary,
        headers: _headers,
        requestBytes: _requestBytes,
        note: _note,
        ...identity
      } = state.entry;
      this.append(
        EntrySchema.parse({
          ...identity,
          phase,
          timestamp: event.timeStamp,
          durationMs: Math.max(0, event.timeStamp - state.entry.timestamp),
          ...(event.statusCode === undefined ? {} : { status: event.statusCode }),
          ...(safeHeaders ? { headers: safeHeaders } : {}),
          ...(ct ? { contentType: ct.slice(0, 100) } : {}),
          ...(size !== undefined && Number.isSafeInteger(size) ? { responseBytes: size } : {}),
          ...(phase === "error" ? { note: "browser request failed" } : {}),
        }),
        state.owner,
      );
      if (phase === "complete" || phase === "error") this.pending.delete(event.requestId);
      if (phase === "redirect") state.entry.phase = "redirect";
      this.saveSoon();
    });
  }
  snapshot(tabId: number, documentId: string, limit: number): Promise<NativeHttpSnapshot> {
    return this.work(async () => {
      await this.persist();
      const rows = this.entries.filter(
        (entry) => entry.tabId === tabId && entry.documentId === documentId,
      );
      const entries = rows
        .slice(-Math.min(100, Math.max(1, limit)))
        .map(({ tabId: _tab, documentId: _doc, ...entry }) => entry);
      return {
        source: "chrome.webRequest",
        bufferDiscarded: this.bufferDiscarded,
        pendingDiscarded: this.pendingDiscarded,
        api: "unknown",
        entries,
        total: rows.length,
        shown: entries.length,
      };
    });
  }
  clear(tabId: number, documentId: string): Promise<{ cleared: number }> {
    return this.work(async () => {
      const old = this.entries;
      const kept = old.filter((entry) => entry.tabId !== tabId || entry.documentId !== documentId);
      await this.storage.set({
        [STORAGE_KEY]: {
          entries: kept,
          bufferDiscarded: this.bufferDiscarded,
          pendingDiscarded: this.pendingDiscarded,
          pending: [...this.pending.values()],
        },
      });
      this.entries = kept;
      this.bufferChars = kept.reduce((total, row) => total + JSON.stringify(row).length, 0);
      this.dirty = false;
      return { cleared: old.length - kept.length };
    });
  }
  pruneDisallowed(): Promise<number> {
    if (!this.policy) return Promise.resolve(0);
    const policy = this.policy;
    return this.work(async () => {
      const oldLen = this.entries.length;
      const oldPendingLen = this.pending.size;
      const kept = this.entries.filter((entry) =>
        policy.shouldObserve({ url: entry.url, tabId: entry.tabId }),
      );
      const nextPending = new Map<string, RequestState>();
      for (const [id, state] of this.pending) {
        if (policy.shouldObserve({ url: state.entry.url, tabId: state.entry.tabId })) {
          nextPending.set(id, state);
        }
      }
      if (kept.length === oldLen && nextPending.size === oldPendingLen) return 0;
      await this.storage.set({
        [STORAGE_KEY]: {
          entries: kept,
          bufferDiscarded: this.bufferDiscarded,
          pendingDiscarded: this.pendingDiscarded,
          pending: [...nextPending.values()],
        },
      });
      this.entries = kept;
      this.pending = nextPending;
      this.bufferChars = kept.reduce((total, row) => total + JSON.stringify(row).length, 0);
      this.dirty = false;
      return oldLen - kept.length;
    });
  }
  route(
    request: RpcRequest,
    sender: BackgroundMessageSender,
    extensionId: string,
    currentDocument: () => Promise<string | undefined>,
  ) {
    return (async () => {
      const params = z
        .object({
          documentId: z.string().min(1),
          limit: z.number().int().min(1).max(100).optional(),
        })
        .strict()
        .parse(request.params);
      if (
        sender.id !== extensionId ||
        sender.tab?.id === undefined ||
        sender.frameId !== 0 ||
        !sender.documentId ||
        (await currentDocument()) !== sender.documentId
      )
        throw domainError("STALE_TARGET", "HTTP observation document changed");
      const value =
        request.method === "network.native.clear"
          ? await this.clear(sender.tab.id, sender.documentId)
          : await this.snapshot(sender.tab.id, sender.documentId, params.limit ?? 30);
      if ((await currentDocument()) !== sender.documentId)
        throw domainError("STALE_TARGET", "HTTP observation document changed");
      return { version: 1 as const, id: request.id, ok: true as const, value };
    })();
  }
}
export function installNativeHttpObserver(
  api: typeof chrome.webRequest,
  observer: NativeHttpObserver,
) {
  const filter = { urls: ["http://*/*", "https://*/*"], types: ["xmlhttprequest" as const] };
  const before = (event: chrome.webRequest.OnBeforeRequestDetails) => {
    void observer.accept("request", event).catch(() => undefined);
    return undefined;
  };
  const sent = (event: chrome.webRequest.OnSendHeadersDetails) => {
    void observer.accept("headers", event).catch(() => undefined);
  };
  const response = (event: chrome.webRequest.OnResponseStartedDetails) => {
    void observer.accept("response", event).catch(() => undefined);
  };
  const redirect = (event: chrome.webRequest.OnBeforeRedirectDetails) => {
    void observer.accept("redirect", event).catch(() => undefined);
  };
  const complete = (event: chrome.webRequest.OnCompletedDetails) => {
    void observer.accept("complete", event).catch(() => undefined);
  };
  const error = (event: chrome.webRequest.OnErrorOccurredDetails) => {
    void observer.accept("error", event).catch(() => undefined);
  };
  api.onBeforeRequest.addListener(before, filter, ["requestBody"]);
  api.onSendHeaders.addListener(sent, filter, ["requestHeaders"]);
  api.onResponseStarted.addListener(response, filter, ["responseHeaders"]);
  api.onBeforeRedirect.addListener(redirect, filter, ["responseHeaders"]);
  api.onCompleted.addListener(complete, filter);
  api.onErrorOccurred.addListener(error, filter);
}
