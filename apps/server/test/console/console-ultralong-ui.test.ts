import assert from "node:assert/strict";
import test from "node:test";

/**
 * Targeted UI / state-machine tests for P0 + P1 + P2 ultra-long conversation & live-tail Console behavior:
 * - Follow-Tail vs Reading-History state machine & unread badge
 * - Always-pinned Live Run Dock (remote + native browser run + preview toggle + multi-observer adoption)
 * - Visibility-gated `conv:<clientId>:<convId>` WS channel subscribe/unsubscribe
 * - Summary mode lazy single-message expansion (`conversations.message.get`) in-place DOM patch
 * - Compaction Epoch Divider & P2 Navigator / Filters / Jump-to-#N / Jump-to-Latest-Compaction
 */

interface FakeElement {
  id: string;
  tagName: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  className: string;
  hidden: boolean;
  disabled: boolean;
  value: string;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  isConnected: boolean;
  parentElement: FakeElement | null;
  innerHTML: string;
  textContent: string;
  firstElementChild: FakeElement | null;
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    toggle: (c: string, force?: boolean) => boolean;
    contains: (c: string) => boolean;
  };
  addEventListener: (type: string, fn: (ev?: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev?: unknown) => void) => void;
  dispatch: (type: string, ev?: Record<string, unknown>) => void;
  querySelector: (sel: string) => FakeElement | null;
  querySelectorAll: (sel: string) => FakeElement[];
  appendChild: (child: FakeElement) => FakeElement;
  append: (...nodes: unknown[]) => void;
  replaceWith: (next: FakeElement) => void;
  remove: () => void;
  click: () => void;
  setAttribute: (name: string, val: string) => void;
  getAttribute: (name: string) => string | null;
  removeAttribute: (name: string) => void;
  contains: (node: unknown) => boolean;
  focus: () => void;
  setSelectionRange: () => void;
  scrollTo: (opts?: { top?: number }) => void;
  closest: (sel: string) => FakeElement | null;
}

function createFakeEl(id = "", tagName = "DIV"): FakeElement {
  const listeners = new Map<string, Set<(ev?: unknown) => void>>();
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const attrsForEl = (node: FakeElement): Array<[string, string]> => {
    const res: Array<[string, string]> = [];
    for (const key of [
      "data-toggle-compaction-id",
      "data-expand-msg-id",
      "data-chat-msg-id",
      "data-chat-copy",
      "data-chat-filter",
      "class",
      "id",
    ]) {
      const v = node.getAttribute(key);
      if (v !== null) res.push([key, v]);
    }
    return res;
  };
  let html = "";
  let text = "";
  const childrenById = new Map<string, FakeElement>();
  const childrenByAttr: Array<{ attrs: Record<string, string>; el: FakeElement }> = [];
  const appended: FakeElement[] = [];

  const syncFromHtml = (raw: string) => {
    childrenById.clear();
    childrenByAttr.length = 0;
    const tagRe = /<([a-z0-9-]+)([^>]*)>/gi;
    let match: RegExpExecArray | null = tagRe.exec(raw);
    while (match) {
      const tag = (match[1] ?? "div").toUpperCase();
      const attrStr = match[2] ?? "";
      const idMatch = /\bid="([^"]+)"/.exec(attrStr);
      const parsedAttrs: Record<string, string> = {};
      const attrRe = /([a-z0-9-]+)="([^"]*)"/gi;
      let am: RegExpExecArray | null = attrRe.exec(attrStr);
      while (am) {
        if (am[1]) parsedAttrs[am[1]] = am[2] ?? "";
        am = attrRe.exec(attrStr);
      }
      const hasInterestingAttr =
        Boolean(idMatch) ||
        Object.keys(parsedAttrs).some(
          (k) => k.startsWith("data-") || k === "class" || k === "type",
        );
      if (hasInterestingAttr) {
        const child = createFakeEl(idMatch?.[1] ?? "", tag);
        child.parentElement = el;
        child.isConnected = el.isConnected;
        for (const [k, v] of Object.entries(parsedAttrs)) {
          child.setAttribute(k, v);
          if (k.startsWith("data-")) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
            child.dataset[camel] = v;
          }
          if (k === "class") child.className = v;
          if (k === "value") child.value = v;
        }
        if (/\bhidden\b/.test(attrStr)) child.hidden = true;
        if (idMatch?.[1]) childrenById.set(idMatch[1], child);
        childrenByAttr.push({ attrs: parsedAttrs, el: child });
      }
      match = tagRe.exec(raw);
    }
    if (!id && !el.parentElement && tagName === "DIV" && childrenByAttr.length > 1) {
      const rootItem = childrenByAttr[0]!;
      for (let i = 1; i < childrenByAttr.length; i += 1) {
        const sub = childrenByAttr[i]!;
        sub.el.parentElement = rootItem.el;
        rootItem.el.appendChild(sub.el);
      }
    }
  };

  const matchSelector = (sel: string, item: { attrs: Record<string, string>; el: FakeElement }) => {
    const trimmed = sel.trim();
    if (trimmed.startsWith("#")) return item.el.id === trimmed.slice(1);
    if (trimmed.startsWith(".")) {
      const cls = trimmed.slice(1);
      return item.el.className.split(/\s+/).includes(cls);
    }
    const attrEq = /^\[([a-z0-9-]+)="([^"]*)"\]$/.exec(trimmed);
    if (attrEq?.[1]) {
      return item.attrs[attrEq[1]] === attrEq[2];
    }
    const attrOnly = /^\[([a-z0-9-]+)\]$/.exec(trimmed);
    if (attrOnly?.[1]) {
      return Object.hasOwn(item.attrs, attrOnly[1]);
    }
    return false;
  };

  const el: FakeElement = {
    id,
    tagName,
    dataset,
    style: {},
    className: "",
    hidden: false,
    disabled: false,
    value: "",
    scrollTop: 0,
    scrollHeight: 1200,
    clientHeight: 400,
    isConnected: true,
    parentElement: null,
    get innerHTML() {
      return html;
    },
    set innerHTML(val: string) {
      html = String(val ?? "");
      text = html.replace(/<[^>]+>/g, "");
      syncFromHtml(html);
    },
    get textContent() {
      return text;
    },
    set textContent(val: string) {
      text = String(val ?? "");
      html = text;
    },
    get firstElementChild() {
      return childrenByAttr[0]?.el ?? appended[0] ?? null;
    },
    classList: {
      add: (...c) => {
        for (const x of c) classes.add(x);
      },
      remove: (...c) => {
        for (const x of c) classes.delete(x);
      },
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : Boolean(force);
        if (on) classes.add(c);
        else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    },
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, ev = {}) {
      const eventObj = {
        currentTarget: el,
        target: el,
        preventDefault() {},
        stopPropagation() {},
        ...ev,
      };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(eventObj);
    },
    querySelector(sel) {
      if (sel.startsWith("#")) {
        const targetId = sel.slice(1);
        const direct = childrenById.get(targetId);
        if (direct) return direct;
        for (const child of childrenById.values()) {
          const found = child.querySelector(sel);
          if (found) return found;
        }
        for (const child of appended) {
          if (child.id === targetId) return child;
          const found = child.querySelector(sel);
          if (found) return found;
        }
        return null;
      }
      for (const item of childrenByAttr) {
        if (matchSelector(sel, item)) return item.el;
      }
      for (const child of childrenById.values()) {
        const found = child.querySelector(sel);
        if (found) return found;
      }
      for (const child of appended) {
        const found = child.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out: FakeElement[] = [];
      const seen = new Set<FakeElement>();
      const push = (node: FakeElement) => {
        if (!seen.has(node)) {
          seen.add(node);
          out.push(node);
        }
      };
      for (const item of childrenByAttr) {
        if (matchSelector(sel, item)) push(item.el);
      }
      for (const child of childrenById.values()) {
        for (const found of child.querySelectorAll(sel)) push(found);
      }
      for (const child of appended) {
        if (
          matchSelector(sel, {
            attrs: Object.fromEntries(attrsForEl(child)),
            el: child,
          })
        ) {
          push(child);
        }
        for (const found of child.querySelectorAll(sel)) push(found);
      }
      return out;
    },
    appendChild(child) {
      child.parentElement = el;
      child.isConnected = el.isConnected;
      appended.push(child);
      if (child.id) childrenById.set(child.id, child);
      return child;
    },
    append(...nodes) {
      for (const node of nodes) {
        if (node && typeof node === "object" && "tagName" in node) {
          el.appendChild(node as FakeElement);
        }
      }
    },
    replaceWith(next) {
      next.parentElement = el.parentElement;
      el.isConnected = false;
      next.isConnected = true;
      el.parentElement?.appendChild(next);
    },
    remove() {
      el.isConnected = false;
    },
    click() {
      el.dispatch("click");
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
    },
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    contains(node) {
      if (node === el) return true;
      for (const child of childrenById.values()) if (child.contains(node)) return true;
      for (const child of appended) if (child.contains(node)) return true;
      return false;
    },
    focus() {
      const doc = Reflect.get(globalThis, "document") as { activeElement?: unknown } | undefined;
      if (doc) doc.activeElement = el;
    },
    setSelectionRange() {},
    scrollTo(opts) {
      if (opts && typeof opts.top === "number") el.scrollTop = opts.top;
    },
    closest() {
      return null;
    },
  };
  return el;
}

async function setupUltraLongHarness(t: test.TestContext) {
  const prevDoc = Reflect.get(globalThis, "document");
  const prevWin = Reflect.get(globalThis, "window");
  const prevCss = Reflect.get(globalThis, "CSS");
  const prevHtmlEl = Reflect.get(globalThis, "HTMLElement");
  const prevRaf = Reflect.get(globalThis, "requestAnimationFrame");
  const prevCancelRaf = Reflect.get(globalThis, "cancelAnimationFrame");
  const prevEventSource = Reflect.get(globalThis, "EventSource");

  const storage = new Map<string, string>([["duoflow_console_locale", "zh-CN"]]);
  const bodyEl = createFakeEl("body", "BODY");
  const toastRoot = createFakeEl("df-toasts");
  bodyEl.appendChild(toastRoot);
  const docListeners = new Map<string, Set<(ev?: unknown) => void>>();
  let visibilityState: "visible" | "hidden" = "visible";

  interface FakeEventSource {
    url: string;
    closed: boolean;
    onopen: (() => void) | null;
    onerror: ((ev?: unknown) => void) | null;
    addEventListener: (type: string, fn: (ev: { data: string }) => void) => void;
    emit: (type: string, data: unknown) => void;
    close: () => void;
  }
  const eventSources: FakeEventSource[] = [];
  class MockEventSource implements FakeEventSource {
    url: string;
    closed = false;
    onopen: (() => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    private readonly listeners = new Map<string, Set<(ev: { data: string }) => void>>();
    constructor(url: string) {
      this.url = url;
      eventSources.push(this);
    }
    addEventListener(type: string, fn: (ev: { data: string }) => void) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }
    emit(type: string, data: unknown) {
      const payload = { data: typeof data === "string" ? data : JSON.stringify(data) };
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(payload);
    }
    close() {
      this.closed = true;
    }
  }

  Object.assign(globalThis, {
    document: {
      body: bodyEl,
      get visibilityState() {
        return visibilityState;
      },
      contains: (node: unknown) => bodyEl.contains(node),
      querySelector: () => null,
      getElementById: (id: string) =>
        id === "df-toasts" ? toastRoot : bodyEl.querySelector(`#${id}`),
      addEventListener: (type: string, fn: (ev?: unknown) => void) => {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: (ev?: unknown) => void) => {
        docListeners.get(type)?.delete(fn);
      },
      activeElement: null,
      documentElement: { lang: "zh-CN" },
      createElement: (tag: string) => createFakeEl("", tag.toUpperCase()),
    },
    window: {
      location: { pathname: "/duoflow/console", protocol: "http:", host: "127.0.0.1:8787" },
      innerWidth: 1280,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, String(v)),
        removeItem: (k: string) => void storage.delete(k),
      },
      sessionStorage: {
        getItem: (k: string) => storage.get(`sess:${k}`) ?? null,
        setItem: (k: string, v: string) => void storage.set(`sess:${k}`, String(v)),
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
    EventSource: MockEventSource,
  });

  const asset = (name: string) =>
    import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);
  const view = await asset("view-remote");
  const { api } = await asset("api");
  const { consoleWs } = await asset("ws-client");
  const { setLocale } = await asset("i18n");
  setLocale("zh-CN");

  const topicHandlers = new Map<string, Set<(ev: unknown) => void>>();
  const activeTopics = new Set<string>();
  const subscribeHistory: string[] = [];
  const resyncCalls: Array<{ topic: string; opts: Record<string, unknown> }> = [];
  const statusListeners = new Set<(status: string, meta?: { isReconnect: boolean }) => void>();
  let wsConnected = true;
  const origIsConnected = consoleWs.isConnected.bind(consoleWs);
  const origSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origRequestResync = consoleWs.requestResync.bind(consoleWs);
  const origOnStatusChange = consoleWs.onStatusChange.bind(consoleWs);
  const origGetClientConv = api.getClientConversation;
  const origGetClientConvMsg = api.getClientConversationMessage;
  const origGetClientConvs = api.getClientConversations;
  const origListTasks = api.listTasks;
  const origOpenTaskStream = api.openTaskStream;

  consoleWs.isConnected = () => wsConnected;
  consoleWs.onStatusChange = (fn: (status: string, meta?: { isReconnect: boolean }) => void) => {
    statusListeners.add(fn);
    return () => {
      statusListeners.delete(fn);
    };
  };
  consoleWs.requestResync = (topic: string, opts: Record<string, unknown> = {}) => {
    resyncCalls.push({ topic, opts });
    return true;
  };
  consoleWs.subscribe = (topic: string, handler: (ev: unknown) => void) => {
    subscribeHistory.push(topic);
    activeTopics.add(topic);
    let set = topicHandlers.get(topic);
    if (!set) {
      set = new Set();
      topicHandlers.set(topic, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) {
        topicHandlers.delete(topic);
        activeTopics.delete(topic);
      }
    };
  };

  const convCalls: Array<{ clientId: string; convId: string; opts: Record<string, unknown> }> = [];
  const msgDetailCalls: Array<{ clientId: string; convId: string; messageId: string }> = [];
  let convHandler: (
    clientId: string,
    convId: string,
    opts: Record<string, unknown>,
  ) => Promise<Record<string, unknown>> = async (_cid, convId) => ({
    ok: true,
    conversation: { id: convId, title: "Ultra-Long", revision: 1, activeStartSeq: 0 },
    messages: [],
    totalMessages: 0,
    startIndex: 0,
    endIndex: 0,
    hasMore: false,
    hasNewer: false,
    mode: "summary",
    filter: "all",
  });
  let msgDetailHandler: (
    clientId: string,
    convId: string,
    messageId: string,
  ) => Promise<Record<string, unknown>> = async (_cid, _convId, messageId) => ({
    ok: true,
    message: { id: messageId, role: "assistant", content: "FULL_HYDRATED_CONTENT" },
    toolResults: [],
  });

  api.getClientConversation = async (
    clientId: string,
    convId: string,
    opts: Record<string, unknown> = {},
  ) => {
    convCalls.push({ clientId, convId, opts });
    return convHandler(clientId, convId, opts);
  };
  api.getClientConversationMessage = async (
    clientId: string,
    convId: string,
    messageId: string,
  ) => {
    msgDetailCalls.push({ clientId, convId, messageId });
    return msgDetailHandler(clientId, convId, messageId);
  };
  api.getClientConversations = async () => ({ conversations: [] });
  api.listTasks = async () => ({ tasks: [], total: 0, summary: { active: 0 } });
  api.openTaskStream = (taskId: string) =>
    new MockEventSource(`/duoflow/api/remote-control/tasks/${taskId}/stream`);

  const container = createFakeEl("main-view");
  container.dataset.view = "remote";
  bodyEl.appendChild(container);

  const client = {
    clientId: "ext:client-ultra",
    clientName: "Chrome Ultra",
    online: true,
    tabs: [],
    capabilities: { remoteControl: true },
  };
  const ctx = {
    clients: [client],
    allClients: [client],
    getClients: () => [client],
    refreshSilently: async () => {},
    onNavigate: () => {},
  };

  t.after(() => {
    view.closeConvLiveChannel();
    view.resetRemoteState();
    consoleWs.isConnected = origIsConnected;
    consoleWs.subscribe = origSubscribe;
    consoleWs.requestResync = origRequestResync;
    consoleWs.onStatusChange = origOnStatusChange;
    api.getClientConversation = origGetClientConv;
    api.getClientConversationMessage = origGetClientConvMsg;
    api.getClientConversations = origGetClientConvs;
    api.listTasks = origListTasks;
    api.openTaskStream = origOpenTaskStream;
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      CSS: prevCss,
      HTMLElement: prevHtmlEl,
      requestAnimationFrame: prevRaf,
      cancelAnimationFrame: prevCancelRaf,
      EventSource: prevEventSource,
    });
  });

  return {
    view,
    container,
    client,
    ctx,
    convCalls,
    msgDetailCalls,
    activeTopics,
    subscribeHistory,
    resyncCalls,
    eventSources,
    setWsConnected: (connected: boolean, isReconnect = false) => {
      wsConnected = connected;
      const status = connected ? "connected" : "reconnecting";
      for (const fn of [...statusListeners]) fn(status, { isReconnect });
    },
    setConvHandler: (fn: typeof convHandler) => {
      convHandler = fn;
    },
    setMsgDetailHandler: (fn: typeof msgDetailHandler) => {
      msgDetailHandler = fn;
    },
    emitTopic: (topic: string, ev: unknown) => {
      for (const fn of [...(topicHandlers.get(topic) ?? [])]) fn(ev);
    },
    setVisibility: (next: "visible" | "hidden") => {
      visibilityState = next;
      for (const fn of [...(docListeners.get("visibilitychange") ?? [])]) fn();
    },
    getBodyHtml: () => container.querySelector("#rc-remote-body")?.innerHTML ?? container.innerHTML,
  };
}

test("Console view-remote: Live Run Dock adopts native browser run & remote task, toggles preview, and gates conv:* subscription on visibility", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:live-dock-1";
  const convTopic = `conv:${encodeURIComponent(h.client.clientId)}:${encodeURIComponent(convId)}`;

  h.setConvHandler(async () => ({
    ok: true,
    conversation: { id: convId, title: "Live Dock Session", revision: 2, activeStartSeq: 0 },
    messages: [
      { id: "m0", index: 0, role: "user", content: "Hello", timestamp: 1000 },
      { id: "m1", index: 1, role: "assistant", content: "Hi there", timestamp: 2000 },
    ],
    totalMessages: 2,
    startIndex: 0,
    endIndex: 2,
    hasMore: false,
    hasNewer: false,
    mode: "summary",
    filter: "all",
  }));

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Live Dock Session");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(h.activeTopics.has(convTopic), true, "进入会话应自动订阅 conv:* 频道");

  // 1. Emit native browser run via conv.snapshot -> Live Run Dock displays native run status
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeLiveRun: {
      runId: "run_native_1",
      clientId: h.client.clientId,
      conversationId: convId,
      status: "running",
      title: "Browser native search",
      model: "claude-4",
      stepCount: 4,
      totalTokens: 12000,
      lastStepSummary: "click · Search button",
      startedAt: Date.now() - 5000,
      updatedAt: Date.now(),
    },
  });

  const dockSlot = h.container.querySelector("#rc-live-dock-slot");
  assert.ok(dockSlot);
  assert.match(dockSlot.innerHTML, /扩展本机运行中/);
  assert.match(dockSlot.innerHTML, /click · Search button/);

  // 2. Toggle Live Run Dock preview open -> preview pane renders content
  dockSlot.querySelector("#rc-live-dock-preview-toggle")?.click();
  assert.equal(dockSlot.querySelector("#rc-live-dock-preview")?.hidden, false);

  // 3. Emit a third-party remote active task via conv:* -> observer auto-adopts task & replay
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeTask: {
      taskId: "rt_third_party",
      action: "agent.run",
      status: "running",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Third-party remote command" },
      createdAt: Date.now() - 2000,
    },
    taskStreamReplay: {
      mode: "replay",
      lastSeq: 2,
      events: [
        { seq: 1, delta: { kind: "text", text: "Streaming from another admin" } },
        { seq: 2, delta: { kind: "tool_call", detail: { name: "search_web" } } },
      ],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(h.activeTopics.has("task:rt_third_party"), true, "应自动附着到第三方运行中任务流");
  assert.equal(h.view.getConvLiveState().streamLastSeq, 2);

  // 4. Tab becomes hidden -> immediately unsubscribes conv:*; visible -> re-subscribes
  h.setVisibility("hidden");
  assert.equal(
    h.activeTopics.has(convTopic),
    false,
    "切后台必须自动退订 conv:* 释放服务端与扩展监听",
  );
  h.setVisibility("visible");
  assert.equal(h.activeTopics.has(convTopic), true, "切回前台必须自动重新订阅 conv:*");
});

test("Console view-remote: Compaction Epoch Divider, P2 Navigator/Filters, Jump-to-#N, and Summary Lazy Expand", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:mega-2000";

  h.setConvHandler(async (_cid, _conv, opts) => {
    if (opts.filter === "errors") {
      return {
        ok: true,
        conversation: { id: convId, title: "Mega 2000", revision: 9, activeStartSeq: 1500 },
        messages: [
          {
            id: "m_err_1",
            index: 1200,
            role: "assistant",
            content: "Error turn 1200",
            status: "error",
            error: "Rate limit 429",
            timestamp: 1000,
          },
        ],
        totalMessages: 2000,
        startIndex: 1200,
        endIndex: 1201,
        hasMore: false,
        hasNewer: false,
        mode: "summary",
        filter: "errors",
      };
    }
    if (typeof opts.aroundIndex === "number") {
      const idx = opts.aroundIndex;
      return {
        ok: true,
        conversation: { id: convId, title: "Mega 2000", revision: 9, activeStartSeq: 1500 },
        messages: [
          {
            id: `m_${idx}`,
            index: idx,
            role: "user",
            content: `Jumped target #${idx}`,
            timestamp: 2000,
          },
        ],
        totalMessages: 2000,
        startIndex: idx,
        endIndex: idx + 1,
        hasMore: idx > 0,
        hasNewer: idx + 1 < 2000,
        nextBeforeIndex: idx > 0 ? idx : null,
        nextAfterIndex: idx + 1 < 2000 ? idx + 1 : null,
        mode: "summary",
        filter: "all",
      };
    }
    return {
      ok: true,
      conversation: { id: convId, title: "Mega 2000", revision: 9, activeStartSeq: 1500 },
      messages: [
        {
          id: "m_comp_1500",
          index: 1500,
          role: "system",
          content: "Structured epoch summary text",
          contextSummary: {
            originalMessageCount: 1500,
            sourceTokens: 180000,
            summaryTokens: 2100,
            mode: "structured",
          },
          timestamp: 3000,
        },
        {
          id: "m_trunc_1999",
          index: 1999,
          role: "assistant",
          content: "TRUNCATED_PREVIEW...",
          contentTruncated: true,
          contentLength: 18400,
          summaryMeta: { hasToolCalls: true, toolCallCount: 2, hasReasoning: true },
          timestamp: 4000,
        },
      ],
      totalMessages: 2000,
      startIndex: 1500,
      endIndex: 2000,
      hasMore: true,
      hasNewer: false,
      nextBeforeIndex: 1500,
      mode: "summary",
      filter: "all",
    };
  });

  h.setMsgDetailHandler(async (_cid, _conv, messageId) => ({
    ok: true,
    message: {
      id: messageId,
      index: 1999,
      role: "assistant",
      content: "FULL_EXPANDED_ASSISTANT_ANSWER_18400",
      contentTruncated: false,
      timestamp: 4000,
    },
    toolResults: [],
  }));

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Mega 2000");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 25));

  const html = h.getBodyHtml();
  assert.match(html, /id="rc-chat-nav-bar"/, "超长会话应渲染 P2 导航与筛选栏");
  assert.match(html, /df-compaction-divider/, "存在 contextSummary 时应渲染上下文压缩分水岭");
  assert.match(html, /1,500/);
  assert.match(html, /data-expand-msg-id="m_trunc_1999"/, "摘要截断消息应展示按需展开完整内容按钮");
  assert.match(html, /2 次工具调用/);

  // 1. Lazy single-message expansion calls conversations.message.get
  h.container.querySelector('[data-expand-msg-id="m_trunc_1999"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.msgDetailCalls.length, 1);
  assert.equal(h.msgDetailCalls[0]?.messageId, "m_trunc_1999");

  // 2. Click "仅异常" filter -> requests filter=errors
  const errFilterBtn = h.container.querySelector('[data-chat-filter="errors"]');
  assert.ok(errFilterBtn);
  errFilterBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.convCalls.at(-1)?.opts.filter, "errors");
  assert.match(h.getBodyHtml(), /Error turn 1200/);

  // 3. Click "最近压缩点" -> activeStartSeq is 1-based (1500), so aroundIndex = 1499
  const jumpCompBtn = h.container.querySelector("#rc-chat-jump-compaction");
  assert.ok(jumpCompBtn);
  jumpCompBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.convCalls.at(-1)?.opts.aroundIndex, 1499);
  assert.match(h.getBodyHtml(), /Jumped target #1499/);
  assert.match(
    h.getBodyHtml(),
    /id="rc-chat-newer-bar"/,
    "跳转历史中间段后应显示向下加载更新消息栏",
  );
});

test("Console view-remote: P1-02 seq gap & stream.gap resync, P1-03 SSE->WS handoff without duplication, and P1-04 multi-task priority", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:stream-resilience";
  const convTopic = `conv:${encodeURIComponent(h.client.clientId)}:${encodeURIComponent(convId)}`;

  h.setConvHandler(async () => ({
    ok: true,
    conversation: { id: convId, title: "Resilience", revision: 1, activeStartSeq: 0 },
    messages: [{ id: "m0", index: 0, role: "user", content: "Start", timestamp: 1000 }],
    totalMessages: 1,
    startIndex: 0,
    endIndex: 1,
    hasMore: false,
    hasNewer: false,
    mode: "summary",
    filter: "all",
  }));

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Resilience");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((r) => setTimeout(r, 20));

  // 1. Adopt primary running task A via conv.snapshot
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeTask: {
      taskId: "rt_primary_A",
      action: "agent.run",
      status: "running",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Primary task" },
      createdAt: Date.now() - 1000,
    },
    taskStreamReplay: {
      mode: "replay",
      lastSeq: 1,
      events: [{ seq: 1, delta: { kind: "text", text: "Hello" } }],
    },
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.activeTopics.has("task:rt_primary_A"), true);
  assert.equal(h.view.getConvLiveState().streamLastSeq, 1);

  // 2. P1-04: Incoming queued task B and agent.steer C on conv:* MUST NOT hijack primary task A!
  h.emitTopic(convTopic, {
    kind: "task",
    task: {
      taskId: "rt_queued_B",
      action: "agent.run",
      status: "queued",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Queued task" },
      createdAt: Date.now(),
    },
  });
  h.emitTopic(convTopic, {
    kind: "task",
    task: {
      taskId: "rt_steer_C",
      action: "agent.steer",
      status: "running",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Steer instruction" },
      createdAt: Date.now(),
    },
  });
  assert.equal(h.activeTopics.has("task:rt_primary_A"), true);
  assert.equal(h.activeTopics.has("task:rt_queued_B"), false);
  assert.equal(h.activeTopics.has("task:rt_steer_C"), false);

  // 3. P1-02: Receiving seq=4 after seq=1 detects gap, does NOT advance streamLastSeq, and triggers requestResync!
  h.emitTopic("task:rt_primary_A", {
    kind: "delta",
    taskId: "rt_primary_A",
    seq: 4,
    delta: { kind: "text", text: "!" },
  });
  assert.equal(h.view.getConvLiveState().streamLastSeq, 1, "缺口帧不得推进 streamLastSeq");
  assert.equal(h.view.getRemoteStreamSnapshot().text, "Hello");
  assert.equal(h.resyncCalls.length, 1);
  assert.equal(h.resyncCalls[0]?.topic, "task:rt_primary_A");
  assert.equal(h.resyncCalls[0]?.opts.afterSeq, 1);

  // Deliver replay recovering seq 2..4
  h.emitTopic("task:rt_primary_A", {
    kind: "stream.replay",
    mode: "replay",
    lastSeq: 4,
    events: [
      { seq: 2, delta: { kind: "text", text: " " } },
      { seq: 3, delta: { kind: "text", text: "World" } },
      { seq: 4, delta: { kind: "text", text: "!" } },
    ],
  });
  assert.equal(h.view.getConvLiveState().streamLastSeq, 4);
  assert.equal(h.view.getRemoteStreamSnapshot().text, "Hello World!");

  // Explicit stream.gap from server backpressure triggers resync -> snapshot recovers cleanly
  h.emitTopic("task:rt_primary_A", {
    kind: "stream.gap",
    taskId: "rt_primary_A",
    lastSeq: 7,
  });
  h.emitTopic("task:rt_primary_A", {
    kind: "stream.replay",
    mode: "snapshot",
    lastSeq: 7,
    snapshot: {
      textTail: "Hello World! Recovered",
      reasoningTail: "",
      steps: [],
      lastSeq: 7,
      truncatedLeading: false,
    },
  });
  assert.equal(h.view.getConvLiveState().streamLastSeq, 7);
  assert.equal(h.view.getRemoteStreamSnapshot().text, "Hello World! Recovered");

  // 4. P1-03: WS drops -> fallback to SSE -> healthy SSE receives text -> WS reconnects -> closes SSE & replaces with authoritative snapshot (zero duplication!)
  h.setWsConnected(false);
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(h.eventSources.length >= 1, "WS 断连后应回退到 SSE");
  const activeEs = h.eventSources.at(-1)!;
  assert.equal(activeEs.closed, false);
  activeEs.emit("delta", { kind: "text", text: " SSE-part" });
  assert.equal(h.view.getRemoteStreamSnapshot().text, "Hello World! Recovered SSE-part");

  // WS reconnects while SSE is still healthy: SSE must close immediately & WS replaces buffer via snapshot!
  h.setWsConnected(true, true);
  assert.equal(activeEs.closed, true, "WS 重连后必须立即关闭健康 SSE 防止双通道重复");
  h.emitTopic("task:rt_primary_A", {
    kind: "stream.replay",
    mode: "snapshot",
    lastSeq: 9,
    snapshot: {
      textTail: "Hello World! Recovered SSE-part WS-part",
      reasoningTail: "",
      steps: [],
      lastSeq: 9,
      truncatedLeading: false,
    },
  });
  assert.equal(
    h.view.getRemoteStreamSnapshot().text,
    "Hello World! Recovered SSE-part WS-part",
    "SSE->WS 切换后必须由权威快照覆盖，严禁文本翻倍",
  );
});

test("Console view-remote: P1-05 multi-page incremental catch-up (>40 msgs), P1-06 complete+truncated+sliding-window subsumption, P2-02/03/06 UX invariants", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:catchup-subsumption";
  const convTopic = `conv:${encodeURIComponent(h.client.clientId)}:${encodeURIComponent(convId)}`;

  const longReply = "ULTRA_LONG_ANSWER_SEGMENT_".repeat(220); // > 5000 chars
  assert.ok(longReply.length > 4000);

  const backendMessages = Array.from({ length: 80 }, (_, idx) => ({
    id: `m_${idx}`,
    index: idx,
    role: idx % 2 === 0 ? "user" : "assistant",
    status: "complete",
    content: `History message #${idx}`,
    timestamp: 1000 + idx,
  }));
  // Include a truncated compaction divider at index 78 to verify P2-06 re-bind after replaceWith()
  backendMessages[78] = {
    id: "m_comp_78",
    index: 78,
    role: "system",
    status: "complete",
    content: "Compact preview...",
    contentTruncated: true,
    contentLength: 6000,
    contextSummary: {
      originalMessageCount: 78,
      sourceTokens: 50000,
      summaryTokens: 900,
      mode: "normal",
    },
    timestamp: 1078,
  } as never;

  h.setConvHandler(async (_cid, _conv, opts) => {
    const limit = typeof opts.limit === "number" ? opts.limit : 40;
    const total = backendMessages.length;
    if (typeof opts.afterIndex === "number") {
      const start = Math.min(total, opts.afterIndex);
      const end = Math.min(total, start + limit);
      return {
        ok: true,
        conversation: { id: convId, title: "Catchup", revision: total, activeStartSeq: 79 },
        messages: backendMessages.slice(start, end),
        totalMessages: total,
        startIndex: start,
        endIndex: end,
        hasMore: start > 0,
        hasNewer: end < total,
        nextBeforeIndex: start > 0 ? start : null,
        nextAfterIndex: end < total ? end : null,
        mode: "summary",
        filter: "all",
      };
    }
    const start = Math.max(0, total - limit);
    return {
      ok: true,
      conversation: { id: convId, title: "Catchup", revision: total, activeStartSeq: 79 },
      messages: backendMessages.slice(start, total),
      totalMessages: total,
      startIndex: start,
      endIndex: total,
      hasMore: start > 0,
      hasNewer: false,
      nextBeforeIndex: start > 0 ? start : null,
      nextAfterIndex: null,
      mode: "summary",
      filter: "all",
    };
  });

  h.setMsgDetailHandler(async (_cid, _conv, messageId) => ({
    ok: true,
    message: {
      id: messageId,
      index: 78,
      role: "system",
      content: "FULL_COMPACTION_SUMMARY_EXPANDED",
      contentTruncated: false,
      contextSummary: {
        originalMessageCount: 78,
        sourceTokens: 50000,
        summaryTokens: 900,
        mode: "normal",
      },
      timestamp: 1078,
    },
    toolResults: [],
  }));

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Catchup");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((r) => setTimeout(r, 25));

  // P2-06 (a): Open collapsed compaction divider -> click expand full -> replaceWith() must preserve [data-toggle-compaction-id] click binding!
  const openCompBtn = h.container.querySelector('[data-toggle-compaction-id="m_comp_78"]');
  assert.ok(openCompBtn, "压缩分水岭应渲染展开摘要按钮");
  openCompBtn.click();
  const expandCompBtn = h.container.querySelector('[data-expand-msg-id="m_comp_78"]');
  assert.ok(expandCompBtn, "展开截断的压缩摘要后应显示加载完整内容按钮");
  expandCompBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  const toggleCompBtns = h.container.querySelectorAll('[data-toggle-compaction-id="m_comp_78"]');
  const toggleCompBtn = toggleCompBtns.at(-1);
  assert.ok(toggleCompBtn, "replaceWith 替换后的压缩分水岭仍应保留折叠切换按钮");
  toggleCompBtn.click();
  assert.doesNotMatch(
    h.getBodyHtml(),
    /FULL_COMPACTION_SUMMARY_EXPANDED/,
    "replaceWith 后点击折叠按钮应能正常收起压缩摘要",
  );

  // P2-02 & P2-06 (b): Explicit Dock pause persists at bottom AND focus inside Dock is preserved across patches!
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeLiveRun: {
      runId: "run_dock_focus",
      clientId: h.client.clientId,
      conversationId: convId,
      status: "running",
      title: "Focus test",
      stepCount: 1,
      lastStepSummary: "step 1",
      startedAt: Date.now() - 1000,
      updatedAt: Date.now(),
    },
  });
  const dockSlot = h.container.querySelector("#rc-live-dock-slot");
  assert.ok(dockSlot);
  const pauseBtn = dockSlot.querySelector("#rc-live-dock-follow");
  assert.ok(pauseBtn);
  pauseBtn.click();
  assert.equal(h.view.getConvLiveState().followTail, false, "点击暂停跟随应退出跟随态");

  // Simulate scroll at bottom — explicit user pause must NOT be overwritten back to followTail=true!
  const chatMessagesEl = h.container.querySelector("#rc-chat-messages");
  assert.ok(chatMessagesEl);
  chatMessagesEl.scrollHeight = 1200;
  chatMessagesEl.clientHeight = 400;
  chatMessagesEl.scrollTop = 800; // at exact bottom
  chatMessagesEl.dispatch("scroll");
  assert.equal(
    h.view.getConvLiveState().followTail,
    false,
    "在底部显式暂停跟随时不得被 updateJumpBottomVisibility 强制改回 true",
  );

  // Focus preview button inside Dock, then trigger Dock update -> focus must stay on #rc-live-dock-preview-toggle
  const previewBtn = dockSlot.querySelector("#rc-live-dock-preview-toggle");
  assert.ok(previewBtn);
  previewBtn.focus();
  h.emitTopic(convTopic, {
    kind: "live_run.updated",
    run: {
      runId: "run_dock_focus",
      clientId: h.client.clientId,
      conversationId: convId,
      status: "running",
      title: "Focus test",
      stepCount: 2,
      lastStepSummary: "step 2",
      startedAt: Date.now() - 2000,
      updatedAt: Date.now(),
    },
  });
  assert.equal(
    (Reflect.get(globalThis, "document") as { activeElement?: FakeElement | null } | undefined)
      ?.activeElement?.id,
    "rc-live-dock-preview-toggle",
    "Dock 刷新后应恢复键盘焦点",
  );

  // Resume follow-tail via Dock button, then test P2-03 (scroll up -> reading history -> unread accumulates -> manual scroll back to bottom triggers catch-up sync!)
  dockSlot.querySelector("#rc-live-dock-follow")?.click();
  assert.equal(h.view.getConvLiveState().followTail, true);
  chatMessagesEl.scrollTop = 100; // scroll far up into history
  chatMessagesEl.dispatch("scroll");
  assert.equal(h.view.getConvLiveState().followTail, false);
  backendMessages.push({
    id: "m_p203_80",
    index: 80,
    role: "assistant",
    status: "complete",
    content: "New message while reading history",
    timestamp: 1999,
  });
  h.emitTopic(convTopic, {
    kind: "live_run.removed",
    runId: "run_dock_focus",
    clientId: h.client.clientId,
    conversationId: convId,
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(h.view.getConvLiveState().unreadNewCount >= 1, "阅读历史态收到新消息应累计未读计数");
  h.convCalls.length = 0;
  chatMessagesEl.scrollTop = 800; // manually scroll back to bottom
  chatMessagesEl.dispatch("scroll");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.view.getConvLiveState().followTail, true, "手动滚回底部应恢复跟随态");
  assert.equal(h.view.getConvLiveState().unreadNewCount, 0, "手动滚回底部应清零未读计数");
  assert.ok(
    h.convCalls.some((c) => typeof c.opts.afterIndex === "number"),
    "手动滚回底部时必须触发一次增量追齐拉取",
  );
  // P1-05: Add 100 new messages on top of index 80 (>40, requires 3 incremental afterIndex pages: 81->121->161->181)
  // AND include a long >3600-char assistant reply with status="complete" & contentTruncated=true (P1-06)
  const baseIdx = backendMessages.length; // 81
  const extraCount = 100;
  for (let i = 0; i < extraCount - 2; i += 1) {
    const idx = baseIdx + i;
    backendMessages.push({
      id: `m_${idx}`,
      index: idx,
      role: idx % 2 === 0 ? "user" : "assistant",
      status: "complete",
      content: `Burst message #${idx}`,
      timestamp: 2000 + idx,
    });
  }
  backendMessages.push({
    id: `m_${baseIdx + extraCount - 2}`,
    index: baseIdx + extraCount - 2,
    role: "user",
    status: "complete",
    content: "Final prompt",
    timestamp: 2178,
  });
  backendMessages.push({
    id: `m_${baseIdx + extraCount - 1}`,
    index: baseIdx + extraCount - 1,
    role: "assistant",
    status: "complete",
    content: `${longReply.slice(0, 3600)}…`,
    contentTruncated: true,
    contentLength: longReply.length,
    timestamp: 2179,
  } as never);

  // Complete an observed remote task with matching >3600-char output so P1-06 subsumption runs across the 80-message sliding window!
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeTask: {
      taskId: "rt_long_subsumption",
      action: "agent.run",
      status: "running",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Final prompt" },
      createdAt: Date.now() - 1000,
    },
    taskStreamReplay: {
      mode: "snapshot",
      lastSeq: 1,
      snapshot: { textTail: longReply, reasoningTail: "", steps: [], lastSeq: 1 },
    },
  });
  await new Promise((r) => setTimeout(r, 15));
  h.convCalls.length = 0;
  h.emitTopic("task:rt_long_subsumption", {
    kind: "task",
    task: {
      taskId: "rt_long_subsumption",
      action: "agent.run",
      status: "completed",
      result: longReply,
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Final prompt" },
      createdAt: Date.now() - 1000,
      finishedAt: Date.now(),
    },
  });
  await new Promise((r) => setTimeout(r, 50));

  const afterIndices = h.convCalls
    .map((c) => c.opts.afterIndex)
    .filter((v): v is number => typeof v === "number");
  assert.deepEqual(
    afterIndices,
    [77, 117, 157],
    "增量追齐超过 40 条新消息时应从末尾重叠游标连续翻页直至追齐全部 100 条",
  );
  const renderedHtml = h.getBodyHtml();
  assert.match(renderedHtml, /Burst message #178/);
  // P1-06: Local completed turn MUST be cleanly subsumed (no duplicate user/assistant bubble for "Final prompt")
  const userCopyMatches = renderedHtml.match(/data-chat-copy="Final prompt"/g) ?? [];
  assert.equal(
    userCopyMatches.length,
    1,
    "status=complete + 摘要截断 + 滑动窗口裁剪后本地轮次应被彻底吞并，不得出现重复用户气泡",
  );
  assert.equal(
    renderedHtml.includes(longReply),
    false,
    "本地未截断的长回答气泡应被已持久化的截断摘要气泡吞并，不得双份渲染",
  );
  assert.match(
    renderedHtml,
    /data-expand-msg-id="m_180"/,
    "持久化后的截断长回答应保留按需展开按钮",
  );
});

test("Console view-remote Round 2 invariants: P1-B trailing resync, P1-C in-place streaming convergence, P1-E bidirectional mutex, P2 pause-on-refresh & sparse filter", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:r2-invariants";
  const convTopic = `conv:${encodeURIComponent(h.client.clientId)}:${encodeURIComponent(convId)}`;

  // 1. P1-C: Initial tail contains an in-place streaming message (status="streaming")
  let streamingFinalized = false;
  const earlierGate: { release: (() => void) | null } = { release: null };
  let sparseFilterCall = 0;

  h.setConvHandler(async (_cid, _conv, opts) => {
    if (opts.filter === "errors") {
      sparseFilterCall += 1;
      if (sparseFilterCall === 1) {
        return {
          ok: true,
          conversation: { id: convId, title: "R2", revision: 10, activeStartSeq: 0 },
          messages: [
            {
              id: "m_err_last",
              index: 15000,
              role: "assistant",
              status: "error",
              content: "Err",
              timestamp: 1,
            },
          ],
          totalMessages: 20000,
          startIndex: 15000,
          endIndex: 15001,
          nextBeforeIndex: 15000,
          hasMore: true,
          hasNewer: false,
          mode: "summary",
          filter: "errors",
        };
      }
      // Sparse scan across 12,000 messages finds 0 matches, but cursor advanced to 3000 with hasMore=true!
      return {
        ok: true,
        conversation: { id: convId, title: "R2", revision: 10, activeStartSeq: 0 },
        messages: [],
        totalMessages: 20000,
        startIndex: 3000,
        endIndex: 15000,
        nextBeforeIndex: 3000,
        hasMore: true,
        hasNewer: false,
        mode: "summary",
        filter: "errors",
      };
    }
    if (typeof opts.aroundIndex === "number") {
      return {
        ok: true,
        conversation: { id: convId, title: "R2", revision: 10, activeStartSeq: 0 },
        messages: [
          {
            id: "m_100",
            index: 100,
            role: "user",
            status: "complete",
            content: "Anchor 100",
            timestamp: 100,
          },
        ],
        totalMessages: 200,
        startIndex: 100,
        endIndex: 101,
        nextBeforeIndex: 100,
        nextAfterIndex: 101,
        hasMore: true,
        hasNewer: true,
        mode: "summary",
        filter: "all",
      };
    }
    if (typeof opts.beforeIndex === "number") {
      await new Promise<void>((resolve) => {
        earlierGate.release = resolve;
      });
      return {
        ok: true,
        conversation: { id: convId, title: "R2", revision: 10, activeStartSeq: 0 },
        messages: [
          {
            id: "m_99",
            index: 99,
            role: "assistant",
            status: "complete",
            content: "Earlier 99",
            timestamp: 99,
          },
        ],
        totalMessages: 200,
        startIndex: 99,
        endIndex: 100,
        nextBeforeIndex: 99,
        hasMore: true,
        hasNewer: true,
        mode: "summary",
        filter: "all",
      };
    }
    return {
      ok: true,
      conversation: {
        id: convId,
        title: "R2",
        revision: streamingFinalized ? 11 : 10,
        activeStartSeq: 0,
      },
      messages: [
        {
          id: "m_198",
          index: 198,
          role: "user",
          status: "complete",
          content: "Ask",
          timestamp: 1000,
        },
        {
          id: "m_live",
          index: 199,
          role: "assistant",
          status: streamingFinalized ? "complete" : "streaming",
          content: streamingFinalized ? "FINAL_CONVERGED_ANSWER" : "Partial...",
          updatedAt: streamingFinalized ? 2000 : 1500,
          timestamp: 1500,
        },
      ],
      totalMessages: 200,
      startIndex: 198,
      endIndex: 200,
      nextBeforeIndex: 198,
      hasMore: true,
      hasNewer: false,
      mode: "summary",
      filter: "all",
    };
  });

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "R2");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(h.getBodyHtml(), /Partial\.\.\./);

  // Adopt running task, then trigger P1-B trailing resync test (2nd gap within 150ms MUST fire trailing retry!)
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeTask: {
      taskId: "rt_r2_gap",
      action: "agent.run",
      status: "running",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Ask" },
      createdAt: Date.now() - 500,
    },
    taskStreamReplay: {
      mode: "replay",
      lastSeq: 1,
      events: [{ seq: 1, delta: { kind: "text", text: "P1" } }],
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  h.resyncCalls.length = 0;
  // Gap #1 triggers immediate resync
  h.emitTopic("task:rt_r2_gap", {
    kind: "delta",
    taskId: "rt_r2_gap",
    seq: 3,
    delta: { kind: "text", text: "P3" },
  });
  assert.equal(h.resyncCalls.length, 1);
  // Gap #2 within 150ms throttle window schedules trailing retry instead of being dropped!
  h.emitTopic("task:rt_r2_gap", {
    kind: "delta",
    taskId: "rt_r2_gap",
    seq: 5,
    delta: { kind: "text", text: "P5" },
  });
  assert.equal(h.resyncCalls.length, 1);
  await new Promise((r) => setTimeout(r, 190));
  assert.equal(
    h.resyncCalls.length,
    2,
    "150ms 节流窗口内最后一次缺口必须通过 trailing timer 发起补齐",
  );

  // Complete task with SAME totalMessages=2, only m_live mutated in-place -> P1-C must converge!
  streamingFinalized = true;
  h.emitTopic("task:rt_r2_gap", {
    kind: "task",
    task: {
      taskId: "rt_r2_gap",
      action: "agent.run",
      status: "completed",
      result: "FINAL_CONVERGED_ANSWER",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Ask" },
      createdAt: Date.now() - 500,
      finishedAt: Date.now(),
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.match(
    h.getBodyHtml(),
    /FINAL_CONVERGED_ANSWER/,
    "运行中打开会话且最终消息原地更新时，终态追齐必须替换旧 streaming 消息",
  );

  // P2: Explicit pause via Dock persists even across same-conversation refresh!
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeLiveRun: {
      runId: "run_pause_refresh",
      clientId: h.client.clientId,
      conversationId: convId,
      status: "running",
      title: "Pause refresh",
      stepCount: 1,
      startedAt: Date.now() - 1000,
      updatedAt: Date.now(),
    },
  });
  h.container.querySelector("#rc-live-dock-follow")?.click();
  assert.equal(h.view.getConvLiveState().followTail, false);
  h.container.querySelector("#rc-chat-refresh-history")?.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    h.view.getConvLiveState().followTail,
    false,
    "同会话手动刷新历史时不得覆盖用户显式暂停跟随状态",
  );

  // P1-E: Bidirectional paging mutual exclusion (clicking load-newer while load-earlier is in-flight is ignored)
  const jumpInput = h.container.querySelector("#rc-chat-jump-input");
  const jumpForm = h.container.querySelector("#rc-chat-jump-form");
  if (jumpInput && jumpForm) {
    jumpInput.value = "101";
    jumpForm.dispatch("submit");
    await new Promise((r) => setTimeout(r, 20));
    const earlierBtn = h.container.querySelector("#rc-chat-load-earlier");
    const newerBtn = h.container.querySelector("#rc-chat-load-newer");
    assert.ok(earlierBtn && newerBtn);
    const beforeCalls = h.convCalls.length;
    earlierBtn.click(); // starts in-flight beforeIndex load
    newerBtn.click(); // MUST be blocked while earlier load is in flight!
    await new Promise((r) => setTimeout(r, 15));
    const callsDuringFlight = h.convCalls.slice(beforeCalls);
    assert.equal(
      callsDuringFlight.some((c) => typeof c.opts.afterIndex === "number"),
      false,
      "双向翻页并发时必须互斥，严禁制造历史空洞",
    );
    earlierGate.release?.();
    await new Promise((r) => setTimeout(r, 20));
  }

  // P2: Sparse filter page with 0 matches but cursor progress keeps hasMore=true (load-earlier button remains!)
  h.container.querySelector('[data-chat-filter="errors"]')?.click();
  await new Promise((r) => setTimeout(r, 20));
  h.container.querySelector("#rc-chat-load-earlier")?.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.match(
    h.getBodyHtml(),
    /id="rc-chat-load-earlier"/,
    "稀疏筛选空命中但游标前移时应保留继续向前翻页按钮",
  );
});

test("Console view-remote live-prod polish: deduplicated Live Dock tool summary, legacy extension jump/filter fallback, and mobile Live Dock CSS", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:legacy-client-v010133";
  const convTopic = `conv:${encodeURIComponent(h.client.clientId)}:${encodeURIComponent(convId)}`;

  // Simulate legacy extension (v0.101.33): ignores aroundIndex/filter and omits mode/filter/endIndex
  h.setConvHandler(async () => ({
    ok: true,
    conversation: { id: convId, title: "Legacy 8600", revision: 5 },
    messages: [
      { id: "m_8653", role: "user", status: "complete", content: "Normal user msg", timestamp: 10 },
      {
        id: "m_8654",
        role: "assistant",
        status: "error",
        content: "Tool execution error occurred",
        timestamp: 20,
      },
    ],
    totalMessages: 8655,
    startIndex: 8653,
    hasMore: true,
  }));

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Legacy 8600");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((r) => setTimeout(r, 20));

  // 1. Live Dock tool summary should NOT duplicate tool prefix when detail already starts with name
  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeTask: {
      taskId: "rt_dedup_tool",
      action: "agent.run",
      status: "running",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Run" },
      createdAt: Date.now() - 500,
    },
    taskStreamReplay: {
      mode: "replay",
      lastSeq: 1,
      events: [
        {
          seq: 1,
          delta: {
            kind: "tool",
            text: "file_system",
            detail: {
              toolName: "file_system",
              toolCallId: "tc_1",
              summary: "file_system · query: FIFO",
            },
          },
        },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 15));
  const dockHtml = h.getBodyHtml();
  assert.match(dockHtml, /file_system · query: FIFO/);
  assert.equal(
    dockHtml.includes("file_system · file_system"),
    false,
    "Live Dock 工具摘要不得重复拼接工具名前缀",
  );

  // 2. Legacy extension filter=errors gracefully filters client-side on the loaded window
  h.container.querySelector('[data-chat-filter="errors"]')?.click();
  await new Promise((r) => setTimeout(r, 25));
  const filteredHtml = h.getBodyHtml();
  assert.match(filteredHtml, /Tool execution error occurred/);
  assert.equal(
    filteredHtml.includes("Normal user msg"),
    false,
    "旧版扩展未实现 filter 时，控制台应在当前窗口内降级筛选，不得原样展示非异常消息",
  );

  // 3. Legacy extension aroundIndex=49 ignores jump -> must NOT stay stuck in jump mode or crash
  const jumpInput = h.container.querySelector("#rc-chat-jump-input");
  const jumpForm = h.container.querySelector("#rc-chat-jump-form");
  if (jumpInput && jumpForm) {
    jumpInput.value = "50";
    jumpForm.dispatch("submit");
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(
      h.view.getConvLiveState().followTail,
      true,
      "旧版扩展忽略定点跳转并回到尾页时，应保持尾流跟随而非误停在假跳转状态",
    );
  }
});

test("Console view-remote perf & legacy load-newer safety: non-contiguous legacy afterIndex replaces window cleanly without silent gap", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:legacy-load-newer-gap";

  let callIdx = 0;
  h.setConvHandler(async (_cid, _conv, opts) => {
    callIdx += 1;
    if (typeof opts.afterIndex === "number") {
      // Legacy v0.101.33 ignores afterIndex=8600 and returns tail [8668..8700]!
      return {
        ok: true,
        conversation: { id: convId, title: "Gap Guard", revision: 9 },
        messages: [
          { id: "m_8668", role: "user", status: "complete", content: "Tail 8668", timestamp: 8668 },
          {
            id: "m_8699",
            role: "assistant",
            status: "complete",
            content: "Tail 8699",
            timestamp: 8699,
          },
        ],
        totalMessages: 8700,
        startIndex: 8668,
        hasMore: true,
      };
    }
    if (typeof opts.aroundIndex === "number") {
      return {
        ok: true,
        conversation: { id: convId, title: "Gap Guard", revision: 9 },
        messages: [
          {
            id: "m_8500",
            index: 8500,
            role: "user",
            status: "complete",
            content: "Old 8500",
            timestamp: 8500,
          },
        ],
        totalMessages: 8700,
        startIndex: 8500,
        endIndex: 8600,
        nextBeforeIndex: 8500,
        nextAfterIndex: 8600,
        hasMore: true,
        hasNewer: true,
        mode: "summary",
        filter: "all",
      };
    }
    return {
      ok: true,
      conversation: { id: convId, title: "Gap Guard", revision: 9 },
      messages: [
        {
          id: "m_8699",
          index: 8699,
          role: "assistant",
          status: "complete",
          content: "Tail 8699",
          timestamp: 8699,
        },
      ],
      totalMessages: 8700,
      startIndex: 8699,
      endIndex: 8700,
      hasMore: true,
      hasNewer: false,
      mode: "summary",
      filter: "all",
    };
  });

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Gap Guard");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((r) => setTimeout(r, 20));

  // Jump to middle [8500..8600] so #rc-chat-load-newer appears
  const jumpInput = h.container.querySelector("#rc-chat-jump-input");
  const jumpForm = h.container.querySelector("#rc-chat-jump-form");
  assert.ok(jumpInput && jumpForm);
  jumpInput.value = "8501";
  jumpForm.dispatch("submit");
  await new Promise((r) => setTimeout(r, 25));
  assert.match(h.getBodyHtml(), /Old 8500/);

  // Click Load Newer -> legacy response jumps to 8668 (> 8600) -> MUST replace Old 8500 cleanly, NOT stitch a 68-msg hole!
  const loadNewerBtn = h.container.querySelector("#rc-chat-load-newer");
  assert.ok(loadNewerBtn);
  loadNewerBtn.click();
  await new Promise((r) => setTimeout(r, 25));
  const afterHtml = h.getBodyHtml();
  assert.match(afterHtml, /Tail 8668/);
  assert.equal(
    afterHtml.includes("Old 8500"),
    false,
    "旧版扩展返回非连续尾页时不得与旧窗口拼接制造历史空洞",
  );
  assert.ok(callIdx >= 3);
});

test("Console view-remote multi-anchor skips consecutive orphan tool bubbles via data-chat-role", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:orphan-tools-anchor";

  let pageCount = 0;
  h.setConvHandler(async (_cid, _conv, opts) => {
    pageCount += 1;
    if (typeof opts.beforeIndex === "number") {
      return {
        ok: true,
        conversation: { id: convId, title: "Orphan Tool Boundary", revision: 2 },
        messages: [
          { id: "m_10", role: "user", status: "complete", content: "Run 4 tools", timestamp: 10 },
          {
            id: "m_11",
            role: "assistant",
            status: "complete",
            content: "Executing tools",
            toolCalls: [
              { id: "tc_1", name: "fetch", arguments: "{}" },
              { id: "tc_2", name: "fetch", arguments: "{}" },
              { id: "tc_3", name: "fetch", arguments: "{}" },
              { id: "tc_4", name: "fetch", arguments: "{}" },
            ],
            timestamp: 11,
          },
        ],
        totalMessages: 20,
        startIndex: 10,
        endIndex: 12,
        hasMore: true,
      };
    }
    return {
      ok: true,
      conversation: { id: convId, title: "Orphan Tool Boundary", revision: 2 },
      messages: [
        { id: "m_12", role: "tool", toolCallId: "tc_1", content: "r1", timestamp: 12 },
        { id: "m_13", role: "tool", toolCallId: "tc_2", content: "r2", timestamp: 13 },
        { id: "m_14", role: "tool", toolCallId: "tc_3", content: "r3", timestamp: 14 },
        { id: "m_15", role: "tool", toolCallId: "tc_4", content: "r4", timestamp: 15 },
        {
          id: "m_16",
          role: "user",
          status: "complete",
          content: "Surviving user anchor",
          timestamp: 16,
        },
      ],
      totalMessages: 20,
      startIndex: 12,
      endIndex: 17,
      hasMore: true,
    };
  });

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Orphan Tool Boundary");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((r) => setTimeout(r, 25));

  const beforeHtml = h.getBodyHtml();
  assert.match(beforeHtml, /data-chat-msg-id="m_12" data-chat-role="tool"/);
  assert.match(beforeHtml, /data-chat-msg-id="m_16" data-chat-role="user"/);

  h.container.querySelector("#rc-chat-load-earlier")?.click();
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(pageCount, 2);
  const afterHtml = h.getBodyHtml();
  assert.equal(afterHtml.includes('data-chat-msg-id="m_12"'), false);
  assert.equal(afterHtml.includes('data-chat-msg-id="m_15"'), false);
  assert.match(afterHtml, /data-chat-msg-id="m_16" data-chat-role="user"/);
});

test("Console view-remote Live Dock patches elapsed/summary/preview in place without recreating action buttons", async (t) => {
  const h = await setupUltraLongHarness(t);
  const convId = "conv:live-dock-no-flicker";
  const convTopic = `conv:${encodeURIComponent(h.client.clientId)}:${encodeURIComponent(convId)}`;

  h.setConvHandler(async () => ({
    ok: true,
    conversation: { id: convId, title: "Live Dock Stability", revision: 1 },
    messages: [{ id: "m_1", role: "user", status: "complete", content: "Start", timestamp: 1 }],
    totalMessages: 1,
    startIndex: 0,
    endIndex: 1,
    hasMore: false,
  }));

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation(convId, "Live Dock Stability");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((r) => setTimeout(r, 20));

  h.emitTopic(convTopic, {
    kind: "conv.snapshot",
    activeTask: {
      taskId: "rt_no_flicker",
      action: "agent.run",
      status: "running",
      resolvedClientId: h.client.clientId,
      resolvedConvId: convId,
      input: { text: "Think" },
      createdAt: Date.now() - 4000,
    },
    taskStreamReplay: {
      mode: "replay",
      lastSeq: 1,
      events: [{ seq: 1, delta: { kind: "status", text: "streaming · 模型正在思考" } }],
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  const dockSlot = h.container.querySelector("#rc-live-dock-slot");
  assert.ok(dockSlot);
  const previewBtnBefore = dockSlot.querySelector("#rc-live-dock-preview-toggle");
  const followBtnBefore = dockSlot.querySelector("#rc-live-dock-follow");
  const steerBtnBefore = dockSlot.querySelector("#rc-live-dock-steer");
  const stopBtnBefore = dockSlot.querySelector("#rc-live-dock-stop");
  assert.ok(previewBtnBefore && followBtnBefore && steerBtnBefore && stopBtnBefore);

  // Trigger preview open + multiple live deltas + elapsed time changes
  previewBtnBefore.click();
  h.emitTopic("task:rt_no_flicker", {
    kind: "delta",
    taskId: "rt_no_flicker",
    seq: 2,
    delta: { kind: "text", text: "Hello streaming chunk 1" },
  });
  h.emitTopic("task:rt_no_flicker", {
    kind: "delta",
    taskId: "rt_no_flicker",
    seq: 3,
    delta: { kind: "text", text: " and chunk 2" },
  });
  await new Promise((r) => setTimeout(r, 90));

  // All 4 action buttons MUST keep exact DOM node identity (zero innerHTML teardown / zero hover flicker)
  assert.equal(dockSlot.querySelector("#rc-live-dock-preview-toggle"), previewBtnBefore);
  assert.equal(dockSlot.querySelector("#rc-live-dock-follow"), followBtnBefore);
  assert.equal(dockSlot.querySelector("#rc-live-dock-steer"), steerBtnBefore);
  assert.equal(dockSlot.querySelector("#rc-live-dock-stop"), stopBtnBefore);
  assert.match(
    dockSlot.querySelector("#rc-live-dock-preview")?.innerHTML || "",
    /Hello streaming chunk 1 and chunk 2/,
  );
});
