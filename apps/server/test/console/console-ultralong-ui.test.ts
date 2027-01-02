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
      for (const item of childrenByAttr) {
        if (matchSelector(sel, item)) out.push(item.el);
      }
      for (const child of childrenById.values()) {
        out.push(...child.querySelectorAll(sel));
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
    replaceWith(next) {
      next.parentElement = el.parentElement;
      el.isConnected = false;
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
    focus() {},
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

  const storage = new Map<string, string>([["duoflow_console_locale", "zh-CN"]]);
  const bodyEl = createFakeEl("body", "BODY");
  const toastRoot = createFakeEl("df-toasts");
  bodyEl.appendChild(toastRoot);
  const docListeners = new Map<string, Set<(ev?: unknown) => void>>();
  let visibilityState: "visible" | "hidden" = "visible";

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
  const origIsConnected = consoleWs.isConnected.bind(consoleWs);
  const origSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origOnStatusChange = consoleWs.onStatusChange.bind(consoleWs);
  const origGetClientConv = api.getClientConversation;
  const origGetClientConvMsg = api.getClientConversationMessage;
  const origGetClientConvs = api.getClientConversations;
  const origListTasks = api.listTasks;

  consoleWs.isConnected = () => true;
  consoleWs.onStatusChange = () => () => {};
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
    consoleWs.onStatusChange = origOnStatusChange;
    api.getClientConversation = origGetClientConv;
    api.getClientConversationMessage = origGetClientConvMsg;
    api.getClientConversations = origGetClientConvs;
    api.listTasks = origListTasks;
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      CSS: prevCss,
      HTMLElement: prevHtmlEl,
      requestAnimationFrame: prevRaf,
      cancelAnimationFrame: prevCancelRaf,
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
