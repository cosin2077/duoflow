import assert from "node:assert/strict";
import test from "node:test";

interface FakeEl {
  id: string;
  tagName: string;
  className: string;
  isConnected: boolean;
  dataset: Record<string, string>;
  value: string;
  placeholder: string;
  disabled: boolean;
  hidden: boolean;
  textContent: string;
  innerHTML: string;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  offsetLeft: number;
  offsetWidth: number;
  offsetHeight: number;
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
  scrollIntoView(): void;
  querySelector(selector: string): FakeEl | null;
  querySelectorAll(selector: string): FakeEl[];
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatch(type: string, extra?: Record<string, unknown>): void;
  click(): void;
  setAttribute(name: string, val: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  contains(node: unknown): boolean;
  focus(): void;
  setSelectionRange(): void;
}

function createFakeEl(id = "", tagName = "DIV"): FakeEl {
  let html = "";
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const childrenById = new Map<string, FakeEl>();
  const childrenByAttr = new Map<string, FakeEl[]>();
  const appendedChildren: FakeEl[] = [];

  const registerInteractiveDescendants = (markup: string) => {
    childrenById.clear();
    childrenByAttr.clear();
    const idMatches = [
      ...markup.matchAll(/<(div|button|textarea|input|select|span)\b[^>]*?\bid="([^"]+)"/gi),
    ];
    for (const match of idMatches) {
      const childTag = (match[1] ?? "div").toUpperCase();
      const childId = match[2] ?? "";
      if (!childId || childrenById.has(childId)) continue;
      childrenById.set(childId, createFakeEl(childId, childTag));
    }
    const attrNames = [
      "data-queue-steer",
      "data-queue-edit",
      "data-queue-remove",
      "data-conv-opt-idx",
      "data-target-opt-idx",
      "data-subtab",
      "data-attach-task",
      "data-client-id",
      "data-cv-id",
    ];
    for (const attr of attrNames) {
      const list: FakeEl[] = [];
      const re = new RegExp(`<(?:button|div)\\b[^>]*?\\b${attr}="([^"]+)"`, "gi");
      for (const match of markup.matchAll(re)) {
        const val = match[1] ?? "";
        const btn = createFakeEl("", "BUTTON");
        btn.setAttribute(attr, val);
        list.push(btn);
      }
      if (list.length > 0) {
        if (attr === "data-subtab" && childrenById.has("rc-tabs-bar")) {
          const tabsBarEl = childrenById.get("rc-tabs-bar");
          if (tabsBarEl) {
            const origQsa = tabsBarEl.querySelectorAll.bind(tabsBarEl);
            tabsBarEl.querySelectorAll = (sel: string) =>
              sel === "[data-subtab]" ? list : origQsa(sel);
          }
        }
        childrenByAttr.set(attr, list);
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
    placeholder: "",
    disabled: false,
    hidden: false,
    textContent: "",
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 100,
    scrollLeft: 0,
    scrollWidth: 100,
    clientWidth: 100,
    offsetLeft: 0,
    offsetWidth: 60,
    offsetHeight: 32,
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
    append(...nodes: FakeEl[]) {
      for (const node of nodes) el.appendChild(node);
    },
    appendChild(child: FakeEl) {
      appendedChildren.push(child);
      if (child.id) childrenById.set(child.id, child);
      return child;
    },
    removeChild(child: FakeEl) {
      const idx = appendedChildren.indexOf(child);
      if (idx >= 0) appendedChildren.splice(idx, 1);
      return child;
    },
    remove() {},
    scrollIntoView() {},
    get innerHTML() {
      return html;
    },
    set innerHTML(next: string) {
      html = String(next);
      registerInteractiveDescendants(html);
    },
    querySelector(selector: string) {
      if (selector.startsWith("#")) {
        const targetId = selector.slice(1);
        for (const child of childrenById.values()) {
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
        const direct = childrenById.get(targetId);
        if (direct) return direct;
      }
      if (selector.startsWith(".")) {
        const cls = selector.slice(1).split(".")[0] ?? "";
        for (const child of appendedChildren) {
          if (child.className.split(/\s+/).includes(cls) || child.classList.contains(cls)) {
            return child;
          }
        }
      }
      return null;
    },
    querySelectorAll(selector: string) {
      const attrMatch = selector.match(/^\[([a-z0-9-]+)\]$/i);
      if (attrMatch) {
        const attr = attrMatch[1] ?? "";
        const found: FakeEl[] = [...(childrenByAttr.get(attr) ?? [])];
        for (const child of childrenById.values()) {
          found.push(...child.querySelectorAll(selector));
        }
        return found;
      }
      return [];
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type: string, extra: Record<string, unknown> = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({
          target: el,
          currentTarget: el,
          preventDefault() {},
          stopPropagation() {},
          ...extra,
        });
      }
    },
    click() {
      el.dispatch("click");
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
    contains(node: unknown) {
      if (node === el) return true;
      for (const child of childrenById.values()) {
        if (child.contains(node)) return true;
      }
      for (const child of appendedChildren) {
        if (child.contains(node)) return true;
      }
      return false;
    },
    focus() {},
    setSelectionRange() {},
  };
  return el;
}

async function setupRemoteHarness(t: test.TestContext) {
  const prevDoc = Reflect.get(globalThis, "document");
  const prevWin = Reflect.get(globalThis, "window");
  const prevCss = Reflect.get(globalThis, "CSS");
  const prevHtmlEl = Reflect.get(globalThis, "HTMLElement");
  const prevRaf = Reflect.get(globalThis, "requestAnimationFrame");
  const prevCancelRaf = Reflect.get(globalThis, "cancelAnimationFrame");
  const storage = new Map<string, string>();
  storage.set("duoflow_console_locale", "zh-CN");

  const bodyEl = createFakeEl("body", "BODY");
  const toastRoot = createFakeEl("df-toasts");
  bodyEl.appendChild(toastRoot);
  const docKeyListeners = new Set<(ev: unknown) => void>();
  Object.assign(globalThis, {
    document: {
      body: bodyEl,
      contains: (node: unknown) => bodyEl.contains(node),
      querySelector: () => null,
      getElementById: (id: string) =>
        id === "df-toasts" ? toastRoot : bodyEl.querySelector(`#${id}`),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (type === "keydown") docKeyListeners.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (type === "keydown") docKeyListeners.delete(fn);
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
        removeItem: (k: string) => void storage.delete(`sess:${k}`),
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
  const { clearAllToasts } = await asset("utils");
  setLocale("zh-CN");

  const topicHandlers = new Map<string, Set<(ev: unknown) => void>>();
  const subscribeCounts = new Map<string, number>();
  const origIsConnected = consoleWs.isConnected.bind(consoleWs);
  const origSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origOnStatusChange = consoleWs.onStatusChange.bind(consoleWs);
  const origCreateTask = api.createTask;
  const origCancelTask = api.cancelTask;
  const origGetClientConv = api.getClientConversation;
  const origListClientConvs = api.listClientConversations;
  const origListTasks = api.listTasks;

  consoleWs.isConnected = () => true;
  consoleWs.onStatusChange = () => () => {};
  consoleWs.subscribe = (topic: string, handler: (ev: unknown) => void) => {
    subscribeCounts.set(topic, (subscribeCounts.get(topic) ?? 0) + 1);
    let set = topicHandlers.get(topic);
    if (!set) {
      set = new Set();
      topicHandlers.set(topic, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set?.size === 0) topicHandlers.delete(topic);
    };
  };

  let taskSeq = 0;
  let nowTs = 1_767_145_081_000;
  const createdPayloads: Array<Record<string, unknown>> = [];
  const tasksById = new Map<string, Record<string, unknown>>();
  const historyByConv = new Map<string, Array<Record<string, unknown>>>();
  let syncCancelStatus: "cancel_requested" | "cancelled" = "cancel_requested";

  api.listTasks = async () => ({
    ok: true,
    total: tasksById.size,
    tasks: [...tasksById.values()],
    summary: {
      activeCount: 0,
      a2aTaskCount: 0,
      a2aActiveCount: 0,
      scheduledCount: 0,
      attentionCount: 0,
    },
  });

  let createTaskInterceptor:
    | ((
        payload: Record<string, unknown>,
        next: () => Promise<Record<string, unknown>>,
      ) => Promise<Record<string, unknown>>)
    | null = null;
  let historyInterceptor:
    | ((
        clientId: string,
        convId: string,
        next: () => Promise<Record<string, unknown>>,
        opts?: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>)
    | null = null;
  let clientConvsList: Array<Record<string, unknown>> = [];

  api.listClientConversations = async () => ({
    ok: true,
    conversations: clientConvsList,
  });

  api.createTask = async (payload: Record<string, unknown>) => {
    const runDefault = async () => {
      createdPayloads.push(payload);
      taskSeq += 1;
      nowTs += 1_000;
      const target = (payload.target ?? {}) as Record<string, unknown>;
      const conv = (target.conversation ?? {}) as Record<string, unknown>;
      const taskId = `rt_test_${taskSeq}`;
      const task: Record<string, unknown> = {
        taskId,
        action: payload.action,
        target,
        input: payload.input,
        resolvedClientId: String(target.clientId || "ext:reconn-1"),
        resolvedTabId: String(target.tabId || "tab-1"),
        resolvedConvId: conv.mode === "id" ? String(conv.id || "") : "conv:shared",
        status: "queued",
        blockedReason: "",
        result: "",
        error: "",
        createdAt: nowTs,
        updatedAt: nowTs,
      };
      tasksById.set(taskId, task);
      return { ok: true, task };
    };
    if (createTaskInterceptor) {
      return createTaskInterceptor(payload, runDefault);
    }
    return runDefault();
  };

  api.cancelTask = async (taskId: string) => {
    const existing = tasksById.get(taskId);
    assert.ok(existing);
    nowTs += 100;
    const updated = {
      ...existing,
      status: syncCancelStatus,
      updatedAt: nowTs,
    };
    tasksById.set(taskId, updated);
    return { ok: true, task: updated };
  };

  api.getClientConversation = async (
    clientId: string,
    convId: string,
    opts?: Record<string, unknown>,
  ) => {
    const runDefault = async () => ({
      ok: true,
      conversation: { id: convId, title: convId, messages: historyByConv.get(convId) ?? [] },
      messages: historyByConv.get(convId) ?? [],
    });
    if (historyInterceptor) {
      return historyInterceptor(clientId, convId, runDefault, opts);
    }
    return runDefault();
  };

  t.after(() => {
    view.resetRemoteState();
    clearAllToasts();
    consoleWs.isConnected = origIsConnected;
    consoleWs.subscribe = origSubscribe;
    consoleWs.onStatusChange = origOnStatusChange;
    api.createTask = origCreateTask;
    api.cancelTask = origCancelTask;
    api.getClientConversation = origGetClientConv;
    api.listClientConversations = origListClientConvs;
    api.listTasks = origListTasks;
    const restore = (key: string, prev: unknown) => {
      if (prev === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.assign(globalThis, { [key]: prev });
    };
    restore("document", prevDoc);
    restore("window", prevWin);
    restore("CSS", prevCss);
    restore("HTMLElement", prevHtmlEl);
    restore("requestAnimationFrame", prevRaf);
    restore("cancelAnimationFrame", prevCancelRaf);
  });

  const emitTaskEvent = (taskId: string, ev: Record<string, unknown>) => {
    let payload = ev;
    if (ev.kind === "task" && ev.task && typeof ev.task === "object") {
      const prev = tasksById.get(taskId);
      const rawTask = ev.task as Record<string, unknown>;
      const prevTs = Number(prev?.updatedAt || 0);
      const rawTs = Number(rawTask.updatedAt || 0);
      let nextTs = rawTs;
      if (rawTs <= prevTs) {
        nowTs = Math.max(nowTs + 100, prevTs + 100);
        nextTs = nowTs;
      }
      const normalizedTask = { ...rawTask, updatedAt: nextTs };
      tasksById.set(taskId, normalizedTask);
      payload = { ...ev, task: normalizedTask };
    }
    for (const fn of topicHandlers.get(`task:${taskId}`) ?? []) {
      fn(payload);
    }
  };

  const client = {
    clientId: "ext:reconn-1",
    clientName: "Reconn Browser",
    online: true,
    capabilities: [],
    tabs: [
      {
        tabId: "tab-1",
        host: "example.com",
        url: "https://example.com/",
        title: "Example",
        state: "idle",
        activeConvId: "conv:shared",
        recentConversations: [{ id: "conv:shared", title: "conv:shared", updatedAt: nowTs }],
      },
    ],
  };

  const container = createFakeEl("df-view");
  container.dataset.view = "remote";
  const ctx = {
    clients: [client],
    trajectories: [],
    getClients: () => [client],
    refreshSilently: () => {},
    onSelectClient: () => {},
    onSelectConv: () => {},
  };

  const setPromptAndClick = async (text: string, buttonSelector: string) => {
    const promptEl = container.querySelector("#rc-prompt");
    assert.ok(promptEl, "应存在输入框 #rc-prompt");
    promptEl.value = text;
    promptEl.dispatch("input");
    const btn = container.querySelector(buttonSelector);
    assert.ok(btn, `应存在按钮 ${buttonSelector}`);
    btn.click();
    await new Promise((resolve) => setTimeout(resolve, 15));
  };

  const getBodyHtml = () => container.querySelector("#rc-remote-body")?.innerHTML ?? "";

  const getAlertText = () => (bodyEl.querySelector("#df-toast-alert")?.textContent ?? "").trim();

  return {
    view,
    container,
    ctx,
    client,
    storage,
    tasksById,
    historyByConv,
    createdPayloads,
    subscribeCounts,
    emitTaskEvent,
    setPromptAndClick,
    getBodyHtml,
    getAlertText,
    dispatchDocKeydown(key: string) {
      const ev = {
        key,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const fn of [...docKeyListeners]) fn(ev);
    },
    getDocKeyListenerCount() {
      return docKeyListeners.size;
    },
    setSyncCancelStatus(status: "cancel_requested" | "cancelled") {
      syncCancelStatus = status;
    },
    setCreateTaskInterceptor(
      fn:
        | ((
            payload: Record<string, unknown>,
            next: () => Promise<Record<string, unknown>>,
          ) => Promise<Record<string, unknown>>)
        | null,
    ) {
      createTaskInterceptor = fn;
    },
    setClientConvsList(list: Array<Record<string, unknown>>) {
      clientConvsList = list;
    },
    setHistoryInterceptor(
      fn:
        | ((
            clientId: string,
            convId: string,
            next: () => Promise<Record<string, unknown>>,
            opts?: Record<string, unknown>,
          ) => Promise<Record<string, unknown>>)
        | null,
    ) {
      historyInterceptor = fn;
    },
  };
}

test("Console view-remote: 中途多次插话按“原指令 -> 插话(多条按序) -> 实时输出”排序，结束后不倒序且不重启流", async (t) => {
  const h = await setupRemoteHarness(t);
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:shared");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 1. 派发原指令“验证插话”并进入 running + 输出文本
  await h.setPromptAndClick("验证插话", "#rc-dispatch");
  const primary = h.tasksById.get("rt_test_1");
  assert.ok(primary);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...primary, status: "running", resolvedConvId: "conv:shared" },
  });
  h.emitTaskEvent("rt_test_1", {
    kind: "delta",
    delta: { kind: "text", text: "模拟步骤回传中" },
  });
  assert.equal(h.subscribeCounts.get("task:rt_test_1"), 1);

  // 2. 连续触发两次立即插话
  await h.setPromptAndClick("请缩短", "#rc-steer-now");
  await h.setPromptAndClick("用三点总结", "#rc-steer-now");

  assert.equal(h.createdPayloads[1]?.action, "agent.steer");
  assert.equal(h.createdPayloads[2]?.action, "agent.steer");
  assert.equal(h.subscribeCounts.get("task:rt_test_1"), 1, "插话不得重启原任务流订阅");
  assert.equal(h.subscribeCounts.get("task:rt_test_2") ?? 0, 0, "插话不得覆写或新建流订阅");

  const htmlDuring = h.getBodyHtml();
  const idxOrig = htmlDuring.indexOf("验证插话");
  const idxSteer1 = htmlDuring.indexOf("请缩短");
  const idxSteer2 = htmlDuring.indexOf("用三点总结");
  const idxOutput = htmlDuring.indexOf("模拟步骤回传中");
  assert.ok(
    idxOrig >= 0 && idxSteer1 > idxOrig && idxSteer2 > idxSteer1 && idxOutput > idxSteer2,
    "运行中顺序必须为：原指令 -> 第1条插话 -> 第2条插话 -> 实时输出",
  );
  assert.equal(
    (htmlDuring.match(/<div class="df-chat-bubble-body">验证插话<\/div>/g) ?? []).length,
    1,
    "原指令气泡不得重复渲染",
  );
  assert.equal(
    (htmlDuring.match(/data-turn-steer="true"/g) ?? []).length,
    2,
    "两条插话均应带插话标记",
  );

  // 3. 原任务完成后（模拟端历史仍为空 []），顺序必须保持不倒序
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: {
      ...primary,
      status: "completed",
      resolvedConvId: "conv:shared",
      result: "模拟任务已完成",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const htmlAfter = h.getBodyHtml();
  const afterOrig = htmlAfter.indexOf("验证插话");
  const afterSteer1 = htmlAfter.indexOf("请缩短");
  const afterSteer2 = htmlAfter.indexOf("用三点总结");
  const afterReply = htmlAfter.indexOf("模拟任务已完成");
  assert.ok(
    afterOrig >= 0 &&
      afterSteer1 > afterOrig &&
      afterSteer2 > afterSteer1 &&
      afterReply > afterSteer2,
    "任务结束后顺序必须保持：原指令 -> 多条插话 -> 完成输出",
  );
});

test("Console view-remote: 已有持久化历史时本轮插话可见且按序展示，切换会话不串消息", async (t) => {
  const h = await setupRemoteHarness(t);
  h.historyByConv.set("conv:existing", [
    { role: "user", content: "历史第一问", timestamp: 1_767_145_000_000 },
    { role: "assistant", content: "历史第一答", timestamp: 1_767_145_001_000 },
  ]);
  h.historyByConv.set("conv:other", [
    { role: "user", content: "另一会话消息", timestamp: 1_767_145_002_000 },
  ]);

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:existing");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));

  await h.setPromptAndClick("本轮原指令", "#rc-dispatch");
  const primary = h.tasksById.get("rt_test_1");
  assert.ok(primary);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...primary, status: "running", resolvedConvId: "conv:existing" },
  });
  h.emitTaskEvent("rt_test_1", {
    kind: "delta",
    delta: { kind: "text", text: "本轮实时输出" },
  });
  await h.setPromptAndClick("请补充来源", "#rc-steer-now");

  const html = h.getBodyHtml();
  const iHistU = html.indexOf("历史第一问");
  const iHistA = html.indexOf("历史第一答");
  const iOrig = html.indexOf("本轮原指令");
  const iSteer = html.indexOf("请补充来源");
  const iStream = html.indexOf("本轮实时输出");
  assert.ok(
    iHistU >= 0 && iHistA > iHistU && iOrig > iHistA && iSteer > iOrig && iStream > iSteer,
    "已有历史时本轮原指令与插话不得被隐藏，且须按序位于实时输出前",
  );

  // 本轮完成后，即使远端历史接口尚未落盘本轮新消息（仅返回旧历史），也不得吞掉本轮消息与插话
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: {
      ...primary,
      status: "completed",
      resolvedConvId: "conv:existing",
      result: "本轮最终完成回复",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const htmlDone = h.getBodyHtml();
  const dHistA = htmlDone.indexOf("历史第一答");
  const dOrig = htmlDone.indexOf("本轮原指令");
  const dSteer = htmlDone.indexOf("请补充来源");
  const dDone = htmlDone.indexOf("本轮最终完成回复");
  assert.ok(
    dHistA >= 0 && dOrig > dHistA && dSteer > dOrig && dDone > dSteer,
    "已有旧历史但本轮尚未落盘时，完成后仍须保留原指令 -> 插话 -> 最终回复",
  );

  // 切换到另一会话：不得串入 conv:existing 的原指令、插话或实时流
  h.view.selectRemoteConversation("conv:other");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const otherHtml = h.getBodyHtml();
  assert.match(otherHtml, /另一会话消息/);
  assert.doesNotMatch(otherHtml, /本轮原指令/);
  assert.doesNotMatch(otherHtml, /请补充来源/);
  assert.doesNotMatch(otherHtml, /本轮实时输出/);
});

test("Console view-remote: 取消与失败轮次在续发下一轮后保留明确终态与错误提示，不伪装成普通助手回复", async (t) => {
  const h = await setupRemoteHarness(t);
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:shared");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 1. 第一轮产生部分输出后点击停止并收到 cancelled
  await h.setPromptAndClick("验证取消", "#rc-dispatch");
  const turn1 = h.tasksById.get("rt_test_1");
  assert.ok(turn1);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...turn1, status: "running", resolvedConvId: "conv:shared" },
  });
  h.emitTaskEvent("rt_test_1", {
    kind: "delta",
    delta: { kind: "text", text: "模拟步骤回传中" },
  });
  const stopBtn = h.container.querySelector("#rc-stop-active");
  assert.ok(stopBtn);
  stopBtn.click();
  const confirmStopBtn = h.container.querySelector("#rc-stop-confirm-yes");
  assert.ok(confirmStopBtn, "点击停止后必须先展示二次确认按钮");
  confirmStopBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 15));
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...turn1, status: "cancelled", resolvedConvId: "conv:shared" },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 2. 续发第二轮“验证失败”，第一轮半截输出必须保留“已取消”终态与非完成提示
  await h.setPromptAndClick("验证失败", "#rc-dispatch");
  const htmlAfterCancel = h.getBodyHtml();
  assert.match(htmlAfterCancel, /data-turn-status="cancelled"/);
  assert.match(htmlAfterCancel, /data-turn-status-pill="cancelled">已取消</);
  assert.match(htmlAfterCancel, /df-chat-bubble-assistant is-cancelled/);
  assert.match(htmlAfterCancel, /模拟步骤回传中/);
  assert.match(htmlAfterCancel, /任务已取消，以上为取消前的部分输出/);
  const cancelledBubbleHead = htmlAfterCancel.match(
    /df-chat-bubble-assistant is-cancelled"[\s\S]*?<div class="df-chat-bubble-head">([\s\S]*?)<\/div>/,
  );
  assert.ok(cancelledBubbleHead, "应存在已取消助手气泡头");
  assert.doesNotMatch(
    cancelledBubbleHead[1] ?? "",
    /df-pill-green/,
    "已取消的历史气泡不得使用绿色普通助手徽章",
  );

  // 3. 第二轮有部分输出后失败（含 error），再发第三轮无输出直接同步取消
  const turn2 = h.tasksById.get("rt_test_2");
  assert.ok(turn2);
  h.emitTaskEvent("rt_test_2", {
    kind: "task",
    task: { ...turn2, status: "running", resolvedConvId: "conv:shared" },
  });
  h.emitTaskEvent("rt_test_2", {
    kind: "delta",
    delta: { kind: "text", text: "失败前的半截内容" },
  });
  h.emitTaskEvent("rt_test_2", {
    kind: "task",
    task: {
      ...turn2,
      status: "failed",
      resolvedConvId: "conv:shared",
      error: "工具执行超时",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 4. 第三轮同步取消（尚未产生任何输出），再发第四轮
  h.setSyncCancelStatus("cancelled");
  await h.setPromptAndClick("空输出取消", "#rc-dispatch");
  const stopBtn3 = h.container.querySelector("#rc-stop-active");
  assert.ok(stopBtn3);
  stopBtn3.click();
  const confirmStopBtn3 = h.container.querySelector("#rc-stop-confirm-yes");
  assert.ok(confirmStopBtn3);
  confirmStopBtn3.click();
  await new Promise((resolve) => setTimeout(resolve, 15));

  await h.setPromptAndClick("第四轮指令", "#rc-dispatch");
  const finalHtml = h.getBodyHtml();
  assert.match(finalHtml, /data-turn-status="failed"/);
  assert.match(finalHtml, /data-turn-status-pill="failed">失败</);
  assert.match(finalHtml, /df-chat-bubble-error[\s\S]*工具执行超时/);
  assert.match(finalHtml, /失败前的半截内容/);
  assert.match(finalHtml, /任务执行失败，以上为失败前的部分输出/);
  assert.match(finalHtml, /任务在生成回复前已取消/, "无输出即被取消的轮次也必须保留明确取消气泡");
  assert.match(finalHtml, /第四轮指令/);
});

test("Console view-remote: 排队追问 503 失败保留原文原序并暂停、不自动重试，双击不重发且成功后精确移除", async (t) => {
  const h = await setupRemoteHarness(t);
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:shared");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 1. 第一条“验证队首”进入运行态，并加入两条排队追问
  await h.setPromptAndClick("验证队首", "#rc-dispatch");
  const primary = h.tasksById.get("rt_test_1");
  assert.ok(primary);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...primary, status: "running", resolvedConvId: "conv:shared" },
  });
  await h.setPromptAndClick("队列项一", "#rc-queue-add");
  await h.setPromptAndClick("队列项二", "#rc-queue-add");

  // 2. 拦截自动派发的第二条返回 503 一次
  let attemptsForQueue1 = 0;
  h.setCreateTaskInterceptor(async (payload, next) => {
    const input = (payload.input ?? {}) as Record<string, unknown>;
    if (input.text === "队列项一") {
      attemptsForQueue1 += 1;
      const err = new Error("queue-test") as Error & { status?: number };
      err.status = 503;
      throw err;
    }
    return next();
  });

  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: {
      ...primary,
      status: "completed",
      resolvedConvId: "conv:shared",
      result: "模拟任务已完成",
    },
  });
  // 等待超过 120ms 派发延迟与额外观察窗，确认绝不自动重试
  await new Promise((resolve) => setTimeout(resolve, 260));

  assert.equal(attemptsForQueue1, 1, "503 失败后不得自动重试");
  const htmlAfter503 = h.getBodyHtml();
  const idxQ1 = htmlAfter503.indexOf("队列项一");
  const idxQ2 = htmlAfter503.indexOf("队列项二");
  assert.ok(idxQ1 >= 0 && idxQ2 > idxQ1, "503 失败后排队原文与原序必须保留在 #rc-follow-queue 中");
  assert.match(htmlAfter503, /队列已暂停/, "失败后队列必须自动暂停");
  assert.match(h.getAlertText(), /请求可能已送达.*核对/, "失败提示须明确告知可能已送达需核对");

  // 3. 恢复后端可用并挂起一次请求，快速双击 #rc-queue-run-next 仅触发一次派发，成功后精确移除队首
  let resolveRunNext!: (val: Record<string, unknown>) => void;
  let manualAttempts = 0;
  h.setCreateTaskInterceptor(async (_payload, next) => {
    manualAttempts += 1;
    const created = await next();
    return new Promise((resolve) => {
      resolveRunNext = () => resolve(created);
    });
  });

  const runNextBtn = h.container.querySelector("#rc-queue-run-next");
  assert.ok(runNextBtn);
  runNextBtn.click();
  runNextBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(manualAttempts, 1, "双击发送下一条不得重复提交");
  // 请求未完成前队首仍在队列中
  assert.match(h.getBodyHtml(), /队列项一/);

  resolveRunNext({});
  await new Promise((resolve) => setTimeout(resolve, 20));
  const htmlAfterSuccess = h.getBodyHtml();
  assert.doesNotMatch(htmlAfterSuccess, /data-queue-id="[^"]+">[\s\S]*?队列项一/);
  assert.match(htmlAfterSuccess, /队列项二/, "成功后仅移除对应项，保留后续排队项");
});

test("Console view-remote: data-queue-steer 失败保留原序、切换会话不误投、主动清空或退出后失败不复活", async (t) => {
  const h = await setupRemoteHarness(t);
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:shared");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));

  await h.setPromptAndClick("运行中主任务", "#rc-dispatch");
  const primary = h.tasksById.get("rt_test_1");
  assert.ok(primary);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...primary, status: "running", resolvedConvId: "conv:shared" },
  });
  await h.setPromptAndClick("插队A", "#rc-queue-add");
  await h.setPromptAndClick("插队B", "#rc-queue-add");

  // 1. 点击第 2 项的 data-queue-steer 并模拟 503 失败：必须保持 [插队A, 插队B] 原序并暂停
  h.setCreateTaskInterceptor(async () => {
    const err = new Error("steer-503") as Error & { status?: number };
    err.status = 503;
    throw err;
  });
  const steerBtns = h.container.querySelectorAll("[data-queue-steer]");
  assert.equal(steerBtns.length, 2);
  steerBtns[1]?.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const htmlSteerFail = h.getBodyHtml();
  const idxA = htmlSteerFail.indexOf("插队A");
  const idxB = htmlSteerFail.indexOf("插队B");
  assert.ok(idxA >= 0 && idxB > idxA, "data-queue-steer 失败后必须保留原序");
  assert.match(htmlSteerFail, /队列已暂停/);

  // 2. 在途期间用户主动清空队列，随后请求失败：已清空项不得复活
  let rejectInFlight!: (err: Error) => void;
  h.setCreateTaskInterceptor(
    async () =>
      new Promise((_resolve, reject) => {
        rejectInFlight = reject;
      }),
  );
  const steerBtns2 = h.container.querySelectorAll("[data-queue-steer]");
  steerBtns2[0]?.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const clearBtn = h.container.querySelector("#rc-queue-clear");
  assert.ok(clearBtn);
  clearBtn.click();
  const errClear = new Error("late-503") as Error & { status?: number };
  errClear.status = 503;
  rejectInFlight(errClear);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.doesNotMatch(h.getBodyHtml(), /插队A/, "用户主动清空后在途失败不得复活队列项");
  assert.doesNotMatch(h.getBodyHtml(), /插队B/);

  // 3. 120ms 自动派发前切换会话：不得误投到新会话，切回原会话时仍在队列
  h.setCreateTaskInterceptor(null);
  await h.setPromptAndClick("切会话保护项", "#rc-queue-add");
  const createdBeforeDone = h.createdPayloads.length;
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: {
      ...primary,
      status: "completed",
      resolvedConvId: "conv:shared",
      result: "主任务结束",
    },
  });
  h.view.selectRemoteConversation("conv:other");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(
    h.createdPayloads.length,
    createdBeforeDone,
    "切换会话后不得在 120ms 延迟里误投原会话队列项",
  );
  h.view.selectRemoteConversation("conv:shared");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(h.getBodyHtml(), /切会话保护项/, "切回原会话后未派发的队列项仍应保留");

  // 4. 在途期间退出/重置（resetRemoteState），随后失败不得复活队列
  let rejectLogout!: (err: Error) => void;
  h.setCreateTaskInterceptor(
    async () =>
      new Promise((_resolve, reject) => {
        rejectLogout = reject;
      }),
  );
  const runNext = h.container.querySelector("#rc-queue-run-next");
  assert.ok(runNext);
  runNext.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.view.resetRemoteState();
  const errLogout = new Error("post-logout-503") as Error & { status?: number };
  errLogout.status = 503;
  rejectLogout(errLogout);
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:shared");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.doesNotMatch(h.getBodyHtml(), /切会话保护项/, "退出重置后在途失败不得复活队列项");
});

test("Console view-remote: 旧历史回源、重复提问与不同终态不吞掉已完成回答，权威历史到达后才无重消解", async (t) => {
  const h = await setupRemoteHarness(t);
  const staleOldHistory = [
    { role: "user", content: "已持久化旧对话", timestamp: 1_767_145_000_000 },
    { role: "assistant", content: "历史响应", timestamp: 1_767_145_001_000 },
  ];
  h.historyByConv.set("conv:stale", [...staleOldHistory]);

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:stale");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 25));

  // 1. 下发新任务“新任务-保留测试”，完成后拦截 conversations.get 延迟返回旧历史
  await h.setPromptAndClick("新任务-保留测试", "#rc-dispatch");
  const t1 = h.tasksById.get("rt_test_1");
  assert.ok(t1);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...t1, status: "running", resolvedConvId: "conv:stale" },
  });
  h.emitTaskEvent("rt_test_1", {
    kind: "delta",
    delta: { kind: "text", text: "模拟步骤回传中" },
  });

  let releaseStaleFetch!: () => void;
  h.setHistoryInterceptor(async (_cid, _convId, next) => {
    await new Promise<void>((resolve) => {
      releaseStaleFetch = resolve;
    });
    return next();
  });

  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: {
      ...t1,
      status: "completed",
      resolvedConvId: "conv:stale",
      result: "模拟任务已完成",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 开始加载历史（onDone phase=start）期间不得清空已完成回答
  const htmlDuringLoad = h.getBodyHtml();
  assert.match(htmlDuringLoad, /新任务-保留测试/);
  assert.match(htmlDuringLoad, /模拟任务已完成/);

  // 放行旧历史返回：仍不得吞掉新任务的已完成回答
  releaseStaleFetch();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const htmlAfterStale = h.getBodyHtml();
  assert.match(htmlAfterStale, /已持久化旧对话/);
  assert.match(htmlAfterStale, /历史响应/);
  assert.match(htmlAfterStale, /新任务-保留测试/);
  assert.match(htmlAfterStale, /模拟任务已完成/);

  // 2. 重复请求完全相同的旧句子“已持久化旧对话”并得到相同文本“历史响应”，旧历史回源不得误认旧轮
  h.setHistoryInterceptor(null);
  await h.setPromptAndClick("已持久化旧对话", "#rc-dispatch");
  const t2 = h.tasksById.get("rt_test_2");
  assert.ok(t2);
  h.emitTaskEvent("rt_test_2", {
    kind: "task",
    task: {
      ...t2,
      status: "completed",
      resolvedConvId: "conv:stale",
      result: "历史响应",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  const htmlRepeatStale = h.getBodyHtml();
  assert.equal(
    (htmlRepeatStale.match(/<div class="df-chat-bubble-body">已持久化旧对话<\/div>/g) ?? []).length,
    2,
    "重复提问同一句但远端仅返回旧历史时，不得认错旧轮吞掉本轮",
  );

  // 3. 再次重复提问“已持久化旧对话”但中途取消，然后完成新一轮“收尾提问”且远端权威历史落盘新轮：
  //    已完成的新轮应消解不重复，而同句取消轮不得被旧历史或完成轮吞掉
  await h.setPromptAndClick("已持久化旧对话", "#rc-dispatch");
  const t3 = h.tasksById.get("rt_test_3");
  assert.ok(t3);
  h.emitTaskEvent("rt_test_3", {
    kind: "task",
    task: { ...t3, status: "running", resolvedConvId: "conv:stale" },
  });
  h.emitTaskEvent("rt_test_3", {
    kind: "delta",
    delta: { kind: "text", text: "取消前半截回答" },
  });
  h.emitTaskEvent("rt_test_3", {
    kind: "task",
    task: { ...t3, status: "cancelled", resolvedConvId: "conv:stale" },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));

  await h.setPromptAndClick("收尾提问", "#rc-dispatch");
  const t4 = h.tasksById.get("rt_test_4");
  assert.ok(t4);
  // 模拟权威历史真正包含“收尾提问 -> 收尾回答”到达
  h.historyByConv.set("conv:stale", [
    ...staleOldHistory,
    { role: "user", content: "收尾提问", timestamp: 1_767_145_020_000 },
    { role: "assistant", content: "收尾回答", timestamp: 1_767_145_021_000 },
  ]);
  h.emitTaskEvent("rt_test_4", {
    kind: "task",
    task: {
      ...t4,
      status: "completed",
      resolvedConvId: "conv:stale",
      result: "收尾回答",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));

  const htmlAuth = h.getBodyHtml();
  assert.equal(
    (htmlAuth.match(/<div class="df-chat-bubble-body">收尾提问<\/div>/g) ?? []).length,
    1,
    "匹配本次问答的权威历史到达后，本轮应消解且不重复",
  );
  assert.match(htmlAuth, /收尾回答/);
  assert.match(
    htmlAuth,
    /data-turn-status="cancelled"/,
    "同句取消轮次不得被旧历史或后续完成轮次吞掉",
  );
  assert.match(htmlAuth, /取消前半截回答/);
});

test("Console view-remote: 停止按钮渲染旋转环与方块并采用 DuoFlow 同款内联二次确认", async (t) => {
  const h = await setupRemoteHarness(t);
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:shared");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));

  await h.setPromptAndClick("测试停止二次确认", "#rc-dispatch");
  const task = h.tasksById.get("rt_test_1");
  assert.ok(task);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...task, status: "running", resolvedConvId: "conv:shared" },
  });

  // 1. 按钮类名必须与 console.css 对齐（.df-composer-stop-ring / .df-composer-stop-square）
  const runningActionsHtml =
    h.container.querySelector("#rc-composer-actions")?.innerHTML || h.getBodyHtml();
  assert.match(runningActionsHtml, /class="df-composer-stop-ring"/);
  assert.match(runningActionsHtml, /class="df-composer-stop-square"/);

  // 2. 首次点击仅打开内联确认条，不直接取消任务
  const stopBtn = h.container.querySelector("#rc-stop-active");
  assert.ok(stopBtn);
  stopBtn.click();
  const confirmSlotHtml = h.container.querySelector("#rc-stop-confirm-slot")?.innerHTML ?? "";
  assert.match(confirmSlotHtml, /id="rc-stop-confirm"/);
  assert.match(confirmSlotHtml, /停止当前任务？/);
  assert.match(confirmSlotHtml, /已生成的内容会保留/);
  assert.equal(h.tasksById.get("rt_test_1")?.status, "running", "首次点击不得直接发起取消");

  // 3. 点击「继续运行」关闭确认条且保持运行
  const continueBtn = h.container.querySelector("#rc-stop-confirm-continue");
  assert.ok(continueBtn);
  continueBtn.click();
  assert.equal(h.container.querySelector("#rc-stop-confirm-slot")?.innerHTML ?? "", "");
  assert.equal(h.tasksById.get("rt_test_1")?.status, "running");

  // 4. 再次打开后按 Esc 关闭，仍不取消
  h.container.querySelector("#rc-stop-active")?.click();
  assert.ok(h.container.querySelector("#rc-stop-confirm"));
  h.container.querySelector("#rc-stop-confirm")?.dispatch("keydown", { key: "Escape" });
  assert.equal(h.container.querySelector("#rc-stop-confirm-slot")?.innerHTML ?? "", "");
  assert.equal(h.tasksById.get("rt_test_1")?.status, "running");

  // 5. 再次打开后若任务自然完成，确认条应自动收起
  h.container.querySelector("#rc-stop-active")?.click();
  assert.ok(h.container.querySelector("#rc-stop-confirm"));
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...task, status: "completed", resolvedConvId: "conv:shared", result: "已完成" },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(
    h.container.querySelector("#rc-stop-confirm-slot")?.innerHTML ?? "",
    "",
    "任务自然结束后确认条必须自动收起",
  );

  // 6. 新任务中点击「确认停止」立即收起确认条并发起取消
  await h.setPromptAndClick("确认停止测试", "#rc-dispatch");
  const task2 = h.tasksById.get("rt_test_2");
  assert.ok(task2);
  h.emitTaskEvent("rt_test_2", {
    kind: "task",
    task: { ...task2, status: "running", resolvedConvId: "conv:shared" },
  });
  h.container.querySelector("#rc-stop-active")?.click();
  const yesBtn = h.container.querySelector("#rc-stop-confirm-yes");
  assert.ok(yesBtn);
  yesBtn.click();
  assert.equal(
    h.container.querySelector("#rc-stop-confirm-slot")?.innerHTML ?? "",
    "",
    "点击确认停止后应立即收起确认条",
  );
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(h.tasksById.get("rt_test_2")?.status, "cancel_requested");
});

test("Console view-remote: 方案一底部会话与执行上下文双胶囊、常驻「继续当前会话」及「沿用原上下文」透传", async (t) => {
  const h = await setupRemoteHarness(t);
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));

  const bodyHtml = h.getBodyHtml();
  // 1. 顶部改为只读面包屑（不再渲染 <select id="rc-conv-switcher">），底部同时渲染会话 + 上下文双胶囊
  assert.match(bodyHtml, /id="rc-conv-crumb"/);
  assert.doesNotMatch(bodyHtml, /<select[^>]+id="rc-conv-switcher"/);
  assert.match(bodyHtml, /<button[^>]+id="rc-conv-switcher"/);
  assert.match(bodyHtml, /<button[^>]+id="rc-target-chip"/);
  assert.match(bodyHtml, /<span class="df-chip-k">会话<\/span>/);
  assert.match(bodyHtml, /<span class="df-chip-k">上下文<\/span>/);

  // 2. 点击底部会话胶囊展开列表：即使已有最近会话，首项仍常驻「继续当前会话」；点击展开不误给首项叠加键盘高亮
  const convBtn = h.container.querySelector("#rc-conv-switcher");
  assert.ok(convBtn);
  convBtn.click();
  const convPopoverHtml = h.container.querySelector("#rc-conv-popover-slot")?.innerHTML ?? "";
  assert.match(convPopoverHtml, /id="rc-conv-popover"/);
  assert.match(convPopoverHtml, /class="df-target-popover-list"/);
  assert.doesNotMatch(
    convPopoverHtml,
    /is-highlighted/,
    "鼠标点击展开会话菜单不应误给首项加键盘高亮",
  );
  assert.match(convPopoverHtml, /继续当前会话/);
  assert.match(convPopoverHtml, /新对话/);
  assert.match(convPopoverHtml, /最近会话/);

  // 3. 选择「继续当前会话」（idx=0）：会话芯片显示「继续当前会话」、上下文芯片自动切换为「沿用原上下文」
  const convOpts = h.container.querySelectorAll("[data-conv-opt-idx]");
  assert.ok(convOpts.length >= 2);
  convOpts[0]?.click();
  const afterLastHtml = h.getBodyHtml();
  assert.match(afterLastHtml, /id="rc-conv-switcher"[\s\S]*继续当前会话/);
  assert.match(afterLastHtml, /id="rc-target-chip"[\s\S]*沿用原上下文/);

  // 4. 在「继续当前会话 + 沿用原上下文」下发送消息：conversation.mode = "last" 且不强行覆盖 tabId
  await h.setPromptAndClick("继续聊这个", "#rc-dispatch");
  const lastPayload = h.createdPayloads.at(-1);
  assert.ok(lastPayload);
  const lastTarget = lastPayload.target as Record<string, unknown>;
  assert.deepEqual(lastTarget.conversation, { mode: "last" });
  assert.equal(lastTarget.tabId, undefined, "有打开标签页时继续当前会话不应强行覆盖 tabId");
  const t1 = h.tasksById.get("rt_test_1");
  assert.ok(t1);
  h.emitTaskEvent("rt_test_1", {
    kind: "task",
    task: { ...t1, status: "completed", resolvedConvId: "conv:shared", result: "已继续回复" },
  });
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 5. 从运行轨迹/外部跳入指定会话：默认「沿用原上下文」、不弹多余紫色预选药丸，且发送时解析关联标签页
  h.view.selectRemoteConversation("conv:shared", "1000 轮极限压测");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));
  const convJumpHtml = h.getBodyHtml();
  assert.match(convJumpHtml, /id="rc-conv-crumb"[\s\S]*1000 轮极限压测/);
  assert.match(convJumpHtml, /id="rc-target-chip"[\s\S]*沿用原上下文/);
  assert.doesNotMatch(convJumpHtml, /id="rc-tab-autobound-hint"/);

  // 打开会话弹窗后再打开上下文弹窗，二者互斥；上下文弹窗应包含「沿用会话原上下文」且提示关联标签页 #tab-1
  h.container.querySelector("#rc-conv-switcher")?.click();
  assert.match(
    h.container.querySelector("#rc-conv-popover-slot")?.innerHTML ?? "",
    /rc-conv-popover/,
  );
  h.container.querySelector("#rc-target-chip")?.click();
  assert.equal(
    h.container.querySelector("#rc-conv-popover-slot")?.innerHTML ?? "",
    "",
    "打开执行上下文弹窗时应自动关闭会话弹窗",
  );
  const targetPopoverHtml = h.container.querySelector("#rc-target-popover-slot")?.innerHTML ?? "";
  assert.match(targetPopoverHtml, /沿用会话原上下文/);
  assert.match(targetPopoverHtml, /沿用会话关联标签页 #tab-1/);

  // 切换为显式「当前活动标签页」（idx=1），再切回「沿用会话原上下文」（idx=0）
  const targetOpts = h.container.querySelectorAll("[data-target-opt-idx]");
  assert.ok(targetOpts.length >= 2);
  targetOpts[1]?.click();
  assert.doesNotMatch(
    h.container.querySelector("#rc-target-chip-slot")?.innerHTML || h.getBodyHtml(),
    /沿用原上下文/,
  );
  h.container.querySelector("#rc-target-chip")?.click();
  h.container.querySelectorAll("[data-target-opt-idx]")[0]?.click();
  assert.match(h.getBodyHtml(), /id="rc-target-chip"[\s\S]*沿用原上下文/);

  // 发送消息应命中 conv:shared 关联的 tab-1
  await h.setPromptAndClick("继续分析", "#rc-dispatch");
  const convPayload = h.createdPayloads.at(-1);
  assert.ok(convPayload);
  const convTarget = convPayload.target as Record<string, unknown>;
  assert.deepEqual(convTarget.conversation, { mode: "id", id: "conv:shared" });
  assert.equal(convTarget.tabId, "tab-1");

  // 6. 切回「新对话」（idx=1）后不再显示「沿用原上下文」
  h.container.querySelector("#rc-conv-switcher")?.click();
  const convOpts2 = h.container.querySelectorAll("[data-conv-opt-idx]");
  convOpts2[1]?.click();
  assert.match(h.getBodyHtml(), /id="rc-conv-switcher"[\s\S]*新对话/);
  assert.doesNotMatch(h.getBodyHtml(), /沿用原上下文/);
});

test("Console view-remote: 视口锁定聊天容器、设备栏一键折叠持久化与最近任务侧滑抽屉生命周期", async (t) => {
  const h = await setupRemoteHarness(t);
  h.tasksById.set("rt_running_drawer", {
    taskId: "rt_running_drawer",
    status: "running",
    action: "agent.run",
    target: { clientId: h.client.clientId },
    resolvedClientId: h.client.clientId,
    resolvedConvId: "conv:shared",
    input: { text: "抽屉里的运行中任务" },
    createdAt: Date.now() - 2000,
    updatedAt: Date.now(),
  });

  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 20));

  // 1. Agent 对话页开启视口锁定 .is-agent-chat，不再把 #rc-tasks-slot 塞在聊天框正下方
  const remoteBody = h.container.querySelector("#rc-remote-body");
  assert.ok(remoteBody?.classList.contains("is-agent-chat"), "Agent 对话应开启视口锁定 class");
  const agentHtml = h.getBodyHtml();
  assert.doesNotMatch(agentHtml, /id="rc-tasks-slot"/, "最近任务不再内联堆叠在聊天框正下方");
  assert.match(agentHtml, /class="df-chat-header-device"/, "聊天头设备名应由折叠响应式容器包裹");

  // 切到「标签页直控」子 Tab 后退出 is-agent-chat，切回后恢复
  const tabsBtn = h.container
    .querySelectorAll("[data-subtab]")
    .find((el) => el.getAttribute("data-subtab") === "tabs");
  assert.ok(tabsBtn);
  tabsBtn.click();
  assert.equal(remoteBody?.classList.contains("is-agent-chat"), false);
  const agentBtn = h.container
    .querySelectorAll("[data-subtab]")
    .find((el) => el.getAttribute("data-subtab") === "agent");
  agentBtn?.click();
  assert.equal(remoteBody?.classList.contains("is-agent-chat"), true);

  // 2. 设备节点栏一键折叠与持久化
  const layoutRoot = h.container.querySelector("#rc-layout-root");
  assert.equal(layoutRoot?.classList.contains("is-fleet-collapsed"), false);
  const collapseBtn = h.container.querySelector("#rc-fleet-collapse");
  assert.ok(collapseBtn);
  collapseBtn.click();
  assert.equal(layoutRoot?.classList.contains("is-fleet-collapsed"), true);
  assert.equal(h.storage.get("df.console.remoteFleetCollapsed"), "1");
  assert.equal(collapseBtn.getAttribute("aria-expanded"), "false");

  // 重新渲染应保留折叠偏好
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.match(h.container.innerHTML, /class="df-remote-layout is-fleet-collapsed"/);
  const expandBtn = h.container.querySelector("#rc-fleet-expand");
  assert.ok(expandBtn);
  expandBtn.click();
  assert.equal(h.storage.get("df.console.remoteFleetCollapsed"), "0");
  assert.equal(
    h.container.querySelector("#rc-layout-root")?.classList.contains("is-fleet-collapsed"),
    false,
  );

  // 3. 右上角「最近任务」侧滑抽屉打开、任务列表渲染、Escape 关闭与焦点陷阱释放
  const triggerHtml =
    h.container.querySelector("#rc-tasks-drawer-trigger-slot")?.innerHTML || h.container.innerHTML;
  assert.match(triggerHtml, /id="rc-open-tasks-drawer"/);
  assert.match(triggerHtml, /最近任务/);
  assert.equal(h.container.querySelector("#rc-tasks-drawer-host")?.innerHTML ?? "", "");

  h.container.querySelector("#rc-open-tasks-drawer")?.click();
  const drawerHostHtml = h.container.querySelector("#rc-tasks-drawer-host")?.innerHTML ?? "";
  const drawerSlotHtml = h.container.querySelector("#rc-tasks-slot")?.innerHTML ?? "";
  assert.match(drawerHostHtml, /id="rc-tasks-drawer"/);
  assert.match(drawerHostHtml, /id="rc-tasks-slot"/);
  assert.match(drawerSlotHtml, /抽屉里的运行中任务/);
  assert.equal(h.getDocKeyListenerCount(), 1, "打开抽屉应挂载焦点陷阱");

  // 按 Escape 关闭抽屉并释放焦点陷阱
  h.dispatchDocKeydown("Escape");
  assert.equal(h.container.querySelector("#rc-tasks-drawer-host")?.innerHTML ?? "", "");
  assert.equal(h.getDocKeyListenerCount(), 0, "关闭抽屉后应释放焦点陷阱");

  // 再次打开并在抽屉内点击「附着实时流」，应自动收起抽屉并附着任务
  h.container.querySelector("#rc-open-tasks-drawer")?.click();
  const attachBtn = h.container
    .querySelector("#rc-tasks-drawer-host")
    ?.querySelectorAll("[data-attach-task]")
    .find((el) => el.getAttribute("data-attach-task") === "rt_running_drawer");
  assert.ok(attachBtn, "抽屉内运行中任务应提供附着实时流按钮");
  attachBtn.click();
  assert.equal(h.container.querySelector("#rc-tasks-drawer-host")?.innerHTML ?? "", "");
  assert.equal(h.getDocKeyListenerCount(), 0);
});

test("Console view-remote: 会话与上下文胶囊图标区分、移动端单行设备切换器与短标签页回流保护", async (t) => {
  const h = await setupRemoteHarness(t);
  (h.client.capabilities as string[]).push("direct-chat");
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));

  // 1. 默认「新对话 + 直接对话」状态下，会话胶囊使用 messageSquarePlus，上下文胶囊使用 sparkles，图标不撞车
  const convChipHtml =
    h.container.querySelector("#rc-conv-chip-slot")?.innerHTML || h.getBodyHtml();
  const targetChipHtml =
    h.container.querySelector("#rc-target-chip-slot")?.innerHTML || h.getBodyHtml();
  assert.match(convChipHtml, /M12 7v6/, "会话「新对话」应使用 messageSquarePlus 图标");
  assert.doesNotMatch(convChipHtml, /M9\.937 15\.5/, "会话「新对话」不应复用 sparkles 图标");
  assert.match(targetChipHtml, /M9\.937 15\.5/, "上下文「直接对话」应保留 sparkles 图标");

  // 顶部面包屑同样使用 messageSquarePlus
  const crumbHtml = h.container.querySelector("#rc-conv-crumb")?.innerHTML || h.getBodyHtml();
  assert.match(crumbHtml, /M12 7v6/, "顶部会话面包屑「新对话」应同步使用 messageSquarePlus");

  // 上下文弹窗中「打开网址」使用 externalLink（M15 3h6v6），不与「沿用原上下文」的 link 冲突
  h.container.querySelector("#rc-target-chip")?.click();
  const targetPopoverHtml = h.container.querySelector("#rc-target-popover-slot")?.innerHTML ?? "";
  assert.match(targetPopoverHtml, /M15 3h6v6/, "打开网址选项应使用 externalLink 图标");
  // 关闭上下文弹窗
  h.container.querySelector("#rc-target-chip")?.click();

  // 2. 移动端单行设备切换栏：展开/收起、Esc 关闭、选择设备后自动收起
  const fleetRail = h.container.querySelector("#rc-fleet-rail");
  const mobileToggle = h.container.querySelector("#rc-mobile-fleet-toggle");
  assert.ok(fleetRail && mobileToggle, "应渲染移动端单行设备切换按钮");
  assert.equal(fleetRail.classList.contains("is-mobile-open"), false);
  assert.match(h.container.innerHTML, /id="rc-mobile-fleet-toggle"[^>]*aria-expanded="false"/);

  mobileToggle.click();
  assert.equal(fleetRail.classList.contains("is-mobile-open"), true);
  assert.equal(mobileToggle.getAttribute("aria-expanded"), "true");

  // 按 Escape 关闭并释放监听
  h.dispatchDocKeydown("Escape");
  assert.equal(fleetRail.classList.contains("is-mobile-open"), false);
  assert.equal(mobileToggle.getAttribute("aria-expanded"), "false");
  assert.equal(h.getDocKeyListenerCount(), 0);

  // 再次展开并点击设备项，应自动收起
  mobileToggle.click();
  assert.equal(fleetRail.classList.contains("is-mobile-open"), true);
  const firstClientItem = h.container.querySelectorAll("[data-client-id]")[0];
  assert.ok(firstClientItem);
  firstClientItem.click();
  assert.equal(
    h.container.querySelector("#rc-fleet-rail")?.classList.contains("is-mobile-open"),
    false,
    "选择设备后移动端设备列表应自动收起",
  );

  // 3. 子标签页双层文案（全称 + 移动端短称）在首次渲染与 6s 后台轮询中均保持完整
  const tabsHtmlBeforePoll =
    h.container.querySelector("#rc-tabs-bar")?.innerHTML || h.container.innerHTML;
  assert.match(tabsHtmlBeforePoll, /class="df-tab-label-full">Agent 对话<\/span>/);
  assert.match(tabsHtmlBeforePoll, /class="df-tab-label-short">对话<\/span>/);
  assert.match(tabsHtmlBeforePoll, /class="df-tab-label-short">标签页<\/span>/);
  assert.match(tabsHtmlBeforePoll, /class="df-tab-label-short">会话<\/span>/);
  assert.match(tabsHtmlBeforePoll, /class="df-tab-label-short">轨迹<\/span>/);

  h.view.renderRemoteView(h.container, h.ctx, { isPoll: true });
  const tabsBtnHtmlAfterPoll = h.container.querySelector("#rc-tab-tabs")?.innerHTML ?? "";
  assert.match(
    tabsBtnHtmlAfterPoll,
    /class="df-tab-label-short">标签页<\/span>/,
    "后台轮询更新标签页计数时不得抹除移动端短称 span",
  );

  // 4. 窄屏（<= 640px）使用精简版输入占位符，不显示桌面快捷键提示
  const win = (globalThis as unknown as { window: Record<string, unknown> }).window;
  const prevWidth = win.innerWidth;
  win.innerWidth = 390;
  try {
    h.view.renderRemoteView(h.container, h.ctx, { isPoll: false });
    const mobileHtml = h.getBodyHtml();
    assert.match(mobileHtml, /placeholder="输入消息或指令…"/);
    assert.doesNotMatch(mobileHtml, /Shift\+Enter/);
  } finally {
    win.innerWidth = prevWidth;
  }
});

test("Console view-remote: 超长会话按 beforeIndex 真实向服务端翻页加载更早消息，支持去重、错误重试与客户端会话标签页翻页", async (t) => {
  const h = await setupRemoteHarness(t);
  const calls: Array<{ convId: string; opts: Record<string, unknown> | undefined }> = [];
  let failNextBeforeIndex = false;

  const pageLatest = Array.from({ length: 20 }, (_, i) => ({
    id: `m_${5588 + i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `最新页消息#${5588 + i}`,
    timestamp: 1_767_145_000_000 + (5588 + i) * 1000,
  }));
  const overlapMsg = pageLatest[0];
  assert.ok(overlapMsg);
  const pageMiddle = [
    ...Array.from({ length: 25 }, (_, i) => ({
      id: `m_${5563 + i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `中间页消息#${5563 + i}`,
      timestamp: 1_767_145_000_000 + (5563 + i) * 1000,
    })),
    // 故意携带一条与最新页重叠的 id，验证前端去重
    overlapMsg,
  ];
  const pageOldest = Array.from({ length: 10 }, (_, i) => ({
    id: `m_${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `最早页消息#${i}`,
    timestamp: 1_767_145_000_000 + i * 1000,
  }));

  h.setHistoryInterceptor(async (_clientId, convId, _next, opts) => {
    calls.push({ convId, opts });
    const beforeIndex = opts?.beforeIndex;
    if (beforeIndex === undefined) {
      return {
        ok: true,
        conversation: { id: convId, title: "1000 轮压测" },
        messages: pageLatest,
        totalMessages: 5608,
        startIndex: 5588,
        nextBeforeIndex: 5588,
        hasMore: true,
        truncated: true,
      };
    }
    if (beforeIndex === 5588) {
      if (failNextBeforeIndex) {
        failNextBeforeIndex = false;
        throw new Error("RPC timeout");
      }
      return {
        ok: true,
        conversation: { id: convId, title: "1000 轮压测" },
        messages: pageMiddle,
        totalMessages: 5608,
        startIndex: 5563,
        nextBeforeIndex: 5563,
        hasMore: true,
        truncated: false,
      };
    }
    if (beforeIndex === 5563) {
      return {
        ok: true,
        conversation: { id: convId, title: "1000 轮压测" },
        messages: pageOldest,
        totalMessages: 5608,
        startIndex: 0,
        nextBeforeIndex: null,
        hasMore: false,
        truncated: false,
      };
    }
    return {
      ok: true,
      conversation: { id: convId, title: "1000 轮压测" },
      messages: [],
      totalMessages: 5608,
      startIndex: 0,
      nextBeforeIndex: null,
      hasMore: false,
      truncated: false,
    };
  });

  // 1. 打开超长会话：即便因 192KB 字节上限仅返回 20 条（< 50），也必须渲染翻页条与总数/剩余条数
  h.view.resetRemoteState();
  h.view.selectRemoteClient(h.client.clientId);
  h.view.selectRemoteConversation("conv:mega-1000", "1000 轮压测");
  h.view.renderRemoteView(h.container, h.ctx);
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.opts, { limit: 40, mode: "summary" });
  const htmlPage1 = h.getBodyHtml();
  assert.match(htmlPage1, /id="rc-chat-earlier-bar"/);
  assert.match(htmlPage1, /id="rc-chat-load-earlier"/);
  assert.match(htmlPage1, /已加载 20 \/ 5,608 条/);
  assert.match(htmlPage1, /还有 5,588 条更早消息/);
  assert.match(htmlPage1, /最新页消息#5607/);

  // 2. 模拟首次点击「加载更早消息」遇到瞬时错误：保留已加载消息并展示内联错误提示，允许重试
  failNextBeforeIndex = true;
  h.container.querySelector("#rc-chat-load-earlier")?.click();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const htmlAfterErr = h.getBodyHtml();
  assert.match(htmlAfterErr, /class="df-chat-earlier-error"[^>]*>RPC timeout</);
  assert.match(htmlAfterErr, /最新页消息#5607/, "翻页失败后不得清空已加载消息");
  assert.match(htmlAfterErr, /id="rc-chat-load-earlier"/, "翻页失败后仍可继续点击重试");

  // 3. 重试成功：以 beforeIndex=5588 拉取中间页、自动去重重叠消息、按时间顺序前置拼接
  h.container.querySelector("#rc-chat-load-earlier")?.click();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(calls[2]?.opts, { limit: 40, beforeIndex: 5588, mode: "summary" });
  const htmlPage2 = h.getBodyHtml();
  assert.doesNotMatch(htmlPage2, /class="df-chat-earlier-error"/);
  assert.match(htmlPage2, /已加载 45 \/ 5,608 条/);
  assert.match(htmlPage2, /还有 5,563 条更早消息/);
  assert.equal(
    (htmlPage2.match(/<div class="df-chat-bubble-body">最新页消息#5588<\/div>/g) ?? []).length,
    1,
    "跨页重叠消息 id 必须去重",
  );
  assert.ok(
    htmlPage2.indexOf("中间页消息#5563") < htmlPage2.indexOf("最新页消息#5588"),
    "更早消息必须前置拼接在原有消息之前",
  );

  // 4. 再点一次加载到最早一页（hasMore=false）：隐藏翻页条并展示最早消息
  h.container.querySelector("#rc-chat-load-earlier")?.click();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(calls[3]?.opts, { limit: 40, beforeIndex: 5563, mode: "summary" });
  const htmlPage3 = h.getBodyHtml();
  assert.doesNotMatch(htmlPage3, /id="rc-chat-earlier-bar"/, "加载完所有页后应隐藏翻页条");
  assert.match(htmlPage3, /最早页消息#0/);
  assert.ok(htmlPage3.indexOf("最早页消息#0") < htmlPage3.indexOf("中间页消息#5563"));

  // 5. 切到「客户端会话」子 Tab：查看同一超长会话同样支持按 beforeIndex 分页加载更早消息
  h.setClientConvsList([
    {
      id: "conv:mega-1000",
      title: "1000 轮压测",
      messageCount: 5608,
      updatedAt: 1_767_145_999_000,
    },
  ]);
  const convsTabBtn = h.container
    .querySelectorAll("[data-subtab]")
    .find((el) => el.getAttribute("data-subtab") === "convs");
  assert.ok(convsTabBtn);
  convsTabBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 25));

  const convRow = h.container.querySelectorAll("[data-cv-id]")[0];
  assert.ok(convRow, "客户端会话列表应渲染会话行");
  convRow.click();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const cvPage1 = h.getBodyHtml();
  assert.match(cvPage1, /id="cv-earlier-bar"/);
  assert.match(cvPage1, /id="cv-load-earlier"/);
  assert.match(cvPage1, /已加载 20 \/ 5,608 条/);

  h.container.querySelector("#cv-load-earlier")?.click();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const cvPage2 = h.getBodyHtml();
  assert.match(cvPage2, /已加载 45 \/ 5,608 条/);
  assert.match(cvPage2, /中间页消息#5563/);
  assert.ok(cvPage2.indexOf("中间页消息#5563") < cvPage2.indexOf("最新页消息#5588"));
});
