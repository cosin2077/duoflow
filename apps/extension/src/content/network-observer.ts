const SENSITIVE_PARAMETER =
  /(?:api[_-]?key|(?:access[_-]?)?token|auth(?:orization)?|cookie|credential|password|secret|session)/i;
const PAGE_ENTRY_TYPES = new Set(["fetch", "xhr", "ws", "sse"] as const);
const MAX_ENTRIES = 1_000;
const MAX_BUFFER_CHARS = 4_000_000;
const MAX_SUMMARY_CHARS = 2_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export const PAGE_OBSERVER_CHANNEL = "web-assist-page-observer.v1";

export type NetworkObservationType = "resource" | "fetch" | "xhr" | "ws" | "sse" | "click" | "dom";

interface PageNetworkObservation {
  type: "fetch" | "xhr" | "ws" | "sse";
  phase: "request" | "response" | "open" | "message" | "close" | "error";
  method?: string;
  url: string;
  headers?: Record<string, string>;
  status?: number;
  contentType?: string;
  summary?: string;
  direction?: "in" | "out";
  timestamp: number;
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
}

export interface NetworkSnapshot {
  entries: NetworkObservation[];
  total: number;
  shown: number;
}

function redactStructured(value: unknown, key = ""): unknown {
  if (SENSITIVE_PARAMETER.test(key)) return "[redacted]";
  if (Array.isArray(value)) return value.map((item) => redactStructured(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        redactStructured(childValue, childKey),
      ]),
    );
  }
  if (typeof value === "string") {
    return value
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
  try {
    return JSON.stringify(redactStructured(JSON.parse(input))).slice(0, MAX_SUMMARY_CHARS);
  } catch {
    return String(redactStructured(input)).slice(0, MAX_SUMMARY_CHARS);
  }
}

export function redactNetworkUrl(input: string): string {
  try {
    const url = new URL(input, location.href);
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_PARAMETER.test(key)) url.searchParams.set(key, "[redacted]");
    }
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return "[invalid-url]";
  }
}

function pageObservation(input: unknown): PageNetworkObservation | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = input as Record<string, unknown>;
  if (
    typeof value.type !== "string" ||
    !PAGE_ENTRY_TYPES.has(value.type as "fetch") ||
    typeof value.phase !== "string" ||
    typeof value.url !== "string" ||
    typeof value.timestamp !== "number"
  ) {
    return undefined;
  }
  const allowedPhases = new Set(["request", "response", "open", "message", "close", "error"]);
  if (!allowedPhases.has(value.phase)) return undefined;
  const headers = requestHeaders(value.headers);
  return {
    type: value.type as PageNetworkObservation["type"],
    phase: value.phase as PageNetworkObservation["phase"],
    url: redactNetworkUrl(value.url),
    timestamp: value.timestamp,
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
  };
}

function entrySize(entry: NetworkObservation): number {
  return JSON.stringify(entry).length;
}

function requestHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const headers: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value)) {
    if (typeof raw !== "string") continue;
    headers[name.slice(0, 100)] = SENSITIVE_PARAMETER.test(name)
      ? "[redacted]"
      : redactObservationSummary(raw).slice(0, 500);
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function selectorFor(element: Element): string {
  const path: string[] = [];
  let current: Element | null = element;
  while (current && current !== current.ownerDocument.body && path.length < 8) {
    if (current.id) {
      path.unshift(`[id="${current.id.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`);
      break;
    }
    const tag = current.tagName.toLowerCase();
    const currentElement = current;
    const parent = currentElement.parentElement;
    const siblings = parent
      ? [...parent.children].filter((sibling) => sibling.tagName === currentElement.tagName)
      : [];
    const index = siblings.indexOf(current) + 1;
    path.unshift(index > 0 ? `${tag}:nth-of-type(${index})` : tag);
    current = current.parentElement;
  }
  return path.join(" > ").slice(0, 200);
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
  return (element.textContent ?? element.getAttribute("aria-label") ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

export class NetworkObserver {
  private readonly entries: NetworkObservation[] = [];
  private readonly mutationObserver?: MutationObserver;
  private mutationTimer?: ReturnType<typeof setTimeout>;
  private pendingMutations: string[] = [];
  private resourceOffset = 0;

  constructor(
    private readonly performance: Performance,
    private readonly target: Window = window,
    private readonly document: Document = target.document,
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
  }

  snapshot(options: NetworkSnapshotOptions & { clear: true }): { cleared: number };
  snapshot(options?: NetworkSnapshotOptions & { clear?: false }): NetworkSnapshot;
  snapshot(options: NetworkSnapshotOptions = {}): NetworkSnapshot | { cleared: number } {
    const resources = this.resourceEntries();
    if (options.clear) {
      const cleared = resources.length + this.entries.length;
      this.entries.length = 0;
      this.resourceOffset = this.performance.getEntriesByType("resource").length;
      return { cleared };
    }
    const combined = [...resources, ...this.entries].sort((left, right) => {
      const timestamp = (entry: NetworkObservation) =>
        "timestamp" in entry ? entry.timestamp : entry.startTime;
      return timestamp(left) - timestamp(right);
    });
    const filtered = options.type ? combined.filter(({ type }) => type === options.type) : combined;
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const entries = filtered.slice(-limit);
    return { entries, total: combined.length, shown: entries.length };
  }

  dispose(): void {
    this.target.removeEventListener("message", this.onMessage);
    this.document.removeEventListener("click", this.onClick, true);
    this.mutationObserver?.disconnect();
    if (this.mutationTimer) clearTimeout(this.mutationTimer);
    this.pendingMutations.length = 0;
  }

  private resourceEntries(): ResourceObservation[] {
    return this.performance
      .getEntriesByType("resource")
      .slice(this.resourceOffset)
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

  private push(entry: NetworkObservation): void {
    this.entries.push(entry);
    let size = this.entries.reduce((total, item) => total + entrySize(item), 0);
    while (
      this.entries.length > MAX_ENTRIES ||
      (size > MAX_BUFFER_CHARS && this.entries.length > 20)
    ) {
      const removed = this.entries.shift();
      if (removed) size -= entrySize(removed);
    }
  }

  private readonly onMessage = (event: MessageEvent<unknown>): void => {
    if (event.source !== null && event.source !== this.target) return;
    if (event.origin && event.origin !== this.target.location.origin) return;
    if (!event.data || typeof event.data !== "object") return;
    const message = event.data as Record<string, unknown>;
    if (message.channel !== PAGE_OBSERVER_CHANNEL || message.direction !== "observation") return;
    const entry = pageObservation(message.entry);
    if (entry) this.push(entry);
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
        "a,button,input,textarea,select,summary,label,[role],[contenteditable]",
      ) ?? eventTarget;
    if (element.closest("[data-web-assist-root], .wa-root")) return;
    this.push({
      type: "click",
      tag: element.tagName.toLowerCase(),
      text: elementText(element),
      id: element.id.slice(0, 200),
      className: typeof element.className === "string" ? element.className.slice(0, 200) : "",
      selector: selectorFor(element),
      timestamp: Date.now(),
    });
  };

  private readonly onMutations = (mutations: MutationRecord[]): void => {
    for (const mutation of mutations) {
      if (this.pendingMutations.length >= 5) break;
      const host =
        mutation.target.nodeType === 1
          ? (mutation.target as Element)
          : mutation.target.parentElement;
      if (!host || !this.document.body?.contains(host)) continue;
      if (host.closest("[data-web-assist-root], .wa-root")) continue;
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
          if (element.matches("[data-web-assist-root], .wa-root")) continue;
          this.pendingMutations.push(`新增 <${element.tagName.toLowerCase()}>`);
        }
        for (const node of mutation.removedNodes) {
          if (node.nodeType !== 1 || this.pendingMutations.length >= 5) continue;
          this.pendingMutations.push(`移除 <${(node as Element).tagName.toLowerCase()}>`);
        }
      }
    }
    if (this.pendingMutations.length === 0 || this.mutationTimer) return;
    this.mutationTimer = setTimeout(() => {
      delete this.mutationTimer;
      const summary = this.pendingMutations.splice(0).join("；");
      if (summary) this.push({ type: "dom", summary, timestamp: Date.now() });
    }, 300);
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function requestSummary(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return redactObservationSummary(body);
  if (body instanceof URLSearchParams) {
    return redactObservationSummary(JSON.stringify(Object.fromEntries(body.entries())));
  }
  if (body instanceof FormData) {
    return redactObservationSummary(
      JSON.stringify(Object.fromEntries([...body.keys()].map((key) => [key, "[form-data]"]))),
    );
  }
  return "[binary body omitted]";
}

function safeRequestHeaders(value: HeadersInit | undefined): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  try {
    const headers = new Headers(value);
    const result: Record<string, string> = {};
    headers.forEach((headerValue, name) => {
      result[name] = SENSITIVE_PARAMETER.test(name)
        ? "[redacted]"
        : redactObservationSummary(headerValue).slice(0, 500);
    });
    return result;
  } catch {
    return undefined;
  }
}

const installedPageObservers = new WeakMap<Window, { dispose(): void }>();

export function installPageNetworkObserver(target: Window = window): { dispose(): void } {
  const installed = installedPageObservers.get(target);
  if (installed) return installed;
  const page = target as Window & typeof globalThis;
  const originalFetch = page.fetch;
  const originalXhr = page.XMLHttpRequest;
  const originalWebSocket = page.WebSocket;
  const originalEventSource = page.EventSource;
  const post = (entry: PageNetworkObservation) =>
    target.postMessage({ channel: PAGE_OBSERVER_CHANNEL, direction: "observation", entry }, "*");
  const observedFetch: typeof fetch = async (input, init) => {
    const url = requestUrl(input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const headers = safeRequestHeaders(
      init?.headers ??
        (typeof input === "object" && input !== null && "headers" in input
          ? (input as Request).headers
          : undefined),
    );
    const summary = requestSummary(init?.body);
    post({
      type: "fetch",
      phase: "request",
      method,
      url,
      timestamp: Date.now(),
      ...(headers === undefined ? {} : { headers }),
      ...(summary === undefined ? {} : { summary }),
    });
    try {
      const response = await originalFetch.call(target, input, init);
      const contentType = response.headers.get("content-type") ?? "";
      const declaredLength = Number.parseInt(response.headers.get("content-length") ?? "-1", 10);
      let responseSummary: string | undefined;
      if (
        !/event-stream/iu.test(contentType) &&
        (!Number.isFinite(declaredLength) ||
          declaredLength < 0 ||
          declaredLength <= MAX_RESPONSE_BYTES)
      ) {
        try {
          responseSummary = redactObservationSummary(await response.clone().text());
        } catch {
          responseSummary = undefined;
        }
      }
      post({
        type: "fetch",
        phase: "response",
        method,
        url,
        status: response.status,
        contentType,
        timestamp: Date.now(),
        ...(responseSummary === undefined ? {} : { summary: responseSummary }),
      });
      return response;
    } catch (error) {
      post({ type: "fetch", phase: "error", method, url, timestamp: Date.now() });
      throw error;
    }
  };
  const observedXhr =
    typeof originalXhr === "function"
      ? new Proxy(originalXhr, {
          construct(targetConstructor, argumentsList) {
            const xhr = Reflect.construct(targetConstructor, argumentsList) as XMLHttpRequest;
            const open = xhr.open;
            const send = xhr.send;
            const setRequestHeader = xhr.setRequestHeader;
            let method = "GET";
            let url = "";
            let headers: Record<string, string> = {};
            Object.defineProperty(xhr, "open", {
              configurable: true,
              value(methodValue: string, urlValue: string | URL, ...rest: unknown[]) {
                method = String(methodValue || "GET").toUpperCase();
                url = String(urlValue);
                headers = {};
                return Reflect.apply(open, xhr, [methodValue, urlValue, ...rest]);
              },
            });
            Object.defineProperty(xhr, "send", {
              configurable: true,
              value(body?: Document | XMLHttpRequestBodyInit | null) {
                const summary = requestSummary(body);
                post({
                  type: "xhr",
                  phase: "request",
                  method,
                  url,
                  timestamp: Date.now(),
                  ...(Object.keys(headers).length === 0 ? {} : { headers }),
                  ...(summary === undefined ? {} : { summary }),
                });
                let settled = false;
                const finish = (phase: "response" | "error") => {
                  if (settled) return;
                  settled = true;
                  let contentType = "";
                  let responseSummary: string | undefined;
                  try {
                    contentType = xhr.getResponseHeader("content-type") ?? "";
                    if (!/event-stream/iu.test(contentType)) {
                      responseSummary = redactObservationSummary(xhr.responseText ?? "");
                    }
                  } catch {
                    responseSummary = undefined;
                  }
                  post({
                    type: "xhr",
                    phase,
                    method,
                    url,
                    status: xhr.status,
                    contentType,
                    timestamp: Date.now(),
                    ...(responseSummary === undefined ? {} : { summary: responseSummary }),
                  });
                };
                xhr.addEventListener("load", () => finish("response"), { once: true });
                xhr.addEventListener("error", () => finish("error"), { once: true });
                xhr.addEventListener("abort", () => finish("error"), { once: true });
                return Reflect.apply(send, xhr, [body]);
              },
            });
            Object.defineProperty(xhr, "setRequestHeader", {
              configurable: true,
              value(name: string, value: string) {
                const result = Reflect.apply(setRequestHeader, xhr, [name, value]);
                const normalized = String(name).slice(0, 100);
                headers[normalized] = SENSITIVE_PARAMETER.test(normalized)
                  ? "[redacted]"
                  : redactObservationSummary(String(value)).slice(0, 500);
                return result;
              },
            });
            return xhr;
          },
        })
      : undefined;
  const observedWebSocket =
    typeof originalWebSocket === "function"
      ? new Proxy(originalWebSocket, {
          construct(targetConstructor, argumentsList) {
            const socket = Reflect.construct(targetConstructor, argumentsList) as WebSocket;
            const url = String(argumentsList[0] ?? socket.url ?? "");
            const send = socket.send;
            socket.addEventListener("open", () =>
              post({ type: "ws", phase: "open", url, timestamp: Date.now() }),
            );
            socket.addEventListener("message", (event) => {
              const summary = requestSummary(event.data);
              post({
                type: "ws",
                phase: "message",
                direction: "in",
                url,
                timestamp: Date.now(),
                ...(summary === undefined ? {} : { summary }),
              });
            });
            socket.addEventListener("close", () =>
              post({ type: "ws", phase: "close", url, timestamp: Date.now() }),
            );
            socket.addEventListener("error", () =>
              post({ type: "ws", phase: "error", url, timestamp: Date.now() }),
            );
            Object.defineProperty(socket, "send", {
              configurable: true,
              value(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
                const summary = requestSummary(data);
                post({
                  type: "ws",
                  phase: "message",
                  direction: "out",
                  url,
                  timestamp: Date.now(),
                  ...(summary === undefined ? {} : { summary }),
                });
                return Reflect.apply(send, socket, [data]);
              },
            });
            return socket;
          },
        })
      : undefined;
  const observedEventSource =
    typeof originalEventSource === "function"
      ? new Proxy(originalEventSource, {
          construct(targetConstructor, argumentsList) {
            const source = Reflect.construct(targetConstructor, argumentsList) as EventSource;
            const url = String(argumentsList[0] ?? source.url ?? "");
            source.addEventListener("open", () =>
              post({ type: "sse", phase: "open", url, timestamp: Date.now() }),
            );
            source.addEventListener("message", (event) => {
              const summary = requestSummary(event.data);
              post({
                type: "sse",
                phase: "message",
                direction: "in",
                url,
                timestamp: Date.now(),
                ...(summary === undefined ? {} : { summary }),
              });
            });
            source.addEventListener("error", () =>
              post({ type: "sse", phase: "error", url, timestamp: Date.now() }),
            );
            return source;
          },
        })
      : undefined;
  Object.defineProperty(target, "fetch", {
    configurable: true,
    writable: true,
    value: observedFetch,
  });
  if (observedXhr) {
    Object.defineProperty(target, "XMLHttpRequest", {
      configurable: true,
      writable: true,
      value: observedXhr,
    });
  }
  if (observedWebSocket) {
    Object.defineProperty(target, "WebSocket", {
      configurable: true,
      writable: true,
      value: observedWebSocket,
    });
  }
  if (observedEventSource) {
    Object.defineProperty(target, "EventSource", {
      configurable: true,
      writable: true,
      value: observedEventSource,
    });
  }
  const result = {
    dispose() {
      if (target.fetch === observedFetch) {
        Object.defineProperty(target, "fetch", {
          configurable: true,
          writable: true,
          value: originalFetch,
        });
      }
      if (observedXhr && page.XMLHttpRequest === observedXhr) {
        Object.defineProperty(target, "XMLHttpRequest", {
          configurable: true,
          writable: true,
          value: originalXhr,
        });
      }
      if (observedWebSocket && page.WebSocket === observedWebSocket) {
        Object.defineProperty(target, "WebSocket", {
          configurable: true,
          writable: true,
          value: originalWebSocket,
        });
      }
      if (observedEventSource && page.EventSource === observedEventSource) {
        Object.defineProperty(target, "EventSource", {
          configurable: true,
          writable: true,
          value: originalEventSource,
        });
      }
      installedPageObservers.delete(target);
    },
  };
  installedPageObservers.set(target, result);
  return result;
}
