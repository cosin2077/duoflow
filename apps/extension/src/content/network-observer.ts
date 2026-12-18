import type {
  NativeHttpSnapshot,
  NativeHttpSource,
} from "../features/page-control/native-http-observer";
import { isNetworkErrorName } from "../features/trajectory/network-metadata";
import {
  compactApiPath,
  inspectJsonPayload,
  type NetworkJsonInspection,
  type ObservedJsonApiSummary,
  projectFields,
  resolveJsonPath,
  summarizeObservedJsonApi,
  tryParseJsonPayload,
} from "./network-json";

export class NetworkReplayError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "PERMISSION_DENIED",
    message: string,
  ) {
    super(message);
    this.name = "NetworkReplayError";
  }
}

const SENSITIVE_PARAMETER =
  /(?:api[_-]?key|(?:access[_-]?)?token|auth(?:orization)?|cookie|credential|password|secret|session)/i;
const SENSITIVE_FRAGMENT_PARAMETER =
  /^(?:access[_-]?token|id[_-]?token|refresh[_-]?token|token|auth(?:orization)?(?:[_-](?:token|key))?|session(?:[_-](?:id|token))?|password|passwd|secret|credential|cookie|api[_-]?(?:key|token)|client[_-]?(?:secret|token))$/i;
const PAGE_ENTRY_TYPES = new Set(["fetch", "xhr", "ws", "sse"] as const);
const MAX_ENTRIES = 1_000;
const MAX_BUFFER_CHARS = 8_000_000;
const MAX_SUMMARY_CHARS = 16_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const SAMPLE_TIMEOUT_MS = 1_000;
const MAX_ACTIVE_SAMPLES = 2;
const NETWORK_BARRIER_TIMEOUT_MS = 1_000;

export const PAGE_OBSERVER_CHANNEL = "__wa_net_v1";

export type NetworkObservationType = "resource" | "fetch" | "xhr" | "ws" | "sse" | "click" | "dom";

export interface PageNetworkObservation {
  type: "fetch" | "xhr" | "ws" | "sse";
  phase: "request" | "response" | "open" | "message" | "close" | "error";
  method?: string;
  url: string;
  headers?: Record<string, string>;
  status?: number;
  contentType?: string;
  summary?: string;
  direction?: "in" | "out";
  note?: string;
  timestamp: number;
  networkId?: string;
  bodyChars?: number;
  requestBytes?: number;
  responseBytes?: number;
  durationMs?: number;
  error?: string;
}

interface ResourceObservation {
  type: "resource";
  url: string;
  initiatorType: string;
  startTime: number;
  duration: number;
  transferSize: number;
  status?: number;
}

interface ClickObservation {
  type: "click";
  tag: string;
  text: string;
  id: string;
  className: string;
  selector: string;
  timestamp: number;
}

interface DomObservation {
  type: "dom";
  summary: string;
  timestamp: number;
}

export type NetworkObservation =
  | PageNetworkObservation
  | ResourceObservation
  | ClickObservation
  | DomObservation;

export interface NetworkSnapshotOptions {
  type?: NetworkObservationType;
  limit?: number;
  clear?: boolean;
  urlIncludes?: string;
  method?: string;
  statusRange?: "2xx" | "3xx" | "4xx" | "5xx" | "4xx-5xx";
  sinceMs?: number;
  hasJsonBody?: boolean;
}

export interface NetworkInspectResult {
  found: boolean;
  networkId: string;
  method?: string;
  url?: string;
  status?: number;
  contentType?: string;
  bodyChars?: number;
  truncated?: boolean;
  inspection?: NetworkJsonInspection;
  textPreview?: string;
  fullData?: unknown;
  error?: string;
}

export interface ReplayObservedGetVariantResult {
  index: number;
  query: Record<string, string | number | boolean>;
  urlPath: string;
  status?: number;
  ok: boolean;
  itemCount?: number;
  sample?: unknown;
  error?: string;
}

export interface ReplayObservedGetResult {
  ok: boolean;
  networkId: string;
  basePath: string;
  completedVariants: number;
  totalVariants: number;
  circuitBroken?: { status: number; atVariantIndex: number };
  variants: ReplayObservedGetVariantResult[];
  mergedCount?: number;
  mergedSample?: unknown;
  fullMerged?: unknown;
}

export interface NetworkSnapshot {
  nativeHttp?: NativeHttpSnapshot;
  nativeHttpError?: string;
  entries: NetworkObservation[];
  total: number;
  shown: number;
}

export function redactStructured(
  value: unknown,
  key = "",
  depth = 0,
  budget = { remaining: 4_000 },
): unknown {
  if (depth > 32) return "[nested value omitted]";
  if (SENSITIVE_PARAMETER.test(key)) return "[redacted]";
  if (budget.remaining <= 0) return "[truncated]";
  budget.remaining -= 1;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (budget.remaining <= 0) {
        out.push("[truncated]");
        break;
      }
      out.push(redactStructured(item, "", depth + 1, budget));
    }
    return out;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      if (budget.remaining <= 0) {
        out._truncated = true;
        break;
      }
      out[childKey] = redactStructured(childValue, childKey, depth + 1, budget);
    }
    return out;
  }
  if (typeof value === "string") {
    const bounded =
      value.length > MAX_SUMMARY_CHARS * 2 ? value.slice(0, MAX_SUMMARY_CHARS * 2) : value;
    return bounded
      .replace(/\b(?:bearer|basic)\s+[a-z\d._~+/-]+=*/giu, "[redacted]")
      .replace(/\beyJ[a-z\d_-]*\.[a-z\d_-]+\.[a-z\d_-]+\b/giu, "[redacted]")
      .replace(
        /(^|[?&;\s,{])([a-z][a-z\d_.-]{0,100})(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^&#;\s,}]+)/giu,
        (match, prefix: string, name: string, separator: string) =>
          SENSITIVE_PARAMETER.test(name) ? `${prefix}${name}${separator}[redacted]` : match,
      );
  }
  return value;
}

export function redactObservationSummary(input: string): string {
  if (input.length > MAX_RESPONSE_BYTES) return "[body exceeds observation budget]";
  try {
    return JSON.stringify(redactStructured(JSON.parse(input))).slice(0, MAX_SUMMARY_CHARS);
  } catch {
    // Partial JSON cannot be safely traversed; never fall back to raw object/array text.
    if (/^\s*[[{]/u.test(input)) return "[incomplete JSON omitted]";
    return String(redactStructured(input)).slice(0, MAX_SUMMARY_CHARS);
  }
}

export function redactNetworkUrl(input: string, base = location.href): string {
  try {
    const url = new URL(input, base);
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_PARAMETER.test(key)) url.searchParams.set(key, "[redacted]");
    }
    const fragment = url.hash.slice(1);
    const fragmentQuery = fragment.indexOf("?");
    const fragmentEquals = fragment.indexOf("=");
    const isBareParameterFragment =
      fragmentEquals > 0 &&
      (fragmentQuery < 0 || fragmentEquals < fragmentQuery) &&
      !fragment.slice(0, fragmentEquals).includes("/");
    if (fragmentQuery >= 0 || isBareParameterFragment) {
      const fragmentPrefix = isBareParameterFragment ? "" : fragment.slice(0, fragmentQuery + 1);
      const fragmentParams = new URLSearchParams(
        isBareParameterFragment ? fragment : fragment.slice(fragmentQuery + 1),
      );
      let fragmentChanged = false;
      for (const key of [...fragmentParams.keys()]) {
        const sensitive = !isBareParameterFragment
          ? SENSITIVE_PARAMETER.test(key)
          : SENSITIVE_FRAGMENT_PARAMETER.test(key);
        if (sensitive) {
          fragmentParams.set(key, "[redacted]");
          fragmentChanged = true;
        }
      }
      if (fragmentChanged) url.hash = `${fragmentPrefix}${fragmentParams.toString()}`;
    }
    url.username = "";
    url.password = "";
    return url.toString().slice(0, 4000);
  } catch {
    return "[invalid-url]";
  }
}

function byteCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function declaredLength(value: string): number | undefined {
  const raw = value.trim();
  return /^\d+$/u.test(raw) ? byteCount(Number(raw)) : undefined;
}
function stringBodyBytes(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes++;
    else if (code <= 0x7ff) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}
function errorName(cause: unknown): string {
  try {
    const name =
      typeof cause === "object" && cause !== null && "name" in cause ? cause.name : undefined;
    if (isNetworkErrorName(name)) return name;
  } catch {
    /* A private/custom name is not diagnostic metadata. */
  }
  return "NetworkError";
}
function metadataOnly(entry: PageNetworkObservation): PageNetworkObservation {
  const { headers: _headers, summary: _summary, note: _note, ...metadata } = entry;
  return metadata;
}

function pageObservation(input: unknown, base: string): PageNetworkObservation | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = input as Record<string, unknown>;
  if (
    typeof value.type !== "string" ||
    !PAGE_ENTRY_TYPES.has(value.type as "fetch") ||
    typeof value.phase !== "string" ||
    typeof value.url !== "string" ||
    typeof value.timestamp !== "number" ||
    !Number.isFinite(value.timestamp) ||
    value.timestamp < 0
  ) {
    return undefined;
  }
  const allowedPhases = new Set(["request", "response", "open", "message", "close", "error"]);
  if (!allowedPhases.has(value.phase)) return undefined;
  const headers = requestHeaders(value.headers);
  const requestBytes = byteCount(value.requestBytes),
    responseBytes = byteCount(value.responseBytes);
  return {
    type: value.type as PageNetworkObservation["type"],
    phase: value.phase as PageNetworkObservation["phase"],
    url: redactNetworkUrl(value.url, base),
    timestamp: value.timestamp,
    ...(typeof value.networkId === "string" ? { networkId: value.networkId.slice(0, 160) } : {}),
    ...(typeof value.bodyChars === "number" &&
    Number.isFinite(value.bodyChars) &&
    value.bodyChars >= 0
      ? { bodyChars: value.bodyChars }
      : {}),
    ...(requestBytes === undefined ? {} : { requestBytes }),
    ...(responseBytes === undefined ? {} : { responseBytes }),
    ...(typeof value.durationMs === "number" &&
    Number.isFinite(value.durationMs) &&
    value.durationMs >= 0
      ? { durationMs: value.durationMs }
      : {}),
    ...(isNetworkErrorName(value.error) ? { error: value.error } : {}),
    ...(typeof value.method === "string"
      ? { method: value.method.slice(0, 20).toUpperCase() }
      : {}),
    ...(headers === undefined ? {} : { headers }),
    ...(typeof value.status === "number" ? { status: value.status } : {}),
    ...(typeof value.contentType === "string"
      ? { contentType: value.contentType.slice(0, 100) }
      : {}),
    ...(typeof value.summary === "string"
      ? { summary: redactObservationSummary(value.summary) }
      : {}),
    ...(value.direction === "in" || value.direction === "out"
      ? { direction: value.direction }
      : {}),
    ...(typeof value.note === "string"
      ? { note: redactObservationSummary(value.note).slice(0, 300) }
      : {}),
  };
}

function entrySize(entry: NetworkObservation): number {
  return JSON.stringify(entry).length;
}

function requestHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const headers: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value).slice(0, 100)) {
    if (typeof raw !== "string") continue;
    headers[name.slice(0, 100)] = SENSITIVE_PARAMETER.test(name)
      ? "[redacted]"
      : redactObservationSummary(raw).slice(0, 500);
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function selectorFor(element: Element): string {
  const document = element.ownerDocument;
  const selectsElement = (selector: string) => {
    try {
      const matches = document.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === element;
    } catch {
      return false;
    }
  };
  const attributeSelector = (name: string, value: string) =>
    `[${name}="${value.replace(/[\\"\n\r\f]/gu, (char) => `\\${char.codePointAt(0)?.toString(16)} `)}"]`;
  const path: string[] = [];
  let current: Element | null = element;
  while (current) {
    for (const [name, value] of [
      ["id", current.id],
      ["data-testid", current.getAttribute("data-testid")],
    ] as const) {
      if (!value) continue;
      const selector = [attributeSelector(name, value), ...path].join(" > ");
      if (selectsElement(selector)) return selector;
    }
    const currentElement: Element = current;
    const parent: Element | null = currentElement.parentElement;
    const siblings = parent
      ? [...parent.children].filter((sibling) => sibling.tagName === currentElement.tagName)
      : [];
    const index = siblings.indexOf(current) + 1;
    const tag = current.tagName.toLowerCase();
    path.unshift(index > 0 ? `${tag}:nth-of-type(${index})` : tag);
    const selector = path.join(" > ");
    if (selectsElement(selector)) return selector;
    current = parent;
  }
  return "";
}

const PRIVATE_FIELD_SELECTOR = 'input,textarea,select,[contenteditable],[role="textbox"]';

function isHiddenForObservation(node: Node, root: Element): boolean {
  for (
    let current: Element | null = node.nodeType === 1 ? (node as Element) : node.parentElement;
    current && current !== root;
    current = current.parentElement
  ) {
    if (
      (current instanceof HTMLElement && current.hidden) ||
      current.hasAttribute("hidden") ||
      current.getAttribute("aria-hidden") === "true" ||
      current.tagName === "STYLE" ||
      current.tagName === "SCRIPT" ||
      current.tagName === "NOSCRIPT" ||
      current.tagName === "TEMPLATE"
    ) {
      return true;
    }
    const inlineStyle = (current as HTMLElement).style;
    if (inlineStyle?.display === "none" || inlineStyle?.visibility === "hidden") {
      return true;
    }
    const computed = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
    if (computed && (computed.display === "none" || computed.visibility === "hidden")) {
      return true;
    }
  }
  return false;
}

function boundedTextContent(element: Element, maxChars = 160): string {
  const doc = element.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function") {
    return (element.textContent ?? "").slice(0, maxChars);
  }
  const walker = doc.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  let out = "";
  let nodes = 0;
  for (
    let node = walker.nextNode();
    node && nodes < 32 && out.length < maxChars;
    node = walker.nextNode()
  ) {
    nodes += 1;
    const raw = node.nodeValue;
    if (!raw || !raw.trim() || isHiddenForObservation(node, element)) continue;
    out += out.length > 0 ? ` ${raw.trim()}` : raw.trim();
  }
  return out.slice(0, maxChars);
}

function renderedText(element: Element): string {
  const form = element.closest(PRIVATE_FIELD_SELECTOR);
  if (form || element.querySelector(PRIVATE_FIELD_SELECTOR)) {
    return (
      element.getAttribute("aria-label") ||
      element.getAttribute("title") ||
      (form ? element.getAttribute("placeholder") : "") ||
      ""
    );
  }
  return boundedTextContent(element, 160);
}

function elementText(element: Element): string {
  if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
    const name = element.getAttribute("name") ?? "";
    const autocomplete = element.getAttribute("autocomplete") ?? "";
    if (SENSITIVE_PARAMETER.test(`${name} ${element.id} ${autocomplete}`)) {
      return "[redacted]";
    }
    return element.getAttribute("aria-label")?.slice(0, 80) ?? "";
  }
  return (renderedText(element).trim() || element.getAttribute("aria-label") || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

interface BufferedObservation {
  order: number;
  entry: NetworkObservation;
  size?: number;
  pageSequence?: number;
}
interface NetworkBarrierResult {
  sequence: number;
  discarded: number;
}
interface NetworkBarrierWaiter {
  direction: "flushed" | "cleared";
  resolve(result: NetworkBarrierResult): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class NetworkObserver {
  private readonly entries: BufferedObservation[] = [];
  private readonly barriers = new Map<string, NetworkBarrierWaiter>();
  private readonly entryListeners = new Set<(entry: NetworkObservation, order: number) => void>();
  private clearedPageSequence = 0;
  private capturedPageSequence = 0;
  private disposed = false;
  private observationOrder = 0;
  private readonly mutationObserver?: MutationObserver;
  private mutationTimer?: ReturnType<typeof setTimeout>;
  private pendingMutations: string[] = [];
  private resourceCutoff = Number.NEGATIVE_INFINITY;
  private lastClickSignature = "";
  private lastClickTime = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly performance: Performance,
    private readonly target: Window = window,
    private readonly document: Document = target.document,
    private readonly nativeHttp?: NativeHttpSource,
    private readonly isPageHookEnabled?: () => boolean,
  ) {
    this.target.addEventListener("message", this.onMessage);
    this.document.addEventListener("click", this.onClick, true);
    if (typeof MutationObserver !== "undefined") {
      this.mutationObserver = new MutationObserver(this.onMutations);
      this.mutationObserver.observe(this.document, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    if (!this.isPageHookEnabled || this.isPageHookEnabled()) {
      this.announceReady();
    }
  }

  private announceReady(): void {
    try {
      this.target.postMessage({ channel: PAGE_OBSERVER_CHANNEL, direction: "ready" }, "*");
    } catch {
      /* The hook can ask again when it becomes available. */
    }
  }

  private requestBarrier(direction: "flush" | "clear"): Promise<NetworkBarrierResult> {
    if (this.disposed) return Promise.reject(new Error("Network observer has been disposed"));
    // The passive MAIN hook follows the upstream top-document scope.
    if (this.target.top && this.target.top !== this.target)
      return Promise.resolve({ sequence: this.clearedPageSequence, discarded: 0 });
    // When the optional MAIN-world fetch/XHR hook is disabled, skip waiting for its barrier
    // and serve native chrome.webRequest HTTP metadata directly with zero page footprint.
    if (this.isPageHookEnabled && !this.isPageHookEnabled()) {
      return Promise.resolve({ sequence: this.clearedPageSequence, discarded: 0 });
    }
    const requestId = crypto.randomUUID();
    return new Promise<NetworkBarrierResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.barriers.delete(requestId);
        reject(new Error(`Network ${direction} acknowledgement timed out`));
      }, NETWORK_BARRIER_TIMEOUT_MS);
      this.barriers.set(requestId, {
        direction: direction === "flush" ? "flushed" : "cleared",
        resolve,
        reject,
        timer,
      });
      try {
        this.target.postMessage({ channel: PAGE_OBSERVER_CHANNEL, direction, requestId }, "*");
      } catch (error) {
        clearTimeout(timer);
        this.barriers.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async read(options: Omit<NetworkSnapshotOptions, "clear"> = {}): Promise<NetworkSnapshot> {
    await this.requestBarrier("flush");
    if (this.disposed) throw new Error("Network observer has been disposed");
    const records = this.mutationObserver?.takeRecords() ?? [];
    if (records.length > 0) this.onMutations(records);
    this.flushMutations();
    const result = this.snapshot(options);
    if (this.nativeHttp && options.type === undefined) {
      try {
        result.nativeHttp = await this.nativeHttp.read(options.limit ?? 30);
      } catch {
        result.nativeHttpError = "Browser HTTP metadata unavailable";
      }
    }
    if (this.disposed) throw new Error("Network observer has been disposed");
    return result;
  }

  async clear(): Promise<{ cleared: number }> {
    if (this.disposed) throw new Error("Network observer has been disposed");
    const records = this.mutationObserver?.takeRecords() ?? [];
    if (records.length > 0) this.onMutations(records);
    this.flushMutations();
    const order = this.observationOrder;
    const resourceCutoff = this.performance.now();
    const oldResources = this.resourceEntries().filter(
      (entry) => entry.startTime + entry.duration <= resourceCutoff,
    ).length;
    const { sequence, discarded } = await this.requestBarrier("clear");
    if (this.disposed) throw new Error("Network observer has been disposed");
    const native = this.nativeHttp ? await this.nativeHttp.clear() : { cleared: 0 };
    this.clearedPageSequence = Math.max(this.clearedPageSequence, sequence);
    this.resourceCutoff = Math.max(this.resourceCutoff, resourceCutoff);
    let removed = 0;
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const row = this.entries[index];
      if (
        row &&
        (row.pageSequence === undefined
          ? row.order <= order
          : row.pageSequence <= this.clearedPageSequence)
      ) {
        this.entries.splice(index, 1);
        removed++;
      }
    }
    return { cleared: oldResources + removed + discarded + native.cleared };
  }

  snapshot(options: NetworkSnapshotOptions & { clear: true }): { cleared: number };
  snapshot(options?: NetworkSnapshotOptions & { clear?: false }): NetworkSnapshot;
  snapshot(options: NetworkSnapshotOptions = {}): NetworkSnapshot | { cleared: number } {
    const resources = this.resourceEntries();
    if (options.clear) {
      const cleared = resources.length + this.entries.length;
      this.entries.length = 0;
      this.pendingMutations.length = 0;
      if (this.mutationTimer !== undefined) clearTimeout(this.mutationTimer);
      delete this.mutationTimer;
      this.resourceCutoff = this.performance.now();
      this.lastClickSignature = "";
      this.lastClickTime = Number.NEGATIVE_INFINITY;
      return { cleared };
    }
    const combined = [...resources, ...this.entries.map(({ entry }) => entry)].sort(
      (left, right) => {
        const timestamp = (entry: NetworkObservation) =>
          "timestamp" in entry
            ? entry.timestamp
            : this.performance.timeOrigin + entry.startTime + entry.duration;
        return timestamp(left) - timestamp(right);
      },
    );
    const urlNeedle = options.urlIncludes?.trim().toLowerCase();
    const methodNeedle = options.method?.trim().toUpperCase();
    const sinceCutoff =
      options.sinceMs !== undefined && options.sinceMs > 0
        ? Date.now() - options.sinceMs
        : undefined;
    const matchesStatusRange = (status: number | undefined): boolean => {
      if (!options.statusRange) return true;
      if (status === undefined) return false;
      if (options.statusRange === "2xx") return status >= 200 && status < 300;
      if (options.statusRange === "3xx") return status >= 300 && status < 400;
      if (options.statusRange === "4xx") return status >= 400 && status < 500;
      if (options.statusRange === "5xx") return status >= 500 && status < 600;
      return status >= 400 && status < 600;
    };
    const filtered = combined.filter((entry) => {
      if (options.type && entry.type !== options.type) return false;
      if (urlNeedle) {
        if (!("url" in entry) || !entry.url.toLowerCase().includes(urlNeedle)) return false;
      }
      if (methodNeedle) {
        if (!("method" in entry) || (entry.method ?? "").toUpperCase() !== methodNeedle) {
          return false;
        }
      }
      if (options.statusRange) {
        const status = "status" in entry ? entry.status : undefined;
        if (!matchesStatusRange(status)) return false;
      }
      if (sinceCutoff !== undefined) {
        const ts =
          "timestamp" in entry
            ? entry.timestamp
            : this.performance.timeOrigin + entry.startTime + entry.duration;
        if (ts < sinceCutoff) return false;
      }
      if (options.hasJsonBody) {
        if (entry.type !== "fetch" && entry.type !== "xhr") return false;
        if (tryParseJsonPayload(entry.summary) === undefined) return false;
      }
      return true;
    });
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const entries = filtered.slice(-limit);
    return { entries, total: combined.length, shown: entries.length };
  }

  private findObservedHttpEntry(networkId: string): PageNetworkObservation | undefined {
    let fallback: PageNetworkObservation | undefined;
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const row = this.entries[index];
      if (!row) continue;
      const entry = row.entry;
      if (entry.type !== "fetch" && entry.type !== "xhr") continue;
      const effectiveId = entry.networkId ?? `obs-${row.order}`;
      if (effectiveId !== networkId) continue;
      if (entry.phase === "response") return entry;
      if (!fallback) fallback = entry;
    }
    return fallback;
  }

  async inspect(options: {
    networkId: string;
    jsonPath?: string | undefined;
    fields?: readonly string[] | undefined;
    sampleLimit?: number | undefined;
    includeFullProjected?: boolean | undefined;
  }): Promise<NetworkInspectResult> {
    await this.requestBarrier("flush");
    if (this.disposed) throw new Error("Network observer has been disposed");
    const entry = this.findObservedHttpEntry(options.networkId);
    if (!entry) {
      return {
        found: false,
        networkId: options.networkId,
        error: "未在当前文档的网络日志中找到该 networkId",
      };
    }
    const parsed = tryParseJsonPayload(entry.summary);
    const truncated =
      entry.bodyChars !== undefined &&
      entry.summary !== undefined &&
      entry.bodyChars > entry.summary.length;
    if (parsed === undefined) {
      return {
        found: true,
        networkId: options.networkId,
        ...(entry.method ? { method: entry.method } : {}),
        url: entry.url,
        ...(entry.status !== undefined ? { status: entry.status } : {}),
        ...(entry.contentType ? { contentType: entry.contentType } : {}),
        ...(entry.bodyChars !== undefined ? { bodyChars: entry.bodyChars } : {}),
        truncated,
        ...(entry.summary ? { textPreview: entry.summary.slice(0, 1_500) } : {}),
      };
    }
    const { inspection, projectedData } = inspectJsonPayload(parsed, {
      jsonPath: options.jsonPath,
      fields: options.fields,
      sampleLimit: options.sampleLimit,
    });
    return {
      found: true,
      networkId: options.networkId,
      ...(entry.method ? { method: entry.method } : {}),
      url: entry.url,
      ...(entry.status !== undefined ? { status: entry.status } : {}),
      ...(entry.contentType ? { contentType: entry.contentType } : {}),
      ...(entry.bodyChars !== undefined ? { bodyChars: entry.bodyChars } : {}),
      truncated,
      inspection,
      ...(options.includeFullProjected ? { fullData: projectedData } : {}),
    };
  }

  summarizeObservedJsonApis(limit = 5): ObservedJsonApiSummary[] {
    const dedup = new Map<string, ObservedJsonApiSummary>();
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const row = this.entries[index];
      if (!row) continue;
      const entry = row.entry;
      if (entry.type !== "fetch" && entry.type !== "xhr") continue;
      const withId: PageNetworkObservation = entry.networkId
        ? entry
        : { ...entry, networkId: `obs-${row.order}` };
      const summary = summarizeObservedJsonApi(withId);
      if (!summary) continue;
      let dedupKey = `${summary.method} ${summary.path}`;
      try {
        const parsed = new URL(entry.url);
        dedupKey = `${summary.method} ${parsed.origin}${parsed.pathname}`;
      } catch {
        /* Keep compact path key */
      }
      if (!dedup.has(dedupKey)) {
        dedup.set(dedupKey, summary);
        if (dedup.size >= limit) break;
      }
    }
    return [...dedup.values()];
  }

  async replayObservedGet(
    options: {
      networkId: string;
      queryVariants: ReadonlyArray<Record<string, string | number | boolean>>;
      jsonPath?: string | undefined;
      fields?: readonly string[] | undefined;
      maxConcurrency?: number | undefined;
      includeFullMerged?: boolean | undefined;
    },
    signal?: AbortSignal,
  ): Promise<ReplayObservedGetResult> {
    await this.requestBarrier("flush");
    if (this.disposed) throw new Error("Network observer has been disposed");
    const observed = this.findObservedHttpEntry(options.networkId);
    if (!observed) {
      throw new NetworkReplayError(
        "NOT_FOUND",
        `未在当前文档捕获到 networkId=${options.networkId}，请先调用 network_log 确认后再复用`,
      );
    }
    const method = observed.method?.toUpperCase();
    if (method !== "GET") {
      throw new NetworkReplayError(
        "PERMISSION_DENIED",
        method === undefined
          ? "无法确认该请求的 HTTP 方法为只读 GET（含自定义 fetch init），拒绝自动复用"
          : `仅允许只读复用 GET 请求，目标请求方法为 ${method}`,
      );
    }
    let baseUrl: URL;
    let currentOrigin: string;
    try {
      const currentHref = this.document.location?.href ?? this.target.location.href;
      currentOrigin = new URL(currentHref).origin;
      baseUrl = new URL(observed.url, currentHref);
    } catch {
      throw new NetworkReplayError("PERMISSION_DENIED", "目标接口 URL 无效，无法安全复用");
    }
    if (baseUrl.origin !== currentOrigin) {
      throw new NetworkReplayError(
        "PERMISSION_DENIED",
        `拒绝跨域复用（目标 ${baseUrl.origin} 与当前页 ${currentOrigin} 不同源）`,
      );
    }
    for (const [k, v] of baseUrl.searchParams.entries()) {
      if (v === "[redacted]") {
        throw new NetworkReplayError(
          "PERMISSION_DENIED",
          `已捕获 URL 的敏感查询参数 ${k} 已脱敏，为保护凭据安全不支持直接复用`,
        );
      }
    }

    const totalVariants = Math.min(options.queryVariants.length, 10);
    const concurrency = Math.min(Math.max(options.maxConcurrency ?? 2, 1), 3);
    const variantResults: ReplayObservedGetVariantResult[] = [];
    const mergedItems: unknown[] = [];
    let hasArrayPayload = false;
    let circuitBroken: { status: number; atVariantIndex: number } | undefined;

    const runVariant = async (variantIndex: number): Promise<void> => {
      if (circuitBroken || signal?.aborted) return;
      const query = options.queryVariants[variantIndex] ?? {};
      const nextUrl = new URL(baseUrl.toString());
      for (const [key, val] of Object.entries(query)) {
        nextUrl.searchParams.set(key, String(val));
      }
      // Re-verify locked origin + pathname invariant
      if (nextUrl.origin !== baseUrl.origin || nextUrl.pathname !== baseUrl.pathname) {
        throw new NetworkReplayError("PERMISSION_DENIED", "查询参数变更不得改变接口 host 或 path");
      }
      const urlPath = compactApiPath(nextUrl.toString());
      try {
        const response = await this.target.fetch(nextUrl.toString(), {
          method: "GET",
          credentials: "include",
          headers: {
            Accept: "application/json, text/plain, */*",
            "X-Requested-With": "XMLHttpRequest",
          },
          ...(signal ? { signal } : {}),
        });
        const status = response.status;
        if (status === 401 || status === 403 || status === 429) {
          circuitBroken = { status, atVariantIndex: variantIndex };
          variantResults.push({
            index: variantIndex,
            query,
            urlPath,
            status,
            ok: false,
            error: `触发保护熔断（HTTP ${status}），已停止后续分页请求`,
          });
          return;
        }
        const rawText = await response.text();
        if (rawText.length > 1_000_000) {
          variantResults.push({
            index: variantIndex,
            query,
            urlPath,
            status,
            ok: false,
            error: "单页响应体超过 1MB 安全上限",
          });
          return;
        }
        const parsed = tryParseJsonPayload(rawText);
        if (parsed === undefined) {
          variantResults.push({
            index: variantIndex,
            query,
            urlPath,
            status,
            ok: response.ok,
            error: "响应体不是有效 JSON",
          });
          return;
        }
        const redacted = redactStructured(parsed, "", 0, { remaining: 20_000 });
        const extracted = resolveJsonPath(redacted, options.jsonPath);
        const projected = projectFields(extracted, options.fields);
        if (Array.isArray(projected)) {
          hasArrayPayload = true;
          mergedItems.push(...projected);
          variantResults.push({
            index: variantIndex,
            query,
            urlPath,
            status,
            ok: response.ok,
            itemCount: projected.length,
            sample: projected.slice(0, 2),
          });
        } else {
          mergedItems.push(projected);
          variantResults.push({
            index: variantIndex,
            query,
            urlPath,
            status,
            ok: response.ok,
            sample: projected,
          });
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        variantResults.push({
          index: variantIndex,
          query,
          urlPath,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    for (let offset = 0; offset < totalVariants; offset += concurrency) {
      if (circuitBroken || signal?.aborted) break;
      const batchIndices: number[] = [];
      for (let i = offset; i < Math.min(offset + concurrency, totalVariants); i += 1) {
        batchIndices.push(i);
      }
      await Promise.all(batchIndices.map((idx) => runVariant(idx)));
      if (!circuitBroken && offset + concurrency < totalVariants && !signal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }

    variantResults.sort((a, b) => a.index - b.index);
    const completedVariants = variantResults.filter((v) => v.ok).length;
    return {
      ok: !circuitBroken && completedVariants > 0,
      networkId: options.networkId,
      basePath: `${baseUrl.pathname}`,
      completedVariants,
      totalVariants,
      ...(circuitBroken ? { circuitBroken } : {}),
      variants: variantResults,
      ...(hasArrayPayload
        ? {
            mergedCount: mergedItems.length,
            mergedSample: mergedItems.slice(0, 5),
          }
        : {}),
      ...(options.includeFullMerged ? { fullMerged: mergedItems } : {}),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.observationSink = undefined;
    for (const barrier of this.barriers.values()) {
      clearTimeout(barrier.timer);
      barrier.reject(new Error("Network observer has been disposed"));
    }
    this.barriers.clear();
    this.entryListeners.clear();
    this.target.removeEventListener("message", this.onMessage);
    this.document.removeEventListener("click", this.onClick, true);
    this.mutationObserver?.disconnect();
    if (this.mutationTimer) clearTimeout(this.mutationTimer);
    this.pendingMutations.length = 0;
  }

  private resourceEntries(): ResourceObservation[] {
    return this.performance
      .getEntriesByType("resource")
      .filter((entry) => entry.startTime + entry.duration > this.resourceCutoff)
      .slice(-200)
      .map((entry) => {
        const resource = entry as PerformanceResourceTiming;
        const status = "responseStatus" in resource ? resource.responseStatus : undefined;
        return {
          type: "resource" as const,
          url: redactNetworkUrl(resource.name),
          initiatorType: resource.initiatorType || "other",
          startTime: Math.round(resource.startTime),
          duration: Math.round(resource.duration),
          transferSize: Number.isFinite(resource.transferSize) ? resource.transferSize : 0,
          ...(typeof status === "number" && status > 0 ? { status } : {}),
        };
      });
  }

  private notify(entry: NetworkObservation, pageSequence?: number): void {
    if (this.disposed || (pageSequence !== undefined && pageSequence <= this.capturedPageSequence))
      return;
    if (pageSequence !== undefined) this.capturedPageSequence = pageSequence;
    try {
      this.observationSink?.(entry);
    } catch {
      /* Recording cannot change observation or traffic. */
    }
  }
  private totalBufferChars = 0;

  cursor(): number {
    return this.observationOrder;
  }

  entriesSince(
    sinceOrder: number,
    options?: { types?: readonly NetworkObservationType[]; limit?: number },
  ): NetworkObservation[] {
    const allowedTypes = options?.types ? new Set(options.types) : undefined;
    const matched: NetworkObservation[] = [];
    for (const item of this.entries) {
      if (item.order <= sinceOrder) continue;
      if (allowedTypes && !allowedTypes.has(item.entry.type)) continue;
      matched.push(item.entry);
    }
    if (options?.limit !== undefined && options.limit > 0 && matched.length > options.limit) {
      return matched.slice(-options.limit);
    }
    return matched;
  }

  subscribe(listener: (entry: NetworkObservation, order: number) => void): () => void {
    this.entryListeners.add(listener);
    return () => {
      this.entryListeners.delete(listener);
    };
  }

  async waitForNetworkMatch(options: {
    sinceOrder: number;
    urlIncludes?: string | undefined;
    method?: string | undefined;
    statusMin?: number | undefined;
    statusMax?: number | undefined;
    timeoutMs: number;
    signal?: AbortSignal | undefined;
  }): Promise<{ matched: boolean; entry?: PageNetworkObservation; elapsedMs: number }> {
    const started = Date.now();
    const urlNeedle = options.urlIncludes?.trim().toLowerCase();
    const methodNeedle = options.method?.trim().toUpperCase();
    const matchesEntry = (entry: NetworkObservation): entry is PageNetworkObservation => {
      if (entry.type !== "fetch" && entry.type !== "xhr") return false;
      if (entry.phase !== "response" && entry.phase !== "error") return false;
      if (urlNeedle && !entry.url.toLowerCase().includes(urlNeedle)) return false;
      if (methodNeedle) {
        if (entry.method !== undefined) {
          if (entry.method.toUpperCase() !== methodNeedle) return false;
        } else if (!urlNeedle || methodNeedle === "GET") {
          // Proxy-safe fetch(url, init) leaves method undefined while bare fetch(url) sets method="GET".
          return false;
        }
      }
      if (options.statusMin !== undefined) {
        if (entry.status === undefined || entry.status < options.statusMin) return false;
      }
      if (options.statusMax !== undefined) {
        if (entry.status === undefined || entry.status > options.statusMax) return false;
      }
      return true;
    };

    const existing = this.entriesSince(options.sinceOrder, { types: ["fetch", "xhr"] }).find(
      matchesEntry,
    );
    if (existing) {
      return { matched: true, entry: existing, elapsedMs: 0 };
    }
    if (options.timeoutMs <= 0 || this.disposed || options.signal?.aborted) {
      return { matched: false, elapsedMs: Date.now() - started };
    }

    return await new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: (() => void) | undefined;
      const finish = (matched: boolean, entry?: PageNetworkObservation) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        unsubscribe?.();
        options.signal?.removeEventListener("abort", onAbort);
        resolve({
          matched,
          ...(entry ? { entry } : {}),
          elapsedMs: Date.now() - started,
        });
      };
      const onAbort = () => finish(false);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      unsubscribe = this.subscribe((entry, order) => {
        if (order <= options.sinceOrder) return;
        if (matchesEntry(entry)) finish(true, entry);
      });
      timer = setTimeout(() => finish(false), options.timeoutMs);
    });
  }

  private push(entry: NetworkObservation, pageSequence?: number, capture = true): void {
    if (capture) this.notify(entry, pageSequence);
    const size = entrySize(entry);
    const order = ++this.observationOrder;
    this.entries.push({
      entry,
      order,
      size,
      ...(pageSequence === undefined ? {} : { pageSequence }),
    });
    for (const listener of this.entryListeners) {
      try {
        listener(entry, order);
      } catch {
        /* Listener failure must never disrupt network capture. */
      }
    }
    this.totalBufferChars += size;
    while (
      this.entries.length > MAX_ENTRIES ||
      (this.totalBufferChars > MAX_BUFFER_CHARS && this.entries.length > 20)
    ) {
      const removed = this.entries.shift();
      if (removed)
        this.totalBufferChars = Math.max(
          0,
          this.totalBufferChars - (removed.size ?? entrySize(removed.entry)),
        );
    }
  }

  private observationSink: ((entry: NetworkObservation) => void) | undefined;
  observe(sink: ((entry: NetworkObservation) => void) | undefined): void {
    this.observationSink = sink;
  }
  private readonly onMessage = (event: MessageEvent<unknown>): void => {
    if (this.disposed) return;
    if (event.source !== null && event.source !== this.target) return;
    if (event.origin !== this.target.location.origin) return;
    if (!event.data || typeof event.data !== "object") return;
    const message = event.data as Record<string, unknown>;
    if (message.channel !== PAGE_OBSERVER_CHANNEL) return;
    if (message.direction === "ready-request") {
      this.announceReady();
      return;
    }
    if (
      (message.direction === "flushed" || message.direction === "cleared") &&
      typeof message.requestId === "string"
    ) {
      const barrier = this.barriers.get(message.requestId);
      if (!barrier || barrier.direction !== message.direction) return;
      if (message.ok !== true) {
        clearTimeout(barrier.timer);
        this.barriers.delete(message.requestId);
        barrier.reject(new Error("Network observations could not be delivered"));
        return;
      }
      if (
        typeof message.sequence !== "number" ||
        !Number.isSafeInteger(message.sequence) ||
        message.sequence < 0
      )
        return;
      clearTimeout(barrier.timer);
      this.barriers.delete(message.requestId);
      barrier.resolve({
        sequence: message.sequence,
        discarded:
          typeof message.discarded === "number" &&
          Number.isSafeInteger(message.discarded) &&
          message.discarded >= 0
            ? message.discarded
            : 0,
      });
      return;
    }
    if (
      (message.direction !== "observation" && message.direction !== "network-status") ||
      typeof message.sequence !== "number" ||
      !Number.isSafeInteger(message.sequence) ||
      message.sequence <= 0
    )
      return;
    const entry = pageObservation(message.entry, this.target.location.href);
    if (!entry) return;
    if (message.direction === "network-status") {
      this.notify(metadataOnly(entry), message.sequence);
    } else if (message.sequence > this.clearedPageSequence) {
      this.push(entry, message.sequence, message.capture !== false);
    }
  };

  private readonly onClick = (event: MouseEvent): void => {
    if (
      !event.isTrusted ||
      event.target === null ||
      !("closest" in event.target) ||
      typeof event.target.closest !== "function"
    ) {
      return;
    }
    const eventTarget = event.target as Element;
    const element =
      eventTarget.closest(
        "a,button,input,textarea,select,summary,label,[role],[onclick],[contenteditable]",
      ) ?? eventTarget;
    if (
      element.closest(
        "[data-duoflow-root], .wa-root, #webassist-root, [data-duoflow-pointer-root], [data-duoflow-hook-approval]",
      )
    )
      return;
    const text = elementText(element);
    const signature = `${element.id}|${element.tagName}|${text}|${typeof element.className === "string" ? element.className : ""}`;
    const now = Date.now();
    if (signature === this.lastClickSignature && now - this.lastClickTime < 500) return;
    this.lastClickSignature = signature;
    this.lastClickTime = now;
    this.push({
      type: "click",
      tag: element.tagName.toLowerCase(),
      text,
      id: element.id.slice(0, 200),
      className: typeof element.className === "string" ? element.className.slice(0, 200) : "",
      selector: selectorFor(element),
      timestamp: now,
    });
  };

  private flushMutations(): void {
    if (this.mutationTimer !== undefined) clearTimeout(this.mutationTimer);
    delete this.mutationTimer;
    const summary = this.pendingMutations.splice(0).join("；");
    if (summary) this.push({ type: "dom", summary, timestamp: Date.now() });
  }

  private readonly onMutations = (mutations: MutationRecord[]): void => {
    const previousLength = this.pendingMutations.length;
    for (const mutation of mutations) {
      if (this.pendingMutations.length >= 5) break;
      const host =
        mutation.target.nodeType === 1
          ? (mutation.target as Element)
          : mutation.target.parentElement;
      if (!host || !this.document.body?.contains(host)) continue;
      if (host.closest(PRIVATE_FIELD_SELECTOR)) continue;
      if (
        host.closest(
          "[data-duoflow-root], .wa-root, #webassist-root, [data-duoflow-pointer-root], [data-duoflow-hook-approval]",
        )
      )
        continue;
      if (mutation.type === "characterData") {
        const text = (mutation.target.nodeValue ?? "").replace(/\s+/g, " ").trim();
        if (text) {
          this.pendingMutations.push(
            `文本变化：${redactObservationSummary(text).replace(/\s+/gu, " ").slice(0, 80)}`,
          );
        }
      } else {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== 1 || this.pendingMutations.length >= 5) continue;
          const element = node as Element;
          if (
            element.matches(
              "[data-duoflow-root], .wa-root, #webassist-root, [data-duoflow-pointer-root], [data-duoflow-hook-approval]",
            )
          )
            continue;
          const text = redactObservationSummary(
            renderedText(element).replace(/\s+/gu, " ").trim(),
          ).slice(0, 50);
          this.pendingMutations.push(
            `新增 <${element.tagName.toLowerCase()}>${text ? ` ${text}` : ""}`,
          );
        }
        for (const node of mutation.removedNodes) {
          if (node.nodeType !== 1 || this.pendingMutations.length >= 5) continue;
          const element = node as Element;
          if (
            element.matches(
              "[data-duoflow-root], .wa-root, #webassist-root, [data-duoflow-pointer-root], [data-duoflow-hook-approval]",
            )
          )
            continue;
          this.pendingMutations.push(`移除 <${element.tagName.toLowerCase()}>`);
        }
      }
    }
    if (this.pendingMutations.length === previousLength) return;
    if (this.mutationTimer !== undefined) clearTimeout(this.mutationTimer);
    this.mutationTimer = setTimeout(() => this.flushMutations(), 300);
  };
}

interface MetadataValue {
  value?: unknown;
  unavailable: boolean;
}
function nativeAccessor(prototype: object, key: string): (() => unknown) | undefined {
  let owner: object | null = prototype;
  const seen = new Set<object>();
  while (owner && seen.size < 32 && !seen.has(owner)) {
    seen.add(owner);
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor) return descriptor.get;
    owner = Object.getPrototypeOf(owner);
  }
  return undefined;
}
const requestGetters = (() => {
  try {
    if (typeof Request === "undefined") return {};
    return {
      url: nativeAccessor(Request.prototype, "url"),
      method: nativeAccessor(Request.prototype, "method"),
      headers: nativeAccessor(Request.prototype, "headers"),
    };
  } catch {
    return {};
  }
})();
const urlHrefGetter = (() => {
  try {
    return nativeAccessor(URL.prototype, "href");
  } catch {
    return undefined;
  }
})();
const headersForEach = (() => {
  try {
    return Headers.prototype.forEach;
  } catch {
    return undefined;
  }
})();

function metadataProperty(input: unknown, nativeGetter?: () => unknown): MetadataValue {
  if (input === null || (typeof input !== "object" && typeof input !== "function"))
    return { unavailable: false };
  if (nativeGetter) {
    try {
      return { value: Reflect.apply(nativeGetter, input, []), unavailable: false };
    } catch {
      /* This is not a native object of the expected type. */
    }
  }
  // Unknown objects include Proxies. Descriptor/prototype inspection itself executes traps.
  // Browser-owned HTTP details are collected independently by chrome.webRequest.
  return { unavailable: true };
}
function metadataString(value: unknown): string | undefined {
  if (
    value === null ||
    ["string", "number", "boolean", "bigint", "undefined"].includes(typeof value)
  )
    return String(value);
  return undefined;
}
function requestUrl(input: RequestInfo | URL): string | undefined {
  if (typeof input === "string") return input;
  const url = metadataProperty(input, requestGetters.url);
  if (typeof url.value === "string") return url.value;
  const href = metadataProperty(input, urlHrefGetter);
  return typeof href.value === "string" ? href.value : undefined;
}

function requestSummary(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return redactObservationSummary(body);
  return "[body metadata unavailable]";
}

function safeRequestHeaders(value: unknown): {
  headers?: Record<string, string>;
  unavailable: boolean;
} {
  if (value === undefined) return { unavailable: false };
  if (headersForEach) {
    try {
      const headers: Record<string, string> = {};
      Reflect.apply(headersForEach, value, [
        (item: string, name: string) => {
          if (Object.keys(headers).length < 100)
            headers[name.slice(0, 100)] = SENSITIVE_PARAMETER.test(name)
              ? "[redacted]"
              : redactObservationSummary(item).slice(0, 500);
        },
      ]);
      return { headers, unavailable: false };
    } catch {
      /* Not a native Headers object; do not inspect it. */
    }
  }
  return { unavailable: true };
}

const installedPageObservers = new WeakMap<Window, { dispose(): void; retryInstall(): void }>();

function isNetworkUrl(input: string, base: string): boolean {
  try {
    return /^(?:https?|wss?):$/iu.test(new URL(input, base).protocol);
  } catch {
    return false;
  }
}

const responseAccessors = (() => {
  try {
    return {
      status: nativeAccessor(Response.prototype, "status"),
      headers: nativeAccessor(Response.prototype, "headers"),
      body: nativeAccessor(Response.prototype, "body"),
    };
  } catch {
    return {};
  }
})();
const responseClone = typeof Response === "undefined" ? undefined : Response.prototype.clone;
const headerGet = typeof Headers === "undefined" ? undefined : Headers.prototype.get;
const streamGetReader =
  typeof ReadableStream === "undefined" ? undefined : ReadableStream.prototype.getReader;
const readerRead =
  typeof ReadableStreamDefaultReader === "undefined"
    ? undefined
    : ReadableStreamDefaultReader.prototype.read;
const readerCancel =
  typeof ReadableStreamDefaultReader === "undefined"
    ? undefined
    : ReadableStreamDefaultReader.prototype.cancel;
const readerRelease =
  typeof ReadableStreamDefaultReader === "undefined"
    ? undefined
    : ReadableStreamDefaultReader.prototype.releaseLock;
function responseStatus(response: Response): number | undefined {
  try {
    return responseAccessors.status
      ? (Reflect.apply(responseAccessors.status, response, []) as number)
      : undefined;
  } catch {
    return undefined;
  }
}
function responseHeader(response: Response, name: string): string {
  try {
    if (!responseAccessors.headers || !headerGet) return "";
    const headers = Reflect.apply(responseAccessors.headers, response, []);
    return Reflect.apply(headerGet, headers, [name]) ?? "";
  } catch {
    return "";
  }
}

// A diagnostic clone must stay alive while its original remains owned by the caller.
// In Node 22, Undici's clone finalizer can otherwise cancel the original tee branch.
// Weak keys release both when the caller releases the original; never sample one twice.
const diagnosticResponseClones = new WeakMap<Response, Response>();

async function sampleResponse(
  response: Response,
  signal: AbortSignal,
): Promise<{ summary?: string; note?: string }> {
  const contentType = responseHeader(response, "content-type");
  if (/event-stream/iu.test(contentType)) return { note: "event-stream body not sampled" };
  const length = Number.parseInt(responseHeader(response, "content-length") || "-1", 10);
  if (length > MAX_RESPONSE_BYTES) return { note: "response exceeds 5 MiB; body not sampled" };
  if (
    responseStatus(response) === undefined ||
    !responseClone ||
    !responseAccessors.body ||
    !streamGetReader ||
    !readerRead ||
    !readerCancel ||
    !readerRelease
  )
    return { note: "response metadata unavailable" };
  if (diagnosticResponseClones.has(response)) return { note: "response already sampled" };
  const clone = Reflect.apply(responseClone, response, []) as Response;
  diagnosticResponseClones.set(response, clone);
  const body = Reflect.apply(
    responseAccessors.body,
    clone,
    [],
  ) as ReadableStream<Uint8Array> | null;
  if (!body) return { summary: "" };
  const reader = Reflect.apply(
    streamGetReader,
    body,
    [],
  ) as ReadableStreamDefaultReader<Uint8Array>;
  const cancel = () => {
    void (Reflect.apply(readerCancel, reader, []) as Promise<void>).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    signal.throwIfAborted();
    while (true) {
      const { value, done } = await (Reflect.apply(readerRead, reader, []) as Promise<
        ReadableStreamReadResult<Uint8Array>
      >);
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) return { note: "response exceeds 5 MiB; body not sampled" };
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { summary: redactObservationSummary(new TextDecoder().decode(bytes)) };
  } catch {
    return { note: signal.aborted ? "response sampling stopped" : "response body unavailable" };
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    Reflect.apply(readerRelease, reader, []);
  }
}

export function installPageNetworkObserver(target: Window = window): { dispose(): void } {
  const installed = installedPageObservers.get(target);
  if (installed) {
    installed.retryInstall();
    return installed;
  }
  const page = target as Window & typeof globalThis;
  let networkSequence = 0;
  const networkPrefix = Math.random().toString(36).slice(2);
  const networkId = () => `net_${networkPrefix}_${++networkSequence}`;
  const samples = new Set<AbortController>();
  const activeXhrCleanups = new Set<() => void>();
  const restores: Array<() => void> = [];
  const pendingInstalls = new Set<() => boolean>();
  const pendingGroups = new Set<() => boolean>();
  let disposed = false;
  let installing = false;
  const retryInstall = () => {
    if (disposed || installing) return;
    installing = true;
    // New failed slots wait for the next handshake, rather than retrying without a changed premise.
    const attempts = [...pendingInstalls];
    try {
      for (const group of [...pendingGroups]) {
        try {
          if (group()) pendingGroups.delete(group);
        } catch {
          /* A temporarily unreadable API remains pending. */
        }
      }
      for (const attempt of attempts) if (attempt()) pendingInstalls.delete(attempt);
    } finally {
      installing = false;
    }
  };
  let ready = false;
  const queue: Array<{
    entry: PageNetworkObservation;
    sequence: number;
    direction: "observation" | "network-status";
    capture: boolean;
  }> = [];
  let sequence = 0;
  let queuedChars = 0;
  const flush = () => {
    if (!ready || disposed) return;
    while (queue.length > 0) {
      const row = queue[0];
      if (!row) break;
      const { entry, sequence, direction, capture } = row;
      try {
        target.postMessage(
          { channel: PAGE_OBSERVER_CHANNEL, direction, capture, entry, sequence },
          "*",
        );
      } catch {
        ready = false;
        return;
      }
      queue.shift();
      queuedChars -= entrySize(entry);
    }
  };
  const onReady = (event: MessageEvent<unknown>) => {
    if (event.source !== null && event.source !== target) return;
    if (event.origin !== target.location.origin) return;
    const message = event.data;
    if (
      !message ||
      typeof message !== "object" ||
      !("channel" in message) ||
      message.channel !== PAGE_OBSERVER_CHANNEL ||
      !("direction" in message)
    )
      return;
    if (message.direction === "ready") {
      retryInstall();
      ready = true;
      flush();
      return;
    }
    if (
      (message.direction !== "flush" && message.direction !== "clear") ||
      !("requestId" in message) ||
      typeof message.requestId !== "string" ||
      message.requestId.length === 0 ||
      message.requestId.length > 256
    )
      return;
    let discarded = 0;
    if (message.direction === "clear") {
      for (let index = queue.length - 1; index >= 0; index--) {
        const row = queue[index];
        if (row?.direction !== "observation") continue;
        discarded++;
        if (row.capture) {
          row.entry = metadataOnly(row.entry);
          row.direction = "network-status";
        } else queue.splice(index, 1);
      }
      queuedChars = queue.reduce((size, row) => size + entrySize(row.entry), 0);
    }
    ready = true;
    flush();
    try {
      target.postMessage(
        {
          channel: PAGE_OBSERVER_CHANNEL,
          direction: message.direction === "clear" ? "cleared" : "flushed",
          requestId: message.requestId,
          sequence,
          discarded,
          ok: queue.length === 0,
        },
        "*",
      );
    } catch {
      /* The observer's bounded deadline reports a missing acknowledgement. */
    }
  };
  target.addEventListener("message", onReady);
  const post = (
    entry: PageNetworkObservation,
    options: { capture?: boolean; history?: boolean } = {},
  ) => {
    if (disposed || !isNetworkUrl(entry.url, target.location.href)) return;
    try {
      const safe = { ...entry, url: redactNetworkUrl(entry.url, target.location.href) };
      sequence++;
      queue.push({
        entry: options.history === false ? metadataOnly(safe) : safe,
        sequence,
        direction: options.history === false ? "network-status" : "observation",
        capture: options.capture !== false,
      });
      queuedChars += entrySize(safe);
      while (queue.length > MAX_ENTRIES || (queuedChars > MAX_BUFFER_CHARS && queue.length > 20)) {
        const removed = queue.shift();
        if (removed) queuedChars -= entrySize(removed.entry);
      }
      flush();
    } catch {
      /* Observation must not alter page traffic. */
    }
  };
  const observeResponse = (
    response: Response,
    metadata: { url: string; method?: string; networkId: string; startedAt: number },
  ) => {
    const { startedAt, ...identity } = metadata;
    const timestamp = Date.now();
    const responseBytes = declaredLength(responseHeader(response, "content-length"));
    const status = responseStatus(response);
    const entry = {
      type: "fetch" as const,
      phase: "response" as const,
      ...identity,
      ...(status === undefined ? {} : { status }),
      contentType: responseHeader(response, "content-type"),
      timestamp,
      durationMs: Math.max(0, timestamp - startedAt),
      ...(responseBytes === undefined ? {} : { responseBytes }),
    };
    post(entry, { history: false });
    if (samples.size >= MAX_ACTIVE_SAMPLES) {
      post({ ...entry, note: "response sampling concurrency limit" }, { capture: false });
      return;
    }
    const controller = new AbortController();
    samples.add(controller);
    const timer = setTimeout(() => controller.abort(), SAMPLE_TIMEOUT_MS);
    void sampleResponse(response, controller.signal)
      .then((result) => post({ ...entry, ...result }, { capture: false }))
      .catch(() => post({ ...entry, note: "response body unavailable" }, { capture: false }))
      .finally(() => {
        clearTimeout(timer);
        samples.delete(controller);
      });
  };
  const install = (owner: object, name: string, observed: unknown, originalValue: unknown) => {
    let descriptor: PropertyDescriptor | undefined;
    let descriptorRead = false;
    const attempt = () => {
      if (disposed) return true;
      let setterAttempted = false;
      let throughSetter = false;
      const restoreSetter = () => {
        if (!throughSetter || !descriptor) return;
        const current = Object.getOwnPropertyDescriptor(owner, name);
        if (current?.get !== descriptor.get || current?.set !== descriptor.set) return;
        Reflect.set(owner, name, originalValue);
      };
      try {
        const current = Object.getOwnPropertyDescriptor(owner, name);
        if (Reflect.get(owner, name) !== originalValue) return true;
        if (!descriptorRead) {
          descriptor = current;
          descriptorRead = true;
        }
        // A retry may fill an unchanged failed slot; it cannot overwrite a later host replacement.
        if (
          current?.get !== descriptor?.get ||
          current?.set !== descriptor?.set ||
          current?.configurable !== descriptor?.configurable ||
          current?.enumerable !== descriptor?.enumerable ||
          current?.writable !== descriptor?.writable
        )
          return true;
        throughSetter = Boolean(
          descriptor && !("value" in descriptor) && typeof descriptor.set === "function",
        );
        if (throughSetter) {
          if (Reflect.get(owner, name) !== originalValue) return true;
          setterAttempted = true;
          if (!Reflect.set(owner, name, observed) || Reflect.get(owner, name) !== observed) {
            restoreSetter();
            return false;
          }
        } else {
          Object.defineProperty(owner, name, {
            ...(descriptor && "value" in descriptor
              ? descriptor
              : { configurable: true, enumerable: descriptor?.enumerable ?? true, writable: true }),
            value: observed,
          });
        }
      } catch {
        if (setterAttempted) {
          try {
            restoreSetter();
          } catch {
            /* Host rollback may also fail. */
          }
        }
        return false;
      }
      const originalDescriptor = descriptor;
      restores.push(() => {
        try {
          if (Reflect.get(owner, name) !== observed) return;
          if (throughSetter) restoreSetter();
          else if (originalDescriptor) Object.defineProperty(owner, name, originalDescriptor);
          else Reflect.deleteProperty(owner, name);
        } catch {
          /* A host may freeze or replace the API after installation. */
        }
      });
      return true;
    };
    if (!attempt()) pendingInstalls.add(attempt);
  };
  const installFetch = () => {
    const originalFetch = page.fetch;
    if (typeof originalFetch === "function") {
      const observedFetch = async function (
        this: unknown,
        ...args: Parameters<typeof fetch>
      ): Promise<Response> {
        const startedAt = Date.now();
        let request: Promise<Response>;
        // Let the host consume its arguments first. Diagnostic reflection must not change transport.
        try {
          request = Reflect.apply(originalFetch, this, args);
        } catch (error) {
          request = Promise.reject(error);
        }
        let metadata:
          | { url: string; method?: string; networkId: string; startedAt: number }
          | undefined;
        try {
          const [input, init] = args;
          const url = requestUrl(input);
          if (url !== undefined && isNetworkUrl(url, target.location.href)) {
            const unavailable: string[] = [];
            const methodValue = metadataProperty(init);
            const methodInput =
              methodValue.unavailable || methodValue.value !== undefined
                ? methodValue
                : metadataProperty(input, requestGetters.method);
            const methodText = methodInput.unavailable
              ? undefined
              : methodInput.value === undefined
                ? "GET"
                : metadataString(methodInput.value);
            const method = methodText?.toUpperCase();
            if (method === undefined) unavailable.push("method");
            metadata = {
              url,
              ...(method === undefined ? {} : { method }),
              networkId: networkId(),
              startedAt,
            };
            const initHeaders = metadataProperty(init);
            const headerValue =
              initHeaders.unavailable || initHeaders.value !== undefined
                ? initHeaders
                : metadataProperty(input, requestGetters.headers);
            const headerResult = headerValue.unavailable
              ? { unavailable: true }
              : safeRequestHeaders(headerValue.value);
            if (headerResult.unavailable) unavailable.push("headers");
            const body = metadataProperty(init);
            let summary: string | undefined;
            let requestBytes: number | undefined;
            if (body.unavailable) unavailable.push("body");
            else {
              try {
                summary = requestSummary(body.value);
                requestBytes = stringBodyBytes(body.value);
              } catch {
                unavailable.push("body");
              }
            }
            post({
              type: "fetch",
              phase: "request",
              ...metadata,
              timestamp: startedAt,
              ...(headerResult.headers === undefined ? {} : { headers: headerResult.headers }),
              ...(summary === undefined ? {} : { summary }),
              ...(unavailable.length
                ? { note: `request ${unavailable.join(", ")} unavailable` }
                : {}),
              ...(requestBytes === undefined ? {} : { requestBytes }),
            });
          }
        } catch {
          /* Failed metadata never prevents the original call. */
        }
        let response: Response;
        try {
          response = await request;
        } catch (error) {
          if (metadata) {
            const { startedAt, ...identity } = metadata,
              timestamp = Date.now();
            post({
              type: "fetch",
              phase: "error",
              ...identity,
              timestamp,
              durationMs: Math.max(0, timestamp - startedAt),
              error: errorName(error),
            });
          }
          throw error;
        }
        if (metadata && !disposed) {
          try {
            observeResponse(response, metadata);
          } catch {
            /* A response remains usable even if diagnostics fail. */
          }
        }
        return response;
      };
      install(target, "fetch", observedFetch, originalFetch);
    }
    return true;
  };
  const installXhr = () => {
    const originalXhr = page.XMLHttpRequest;
    if (typeof originalXhr === "function") {
      const prototype = originalXhr.prototype;
      const originalOpen = prototype.open;
      const originalSend = prototype.send;
      const originalSetHeader = prototype.setRequestHeader;
      const originalGetResponseHeader = prototype.getResponseHeader;
      interface XhrState {
        method?: string;
        url: string;
        headers: Record<string, string>;
        headersUnavailable?: boolean;
        cleanup(): void;
        networkId: string;
      }
      const states = new WeakMap<XMLHttpRequest, XhrState>();
      const stateFor = (xhr: XMLHttpRequest) => {
        let state = states.get(xhr);
        if (!state) {
          state = { method: "GET", url: "", headers: {}, cleanup() {}, networkId: networkId() };
          states.set(xhr, state);
        }
        return state;
      };
      const wrap = (
        name: "open" | "send" | "setRequestHeader",
        value: (...args: never[]) => unknown,
      ) =>
        install(
          prototype,
          name,
          value,
          { open: originalOpen, send: originalSend, setRequestHeader: originalSetHeader }[name],
        );
      wrap("open", function (this: XMLHttpRequest, ...args: unknown[]) {
        const result = Reflect.apply(originalOpen, this, args);
        if (disposed) return result;
        try {
          stateFor(this).cleanup();
          const method = metadataString(args[0]);
          states.set(this, {
            ...(method === undefined ? {} : { method: method.toUpperCase() }),
            url: metadataString(args[1]) ?? "",
            headers: {},
            cleanup() {},
            networkId: networkId(),
          });
        } catch {
          /* Preserve the successful original open. */
        }
        return result;
      });
      wrap("setRequestHeader", function (this: XMLHttpRequest, ...args: unknown[]) {
        const result = Reflect.apply(originalSetHeader, this, args);
        if (disposed) return result;
        try {
          const name = metadataString(args[0]),
            value = metadataString(args[1]);
          const state = stateFor(this);
          if (name === undefined || value === undefined) {
            state.headersUnavailable = true;
            return result;
          }
          if (Object.keys(state.headers).length < 100)
            state.headers[name.slice(0, 100)] = SENSITIVE_PARAMETER.test(name)
              ? "[redacted]"
              : redactObservationSummary(value).slice(0, 500);
        } catch {
          /* The original header was accepted. */
        }
        return result;
      });

      wrap("send", function (this: XMLHttpRequest, ...args: unknown[]) {
        if (disposed) return Reflect.apply(originalSend, this, args);
        const state = stateFor(this);
        state.cleanup();
        let settled = false;
        const startedAt = Date.now();
        const finish = (phase: "response" | "error", error?: "error" | "abort" | "timeout") => {
          if (settled || disposed) return;
          state.cleanup();
          const timestamp = Date.now();
          let contentType = "";
          let status: number | undefined;
          let summary: string | undefined;
          let responseBytes: number | undefined;
          let note: string | undefined;
          let unavailable = false;
          try {
            contentType = Reflect.apply(originalGetResponseHeader, this, ["content-type"]) ?? "";
          } catch {
            unavailable = true;
          }
          try {
            responseBytes = declaredLength(
              Reflect.apply(originalGetResponseHeader, this, ["content-length"]) ?? "",
            );
          } catch {
            unavailable = true;
          }
          try {
            status = this.status;
          } catch {
            unavailable = true;
          }
          if (/event-stream/iu.test(contentType)) {
            note = "event-stream body not sampled";
          } else if (responseBytes !== undefined && responseBytes > MAX_RESPONSE_BYTES) {
            note = "response exceeds 5 MiB; body not sampled";
          } else {
            try {
              summary = redactObservationSummary(this.responseText ?? "");
            } catch {
              unavailable = true;
            }
          }
          post({
            type: "xhr",
            phase,
            ...(state.method === undefined ? {} : { method: state.method }),
            url: state.url,
            networkId: state.networkId,
            contentType,
            timestamp,
            durationMs: Math.max(0, timestamp - startedAt),
            ...(error === undefined ? {} : { error }),
            ...(status === undefined ? {} : { status }),
            ...(summary === undefined ? {} : { summary }),
            ...(responseBytes === undefined ? {} : { responseBytes }),
            ...(note === undefined ? {} : { note }),
            ...(note === undefined && unavailable ? { note: "response body unavailable" } : {}),
          });
        };
        const load = () => finish("response");
        const error = (event: Event) =>
          finish(
            "error",
            event.type === "abort" ? "abort" : event.type === "timeout" ? "timeout" : "error",
          );
        const cleanup = () => {
          settled = true;
          activeXhrCleanups.delete(cleanup);
          for (const [event, listener] of [
            ["load", load],
            ["error", error],
            ["abort", error],
            ["timeout", error],
          ] as const) {
            try {
              this.removeEventListener(event, listener);
            } catch {
              /* Cleanup never replaces a transport result. */
            }
          }
        };
        state.cleanup = cleanup;
        activeXhrCleanups.add(cleanup);
        try {
          this.addEventListener("load", load);
          this.addEventListener("error", error);
          this.addEventListener("abort", error);
          this.addEventListener("timeout", error);
        } catch {
          state.cleanup();
        }
        try {
          const summary = requestSummary(args[0]);
          post({
            type: "xhr",
            phase: "request",
            ...(state.method === undefined ? {} : { method: state.method }),
            url: state.url,
            networkId: state.networkId,
            timestamp: Date.now(),
            ...(Object.keys(state.headers).length ? { headers: { ...state.headers } } : {}),
            ...(summary === undefined ? {} : { summary }),
            ...(state.method === undefined || state.headersUnavailable
              ? {
                  note: `request ${[...(state.method === undefined ? ["method"] : []), ...(state.headersUnavailable ? ["headers"] : [])].join(", ")} unavailable`,
                }
              : {}),
          });
        } catch {
          /* Failed metadata never prevents the original send. */
        }
        try {
          return Reflect.apply(originalSend, this, args);
        } catch (cause) {
          state.cleanup();
          throw cause;
        }
      });
    }
    return true;
  };
  const streamUrls = new WeakMap<object, string>();
  const closedStreams = new WeakSet<object>();
  const socketIds = new WeakMap<object, string>();
  const installStream = (name: "WebSocket" | "EventSource") => {
    const streamConstructor = page[name];
    if (typeof streamConstructor !== "function") return true;
    if (name === "WebSocket") {
      const prototype = streamConstructor.prototype;
      const originalSend = Reflect.get(prototype, "send");
      const observedSend = function (this: WebSocket, ...args: unknown[]) {
        if (!disposed) {
          try {
            const url = streamUrls.get(this) ?? this.url;
            let id = socketIds.get(this);
            if (!id) {
              id = networkId();
              socketIds.set(this, id);
            }
            const summary = requestSummary(args[0]);
            post({
              type: "ws",
              phase: "message",
              direction: "out",
              url,
              networkId: id,
              ...(typeof args[0] === "string" ? { bodyChars: args[0].length } : {}),
              timestamp: Date.now(),
              ...(summary === undefined ? {} : { summary }),
            });
          } catch {
            /* Observation cannot replace the original WebSocket result. */
          }
        }
        return Reflect.apply(originalSend, this, args);
      };
      install(prototype, "send", observedSend, originalSend);
    }
    if (name === "EventSource") {
      const prototype = streamConstructor.prototype;
      const originalClose = Reflect.get(prototype, "close");
      if (typeof originalClose === "function") {
        const observedClose = function (this: EventSource, ...args: unknown[]) {
          const result = Reflect.apply(originalClose, this, args);
          if (!disposed && !closedStreams.has(this)) {
            closedStreams.add(this);
            const id = socketIds.get(this),
              url = streamUrls.get(this);
            if (id && url)
              post({ type: "sse", phase: "close", networkId: id, url, timestamp: Date.now() });
          }
          return result;
        };
        install(prototype, "close", observedClose, originalClose);
      }
    }
    const observed = new Proxy(streamConstructor, {
      construct(original, args, newTarget) {
        const instance = Reflect.construct(original, args, newTarget) as WebSocket | EventSource;
        try {
          const type = name === "WebSocket" ? "ws" : "sse";
          let url = "";
          try {
            url = String(args[0] ?? instance.url ?? "");
          } catch {
            return instance;
          }
          const id = networkId();
          socketIds.set(instance, id);
          streamUrls.set(instance, url);
          post({ type, phase: "open", url, networkId: id, timestamp: Date.now() });
          instance.addEventListener("message", (event) => {
            if (disposed) return;
            try {
              const summary = requestSummary((event as MessageEvent).data);
              post({
                type,
                phase: "message",
                url,
                direction: "in",
                networkId: id,
                ...(typeof (event as MessageEvent).data === "string"
                  ? { bodyChars: (event as MessageEvent).data.length }
                  : {}),
                timestamp: Date.now(),
                ...(summary === undefined ? {} : { summary }),
              });
            } catch {
              /* Observation only. */
            }
          });
          instance.addEventListener("error", () =>
            post({ type, phase: "error", url, networkId: id, timestamp: Date.now() }),
          );
          if (name === "WebSocket") {
            const socket = instance as WebSocket;
            socket.addEventListener("close", () => {
              if (closedStreams.has(socket)) return;
              closedStreams.add(socket);
              post({ type, phase: "close", url, networkId: id, timestamp: Date.now() });
            });
          }
        } catch {
          /* Observation cannot invalidate an established host instance. */
        }
        return instance;
      },
    });
    install(target, name, observed, streamConstructor);
    return true;
  };
  pendingGroups.add(installFetch);
  pendingGroups.add(installXhr);
  pendingGroups.add(() => installStream("WebSocket"));
  pendingGroups.add(() => installStream("EventSource"));
  const result = {
    retryInstall,
    dispose() {
      if (disposed) return;
      disposed = true;
      target.removeEventListener("message", onReady);
      queue.length = 0;
      queuedChars = 0;
      for (const sample of samples) sample.abort();
      for (const cleanup of activeXhrCleanups) cleanup();
      activeXhrCleanups.clear();
      pendingInstalls.clear();
      pendingGroups.clear();
      for (const restore of restores.reverse()) restore();
      installedPageObservers.delete(target);
    },
  };
  installedPageObservers.set(target, result);
  retryInstall();
  try {
    target.postMessage({ channel: PAGE_OBSERVER_CHANNEL, direction: "ready-request" }, "*");
  } catch {
    /* A receiver will announce readiness independently. */
  }
  return result;
}
