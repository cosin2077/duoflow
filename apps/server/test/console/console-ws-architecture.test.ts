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
    Array.isArray(welcome.capabilities) &&
      welcome.capabilities.includes("live-runs:status") &&
      welcome.capabilities.includes("subscribed-ack"),
    "console.welcome must advertise live-runs:status and subscribed-ack capabilities",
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

  // Subscribe lightweight statusWs to live-runs:status -> receives subscribed ack AND triggers telemetry.watch enabled=true
  statusWs.send(JSON.stringify({ type: "subscribe", topics: ["live-runs:status"] }));
  const statusSubscribed = await statusQ.next((m) => m.type === "subscribed");
  assert.deepEqual(statusSubscribed.topics, ["live-runs:status"]);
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
        progress: {
          total: 2,
          completed: 1,
          passed: 1,
          failed: 0,
          blocked: 0,
          currentTaskId: "c2",
          phase: "running",
        },
      },
    ],
    activeCount: 1,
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
        progress: {
          total: 2,
          completed: 2,
          passed: 2,
          failed: 0,
          blocked: 0,
          currentTaskId: null,
          phase: "running",
        },
        logs: [
          { seq: 1, ts: 1001, level: "info", text: "hist-1" },
          { seq: 2, ts: 1002, level: "info", text: "hist-2" },
        ],
        liveCases: [
          { taskId: "c1", status: "passed", updatedAt: 1100 },
          { taskId: "c2", status: "failed", updatedAt: 1200 },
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

  // While HTTP detail is still in flight, live WS pushes log seq 3 (via ev.entry) and newer retry_passed for c2
  for (const fn of [...(topicListeners.get("eval:job_live_1") ?? [])]) {
    fn({ kind: "log", entry: { seq: 3, ts: 1300, level: "info", text: "live-3" } });
    fn({ kind: "case", liveCase: { taskId: "c2", status: "retry_passed", updatedAt: 1300 } });
  }

  // Now resolve the earlier HTTP detail with historical logs seq 1..2 and stale failed@1200 for c2
  const finishSlowDetail = resolveSlowDetail;
  assert.ok(finishSlowDetail, "getEvalJob should be in flight");
  finishSlowDetail({
    job: {
      jobId: "job_live_1",
      suite: "agent-core-micro",
      status: "running",
      createdAt: 1000,
      updatedAt: 1500,
      progress: {
        total: 2,
        completed: 1,
        passed: 1,
        failed: 1,
        blocked: 0,
        currentTaskId: "c2",
        phase: "running",
      },
      logs: [
        { seq: 1, ts: 1001, level: "info", text: "hist-1" },
        { seq: 2, ts: 1002, level: "info", text: "hist-2" },
      ],
      liveCases: [
        { taskId: "c1", status: "passed", updatedAt: 1100 },
        { taskId: "c2", status: "failed", updatedAt: 1200 },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  // Verify inspector rendered ALL 3 logs in order (hist-1, hist-2, live-3) and kept newer c2 retry_passed!
  const inspectorHtml =
    container.querySelector("#ev-job-inspector")?.innerHTML || container.innerHTML;
  assert.match(inspectorHtml, /hist-1/);
  assert.match(inspectorHtml, /hist-2/);
  assert.match(inspectorHtml, /live-3/);
  assert.match(inspectorHtml, /c2 · retry_passed/);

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
        progress: {
          total: 2,
          completed: 2,
          passed: 2,
          failed: 0,
          blocked: 0,
          currentTaskId: null,
          phase: "completed",
        },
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
        progress: {
          total: 2,
          completed: 1,
          passed: 1,
          failed: 0,
          blocked: 0,
          currentTaskId: "c2",
          phase: "running",
        },
      },
    ],
    activeCount: 1,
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

test("Round 2 回归：view-remote 同任务 SSE 重挂保留缓冲、切新任务清空、终态单次触发与持续失败有界退避", async (t) => {
  setupDomEnv(t);
  const prevEs = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = MockEventSource;
  t.after(() => {
    if (prevEs === undefined) Reflect.deleteProperty(globalThis, "EventSource");
    else (globalThis as Record<string, unknown>).EventSource = prevEs;
  });

  // Accelerate retry backoff timers >= 1500ms so we can deterministically test full retry cap quickly
  const origSetTimeout = globalThis.setTimeout;
  const scheduledDelays: number[] = [];
  (globalThis as Record<string, unknown>).setTimeout = (
    fn: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    const delay = Number(ms ?? 0);
    if (delay >= 1500) {
      scheduledDelays.push(delay);
      return origSetTimeout(fn, 10, ...args);
    }
    return origSetTimeout(fn, ms, ...args);
  };
  t.after(() => {
    (globalThis as Record<string, unknown>).setTimeout = origSetTimeout;
  });

  const { api } = await loadConsoleAsset("api");
  const { consoleWs } = await loadConsoleAsset("ws-client");
  const {
    closeRemoteStream,
    getRemoteStreamSnapshot,
    renderRemoteView,
    resetRemoteState,
    selectRemoteClient,
  } = await loadConsoleAsset("view-remote");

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
  let createdCount = 0;
  const getTaskImpl: (taskId: string) => Promise<Record<string, unknown>> = async (taskId) => ({
    task: {
      taskId,
      clientId: "ext:r2",
      action: "agent.run",
      status: "running",
      createdAt: 1000,
      updatedAt: 1500,
    },
  });

  api.listTasks = async () => ({ tasks: [], total: 0, summary: {} });
  api.getTask = (taskId: string) => getTaskImpl(taskId);
  api.openTaskStream = (taskId: string) => {
    const es = new MockEventSource(`/stream/${taskId}`);
    openedStreams.push(es);
    return es as unknown as EventSource;
  };
  api.createTask = async () => {
    createdCount += 1;
    return {
      task: {
        taskId: `task_r2_${createdCount}`,
        clientId: "ext:r2",
        action: "agent.run",
        status: "running",
        createdAt: 1000 * createdCount,
        updatedAt: 1000 * createdCount,
      },
    };
  };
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
    clientId: "ext:r2",
    clientName: "R2 Browser",
    online: true,
    capabilities: { directAgentChat: true },
    tabs: [],
    recentConversations: [],
  };
  const container = createFakeEl("remote-view");
  container.dataset.view = "remote";
  selectRemoteClient("ext:r2");
  renderRemoteView(container, { clients: [client], trajectories: [], wsStatus: "connected" });

  // Dispatch task_r2_1
  const dispatchPrompt = async (text: string) => {
    const promptEl = container.querySelector("#rc-prompt");
    assert.ok(promptEl);
    promptEl.value = text;
    promptEl.dispatch("input");
    const sendBtn = container.querySelector("#rc-dispatch");
    assert.ok(sendBtn);
    sendBtn.click();
    await new Promise((r) => origSetTimeout(r, 25));
  };

  await dispatchPrompt("first task");
  assert.equal(topicListeners.has("task:task_r2_1"), true);

  // Receive text, reasoning, and tool step before WS drops
  for (const fn of [...(topicListeners.get("task:task_r2_1") ?? [])]) {
    fn({ kind: "delta", delta: { kind: "text", text: "keep-this" } });
    fn({ kind: "delta", delta: { kind: "reasoning", text: "keep-reason" } });
    fn({
      kind: "delta",
      delta: { kind: "tool_call", text: "browser_click", detail: { toolName: "browser_click" } },
    });
  }
  const beforeDrop = getRemoteStreamSnapshot();
  assert.equal(beforeDrop.text, "keep-this");
  assert.equal(beforeDrop.reasoning, "keep-reason");
  assert.equal(beforeDrop.steps.length, 1);

  // WS drops -> falls back to SSE -> SSE CLOSED -> retry re-attaches same task preserving buffer
  wsConnected = false;
  for (const fn of [...statusListeners]) fn("reconnecting", { isReconnect: false });
  assert.equal(openedStreams.length, 1);

  scheduledDelays.length = 0;
  openedStreams[0]?.fail(MockEventSource.CLOSED);
  await new Promise((r) => origSetTimeout(r, 60));
  assert.equal(openedStreams.length, 2, "Should re-attach SSE for same active task");
  const afterReconnect = getRemoteStreamSnapshot();
  assert.equal(afterReconnect.text, "keep-this", "Text must survive same-task SSE reconnect");
  assert.equal(
    afterReconnect.reasoning,
    "keep-reason",
    "Reasoning must survive same-task SSE reconnect",
  );
  assert.equal(afterReconnect.steps.length, 1, "Steps must survive same-task SSE reconnect");
  assert.equal(scheduledDelays[0], 1500, "First retry delay must be 1500ms");

  // Persistent failures must use exponential backoff and stop at bounded retry cap (MAX_STREAM_RETRIES = 6)
  for (let i = 1; i <= 10; i += 1) {
    const curStream = openedStreams[openedStreams.length - 1];
    if (!curStream || curStream.closed) break;
    curStream.fail(MockEventSource.CLOSED);
    await new Promise((r) => origSetTimeout(r, 40));
  }
  const retryDelays = scheduledDelays.filter((d) => d !== 3200);
  assert.equal(retryDelays.length, 6, "Persistent failures must stop after 6 bounded retries");
  assert.deepEqual(
    retryDelays,
    [1500, 3000, 6000, 12000, 24000, 30000],
    "Retry delays must follow capped exponential backoff",
  );
  assert.equal(
    getRemoteStreamSnapshot().status,
    "disconnected",
    "After exhausting retry cap, stream settles to disconnected (not completed) without unbounded requests",
  );

  // Terminal convergence fires once; switching to a NEW task clears old buffer
  wsConnected = true;
  await dispatchPrompt("second task");
  assert.equal(topicListeners.has("task:task_r2_2"), true);
  const afterSwitch = getRemoteStreamSnapshot();
  assert.equal(afterSwitch.taskId, "task_r2_2");
  assert.equal(afterSwitch.text, "", "Switching to new task must clear previous text");
  assert.equal(afterSwitch.reasoning, "", "Switching to new task must clear previous reasoning");
  assert.equal(afterSwitch.steps.length, 0, "Switching to new task must clear previous steps");

  // Deliver duplicate terminal frames for task_r2_2 -> converges cleanly once
  const terminalTask = {
    taskId: "task_r2_2",
    clientId: "ext:r2",
    action: "agent.run",
    status: "completed",
    createdAt: 2000,
    updatedAt: 2500,
    finishedAt: 2500,
  };
  const listenersBefore = [...(topicListeners.get("task:task_r2_2") ?? [])];
  for (const fn of listenersBefore) fn({ kind: "task", task: terminalTask });
  assert.equal(topicListeners.has("task:task_r2_2"), false);
  assert.equal(getRemoteStreamSnapshot().status, "closed");
});

test("Round 2 回归：轨迹并发合并保留变更记录 & WS onSubscribed 在订阅确认后触发校准（含旧服务端兼容）", async (t) => {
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

  const { ConsoleWsClient, createTrajectoryWsTracker } = await loadConsoleAsset("ws-client");

  // 1. Exact concurrent reloadTrajectories + refreshLiveData tracker regression
  const tracker = createTrajectoryWsTracker();
  const before = tracker.snapshotSeq();
  tracker.recordDelete("old");
  tracker.recordUpsert({ id: "new", receivedAt: 100 });

  const laterMerged = tracker.mergeHttpList(
    [{ id: "new", receivedAt: 100 }],
    tracker.snapshotSeq(),
  );
  const earlierMerged = tracker.mergeHttpList([{ id: "old", receivedAt: 10 }], before);
  assert.deepEqual(
    laterMerged.map((x: { id: string }) => x.id),
    ["new"],
  );
  assert.deepEqual(
    earlierMerged.map((x: { id: string }) => x.id),
    ["new"],
    "Earlier in-flight HTTP merge after a later merge must still drop deleted 'old' and retain 'new'",
  );

  // 2. onSubscribed waits for server 'subscribed' ack on capable server (never fires prematurely on open)
  const client = new ConsoleWsClient();
  t.after(() => client.disconnect());
  const subEvents: Array<{ topics: string[]; isReconnect: boolean; acked: boolean }> = [];
  client.subscribe("clients", () => {});
  client.subscribe("trajectories", () => {});
  client.onSubscribed((info: { topics: string[]; isReconnect: boolean; acked: boolean }) => {
    subEvents.push(info);
  });

  client.connect();
  const s1 = createdSockets[0];
  assert.ok(s1);
  s1.emitOpen();
  assert.equal(subEvents.length, 0, "onSubscribed must not fire on raw open before server ack");

  s1.emitMessage({
    type: "console.welcome",
    heartbeatMs: 15_000,
    capabilities: ["live-runs:status", "subscribed-ack"],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(
    subEvents.length,
    0,
    "With subscribed-ack capability, must wait for actual 'subscribed' frame",
  );

  s1.emitMessage({ type: "subscribed", topics: ["clients", "trajectories"] });
  assert.equal(subEvents.length, 1);
  assert.deepEqual(subEvents[0], {
    topics: ["clients", "trajectories"],
    isReconnect: false,
    acked: true,
  });

  // 3. Legacy server without subscribed-ack falls back cleanly after console.welcome
  const legacyClient = new ConsoleWsClient();
  t.after(() => legacyClient.disconnect());
  const legacySubEvents: Array<{ topics: string[]; isReconnect: boolean; acked: boolean }> = [];
  legacyClient.subscribe("clients", () => {});
  legacyClient.onSubscribed((info: { topics: string[]; isReconnect: boolean; acked: boolean }) => {
    legacySubEvents.push(info);
  });
  legacyClient.connect();
  const s2 = createdSockets[1];
  assert.ok(s2);
  s2.emitOpen();
  s2.emitMessage({ type: "console.welcome", heartbeatMs: 15_000 });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(legacySubEvents.length, 1);
  assert.equal(legacySubEvents[0]?.acked, false);
});

test("Round 2 回归：view-evals 离页失效在途详情不复活订阅、返回恢复订阅、liveCases 与 progress.completed 合并、全局 activeCount 保留", async (t) => {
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
    closeEvalJobStream,
    isStaleEvalJobUpdate,
    mergeEvalLiveCases,
    renderEvalsView,
    resetEvalsState,
    setEvalRouteState,
  } = await loadConsoleAsset("view-evals");

  // 1. Direct unit checks aligned with job-store.ts:8 & :753
  const mergedCases1 = mergeEvalLiveCases(
    [{ taskId: "t1", status: "retry_passed", updatedAt: 2 }],
    [{ taskId: "t1", status: "failed", updatedAt: 1 }],
  );
  assert.equal(
    mergedCases1[0]?.status,
    "retry_passed",
    "Stale failed@1 must never overwrite newer retry_passed@2",
  );

  const mergedCases2 = mergeEvalLiveCases(
    [{ taskId: "t1", status: "failed", updatedAt: 1 }],
    [{ taskId: "t1", status: "blocked", updatedAt: 3 }],
  );
  assert.equal(mergedCases2[0]?.status, "blocked", "Newer blocked@3 must replace older failed@1");

  assert.equal(
    isStaleEvalJobUpdate(
      {
        jobId: "j1",
        status: "running",
        updatedAt: 2000,
        progress: { total: 10, completed: 5, passed: 4, failed: 1, blocked: 0 },
      },
      {
        jobId: "j1",
        status: "running",
        updatedAt: 2000,
        progress: { total: 10, completed: 3, passed: 3, failed: 0, blocked: 0 },
      },
    ),
    true,
    "Same-ms update with lower progress.completed must be rejected as stale",
  );
  assert.equal(
    isStaleEvalJobUpdate(
      {
        jobId: "j1",
        status: "running",
        updatedAt: 2000,
        progress: { total: 10, completed: 5, passed: 4, failed: 1, blocked: 0 },
      },
      {
        jobId: "j1",
        status: "running",
        updatedAt: 2000,
        progress: { total: 10, completed: 6, passed: 5, failed: 1, blocked: 0 },
      },
    ),
    false,
    "Same-ms update with higher progress.completed must be accepted",
  );

  // 2. Leave evals while detail & list HTTP are in flight -> zero subscription resurrection -> return re-subscribes
  const wsConnected = true;
  const topicListeners = new Map<string, Set<(ev: unknown) => void>>();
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
  consoleWs.onStatusChange = () => () => {};

  const origListRuns = api.listEvalRuns;
  const origListJobs = api.listEvalJobs;
  const origGetJob = api.getEvalJob;
  const origOpenJobStream = api.openEvalJobStream;

  let resolveInFlightDetail: ((val: Record<string, unknown>) => void) | undefined;
  let detailCalls = 0;

  api.listEvalRuns = async () => ({
    suites: [{ suite: "agent-core-micro", runCount: 0 }],
    runs: [],
    leaderboard: [],
  });
  let listJobsImpl = async (): Promise<Record<string, unknown>> => ({
    jobs: [
      {
        jobId: "job_A",
        suite: "agent-core-micro",
        status: "running",
        createdAt: 1000,
        updatedAt: 1500,
        progress: { total: 4, completed: 1, passed: 1, failed: 0, blocked: 0 },
      },
    ],
    activeCount: 1,
    runners: [],
  });
  api.listEvalJobs = () => listJobsImpl();
  api.getEvalJob = async () => {
    detailCalls += 1;
    if (detailCalls === 1) {
      return new Promise((resolve) => {
        resolveInFlightDetail = resolve;
      });
    }
    return {
      job: {
        jobId: "job_A",
        suite: "agent-core-micro",
        status: "running",
        createdAt: 1000,
        updatedAt: 2000,
        progress: { total: 4, completed: 2, passed: 2, failed: 0, blocked: 0 },
        logs: [{ seq: 1, ts: 1001, level: "info", text: "returned-log" }],
        liveCases: [],
      },
    };
  };
  api.openEvalJobStream = (jobId: string) =>
    new MockEventSource(`/evals/jobs/${jobId}/stream`) as unknown as EventSource;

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
  setEvalRouteState({ tab: "jobs", jobId: "job_A" });
  const container = createFakeEl("evals-view");
  container.dataset.view = "evals";
  const ctx = { onEvalRouteChange() {} };
  renderEvalsView(container, ctx);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(topicListeners.has("eval:job_A"), true, "Initially subscribed to eval:job_A");
  const finishDetail = resolveInFlightDetail;
  assert.ok(finishDetail, "Initial getEvalJob(job_A) should be in flight");

  // Simulate navigate away from evals (activeTab remains "jobs"!)
  closeEvalJobStream();
  container.dataset.view = "overview";
  assert.deepEqual([...topicListeners.keys()], [], "Leaving evals clears all subscriptions");

  // Late HTTP detail resolves AFTER leaving evals -> must NOT re-open eval:job_A!
  finishDetail({
    job: {
      jobId: "job_A",
      suite: "agent-core-micro",
      status: "running",
      createdAt: 1000,
      updatedAt: 1600,
      progress: { total: 4, completed: 1, passed: 1, failed: 0, blocked: 0 },
      logs: [],
      liveCases: [],
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    [...topicListeners.keys()],
    [],
    "Late in-flight getEvalJob after leaving evals must NOT re-subscribe eval:job_A",
  );

  // Return to evals -> evals & eval:job_A re-subscribe cleanly (eval:A -> [] -> eval:A)
  container.dataset.view = "evals";
  renderEvalsView(container, ctx);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(topicListeners.has("evals"), true, "Returning to evals re-subscribes evals");
  assert.equal(
    topicListeners.has("eval:job_A"),
    true,
    "Returning to evals re-subscribes eval:job_A",
  );

  // 3. 50 completed jobs + 1 active job at #51 loaded via lightweight limit=100 summaryOnly list
  closeEvalJobStream();
  resetEvalsState();
  const capturedListParams: Array<Record<string, unknown>> = [];
  const fiftyCompleted = Array.from({ length: 50 }, (_, idx) => ({
    jobId: `job_done_${idx}`,
    suite: "agent-core-micro",
    status: "completed",
    createdAt: 5000 - idx,
    updatedAt: 5000 - idx,
    finishedAt: 5000 - idx,
    progress: { total: 1, completed: 1, passed: 1, failed: 0, blocked: 0 },
    logs: [],
    liveCases: [],
    summaryOnly: true,
  }));
  const activeJob51 = {
    jobId: "job_active_51",
    suite: "agent-core-micro",
    status: "running",
    createdAt: 1000,
    updatedAt: 1500,
    finishedAt: null,
    progress: { total: 5, completed: 1, passed: 1, failed: 0, blocked: 0 },
    logs: [],
    liveCases: [],
    summaryOnly: true,
  };
  api.listEvalJobs = (params: Record<string, unknown> = {}) => {
    capturedListParams.push(params);
    return listJobsImpl();
  };
  listJobsImpl = async () => ({
    jobs: [...fiftyCompleted, activeJob51],
    activeCount: 1,
    runners: [],
  });

  setEvalRouteState({ tab: "scoreboard" });
  container.dataset.view = "evals";
  renderEvalsView(container, ctx);
  await new Promise((r) => setTimeout(r, 30));

  assert.deepEqual(
    capturedListParams[0],
    { limit: 100, summaryOnly: true },
    "Console must request lightweight summaryOnly list with limit=100",
  );
  assert.equal(
    topicListeners.has("evals"),
    true,
    "Active job #51 in 100-item lightweight list must keep evals subscription active on scoreboard tab",
  );
  const badgeEl = container.querySelector("#ev-jobs-tab-badge");
  assert.ok(badgeEl, "#ev-jobs-tab-badge must exist");
  assert.equal(
    container.querySelector("#ev-open-active-job") !== null,
    true,
    "Topbar active job banner must render for active job #51",
  );

  // Push WS running progress for job #51 -> activeJobCount MUST remain 1 (no double-counting to 2!)
  for (const fn of [...(topicListeners.get("evals") ?? [])]) {
    fn({
      kind: "job",
      job: {
        ...activeJob51,
        updatedAt: 2000,
        progress: { total: 5, completed: 3, passed: 3, failed: 0, blocked: 0 },
      },
    });
  }
  assert.equal(
    badgeEl.textContent,
    "1",
    "WS running progress for job #51 must NOT double-count activeJobCount to 2",
  );
  assert.equal(badgeEl.hidden, false);

  // Push WS completed for job #51 -> activeJobCount MUST drop to 0 (not stuck at 1!)
  for (const fn of [...(topicListeners.get("evals") ?? [])]) {
    fn({
      kind: "job",
      job: {
        ...activeJob51,
        status: "completed",
        updatedAt: 3000,
        finishedAt: 3000,
        progress: { total: 5, completed: 5, passed: 5, failed: 0, blocked: 0 },
      },
    });
  }
  assert.equal(
    badgeEl.textContent,
    "0",
    "Completed job #51 must drop activeJobCount badge cleanly to 0",
  );
  assert.equal(badgeEl.hidden, true, "Active jobs badge must be hidden when activeJobCount is 0");

  closeEvalJobStream();
  assert.equal(topicListeners.size, 0);
});

test("Round 3 回归：view-remote 重绘不抢重试退避/不绕过次数上限，重试耗尽保留显式重连恢复且保留缓冲", async (t) => {
  setupDomEnv(t);
  const prevEs = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = MockEventSource;
  t.after(() => {
    if (prevEs === undefined) Reflect.deleteProperty(globalThis, "EventSource");
    else (globalThis as Record<string, unknown>).EventSource = prevEs;
  });

  const origSetTimeout = globalThis.setTimeout;
  const retryCallbacks: Array<{ delay: number; run: () => void }> = [];
  (globalThis as Record<string, unknown>).setTimeout = (
    fn: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    const delay = Number(ms ?? 0);
    // Capture backoff timers (1500, 3000, 6000, 12000, 24000, 30000); ignore toast timer (3200)
    if (delay >= 1500 && delay !== 3200) {
      let cleared = false;
      const handle = { __fakeRetry: true, cancel: () => (cleared = true) };
      retryCallbacks.push({
        delay,
        run: () => {
          if (!cleared) fn(...args);
        },
      });
      return handle as unknown as ReturnType<typeof setTimeout>;
    }
    return origSetTimeout(fn, ms, ...args);
  };
  const origClearTimeout = globalThis.clearTimeout;
  (globalThis as Record<string, unknown>).clearTimeout = (handle: unknown) => {
    if (
      handle &&
      typeof handle === "object" &&
      "__fakeRetry" in handle &&
      "cancel" in handle &&
      typeof (handle as { cancel?: unknown }).cancel === "function"
    ) {
      (handle as { cancel: () => void }).cancel();
      return;
    }
    origClearTimeout(handle as ReturnType<typeof setTimeout>);
  };
  t.after(() => {
    (globalThis as Record<string, unknown>).setTimeout = origSetTimeout;
    (globalThis as Record<string, unknown>).clearTimeout = origClearTimeout;
  });

  const { api } = await loadConsoleAsset("api");
  const { consoleWs } = await loadConsoleAsset("ws-client");
  const {
    closeRemoteStream,
    getRemoteStreamSnapshot,
    renderRemoteView,
    resetRemoteState,
    selectRemoteClient,
  } = await loadConsoleAsset("view-remote");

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
  let resolveGetTask: ((val: Record<string, unknown>) => void) | undefined;
  let holdGetTask = false;
  let createdCount = 0;

  api.listTasks = async () => ({ tasks: [], total: 0, summary: {} });
  api.getTask = (taskId: string) => {
    const runningRes = {
      task: {
        taskId,
        clientId: "ext:r3",
        resolvedClientId: "ext:r3",
        target: { clientId: "ext:r3" },
        action: "agent.run",
        status: "running",
        createdAt: 1000,
        updatedAt: 1500,
      },
    };
    if (holdGetTask) {
      holdGetTask = false;
      return new Promise((resolve) => {
        resolveGetTask = () => resolve(runningRes);
      });
    }
    return Promise.resolve(runningRes);
  };
  api.openTaskStream = (taskId: string) => {
    const es = new MockEventSource(`/stream/${taskId}`);
    openedStreams.push(es);
    return es as unknown as EventSource;
  };
  api.createTask = async () => {
    createdCount += 1;
    return {
      task: {
        taskId: `task_r3_${createdCount}`,
        clientId: "ext:r3",
        resolvedClientId: "ext:r3",
        target: { clientId: "ext:r3" },
        action: "agent.run",
        status: "running",
        createdAt: 1000 * createdCount,
        updatedAt: 1000 * createdCount,
      },
    };
  };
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
    clientId: "ext:r3",
    clientName: "R3 Browser",
    online: true,
    capabilities: { directAgentChat: true },
    tabs: [],
    recentConversations: [],
  };
  const container = createFakeEl("remote-view");
  container.dataset.view = "remote";
  selectRemoteClient("ext:r3");
  renderRemoteView(container, { clients: [client], trajectories: [], wsStatus: "connected" });

  // Dispatch task_r3_1 and stream text/reasoning/steps
  const promptEl = container.querySelector("#rc-prompt");
  assert.ok(promptEl);
  promptEl.value = "r3 task";
  promptEl.dispatch("input");
  container.querySelector("#rc-dispatch")?.click();
  await new Promise((r) => origSetTimeout(r, 25));

  for (const fn of [...(topicListeners.get("task:task_r3_1") ?? [])]) {
    fn({ kind: "delta", delta: { kind: "text", text: "keep-this" } });
    fn({ kind: "delta", delta: { kind: "reasoning", text: "keep-reason" } });
    fn({
      kind: "delta",
      delta: {
        kind: "tool_call",
        text: "browser_snapshot",
        detail: { toolName: "browser_snapshot" },
      },
    });
  }

  // Drop WS -> SSE fallback opens stream #1
  wsConnected = false;
  for (const fn of [...statusListeners]) fn("reconnecting", { isReconnect: false });
  assert.equal(openedStreams.length, 1);

  // 1. SSE CLOSED while getTask is STILL in flight -> manual redraw must NOT hijack reconcile
  holdGetTask = true;
  openedStreams[0]?.fail(MockEventSource.CLOSED);
  await new Promise((r) => origSetTimeout(r, 10));
  renderRemoteView(
    container,
    { clients: [client], trajectories: [], wsStatus: "reconnecting" },
    { isPoll: false },
  );
  assert.equal(
    openedStreams.length,
    1,
    "Redraw during in-flight reconcile must not open extra stream",
  );
  assert.equal(getRemoteStreamSnapshot().text, "keep-this");

  // Resolve getTask -> enters backoff timer (1500ms)
  const finishGetTask = resolveGetTask;
  assert.ok(finishGetTask);
  finishGetTask({});
  await new Promise((r) => origSetTimeout(r, 15));
  assert.equal(getRemoteStreamSnapshot().status, "reconnecting");
  assert.equal(retryCallbacks.length, 1);

  // 2. Manual redraw during backoff wait -> must NOT open stream or wipe buffer or reset backoff
  renderRemoteView(
    container,
    { clients: [client], trajectories: [], wsStatus: "reconnecting" },
    { isPoll: false },
  );
  assert.equal(openedStreams.length, 1, "Redraw during retry backoff must NOT open stream #2");
  assert.equal(getRemoteStreamSnapshot().text, "keep-this", "Buffer must stay intact on redraw");
  assert.equal(getRemoteStreamSnapshot().reasoning, "keep-reason");
  assert.equal(getRemoteStreamSnapshot().steps.length, 1);

  // Fire backoff timer -> stream #2 opens with buffer intact
  retryCallbacks.shift()?.run();
  assert.equal(openedStreams.length, 2, "Backoff timer opens stream #2");
  assert.equal(getRemoteStreamSnapshot().status, "live");
  assert.equal(getRemoteStreamSnapshot().text, "keep-this");

  // 3. Exhaust remaining 5 retries (total 6)
  for (let i = 0; i < 6; i += 1) {
    openedStreams[openedStreams.length - 1]?.fail(MockEventSource.CLOSED);
    await new Promise((r) => origSetTimeout(r, 15));
    const nextTimer = retryCallbacks.shift();
    if (nextTimer) nextTimer.run();
  }
  const streamsAtExhaustion = openedStreams.length;
  assert.equal(streamsAtExhaustion, 7, "Initial stream + 6 bounded retries = 7 total attempts");
  assert.equal(
    getRemoteStreamSnapshot().status,
    "disconnected",
    "Exhausted stream must report disconnected (never masquerade as completed)",
  );
  assert.equal(getRemoteStreamSnapshot().text, "keep-this");

  // Manual redraw after exhaustion must NOT bypass retry cap, and must render explicit reconnect button
  renderRemoteView(
    container,
    { clients: [client], trajectories: [], wsStatus: "reconnecting" },
    { isPoll: false },
  );
  assert.equal(
    openedStreams.length,
    streamsAtExhaustion,
    "Redraw after retry exhaustion must NOT bypass MAX_STREAM_RETRIES",
  );
  const reconnectBtn = container.querySelector("#rc-stream-reconnect");
  assert.ok(reconnectBtn, "Explicit reconnect button must be rendered when stream is disconnected");
  assert.notEqual(
    reconnectBtn.style.display,
    "none",
    "Reconnect button must be visible when stream is disconnected",
  );
  assert.doesNotMatch(
    container.innerHTML,
    /id="rc-view-stream-traj" style=""/,
    "Exhausted running task must not masquerade as completed",
  );

  // 4. Clicking explicit reconnect button recovers stream, resets retry budget, and preserves buffer
  reconnectBtn.click();
  assert.equal(
    openedStreams.length,
    streamsAtExhaustion + 1,
    "Manual reconnect button must open a fresh stream",
  );
  assert.equal(getRemoteStreamSnapshot().status, "live");
  assert.equal(getRemoteStreamSnapshot().text, "keep-this", "Manual reconnect preserves text");
  assert.equal(getRemoteStreamSnapshot().reasoning, "keep-reason");
  assert.equal(getRemoteStreamSnapshot().steps.length, 1);

  // Clean up
  closeRemoteStream();
  assert.equal(getRemoteStreamSnapshot().status, "closed");
});

test("Round 3 回归：Eval Jobs HTTP summaryOnly 轻量列表兼容与 Console 选中详情按需补全", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-eval-summary-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "secret-token", WA_ROOT_API_ALIAS: "true" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const loginRes = await app.inject({
    method: "POST",
    url: `${API}/console/auth/login`,
    payload: { mode: "token", token: "secret-token" },
  });
  assert.equal(loginRes.statusCode, 200);
  const cookie = extractCookie(loginRes.headers["set-cookie"], "duoflow_console_sid");

  // Enqueue a job, claim it via runner pull, and report heavy logs + liveCases
  const createRes = await app.inject({
    method: "POST",
    url: `${API}/console/evals/jobs`,
    headers: { authorization: "Bearer secret-token" },
    payload: { suite: "agent-core-micro" },
  });
  assert.equal(createRes.statusCode, 201);
  const createdJob = (createRes.json() as { job: { jobId: string } }).job;

  const pullRes = await app.inject({
    method: "POST",
    url: `${API}/evals/runners/pull`,
    headers: { authorization: "Bearer secret-token" },
    payload: {
      runnerId: "runner-r3",
      runnerName: "R3 Runner",
      suites: ["agent-core-micro"],
      waitMs: 50,
    },
  });
  assert.equal(pullRes.statusCode, 200);
  const claimed = (pullRes.json() as { job: { jobId: string; claimToken: string } }).job;
  assert.equal(claimed.jobId, createdJob.jobId);

  const progressRes = await app.inject({
    method: "POST",
    url: `${API}/evals/jobs/${createdJob.jobId}/progress`,
    headers: { authorization: "Bearer secret-token" },
    payload: {
      claimToken: claimed.claimToken,
      phase: "running",
      total: 3,
      completed: 1,
      passed: 1,
      logs: Array.from({ length: 20 }, (_, i) => ({
        level: "info",
        text: `detailed-eval-log-line-${i}-${"x".repeat(80)}`,
      })),
      cases: [{ taskId: "case-1", status: "passed", durationSec: 2.5, turns: 3 }],
    },
  });
  assert.equal(progressRes.statusCode, 200);

  // 1. summaryOnly=true returns lightweight summaries (empty logs/liveCases, summaryOnly=true)
  const summaryRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/jobs?limit=100&summaryOnly=true`,
    headers: { cookie },
  });
  assert.equal(summaryRes.statusCode, 200);
  const summaryBody = summaryRes.json() as {
    jobs: Array<{
      jobId: string;
      summaryOnly?: boolean;
      logs: unknown[];
      liveCases: unknown[];
      progress: { completed: number };
    }>;
    activeCount: number;
  };
  assert.equal(summaryBody.activeCount, 1);
  assert.equal(summaryBody.jobs.length, 1);
  assert.equal(summaryBody.jobs[0]?.summaryOnly, true);
  assert.deepEqual(summaryBody.jobs[0]?.logs, []);
  assert.deepEqual(summaryBody.jobs[0]?.liveCases, []);
  assert.equal(summaryBody.jobs[0]?.progress.completed, 1);

  // 2. Default API (without summaryOnly) remains backward-compatible with full logs & liveCases
  const fullListRes = await app.inject({
    method: "GET",
    url: `${API}/console/evals/jobs`,
    headers: { cookie },
  });
  assert.equal(fullListRes.statusCode, 200);
  const fullListBody = fullListRes.json() as {
    jobs: Array<{
      jobId: string;
      summaryOnly?: boolean;
      logs: unknown[];
      liveCases: unknown[];
    }>;
  };
  assert.equal(fullListBody.jobs[0]?.summaryOnly, undefined);
  assert.ok(
    (fullListBody.jobs[0]?.logs.length ?? 0) >= 20,
    "Default listEvalJobs must retain full logs for backward compatibility",
  );
  assert.equal(fullListBody.jobs[0]?.liveCases.length, 1);
  assert.ok(
    summaryRes.body.length < fullListRes.body.length * 0.4,
    `Expected summaryOnly payload (${summaryRes.body.length}B) to be much smaller than full list (${fullListRes.body.length}B)`,
  );

  // 3. Console view-evals auto-hydrates full logs/liveCases via getEvalJob when inspecting a summaryOnly job,
  //    and subsequent summaryOnly list refreshes preserve loaded logs/liveCases.
  setupDomEnv(t);
  const { api } = await loadConsoleAsset("api");
  const { consoleWs } = await loadConsoleAsset("ws-client");
  const { closeEvalJobStream, renderEvalsView, resetEvalsState, setEvalRouteState } =
    await loadConsoleAsset("view-evals");

  const origWsIsConnected = consoleWs.isConnected.bind(consoleWs);
  const origWsSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origWsOnStatus = consoleWs.onStatusChange.bind(consoleWs);
  consoleWs.isConnected = () => true;
  consoleWs.subscribe = () => () => {};
  consoleWs.onStatusChange = () => () => {};

  const origListRuns = api.listEvalRuns;
  const origListJobs = api.listEvalJobs;
  const origGetJob = api.getEvalJob;
  let getJobCalls = 0;

  api.listEvalRuns = async () => ({
    suites: [{ suite: "agent-core-micro", runCount: 0 }],
    runs: [],
    leaderboard: [],
  });
  api.listEvalJobs = async () => ({
    jobs: summaryBody.jobs,
    activeCount: summaryBody.activeCount,
    runners: [],
  });
  api.getEvalJob = async (jobId: string) => {
    getJobCalls += 1;
    const detailRes = await app.inject({
      method: "GET",
      url: `${API}/console/evals/jobs/${encodeURIComponent(jobId)}`,
      headers: { cookie },
    });
    return detailRes.json() as Record<string, unknown>;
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
  });

  resetEvalsState();
  // Enter jobs tab WITHOUT pre-selecting a jobId so auto-selection picks the summaryOnly job
  setEvalRouteState({ tab: "jobs", jobId: "" });
  const container = createFakeEl("evals-view");
  container.dataset.view = "evals";
  renderEvalsView(container, { onEvalRouteChange() {} });
  await new Promise((r) => setTimeout(r, 40));

  assert.ok(
    getJobCalls >= 1,
    "Auto-selected summaryOnly job on jobs tab must hydrate via getEvalJob",
  );
  const inspectorHtml =
    container.querySelector("#ev-job-inspector")?.innerHTML || container.innerHTML;
  assert.match(
    inspectorHtml,
    /detailed-eval-log-line-0/,
    "Hydrated inspector must display full logs",
  );
  assert.match(inspectorHtml, /case-1/, "Hydrated inspector must display liveCases");

  // Subsequent summaryOnly list refresh must preserve already-loaded logs & liveCases
  renderEvalsView(container, { onEvalRouteChange() {} });
  await new Promise((r) => setTimeout(r, 30));
  const afterRefreshHtml =
    container.querySelector("#ev-job-inspector")?.innerHTML || container.innerHTML;
  assert.match(
    afterRefreshHtml,
    /detailed-eval-log-line-0/,
    "Subsequent summaryOnly list refresh must preserve hydrated logs",
  );
  assert.match(
    afterRefreshHtml,
    /case-1/,
    "Subsequent summaryOnly list refresh must preserve hydrated liveCases",
  );

  closeEvalJobStream();
});
