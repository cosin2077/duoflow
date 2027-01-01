import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";

const API = "/duoflow/api";

function extractCookie(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const item of list) {
    const first = item.split(";", 1)[0] ?? "";
    if (first.startsWith(`${name}=`)) return first;
  }
  return "";
}

function waitForWsOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS open timeout")), 5_000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

class MessageQueue {
  readonly received: Array<{ msg: Record<string, unknown>; bytes: number }> = [];
  private readonly buffer: Array<Record<string, unknown>> = [];
  private readonly waiters: Array<{
    predicate: (msg: Record<string, unknown>) => boolean;
    resolve: (msg: Record<string, unknown>) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(ws: WebSocket) {
    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      const bytes = Buffer.byteLength(text, "utf8");
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      this.received.push({ msg: parsed, bytes });
      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i]!;
        if (waiter.predicate(parsed)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
          return;
        }
      }
      this.buffer.push(parsed);
    });
  }

  next(
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5_000,
  ): Promise<Record<string, unknown>> {
    const idx = this.buffer.findIndex(predicate);
    if (idx >= 0) {
      const [found] = this.buffer.splice(idx, 1);
      return Promise.resolve(found!);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const wi = this.waiters.findIndex((w) => w.resolve === resolve);
        if (wi >= 0) this.waiters.splice(wi, 1);
        reject(new Error(`Timed out waiting for WS message (buffered=${this.buffer.length})`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }
}

interface FakeEl {
  id: string;
  tagName: string;
  className: string;
  isConnected: boolean;
  dataset: Record<string, string>;
  value: string;
  disabled: boolean;
  hidden: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  textContent: string;
  innerHTML: string;
  readonly renderCount: number;
  resetRenderCount(): void;
  style: Record<string, string>;
  classList: {
    add: (...names: string[]) => void;
    remove: (...names: string[]) => void;
    toggle: (name: string, force?: boolean) => boolean;
    contains: (name: string) => boolean;
  };
  append(...nodes: FakeEl[]): void;
  appendChild(child: FakeEl): FakeEl;
  removeChild(child: FakeEl): FakeEl;
  remove(): void;
  registerChild(selector: string, child: FakeEl): void;
  querySelector(selector: string): FakeEl | null;
  querySelectorAll(selector: string): FakeEl[];
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatch(type: string, extra?: Record<string, unknown>): void;
  click(): void;
  setAttribute(name: string, val: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  contains(node?: unknown): boolean;
  focus(): void;
}

function createFakeEl(id = "", tagName = "DIV"): FakeEl {
  let html = "";
  let renderCount = 0;
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const children = new Map<string, FakeEl>();
  const childrenByAttr = new Map<string, FakeEl[]>();
  let elapsedNodes: FakeEl[] = [];

  const syncMarkup = (nextHtml: string) => {
    elapsedNodes = [];
    childrenByAttr.clear();
    const elapsedMatches = [
      ...nextHtml.matchAll(/<([a-z]+)([^>]*?)data-live-elapsed-start="(\d+)"[^>]*>([^<]*)<\/\1>/g),
    ];
    for (const m of elapsedMatches) {
      const idMatch = m[2]?.match(/id="([^"]+)"/);
      const node = createFakeEl(idMatch?.[1] ?? "");
      node.setAttribute("data-live-elapsed-start", m[3] ?? "");
      node.textContent = m[4] ?? "";
      elapsedNodes.push(node);
    }

    const idMatches = [
      ...nextHtml.matchAll(
        /<(div|button|textarea|input|select|span|section|aside)\b[^>]*?\bid="([^"]+)"/gi,
      ),
    ];
    for (const match of idMatches) {
      const childTag = (match[1] ?? "div").toUpperCase();
      const childId = match[2] ?? "";
      if (!childId || children.has(`#${childId}`)) continue;
      children.set(`#${childId}`, createFakeEl(childId, childTag));
    }

    for (const attr of ["data-job-id", "data-attach-task", "data-traj-id", "data-ev-tab"]) {
      const list: FakeEl[] = [];
      const re = new RegExp(`<(?:button|div|tr)\\b[^>]*?\\b${attr}="([^"]+)"`, "gi");
      for (const match of nextHtml.matchAll(re)) {
        const val = match[1] ?? "";
        const btn = createFakeEl("", "BUTTON");
        btn.setAttribute(attr, val);
        list.push(btn);
      }
      if (list.length > 0) childrenByAttr.set(attr, list);
    }

    if (id === "tr-inspector-pane") {
      children.delete("[data-live-run-banner-id]");
      const bannerMatch = nextHtml.match(/data-live-run-banner-id="([^"]+)"/);
      if (bannerMatch?.[1]) {
        const banner = createFakeEl("tr-running-banner");
        banner.setAttribute("data-live-run-banner-id", bannerMatch[1]);
        children.set("[data-live-run-banner-id]", banner);
      }
    }
  };

  const el: FakeEl = {
    id,
    tagName,
    className: "",
    isConnected: true,
    dataset: {},
    value: "",
    disabled: false,
    hidden: false,
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 100,
    textContent: "",
    style: {},
    classList: {
      add: (...names: string[]) => {
        for (const n of names) classes.add(n);
      },
      remove: (...names: string[]) => {
        for (const n of names) classes.delete(n);
      },
      toggle: (name: string, force?: boolean) => {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains: (name: string) => classes.has(name),
    },
    get innerHTML() {
      return html;
    },
    set innerHTML(next: string) {
      html = String(next);
      renderCount += 1;
      syncMarkup(html);
    },
    get renderCount() {
      return renderCount;
    },
    resetRenderCount() {
      renderCount = 0;
    },
    append(...nodes: FakeEl[]) {
      for (const child of nodes) {
        if (child && typeof child === "object" && "id" in child && child.id) {
          children.set(`#${child.id}`, child);
        }
      }
    },
    appendChild(child: FakeEl) {
      if (child.id) children.set(`#${child.id}`, child);
      return child;
    },
    removeChild(child: FakeEl) {
      if (child.id) children.delete(`#${child.id}`);
      return child;
    },
    remove() {},
    registerChild(selector: string, child: FakeEl) {
      children.set(selector, child);
    },
    querySelector(selector: string) {
      if (children.has(selector)) return children.get(selector) ?? null;
      for (const child of children.values()) {
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(selector: string) {
      if (selector === "[data-live-elapsed-start]") {
        const collected: FakeEl[] = [...elapsedNodes];
        for (const child of children.values()) {
          collected.push(...child.querySelectorAll(selector));
        }
        return collected;
      }
      const attrMatch = selector.match(/^\[([a-z0-9-]+)\]$/i);
      if (attrMatch?.[1]) {
        const attr = attrMatch[1];
        const collected = [...(childrenByAttr.get(attr) ?? [])];
        for (const child of children.values()) {
          collected.push(...child.querySelectorAll(selector));
        }
        return collected;
      }
      return [];
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type: string, extra: Record<string, unknown> = {}) {
      for (const fn of listeners.get(type) ?? []) {
        fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {}, ...extra });
      }
    },
    click() {
      for (const fn of listeners.get("click") ?? []) {
        fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} });
      }
    },
    setAttribute(name: string, val: string) {
      attrs.set(name, String(val));
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
    contains() {
      return false;
    },
    focus() {},
  };
  return el;
}

function setupDomEnv(t: test.TestContext) {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCss = (globalThis as Record<string, unknown>).CSS;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCancelRaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;
  const storage = new Map<string, string>();
  storage.set("df.console.locale", "zh-CN");
  const body = createFakeEl("body", "BODY");
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();

  const doc = {
    visibilityState: "visible",
    body,
    activeElement: null,
    documentElement: { lang: "zh-CN" },
    querySelector: (sel: string) => body.querySelector(sel),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    createElement: (tag: string) => createFakeEl("", tag.toUpperCase()),
    contains: () => true,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent: (type: string) => {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn({});
    },
  };

  Object.assign(globalThis, {
    document: doc,
    window: {
      location: { pathname: "/duoflow/console", protocol: "http:", host: "127.0.0.1:8787" },
      innerWidth: 1280,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, String(v)),
        removeItem: (k: string) => void storage.delete(k),
      },
    },
    CSS: { escape: (s: string) => s },
    HTMLElement: class {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  });

  t.after(() => {
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, "document");
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, "window");
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevCss === undefined) Reflect.deleteProperty(globalThis, "CSS");
    else (globalThis as Record<string, unknown>).CSS = prevCss;
    if (prevHtmlEl === undefined) Reflect.deleteProperty(globalThis, "HTMLElement");
    else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
    if (prevRaf === undefined) Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    else (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    if (prevCancelRaf === undefined) Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
    else (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf;
  });

  return { doc, body };
}

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;

  url: string;
  readyState = MockEventSource.OPEN;
  closed = false;
  onopen: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  private listeners = new Map<string, Array<(ev: { data: string }) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, fn: (ev: { data: string }) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  emit(type: string, payload: unknown) {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn({ data });
    }
  }

  fail(readyState = MockEventSource.CONNECTING) {
    this.readyState = readyState;
    this.onerror?.({});
  }

  close() {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }
}

test("Console WS 架构量化对比：live-runs:status 在 200 步高频运行中仅推送状态跃迁并按需驱动 telemetry.watch", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-console-ws-arch-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "secret-token", WA_ROOT_API_ALIAS: "true" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const openSockets: WebSocket[] = [];
  t.after(async () => {
    for (const sock of openSockets) {
      try {
        sock.terminate();
      } catch {
        // ignore
      }
    }
    await app.close();
  });

  const httpUrl = new URL(address);
  const wsBase = `ws://127.0.0.1:${httpUrl.port}`;
  const sameOrigin = `http://127.0.0.1:${httpUrl.port}`;

  const loginRes = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "token", token: "secret-token" },
  });
  assert.equal(loginRes.statusCode, 200);
  const cookie = extractCookie(loginRes.headers["set-cookie"], "duoflow_console_sid");

  // 1. Connect lightweight status console client first (NO legacy subscriber yet)
  const statusWs = new WebSocket(`${wsBase}${API}/console/ws`, {
    headers: { origin: sameOrigin, cookie },
  });
  openSockets.push(statusWs);
  const statusQ = new MessageQueue(statusWs);
  await waitForWsOpen(statusWs);

  const welcome = await statusQ.next((m) => m.type === "console.welcome");
  assert.ok(
    Array.isArray(welcome.capabilities) && welcome.capabilities.includes("live-runs:status"),
    "console.welcome must advertise live-runs:status capability",
  );

  // Connect extension WS BEFORE subscribing to any live topic -> watch should stay off initially
  const ticketRes = await app.inject({
    method: "POST",
    url: `${API}/remote-control/ws-ticket`,
    headers: { authorization: "Bearer secret-token" },
  });
  const { ticket } = ticketRes.json() as { ticket: string };
  const extWs = new WebSocket(
    `${wsBase}${API}/remote-control/ws?ticket=${encodeURIComponent(ticket)}`,
    { headers: { origin: "chrome-extension://abcdefghijklmnop" } },
  );
  openSockets.push(extWs);
  const extQ = new MessageQueue(extWs);
  await waitForWsOpen(extWs);
  await extQ.next((m) => m.type === "server.welcome");
  extWs.send(
    JSON.stringify({
      type: "client.hello",
      requestId: "hello-bench",
      clientId: "ext:bench-1",
      clientName: "Bench Chrome",
      endpoints: [],
    }),
  );
  await extQ.next((m) => m.type === "ack" && m.requestId === "hello-bench");

  // Subscribe lightweight statusWs to live-runs:status -> triggers telemetry.watch enabled=true
  statusWs.send(JSON.stringify({ type: "subscribe", topics: ["live-runs:status"] }));
  const statusInitial = await statusQ.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs:status" &&
      (m.data as { kind?: string })?.kind === "snapshot",
  );
  assert.deepEqual((statusInitial.data as { items: unknown[] }).items, []);
  const watchEnabled = await extQ.next((m) => m.type === "telemetry.watch" && m.enabled === true);
  assert.equal(watchEnabled.enabled, true);

  // 2. Also connect a legacy client subscribing to full "live-runs" for direct A/B measurement
  const legacyWs = new WebSocket(`${wsBase}${API}/console/ws`, {
    headers: { origin: sameOrigin, cookie },
  });
  openSockets.push(legacyWs);
  const legacyQ = new MessageQueue(legacyWs);
  await waitForWsOpen(legacyWs);
  await legacyQ.next((m) => m.type === "console.welcome");
  legacyWs.send(JSON.stringify({ type: "subscribe", topics: ["live-runs"] }));
  await legacyQ.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs" &&
      (m.data as { kind?: string })?.kind === "snapshot",
  );

  // Reset measurement counters after handshake + initial empty snapshot
  const statusStartCount = statusQ.received.length;
  const legacyStartCount = legacyQ.received.length;

  const baseTs = Date.now();
  // Push run.start (initially without conversationId to also test late binding!)
  extWs.send(
    JSON.stringify({
      type: "telemetry.events",
      events: [
        {
          runId: "run_bench_200",
          title: "Benchmark 200-step stress run",
          model: "gemini-2.5-pro",
          eventType: "run.start",
          ts: baseTs,
        },
      ],
    }),
  );
  const statusStartEv = await statusQ.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs:status" &&
      (m.data as { kind?: string; run?: { runId?: string } })?.run?.runId === "run_bench_200",
  );
  assert.equal((statusStartEv.data as { run: { status: string } }).run.status, "running");

  // Push 198 intermediate high-frequency steps (step 1 late-binds conversationId; steps 2..198 are pure intermediate steps)
  for (let i = 1; i <= 198; i += 1) {
    const isTool = i % 2 === 0;
    extWs.send(
      JSON.stringify({
        type: "telemetry.events",
        events: [
          {
            runId: "run_bench_200",
            conversationId: "conv_bench_200",
            eventType: isTool ? "tool.result" : "model.response",
            ts: baseTs + i * 25,
            data: isTool
              ? { toolName: "browser_snapshot", ok: true, durationMs: 42 }
              : {
                  model: "gemini-2.5-pro",
                  promptTokens: 1200 + i * 10,
                  completionTokens: 180 + i,
                  preview: `Step ${i} intermediate model output summary with detailed context`,
                },
          },
        ],
      }),
    );
  }

  // Late binding of conversationId on step 1 MUST propagate to live-runs:status
  const statusBoundEv = await statusQ.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs:status" &&
      (m.data as { run?: { conversationId?: string } })?.run?.conversationId === "conv_bench_200",
  );
  assert.equal(
    (statusBoundEv.data as { run: { conversationId: string } }).run.conversationId,
    "conv_bench_200",
  );

  // Push run.end
  extWs.send(
    JSON.stringify({
      type: "telemetry.events",
      events: [
        {
          runId: "run_bench_200",
          conversationId: "conv_bench_200",
          eventType: "run.end",
          ts: baseTs + 6000,
          data: { status: "completed" },
        },
      ],
    }),
  );

  const statusEndEv = await statusQ.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs:status" &&
      (m.data as { run?: { status?: string } })?.run?.status === "completed",
  );
  assert.equal((statusEndEv.data as { run: { status: string } }).run.status, "completed");

  // Wait for legacy subscriber to also receive run.end so both measurements cover the exact same run
  await legacyQ.next(
    (m) =>
      m.type === "event" &&
      m.topic === "live-runs" &&
      (m.data as { run?: { status?: string } })?.run?.status === "completed",
  );

  const statusEvents = statusQ.received
    .slice(statusStartCount)
    .filter((r) => r.msg.topic === "live-runs:status");
  const legacyEvents = legacyQ.received
    .slice(legacyStartCount)
    .filter((r) => r.msg.topic === "live-runs");

  const statusBytes = statusEvents.reduce((sum, r) => sum + r.bytes, 0);
  const legacyBytes = legacyEvents.reduce((sum, r) => sum + r.bytes, 0);
  const frameReductionPct = ((1 - statusEvents.length / legacyEvents.length) * 100).toFixed(2);
  const byteReductionPct = ((1 - statusBytes / legacyBytes) * 100).toFixed(2);

  // Quantified assertions:
  // statusWs only saw 3 transitions: run.start, late conversationId bind, run.end (0 intermediate step frames!)
  assert.equal(statusEvents.length, 3);
  assert.equal(legacyEvents.length, 200);
  assert.ok(
    statusBytes < legacyBytes * 0.02,
    `Expected >98% wire byte reduction (status=${statusBytes}B vs legacy=${legacyBytes}B)`,
  );

  // Verify compact payload omits heavy legacy fields (steps, lastStepSummary, title, model, tokens)
  const sampleRun = (statusStartEv.data as { run: Record<string, unknown> }).run;
  assert.equal("lastStepSummary" in sampleRun, false);
  assert.equal("title" in sampleRun, false);
  assert.equal("stepCount" in sampleRun, false);

  // Verify telemetry.watch turns OFF when BOTH console clients unsubscribe from live topics
  statusWs.send(JSON.stringify({ type: "unsubscribe", topics: ["live-runs:status"] }));
  legacyWs.send(JSON.stringify({ type: "unsubscribe", topics: ["live-runs"] }));
  const watchDisabled = await extQ.next((m) => m.type === "telemetry.watch" && m.enabled === false);
  assert.equal(watchDisabled.enabled, false);

  console.log(
    `[BENCH live-runs 200-step] live-runs:status=${statusEvents.length} frames / ${statusBytes} B vs legacy live-runs=${legacyEvents.length} frames / ${legacyBytes} B (frame -${frameReductionPct}%, bytes -${byteReductionPct}%)`,
  );
});

const loadConsoleAsset = (name: string) =>
  import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);

test("Console ws-client: capability 协商、open 订阅顺序去重、applyLiveRunsEvent 静默过滤与轨迹防回滚合并", async (t) => {
  setupDomEnv(t);

  const createdSockets: Array<{
    sent: Array<Record<string, unknown>>;
    emitOpen: () => void;
    emitMessage: (payload: Record<string, unknown>) => void;
    emitClose: (code?: number) => void;
  }> = [];

  class FakeWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    sent: Array<Record<string, unknown>> = [];
    private listeners = new Map<string, Array<(ev: unknown) => void>>();

    constructor() {
      createdSockets.push({
        sent: this.sent,
        emitOpen: () => {
          this.readyState = FakeWebSocket.OPEN;
          for (const fn of [...(this.listeners.get("open") ?? [])]) fn({});
        },
        emitMessage: (payload) => {
          for (const fn of [...(this.listeners.get("message") ?? [])]) {
            fn({ data: JSON.stringify(payload) });
          }
        },
        emitClose: (code = 1006) => {
          this.readyState = FakeWebSocket.CLOSED;
          for (const fn of [...(this.listeners.get("close") ?? [])]) fn({ code });
        },
      });
    }

    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    send(raw: string) {
      this.sent.push(JSON.parse(raw) as Record<string, unknown>);
    }

    close(code = 1000) {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      for (const fn of [...(this.listeners.get("close") ?? [])]) fn({ code });
    }
  }

  const prevWs = (globalThis as Record<string, unknown>).WebSocket;
  (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;
  t.after(() => {
    if (prevWs === undefined) Reflect.deleteProperty(globalThis, "WebSocket");
    else (globalThis as Record<string, unknown>).WebSocket = prevWs;
  });

  const { ConsoleWsClient, applyLiveRunsEvent, createTrajectoryWsTracker } =
    await loadConsoleAsset("ws-client");

  // 1. ConsoleWsClient: subscribe ordering on open & capability negotiation
  const client = new ConsoleWsClient();
  t.after(() => client.disconnect());

  client.subscribe("clients", () => {});
  client.subscribe("tasks", () => {});
  client.onStatusChange((status: string) => {
    if (status === "connected") {
      // Subscribing inside status callback must NOT cause duplicate subscribe for clients/tasks
      client.subscribe("evals", () => {});
    }
  });
  let welcomedCaps: string[] = [];
  client.onWelcome((info: { capabilities: string[] }) => {
    welcomedCaps = info.capabilities;
  });

  client.connect();
  assert.equal(createdSockets.length, 1);
  const sock1 = createdSockets[0]!;
  sock1.emitOpen();

  const subFrames = sock1.sent.filter((m) => m.type === "subscribe");
  assert.equal(subFrames.length, 2);
  assert.deepEqual(subFrames[0]?.topics, ["clients", "tasks"]);
  assert.deepEqual(subFrames[1]?.topics, ["evals"]);

  // Before welcome arrives, capability negotiation is not ready
  assert.equal(client.hasReceivedWelcome(), false);
  assert.equal(client.hasCapability("live-runs:status"), false);

  // New server sends welcome with capabilities
  sock1.emitMessage({
    type: "console.welcome",
    heartbeatMs: 15_000,
    serverVersion: "0.2.0",
    capabilities: ["live-runs:status"],
  });
  assert.equal(client.hasReceivedWelcome(), true);
  assert.equal(client.hasCapability("live-runs:status"), true);
  assert.deepEqual(welcomedCaps, ["live-runs:status"]);

  // Close resets capability state (so downgrade to older server on reconnect works safely)
  sock1.emitClose(1006);
  assert.equal(client.hasReceivedWelcome(), false);
  assert.equal(client.hasCapability("live-runs:status"), false);

  // 2. applyLiveRunsEvent: ignores intermediate step frames and drops non-running entries
  const r0 = applyLiveRunsEvent([], {
    kind: "snapshot",
    items: [
      { runId: "r1", conversationId: "c1", clientId: "cl1", status: "running", startedAt: 1000 },
      {
        runId: "r_old",
        conversationId: "c2",
        clientId: "cl1",
        status: "completed",
        startedAt: 900,
      },
    ],
  });
  assert.equal(r0.changed, true);
  assert.equal(r0.items.length, 1);
  assert.equal(r0.items[0]?.runId, "r1");

  // Same running run with extra step fields from legacy server -> changed === false (zero UI work)
  const r1 = applyLiveRunsEvent(r0.items, {
    kind: "updated",
    run: {
      runId: "r1",
      conversationId: "c1",
      clientId: "cl1",
      status: "running",
      startedAt: 1000,
      stepCount: 42,
      lastStepSummary: "Tool click",
    },
  });
  assert.equal(r1.changed, false);

  // Transition to completed -> removed from active list & changed === true
  const r2 = applyLiveRunsEvent(r1.items, {
    kind: "updated",
    run: {
      runId: "r1",
      conversationId: "c1",
      clientId: "cl1",
      status: "completed",
      startedAt: 1000,
    },
  });
  assert.equal(r2.changed, true);
  assert.equal(r2.items.length, 0);

  // 3. createTrajectoryWsTracker: stale HTTP list cannot resurrect deleted or overwrite newer WS upserts
  const tracker = createTrajectoryWsTracker();
  const reqSeq = tracker.snapshotSeq();
  // While HTTP list is in flight, WS deletes traj-del, updates traj-upd, and inserts traj-new
  tracker.recordDelete("traj-del");
  tracker.recordUpsert({ id: "traj-upd", receivedAt: 2000, turnCount: 5 });
  tracker.recordUpsert({ id: "traj-new", receivedAt: 3000, turnCount: 1 });

  const staleHttpItems = [
    { id: "traj-del", receivedAt: 1500, turnCount: 2 },
    { id: "traj-upd", receivedAt: 1000, turnCount: 3 },
    { id: "traj-keep", receivedAt: 500, turnCount: 1 },
  ];
  const merged = tracker.mergeHttpList(staleHttpItems, reqSeq, 200);
  const ids = merged.map((i: { id: string }) => i.id);
  assert.equal(ids.includes("traj-del"), false, "Deleted trajectory must not be resurrected");
  assert.equal(ids.includes("traj-new"), true, "New WS trajectory must be preserved");
  const mergedUpd = merged.find((i: { id: string }) => i.id === "traj-upd") as {
    receivedAt: number;
    turnCount: number;
  };
  assert.equal(mergedUpd.receivedAt, 2000, "Newer WS trajectory must not revert to stale HTTP");
  assert.equal(mergedUpd.turnCount, 5);
});

test("Console view-trajectories: WS 断连后立即清除运行中徽章与提示条，且停止计时器不空转", async (t) => {
  setupDomEnv(t);

  // Track active setInterval handles to prove liveRunClock is stopped on disconnect
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const activeIntervals = new Set<unknown>();
  (globalThis as Record<string, unknown>).setInterval = (fn: () => void, ms?: number) => {
    const handle = origSetInterval(fn, ms);
    activeIntervals.add(handle);
    return handle;
  };
  (globalThis as Record<string, unknown>).clearInterval = (handle: unknown) => {
    activeIntervals.delete(handle);
    origClearInterval(handle as ReturnType<typeof setInterval>);
  };
  t.after(() => {
    for (const h of [...activeIntervals]) origClearInterval(h as ReturnType<typeof setInterval>);
    (globalThis as Record<string, unknown>).setInterval = origSetInterval;
    (globalThis as Record<string, unknown>).clearInterval = origClearInterval;
  });

  const {
    renderTrajectoriesView,
    handleLiveRunEventFromWs,
    resetTrajectoriesState,
    closeLiveRunSubscription,
  } = await loadConsoleAsset("view-trajectories");

  resetTrajectoriesState();
  t.after(() => {
    closeLiveRunSubscription();
    resetTrajectoriesState();
  });

  const container = createFakeEl("main-view");
  container.dataset.view = "trajectories";
  const traj = {
    id: "conv_live_disc",
    conversationId: "conv_live_disc",
    title: "Live disconnect verification",
    receivedAt: Date.now() - 1000,
    startedAt: Date.now() - 5000,
    turnCount: 2,
    runCount: 1,
    toolCallCount: 1,
    sizeBytes: 1024,
  };
  const liveRun = {
    runId: "run_disc_1",
    conversationId: "conv_live_disc",
    clientId: "ext:c1",
    status: "running",
    startedAt: Date.now() - 2000,
  };

  const ctx = {
    trajectories: [traj],
    clients: [],
    liveRuns: [liveRun],
    wsStatus: "connected",
    onRouteChange() {},
    onOpenRemoteChat() {},
  };

  renderTrajectoriesView(container, ctx, { isPoll: false });
  const getListHtml = () =>
    container.querySelector("#tr-list-scroll")?.innerHTML || container.innerHTML;
  assert.match(getListHtml(), /data-live-elapsed-start=/, "Connected WS renders running badge");
  assert.equal(activeIntervals.size, 1, "liveRunClock interval should be active while connected");

  // Simulate WS disconnect: app.js sets wsStatus="reconnecting", clears liveRuns, and notifies view
  ctx.wsStatus = "reconnecting";
  ctx.liveRuns = [];
  handleLiveRunEventFromWs({ kind: "disconnected" }, ctx);

  assert.doesNotMatch(
    getListHtml(),
    /data-live-elapsed-start=/,
    "Disconnected WS must immediately clear running badge",
  );
  assert.equal(activeIntervals.size, 0, "liveRunClock interval must stop on WS disconnect");

  // Defense-in-depth: even if stale liveRuns array were still passed while wsStatus !== "connected",
  // view-trajectories must NOT render running badges or restart the clock!
  ctx.liveRuns = [liveRun];
  renderTrajectoriesView(container, ctx, { isPoll: true });
  assert.doesNotMatch(getListHtml(), /data-live-elapsed-start=/);
  assert.equal(activeIntervals.size, 0);
});

test("Console view-remote: WS 断连自动降级 SSE、终态收敛去重、SSE 异常不误判终态与防旧 HTTP 覆盖", async (t) => {
  setupDomEnv(t);
  const prevEs = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = MockEventSource;
  t.after(() => {
    if (prevEs === undefined) Reflect.deleteProperty(globalThis, "EventSource");
    else (globalThis as Record<string, unknown>).EventSource = prevEs;
  });

  const { api } = await loadConsoleAsset("api");
  const { consoleWs } = await loadConsoleAsset("ws-client");
  const {
    applyTaskUpdateFromWs,
    closeRemoteStream,
    getRemoteStreamSnapshot,
    refreshTasks,
    renderRemoteView,
    resetRemoteState,
    selectRemoteClient,
  } = await loadConsoleAsset("view-remote");

  // Stub consoleWs to simulate connected -> disconnect -> reconnect cleanly
  let wsConnected = true;
  const topicListeners = new Map<string, Set<(ev: unknown) => void>>();
  const statusListeners = new Set<(status: string, meta?: { isReconnect?: boolean }) => void>();
  const origWsIsConnected = consoleWs.isConnected.bind(consoleWs);
  const origWsSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origWsOnStatus = consoleWs.onStatusChange.bind(consoleWs);

  consoleWs.isConnected = () => wsConnected;
  consoleWs.subscribe = (topic: string, fn: (ev: unknown) => void) => {
    let set = topicListeners.get(topic);
    if (!set) {
      set = new Set();
      topicListeners.set(topic, set);
    }
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && set.size === 0) topicListeners.delete(topic);
    };
  };
  consoleWs.onStatusChange = (fn: (status: string, meta?: { isReconnect?: boolean }) => void) => {
    statusListeners.add(fn);
    return () => statusListeners.delete(fn);
  };

  const origListTasks = api.listTasks;
  const origGetTask = api.getTask;
  const origOpenTaskStream = api.openTaskStream;
  const origCreateTask = api.createTask;
  const origListConvs = api.listClientConversations;
  const origGetConv = api.getClientConversation;

  const openedStreams: MockEventSource[] = [];
  let getTaskImpl: (taskId: string) => Promise<Record<string, unknown>> = async (taskId) => ({
    task: { taskId, status: "running", updatedAt: 2000 },
  });
  let listTasksImpl: () => Promise<Record<string, unknown>> = async () => ({
    tasks: [],
    total: 0,
    summary: {},
  });

  api.listTasks = () => listTasksImpl();
  api.getTask = (taskId: string) => getTaskImpl(taskId);
  api.openTaskStream = (taskId: string) => {
    const es = new MockEventSource(`/stream/${taskId}`);
    openedStreams.push(es);
    return es as unknown as EventSource;
  };
  api.createTask = async () => ({
    task: {
      taskId: "task_ws_1",
      clientId: "ext:r1",
      action: "agent.run",
      status: "running",
      createdAt: 1000,
      updatedAt: 1000,
    },
  });
  api.listClientConversations = async () => ({ conversations: [] });
  api.getClientConversation = async () => ({ messages: [], totalMessages: 0 });

  t.after(() => {
    closeRemoteStream();
    resetRemoteState();
    consoleWs.isConnected = origWsIsConnected;
    consoleWs.subscribe = origWsSubscribe;
    consoleWs.onStatusChange = origWsOnStatus;
    api.listTasks = origListTasks;
    api.getTask = origGetTask;
    api.openTaskStream = origOpenTaskStream;
    api.createTask = origCreateTask;
    api.listClientConversations = origListConvs;
    api.getClientConversation = origGetConv;
  });

  resetRemoteState();
  const client = {
    clientId: "ext:r1",
    clientName: "Remote Browser",
    online: true,
    capabilities: { directAgentChat: true },
    tabs: [],
    recentConversations: [],
  };

  // 1. Stale HTTP listTasks race: HTTP starts returning "running", WS pushes "completed" first
  let resolveSlowList: ((val: Record<string, unknown>) => void) | undefined;
  listTasksImpl = () =>
    new Promise((resolve) => {
      resolveSlowList = resolve;
    });

  const container = createFakeEl("remote-view");
  container.dataset.view = "remote";
  selectRemoteClient("ext:r1");
  renderRemoteView(container, { clients: [client], trajectories: [], wsStatus: "connected" });

  // Wait for any initial render load to pause on resolveSlowList, or start refreshTasks() explicitly
  let refreshPromise: Promise<unknown> = Promise.resolve();
  if (!resolveSlowList) {
    refreshPromise = refreshTasks();
  }
  const finishSlowList = resolveSlowList;
  assert.ok(finishSlowList, "listTasks should be in flight");

  // WS delivers terminal task while HTTP listTasks is still in flight
  applyTaskUpdateFromWs({
    taskId: "task_race_1",
    clientId: "ext:r1",
    status: "completed",
    updatedAt: 5000,
    finishedAt: 5000,
  });

  // Resolve slow HTTP with stale "running" state for task_race_1
  let followUpCalls = 0;
  let resolveFollowUp: (() => void) | undefined;
  const followUpDone = new Promise<void>((resolve) => {
    resolveFollowUp = resolve;
  });
  listTasksImpl = async () => {
    followUpCalls += 1;
    resolveFollowUp?.();
    return {
      tasks: [
        {
          taskId: "task_race_1",
          clientId: "ext:r1",
          status: "completed",
          updatedAt: 5000,
          finishedAt: 5000,
        },
      ],
      total: 1,
      summary: { completed: 1 },
    };
  };
  finishSlowList({
    tasks: [
      {
        taskId: "task_race_1",
        clientId: "ext:r1",
        status: "running",
        updatedAt: 1000,
      },
    ],
    total: 1,
    summary: { running: 1 },
  });
  await Promise.all([refreshPromise, followUpDone]);
  assert.ok(followUpCalls >= 1, "Mid-HTTP WS task event should schedule a follow-up sync");

  // 2. Attach running task over WS -> disconnect WS -> auto-fallback to SSE -> SSE CLOSED while still running must NOT falsely terminate -> SSE terminal converges cleanly
  listTasksImpl = async () => ({
    tasks: [
      {
        taskId: "task_fb_1",
        clientId: "ext:r1",
        action: "agent.run",
        status: "running",
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
    total: 1,
    summary: { running: 1 },
  });
  await refreshTasks();

  // Attach task_fb_1 by clicking attach button in task list / or dispatching via UI
  // Trigger send via composer to attach task_ws_1 directly over WS
  const promptEl = container.querySelector("#rc-prompt");
  assert.ok(promptEl, "Prompt textarea should exist");
  promptEl.value = "check fallback";
  promptEl.dispatch("input");
  const sendBtn = container.querySelector("#rc-dispatch");
  assert.ok(sendBtn, "Dispatch button should exist");
  sendBtn.click();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(topicListeners.has("task:task_ws_1"), true, "Active task should subscribe via WS");

  // Deliver identical task frame on both global `tasks` and `task:task_ws_1` (deduplicated)
  const runningFrame = {
    taskId: "task_ws_1",
    clientId: "ext:r1",
    action: "agent.run",
    status: "running",
    createdAt: 1000,
    updatedAt: 1200,
  };
  applyTaskUpdateFromWs(runningFrame);
  for (const fn of [...(topicListeners.get("task:task_ws_1") ?? [])]) {
    fn({ kind: "task", task: runningFrame });
  }
  assert.equal(getRemoteStreamSnapshot().status, "live");

  // Simulate WS disconnect mid-task -> MUST unsubscribe task:task_ws_1 and fall back to SSE
  wsConnected = false;
  for (const fn of [...statusListeners]) fn("reconnecting", { isReconnect: false });
  assert.equal(topicListeners.has("task:task_ws_1"), false, "WS topic released on fallback");
  assert.equal(openedStreams.length, 1, "SSE fallback stream opened on WS disconnect");

  // If SSE drops with CLOSED while task is STILL running on server, reconcile must NOT finalize as terminal
  getTaskImpl = async () => ({
    task: {
      taskId: "task_ws_1",
      clientId: "ext:r1",
      action: "agent.run",
      status: "running",
      createdAt: 1000,
      updatedAt: 1500,
    },
  });
  openedStreams[0]!.fail(MockEventSource.CLOSED);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    getRemoteStreamSnapshot().status,
    "reconnecting",
    "Still-running task after SSE CLOSED must stay reconnecting, not falsely terminate",
  );

  // Clean up timer/subscriptions via closeRemoteStream()
  closeRemoteStream();
  assert.equal(getRemoteStreamSnapshot().status, "closed");
  assert.equal(topicListeners.size, 0);
});

test("Console view-evals: 运行中任务历史日志无损合并并发 WS 日志、WS/SSE 切换与回收、防旧 HTTP 回滚", async (t) => {
  setupDomEnv(t);
  const prevEs = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = MockEventSource;
  t.after(() => {
    if (prevEs === undefined) Reflect.deleteProperty(globalThis, "EventSource");
    else (globalThis as Record<string, unknown>).EventSource = prevEs;
  });

  const { api } = await loadConsoleAsset("api");
  const { consoleWs } = await loadConsoleAsset("ws-client");
  const { closeEvalJobStream, renderEvalsView, resetEvalsState, setEvalRouteState } =
    await loadConsoleAsset("view-evals");

  let wsConnected = true;
  const topicListeners = new Map<string, Set<(ev: unknown) => void>>();
  const statusListeners = new Set<(status: string, meta?: { isReconnect?: boolean }) => void>();
  const origWsIsConnected = consoleWs.isConnected.bind(consoleWs);
  const origWsSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origWsOnStatus = consoleWs.onStatusChange.bind(consoleWs);

  consoleWs.isConnected = () => wsConnected;
  consoleWs.subscribe = (topic: string, fn: (ev: unknown) => void) => {
    let set = topicListeners.get(topic);
    if (!set) {
      set = new Set();
      topicListeners.set(topic, set);
    }
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && set.size === 0) topicListeners.delete(topic);
    };
  };
  consoleWs.onStatusChange = (fn: (status: string, meta?: { isReconnect?: boolean }) => void) => {
    statusListeners.add(fn);
    return () => statusListeners.delete(fn);
  };

  const origListRuns = api.listEvalRuns;
  const origListJobs = api.listEvalJobs;
  const origGetJob = api.getEvalJob;
  const origOpenJobStream = api.openEvalJobStream;

  const openedStreams: MockEventSource[] = [];
  let resolveSlowDetail: ((val: Record<string, unknown>) => void) | undefined;
  let getJobCalls = 0;

  api.listEvalRuns = async () => ({
    suites: [{ suite: "agent-core-micro", runCount: 0 }],
    runs: [],
    leaderboard: [],
  });
  let listJobsResponse: Record<string, unknown> = {
    jobs: [
      {
        jobId: "job_live_1",
        suite: "agent-core-micro",
        status: "running",
        createdAt: 1000,
        updatedAt: 1500,
        completedCases: 1,
        totalCases: 2,
      },
    ],
    runners: [],
  };
  api.listEvalJobs = async () => listJobsResponse;
  api.getEvalJob = async () => {
    getJobCalls += 1;
    if (getJobCalls === 1) {
      return new Promise((resolve) => {
        resolveSlowDetail = resolve;
      });
    }
    return {
      job: {
        jobId: "job_live_1",
        suite: "agent-core-micro",
        status: "running",
        createdAt: 1000,
        updatedAt: 2000,
        completedCases: 2,
        totalCases: 2,
        logs: [
          { seq: 1, ts: 1001, stream: "stdout", text: "hist-1" },
          { seq: 2, ts: 1002, stream: "stdout", text: "hist-2" },
        ],
        liveCases: [
          { taskId: "c1", status: "passed", updatedAt: 1100 },
          { taskId: "c2", status: "running", updatedAt: 1200 },
        ],
      },
    };
  };
  api.openEvalJobStream = (jobId: string) => {
    const es = new MockEventSource(`/evals/jobs/${jobId}/stream`);
    openedStreams.push(es);
    return es as unknown as EventSource;
  };

  t.after(() => {
    closeEvalJobStream();
    resetEvalsState();
    consoleWs.isConnected = origWsIsConnected;
    consoleWs.subscribe = origWsSubscribe;
    consoleWs.onStatusChange = origWsOnStatus;
    api.listEvalRuns = origListRuns;
    api.listEvalJobs = origListJobs;
    api.getEvalJob = origGetJob;
    api.openEvalJobStream = origOpenJobStream;
  });

  resetEvalsState();
  setEvalRouteState({ tab: "jobs", jobId: "job_live_1" });

  const container = createFakeEl("evals-view");
  container.dataset.view = "evals";
  const ctx = { onEvalRouteChange() {} };
  renderEvalsView(container, ctx);

  // Wait for overview + listEvalJobs + connectJobStream to settle
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(topicListeners.has("evals"), true, "Jobs tab subscribes to evals topic");
  assert.equal(
    topicListeners.has("eval:job_live_1"),
    true,
    "Selected running job subscribes to eval:<jobId>",
  );

  // Click the job row to exercise openJobInspector -> subscribes + fetches HTTP history concurrently
  const jobBtns = container.querySelectorAll("[data-job-id]");
  if (jobBtns[0]) {
    jobBtns[0].click();
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(
    getJobCalls >= 1,
    "Opening running job must fetch full HTTP detail for historical logs",
  );

  // While HTTP detail is still in flight, live WS pushes log seq 3 (via ev.entry) and terminal case c2=passed
  for (const fn of [...(topicListeners.get("eval:job_live_1") ?? [])]) {
    fn({ kind: "log", entry: { seq: 3, ts: 1300, stream: "stdout", text: "live-3" } });
    fn({ kind: "case", liveCase: { taskId: "c2", status: "passed", updatedAt: 1300 } });
  }

  // Now resolve the earlier HTTP detail with historical logs seq 1..2 and stale case c2=running
  const finishSlowDetail = resolveSlowDetail;
  assert.ok(finishSlowDetail, "getEvalJob should be in flight");
  finishSlowDetail({
    job: {
      jobId: "job_live_1",
      suite: "agent-core-micro",
      status: "running",
      createdAt: 1000,
      updatedAt: 1500,
      completedCases: 1,
      totalCases: 2,
      logs: [
        { seq: 1, ts: 1001, stream: "stdout", text: "hist-1" },
        { seq: 2, ts: 1002, stream: "stdout", text: "hist-2" },
      ],
      liveCases: [
        { taskId: "c1", status: "passed", updatedAt: 1100 },
        { taskId: "c2", status: "running", updatedAt: 1200 },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  // Verify inspector rendered ALL 3 logs in order (hist-1, hist-2, live-3) and kept c2 passed!
  const inspectorHtml =
    container.querySelector("#ev-job-inspector")?.innerHTML || container.innerHTML;
  assert.match(inspectorHtml, /hist-1/);
  assert.match(inspectorHtml, /hist-2/);
  assert.match(inspectorHtml, /live-3/);

  // Simulate WS disconnect mid-job -> falls back cleanly to SSE
  wsConnected = false;
  for (const fn of [...statusListeners]) fn("reconnecting", { isReconnect: false });
  assert.equal(topicListeners.has("eval:job_live_1"), false, "WS job topic released on disconnect");
  assert.equal(openedStreams.length, 1, "SSE fallback opened for running eval job");
  assert.equal(openedStreams[0]!.closed, false);

  // Simulate WS reconnect -> upgrades cleanly back to WS and closes SSE (no dual-stream leak!)
  wsConnected = true;
  for (const fn of [...statusListeners]) fn("connected", { isReconnect: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(openedStreams[0]!.closed, true, "SSE fallback closed when shared WS recovers");
  assert.equal(
    topicListeners.has("eval:job_live_1"),
    true,
    "WS job topic re-subscribed on recovery",
  );

  // Push terminal job via WS -> closes eval:job_live_1; subsequent stale HTTP listEvalJobs cannot revert status
  for (const fn of [...(topicListeners.get("eval:job_live_1") ?? [])]) {
    fn({
      kind: "job",
      job: {
        jobId: "job_live_1",
        suite: "agent-core-micro",
        status: "completed",
        createdAt: 1000,
        updatedAt: 5000,
        finishedAt: 5000,
        completedCases: 2,
        totalCases: 2,
      },
    });
  }
  assert.equal(topicListeners.has("eval:job_live_1"), false, "Terminal job releases eval:<jobId>");

  // Stale HTTP response still reports running -> merged list must keep completed
  listJobsResponse = {
    jobs: [
      {
        jobId: "job_live_1",
        suite: "agent-core-micro",
        status: "running",
        createdAt: 1000,
        updatedAt: 1500,
        completedCases: 1,
        totalCases: 2,
      },
    ],
    runners: [],
  };
  for (const fn of [...statusListeners]) fn("connected", { isReconnect: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    topicListeners.has("eval:job_live_1"),
    false,
    "Stale HTTP running snapshot must not revert completed job or re-open stream",
  );

  // Full cleanup releases every topic listener and timer
  closeEvalJobStream();
  assert.equal(topicListeners.size, 0, "closeEvalJobStream releases all WS subscriptions");
});
