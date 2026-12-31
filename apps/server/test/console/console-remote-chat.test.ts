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
  const appendedChildren: FakeEl[] = [];

  const registerInteractiveDescendants = (markup: string) => {
    childrenById.clear();
    const idMatches = [
      ...markup.matchAll(/<(div|button|textarea|input|select|span)\b[^>]*?\bid="([^"]+)"/gi),
    ];
    for (const match of idMatches) {
      const childTag = (match[1] ?? "div").toUpperCase();
      const childId = match[2] ?? "";
      if (!childId || childrenById.has(childId)) continue;
      childrenById.set(childId, createFakeEl(childId, childTag));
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
        const direct = childrenById.get(targetId);
        if (direct) return direct;
        for (const child of childrenById.values()) {
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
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
    querySelectorAll() {
      return [];
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type: string, extra: Record<string, unknown> = {}) {
      for (const fn of listeners.get(type) ?? []) {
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
  Object.assign(globalThis, {
    document: {
      body: bodyEl,
      contains: (node: unknown) => bodyEl.contains(node),
      querySelector: () => null,
      getElementById: (id: string) =>
        id === "df-toasts" ? toastRoot : bodyEl.querySelector(`#${id}`),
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

  api.createTask = async (payload: Record<string, unknown>) => {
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

  api.getClientConversation = async (_clientId: string, convId: string) => ({
    ok: true,
    conversation: { id: convId, title: convId, messages: historyByConv.get(convId) ?? [] },
    messages: historyByConv.get(convId) ?? [],
  });

  t.after(() => {
    view.resetRemoteState();
    clearAllToasts();
    consoleWs.isConnected = origIsConnected;
    consoleWs.subscribe = origSubscribe;
    consoleWs.onStatusChange = origOnStatusChange;
    api.createTask = origCreateTask;
    api.cancelTask = origCancelTask;
    api.getClientConversation = origGetClientConv;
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

  return {
    view,
    container,
    ctx,
    client,
    tasksById,
    historyByConv,
    createdPayloads,
    subscribeCounts,
    emitTaskEvent,
    setPromptAndClick,
    getBodyHtml,
    setSyncCancelStatus(status: "cancel_requested" | "cancelled") {
      syncCancelStatus = status;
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
