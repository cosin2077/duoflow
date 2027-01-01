import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { type ConsoleBusEvent, createConsoleEventBus } from "../../src/console/console-events.js";
import type { EvalJobStore } from "../../src/evals/job-store.js";
import type { RemoteTaskStore } from "../../src/remote-control/task-coordinator.js";

interface FakeElement {
  id: string;
  isConnected: boolean;
  dataset: Record<string, string>;
  value: string;
  disabled: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  textContent: string;
  classList: {
    add: (...names: string[]) => void;
    remove: (...names: string[]) => void;
    toggle: (name: string, force?: boolean) => boolean;
    contains: (name: string) => boolean;
  };
  innerHTML: string;
  readonly renderCount: number;
  resetRenderCount(): void;
  registerChild(selector: string, child: FakeElement): void;
  querySelector(selector: string): FakeElement | null;
  querySelectorAll(selector: string): FakeElement[];
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  click(): void;
  setAttribute(name: string, val: string): void;
  getAttribute(name: string): string | null;
  contains(): boolean;
  focus(): void;
}

function createFakeElement(id = ""): FakeElement {
  let html = "";
  let renderCount = 0;
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const children = new Map<string, FakeElement>();
  let elapsedNodes: FakeElement[] = [];

  const syncElapsedNodes = (nextHtml: string) => {
    elapsedNodes = [];
    const matches = [
      ...nextHtml.matchAll(/<([a-z]+)([^>]*?)data-live-elapsed-start="(\d+)"[^>]*>([^<]*)<\/\1>/g),
    ];
    for (const m of matches) {
      const idMatch = m[2]?.match(/id="([^"]+)"/);
      const node = createFakeElement(idMatch?.[1] ?? "");
      node.setAttribute("data-live-elapsed-start", m[3] ?? "");
      node.textContent = m[4] ?? "";
      elapsedNodes.push(node);
    }
  };

  const el: FakeElement = {
    id,
    isConnected: true,
    dataset: {} as Record<string, string>,
    value: "",
    disabled: false,
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 100,
    textContent: "",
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
      syncElapsedNodes(html);
      // Refresh interactive button stubs when pane HTML updates
      if (id === "tr-inspector-pane") {
        children.delete("#tr-live-retry");
        children.delete("#tr-open-finalized");
        if (html.includes('id="tr-live-retry"')) {
          children.set("#tr-live-retry", createFakeElement("tr-live-retry"));
        }
        if (html.includes('id="tr-open-finalized"')) {
          children.set("#tr-open-finalized", createFakeElement("tr-open-finalized"));
        }
      }
    },
    get renderCount() {
      return renderCount;
    },
    resetRenderCount() {
      renderCount = 0;
    },
    registerChild(selector: string, child: ReturnType<typeof createFakeElement>) {
      children.set(selector, child);
    },
    querySelector(selector: string) {
      return children.get(selector) ?? null;
    },
    querySelectorAll(selector: string) {
      if (selector === "[data-live-elapsed-start]") {
        const collected: FakeElement[] = [...elapsedNodes];
        for (const child of children.values()) {
          collected.push(...child.querySelectorAll(selector));
        }
        return collected;
      }
      if (selector === "[data-live-run-id]") {
        const matches = [...html.matchAll(/data-live-run-id="([^"]+)"/g)];
        return matches.map((m) => {
          const row = createFakeElement();
          row.setAttribute("data-live-run-id", m[1] ?? "");
          children.set(`[data-live-run-id="${m[1]}"]`, row);
          return row;
        });
      }
      return [];
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    click() {
      for (const fn of listeners.get("click") ?? []) {
        fn({ currentTarget: el, preventDefault() {} });
      }
    },
    setAttribute(name: string, val: string) {
      attrs.set(name, String(val));
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    contains() {
      return false;
    },
    focus() {},
  };
  return el;
}

test("Server ConsoleEventBus: 运行中 live run 超时未归档清理时发出 reason=expired 且 finalizedTrajectoryId=null", () => {
  let clock = 1_000_000;
  const fakeRemote = { subscribe: () => () => {} } as unknown as RemoteTaskStore;
  const fakeEvalJobs = { subscribe: () => () => {} } as unknown as EvalJobStore;
  const bus = createConsoleEventBus({
    remote: fakeRemote,
    evalJobs: fakeEvalJobs,
    now: () => clock,
  });

  const events: ConsoleBusEvent[] = [];
  const unsub = bus.subscribe((ev) => events.push(ev));
  try {
    bus.ingestLiveTelemetry("client-1", "Chrome", [
      {
        runId: "run_expire_1",
        conversationId: "conv_expire_1",
        title: "Long running task",
        eventType: "run.start",
        ts: clock,
      },
    ]);
    assert.equal(bus.listLiveRuns().length, 1);

    // 超过 IDLE_RUNNING_TTL_MS (10 分钟) 无遥测心跳
    clock += 10 * 60 * 1000 + 5_000;
    assert.equal(bus.listLiveRuns().length, 0);

    const removed = events.find(
      (ev): ev is Extract<ConsoleBusEvent, { type: "live_run.removed" }> =>
        ev.type === "live_run.removed" && ev.runId === "run_expire_1",
    );
    assert.ok(removed, "应发出 live_run.removed 事件");
    assert.equal(removed.finalizedTrajectoryId, null);
    assert.equal(removed.reason, "expired");
  } finally {
    unsub();
    bus.shutdown();
  }
});

test("Console view-trajectories: 超时失联退出 running 并支持自动/手动恢复，且消除摘要+详情重复重绘", async (t) => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCss = (globalThis as Record<string, unknown>).CSS;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;

  Object.assign(globalThis, {
    document: {
      querySelector: () => null,
      getElementById: () => null,
      activeElement: null,
      documentElement: { lang: "zh-CN" },
    },
    window: {
      location: { pathname: "/duoflow/console", protocol: "http:", host: "127.0.0.1:8787" },
      innerWidth: 1280,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    CSS: { escape: (s: string) => s },
    HTMLElement: class {},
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
  });

  const asset = (name: string) =>
    import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);
  const view = await asset("view-trajectories");
  const { api } = await asset("api");
  const { consoleWs } = await asset("ws-client");

  const topicHandlers = new Map<string, Set<(ev: unknown) => void>>();
  const origSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origGetLiveRun = api.getLiveRun;
  const origListTrajectories = api.listTrajectories;

  consoleWs.subscribe = (topic: string, handler: (ev: unknown) => void) => {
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

  let httpLiveRunResponse: Record<string, unknown> | null = null;
  let httpTrajItems: Array<Record<string, unknown>> = [];
  api.getLiveRun = async () => {
    if (!httpLiveRunResponse) {
      const err = new Error("Not found") as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    return { ok: true, run: httpLiveRunResponse };
  };
  api.listTrajectories = async () => ({ ok: true, items: httpTrajItems });

  t.after(() => {
    view.resetTrajectoriesState();
    consoleWs.subscribe = origSubscribe;
    api.getLiveRun = origGetLiveRun;
    api.listTrajectories = origListTrajectories;
  });

  const emitDetail = (runId: string, ev: Record<string, unknown>) => {
    for (const fn of topicHandlers.get(`live-run:${runId}`) ?? []) {
      fn(ev);
    }
  };

  // 构建最小模拟 Split 容器
  const container = createFakeElement("df-view");
  container.dataset.view = "trajectories";
  const splitRoot = createFakeElement("tr-split-root");
  const listEl = createFakeElement("tr-list-scroll");
  const paneEl = createFakeElement("tr-inspector-pane");
  const countEl = createFakeElement("tr-list-count");
  container.registerChild("#tr-split-root", splitRoot);
  container.registerChild("#tr-list-scroll", listEl);
  container.registerChild("#tr-inspector-pane", paneEl);
  container.registerChild("#tr-list-count", countEl);

  const startedAt = Date.now() - 12_000;
  const runId = "run_live_review_1";
  const baseRun = {
    runId,
    revision: 1,
    conversationId: "conv_review_1",
    clientId: "ext:1",
    clientName: "Test Chrome",
    title: "Verify live run lifecycle",
    origin: "https://example.com",
    siteUrl: "https://example.com/",
    model: "gpt-5.4",
    mode: "autonomous",
    source: "user",
    extensionVersion: "0.101.29",
    status: "running",
    startedAt,
    updatedAt: startedAt + 1_000,
    endedAt: null,
    durationMs: 1_000,
    modelCalls: 1,
    toolCalls: 0,
    toolFailureCount: 0,
    totalTokens: 120,
    stepCount: 1,
    lastStepSummary: "任务已启动",
    finalizedTrajectoryId: null,
  };
  const step1 = { id: `${runId}:1`, eventType: "run.start", ts: startedAt, prompt: "Check page" };
  httpLiveRunResponse = { ...baseRun, steps: [step1] };

  const ctx = {
    trajectories: [] as Array<Record<string, unknown>>,
    liveRuns: [baseRun],
    clients: [],
    allClients: [],
  };

  // 初次渲染（isPoll: true 直接挂载到预置模拟子节点）并点击选中 live run
  view.renderTrajectoriesView(container, ctx, { isPoll: true });
  const row = listEl.querySelector(`[data-live-run-id="${runId}"]`);
  assert.ok(row, "列表应渲染实时运行行");
  row.click();

  // 先到达 WS snapshot，再完成同版本 HTTP getLiveRun -> HTTP 响应不应触发额外重绘
  emitDetail(runId, { kind: "snapshot", run: { ...baseRun, steps: [step1] } });
  const rendersAfterWsSnap = paneEl.renderCount;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(
    paneEl.renderCount,
    rendersAfterWsSnap,
    "同版本 HTTP getLiveRun 快照不应触发重复重绘",
  );
  assert.match(paneEl.innerHTML, /df-pill-green/);

  // 1. 验证摘要+详情重复重绘消除：连续 5 步同时收到 live-runs（摘要）与 live-run:<id>（详情）
  paneEl.resetRenderCount();
  listEl.resetRenderCount();
  for (let i = 2; i <= 6; i += 1) {
    const nextSummary = {
      ...baseRun,
      revision: i,
      toolCalls: i - 1,
      stepCount: i,
      updatedAt: startedAt + i * 1_000,
      lastStepSummary: `调用工具 step_${i}`,
    };
    const nextStep = {
      id: `${runId}:${i}`,
      eventType: "tool.call",
      ts: startedAt + i * 1_000,
      name: `step_${i}`,
    };
    ctx.liveRuns = [nextSummary];
    // 模拟 console-ws-gateway.ts 先发 live-runs（无 step），再发 live-run:<id>（含 step）
    view.handleLiveRunEventFromWs({ kind: "updated", run: nextSummary }, ctx);
    emitDetail(runId, { kind: "updated", run: nextSummary, step: nextStep });
  }
  assert.equal(paneEl.renderCount, 5, "5 步更新右侧详情仅应重绘 5 次（而非摘要+详情 10 次）");
  assert.equal(listEl.renderCount, 5, "5 步更新左侧列表仅应重绘 5 次");
  assert.match(paneEl.innerHTML, /step_6/);

  // 无关 poll 不应重绘正在查看的 live 详情
  paneEl.resetRenderCount();
  view.renderTrajectoriesView(container, ctx, { isPoll: true });
  assert.equal(paneEl.renderCount, 0, "无关 poll 不应重绘未变化的实时运行详情");

  // 2. 验证运行中超时未归档 removed（finalizedTrajectoryId=null, reason="expired"）：
  //    退出 running 显示失联横幅、停止计时、且双通道 removed 不重复重绘
  paneEl.resetRenderCount();
  listEl.resetRenderCount();
  ctx.liveRuns = [];
  const removedEv = {
    kind: "removed",
    runId,
    conversationId: baseRun.conversationId,
    finalizedTrajectoryId: null,
    reason: "expired",
  };
  view.handleLiveRunEventFromWs(removedEv, ctx);
  emitDetail(runId, removedEv);
  assert.equal(paneEl.renderCount, 1, "双通道 removed 仅应重绘一次详情");
  assert.equal(listEl.renderCount, 1, "双通道 removed 仅应重绘一次列表");
  assert.doesNotMatch(paneEl.innerHTML, /df-ws-dot/, "失联后不得再渲染运行中绿点");
  assert.doesNotMatch(
    paneEl.innerHTML,
    /df-pill-green">(Running|运行中)</,
    "失联后头部状态标不得继续显示 running",
  );
  assert.match(
    paneEl.innerHTML,
    /df-pill-amber">(Disconnected|连接已断开)</,
    "失联后头部应显示琥珀色断开状态标",
  );
  assert.match(paneEl.innerHTML, /df-live-lost-banner/, "失联后应显示失联提示横幅");
  assert.match(paneEl.innerHTML, /id="tr-live-retry"/, "失联后应提供手动重新检查/恢复按钮");

  // 3. 验证自动恢复：服务端过期删表后扩展恢复遥测（revision 重新从 1 开始）
  paneEl.resetRenderCount();
  const resumedSummary = {
    ...baseRun,
    revision: 1,
    status: "running",
    stepCount: 1,
    updatedAt: Date.now(),
    lastStepSummary: "调用工具 recovered_tool",
  };
  const resumedStep = {
    id: `${runId}:99`,
    eventType: "tool.call",
    ts: Date.now(),
    name: "recovered_tool",
  };
  ctx.liveRuns = [resumedSummary];
  view.handleLiveRunEventFromWs({ kind: "updated", run: resumedSummary }, ctx);
  emitDetail(runId, { kind: "updated", run: resumedSummary, step: resumedStep });
  assert.equal(paneEl.renderCount, 1, "恢复遥测后应仅重绘一次详情");
  assert.match(
    paneEl.innerHTML,
    /df-pill-green">(Running|运行中)</,
    "恢复遥测后头部应重新进入 running 状态",
  );
  assert.doesNotMatch(paneEl.innerHTML, /df-live-lost-banner/, "恢复后应移除失联横幅");
  assert.match(paneEl.innerHTML, /step_6/, "恢复后应保留失联前的历史步骤");
  assert.match(paneEl.innerHTML, /recovered_tool/, "恢复后应展示新到达步骤");

  // 4. 验证再次超时后通过手动按钮重新检查 -> 命中迟到归档轨迹完成恢复衔接
  ctx.liveRuns = [];
  view.handleLiveRunEventFromWs(removedEv, ctx);
  emitDetail(runId, removedEv);
  assert.match(paneEl.innerHTML, /df-live-lost-banner/);

  httpLiveRunResponse = null;
  httpTrajItems = [{ id: "traj_late_1", runId, outcome: "completed" }];
  const retryBtn = paneEl.querySelector("#tr-live-retry");
  assert.ok(retryBtn, "应存在手动恢复按钮");
  retryBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.doesNotMatch(paneEl.innerHTML, /df-live-lost-banner/, "命中归档轨迹后应退出失联横幅");
  assert.match(paneEl.innerHTML, /df-live-finalized-banner/, "应显示可跳转归档轨迹横幅");
  assert.match(paneEl.innerHTML, /id="tr-open-finalized"/);
});

test("Console view-trajectories: 断连清空服务端缓存重连后同 step.id 权威替换旧步骤，且保留正常连接增量去重", async (t) => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCss = (globalThis as Record<string, unknown>).CSS;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;

  Object.assign(globalThis, {
    document: {
      querySelector: () => null,
      getElementById: () => null,
      activeElement: null,
      documentElement: { lang: "zh-CN" },
    },
    window: {
      location: { pathname: "/duoflow/console", protocol: "http:", host: "127.0.0.1:8787" },
      innerWidth: 390,
      matchMedia: () => ({ matches: true, addEventListener() {} }),
    },
    CSS: { escape: (s: string) => s },
    HTMLElement: class {},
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
  });

  const asset = (name: string) =>
    import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);
  const view = await asset("view-trajectories");
  const { api } = await asset("api");
  const { consoleWs } = await asset("ws-client");

  const topicHandlers = new Map<string, Set<(ev: unknown) => void>>();
  const origSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origGetLiveRun = api.getLiveRun;
  consoleWs.subscribe = (topic: string, handler: (ev: unknown) => void) => {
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

  let httpLiveRunResponse: Record<string, unknown> | null = null;
  api.getLiveRun = async () => {
    if (!httpLiveRunResponse) {
      const err = new Error("Not found") as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    return { ok: true, run: httpLiveRunResponse };
  };

  t.after(() => {
    view.resetTrajectoriesState();
    consoleWs.subscribe = origSubscribe;
    api.getLiveRun = origGetLiveRun;
  });

  const emitDetail = (runId: string, ev: Record<string, unknown>) => {
    for (const fn of topicHandlers.get(`live-run:${runId}`) ?? []) {
      fn(ev);
    }
  };

  // 用真实服务端 ConsoleEventBus 驱动完整“清空缓存 -> 失联 -> 同 run_B 新一轮缓存”链路
  let clock = 2_000_000;
  const bus = createConsoleEventBus({
    remote: { subscribe: () => () => {} } as unknown as RemoteTaskStore,
    evalJobs: { subscribe: () => () => {} } as unknown as EvalJobStore,
    now: () => clock,
  });
  t.after(() => bus.shutdown());

  const container = createFakeElement("df-view");
  container.dataset.view = "trajectories";
  const splitRoot = createFakeElement("tr-split-root");
  const listEl = createFakeElement("tr-list-scroll");
  const paneEl = createFakeElement("tr-inspector-pane");
  const countEl = createFakeElement("tr-list-count");
  container.registerChild("#tr-split-root", splitRoot);
  container.registerChild("#tr-list-scroll", listEl);
  container.registerChild("#tr-inspector-pane", paneEl);
  container.registerChild("#tr-list-count", countEl);

  const runId = "run_B";
  bus.ingestLiveTelemetry("ext:uuid", "Chrome", [
    {
      runId,
      conversationId: "conv_B",
      title: "Run B",
      eventType: "run.start",
      ts: clock,
      data: { prompt: "Initial prompt" },
    },
  ]);

  const initialDetail = bus.getLiveRun(runId);
  assert.ok(initialDetail);
  httpLiveRunResponse = initialDetail as unknown as Record<string, unknown>;
  const ctx = {
    trajectories: [] as Array<Record<string, unknown>>,
    liveRuns: bus.listLiveRuns() as unknown as Array<Record<string, unknown>>,
    clients: [],
    allClients: [],
  };

  view.renderTrajectoriesView(container, ctx, { isPoll: true });
  // 没有归档但有直播时应显示“暂无已归档轨迹 / No archived traces yet”而非“暂无轨迹 / No traces yet”
  assert.match(listEl.innerHTML, />(暂无已归档轨迹|No archived traces yet)</);
  assert.doesNotMatch(listEl.innerHTML, />(暂无轨迹|No traces yet)</);

  const row = listEl.querySelector(`[data-live-run-id="${runId}"]`);
  assert.ok(row);
  row.click();
  emitDetail(runId, { kind: "snapshot", run: initialDetail as unknown as Record<string, unknown> });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.match(paneEl.innerHTML, /run\.start/);
  assert.match(paneEl.innerHTML, /df-live-inspector-stats/);

  // 1. 看板断连 -> 服务端 clearUnwatchedRuns 清空内存缓存 -> 重连收到空快照进入失联
  bus.clearUnwatchedRuns();
  assert.equal(bus.listLiveRuns().length, 0);
  httpLiveRunResponse = null;
  ctx.liveRuns = [];
  view.handleLiveRunEventFromWs({ kind: "snapshot", runs: [] }, ctx);
  assert.match(paneEl.innerHTML, /df-live-lost-banner/);
  assert.match(listEl.innerHTML, />(暂无轨迹|No traces yet)</, "无直播且无归档时应显示暂无轨迹");

  // 2. 扩展继续推送同 run_B 的 model.response (240 tok)：服务端重建缓存，step.id 仍为 run_B:1
  clock += 5_000;
  const busEvents: ConsoleBusEvent[] = [];
  const unsubBus = bus.subscribe((ev) => busEvents.push(ev));
  bus.ingestLiveTelemetry("ext:uuid", "Chrome", [
    {
      runId,
      conversationId: "conv_B",
      title: "Run B",
      eventType: "model.response",
      ts: clock,
      model: "gpt-5.4",
      data: { totalTokens: 240, durationMs: 320 },
    },
  ]);
  unsubBus();

  const updatedEv = busEvents.find(
    (ev): ev is Extract<ConsoleBusEvent, { type: "live_run.updated" }> =>
      ev.type === "live_run.updated" && ev.run.runId === runId,
  );
  assert.ok(updatedEv?.step);
  assert.equal(updatedEv.step.id, "run_B:1");
  assert.equal(updatedEv.step.eventType, "model.response");

  httpLiveRunResponse = bus.getLiveRun(runId) as unknown as Record<string, unknown>;
  ctx.liveRuns = bus.listLiveRuns() as unknown as Array<Record<string, unknown>>;
  paneEl.resetRenderCount();
  view.handleLiveRunEventFromWs({ kind: "updated", run: updatedEv.run }, ctx);
  emitDetail(runId, { kind: "updated", run: updatedEv.run, step: updatedEv.step });

  assert.equal(paneEl.renderCount, 1, "同 run_B 重建缓存推送单步应仅重绘一次详情");
  assert.match(paneEl.innerHTML, /df-pill-green">(Running|运行中)</);
  assert.match(paneEl.innerHTML, /240/);
  assert.match(paneEl.innerHTML, /model\.response/, "UI 必须显示新一轮缓存的 model.response 步骤");
  assert.doesNotMatch(paneEl.innerHTML, /run\.start/, "不得串入断连前旧缓存的 run.start 步骤");

  // 3. 验证“摘要先到、详情快照后到”的替换链路（同样使用碰撞 step.id = run_B:1）
  bus.clearUnwatchedRuns();
  httpLiveRunResponse = null;
  ctx.liveRuns = [];
  view.handleLiveRunEventFromWs({ kind: "snapshot", runs: [] }, ctx);
  assert.match(paneEl.innerHTML, /df-live-lost-banner/);

  clock += 5_000;
  bus.ingestLiveTelemetry("ext:uuid", "Chrome", [
    {
      runId,
      conversationId: "conv_B",
      title: "Run B",
      eventType: "tool.call",
      ts: clock,
      data: { name: "read_dom", argsPreview: '{"selector":"main"}' },
    },
  ]);
  const authoritativeRun = bus.getLiveRun(runId);
  assert.ok(authoritativeRun);
  assert.equal(authoritativeRun.steps[0]?.id, "run_B:1");
  httpLiveRunResponse = authoritativeRun as unknown as Record<string, unknown>;
  ctx.liveRuns = bus.listLiveRuns() as unknown as Array<Record<string, unknown>>;

  // 摘要 live-runs snapshot 先到，随后异步 GET 返回权威详情
  view.handleLiveRunEventFromWs({ kind: "snapshot", runs: ctx.liveRuns }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.match(paneEl.innerHTML, /tool\.call/);
  assert.match(paneEl.innerHTML, /read_dom/);
  assert.doesNotMatch(paneEl.innerHTML, /model\.response/, "摘要先到后权威详情必须替换旧缓存步骤");

  // 4. 正常连接期间重复推送完全相同的步骤应被去重（0 次额外重绘）
  paneEl.resetRenderCount();
  emitDetail(runId, {
    kind: "updated",
    run: bus.listLiveRuns()[0] as unknown as Record<string, unknown>,
    step: authoritativeRun.steps[0] as unknown as Record<string, unknown>,
  });
  assert.equal(paneEl.renderCount, 0, "正常连接下完全相同的步骤重放应被去重且不重绘");
});

test("Console view-trajectories: 单一定时器同步更新列表与详情计时文本且不触发整页重绘，390px CSS 允许操作栏换行并显示实时指标", async (t) => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCss = (globalThis as Record<string, unknown>).CSS;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const intervals = new Map<number, () => void>();
  let nextTimerId = 1;
  (globalThis as Record<string, unknown>).setInterval = (fn: () => void) => {
    const id = nextTimerId++;
    intervals.set(id, fn);
    return id;
  };
  (globalThis as Record<string, unknown>).clearInterval = (id: number) => {
    intervals.delete(id);
  };

  Object.assign(globalThis, {
    document: {
      querySelector: () => null,
      getElementById: () => null,
      activeElement: null,
      documentElement: { lang: "zh-CN" },
    },
    window: {
      location: { pathname: "/duoflow/console", protocol: "http:", host: "127.0.0.1:8787" },
      innerWidth: 390,
      matchMedia: () => ({ matches: true, addEventListener() {} }),
    },
    CSS: { escape: (s: string) => s },
    HTMLElement: class {},
  });
  t.after(() => {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, "document");
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, "window");
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevCss === undefined) Reflect.deleteProperty(globalThis, "CSS");
    else (globalThis as Record<string, unknown>).CSS = prevCss;
    if (prevHtmlEl === undefined) Reflect.deleteProperty(globalThis, "HTMLElement");
    else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
  });

  const asset = (name: string) =>
    import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);
  const view = await asset("view-trajectories");
  const { api } = await asset("api");
  const { consoleWs } = await asset("ws-client");

  const origSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origGetLiveRun = api.getLiveRun;
  consoleWs.subscribe = () => () => {};
  const startedAt = Date.now() - 91_000;
  const liveRun = {
    runId: "run_clock_1",
    revision: 1,
    conversationId: "conv_clock_1",
    clientId: "ext:uuid",
    clientName: "Chrome",
    title: "Clock sync test",
    origin: "https://example.com",
    siteUrl: "https://example.com/",
    model: "gpt-5.4",
    mode: "autonomous",
    source: "user",
    extensionVersion: "0.101.29",
    status: "running",
    startedAt,
    updatedAt: startedAt + 91_000,
    endedAt: null,
    durationMs: 91_000,
    modelCalls: 1,
    toolCalls: 1,
    toolFailureCount: 0,
    totalTokens: 240,
    stepCount: 1,
    lastStepSummary: "运行中",
    finalizedTrajectoryId: null,
    steps: [{ id: "run_clock_1:1", eventType: "run.start", ts: startedAt }],
  };
  api.getLiveRun = async () => ({ ok: true, run: liveRun });

  t.after(() => {
    view.resetTrajectoriesState();
    consoleWs.subscribe = origSubscribe;
    api.getLiveRun = origGetLiveRun;
  });

  const container = createFakeElement("df-view");
  container.dataset.view = "trajectories";
  const splitRoot = createFakeElement("tr-split-root");
  const listEl = createFakeElement("tr-list-scroll");
  const paneEl = createFakeElement("tr-inspector-pane");
  const countEl = createFakeElement("tr-list-count");
  container.registerChild("#tr-split-root", splitRoot);
  container.registerChild("#tr-list-scroll", listEl);
  container.registerChild("#tr-inspector-pane", paneEl);
  container.registerChild("#tr-list-count", countEl);

  const ctx = {
    trajectories: [] as Array<Record<string, unknown>>,
    liveRuns: [liveRun],
    clients: [],
    allClients: [],
  };

  view.renderTrajectoriesView(container, ctx, { isPoll: true });
  assert.equal(intervals.size, 1, "渲染运行中列表行应启动且仅启动 1 个共享定时器");

  const row = listEl.querySelector('[data-live-run-id="run_clock_1"]');
  assert.ok(row);
  row.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(intervals.size, 1, "打开实时详情后仍应复用同一共享定时器");

  const elapsedNodes = container.querySelectorAll("[data-live-elapsed-start]");
  assert.equal(elapsedNodes.length, 2, "列表行与详情头部应各有一个可同步的计时节点");

  // 触发单次定时器 tick：不触发 list/pane innerHTML 重绘，且列表与详情文本完全一致
  listEl.resetRenderCount();
  paneEl.resetRenderCount();
  const origDateNow = Date.now;
  Date.now = () => startedAt + 100_000;
  try {
    for (const tick of intervals.values()) tick();
  } finally {
    Date.now = origDateNow;
  }
  assert.equal(listEl.renderCount, 0, "计时 tick 不得重绘左侧列表");
  assert.equal(paneEl.renderCount, 0, "计时 tick 不得重绘右侧详情");
  assert.equal(elapsedNodes[0]?.textContent, "1m 40s");
  assert.equal(elapsedNodes[1]?.textContent, "1m 40s");

  // 校验 390px 响应式 CSS：操作栏允许收缩换行且实时指标不被 640px 规则隐藏
  const cssPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../assets/console/console.css",
  );
  const css = fs.readFileSync(cssPath, "utf8");
  assert.match(
    css,
    /\.df-inspector-actions\s*\{[^}]*flex-wrap:\s*wrap[^}]*flex:\s*0 1 auto[^}]*max-width:\s*100%/s,
    "详情操作栏应允许收缩并换行，避免 390px 裁切 #tr-delete",
  );
  assert.match(
    css,
    /\.df-inspector-stats:not\(\.is-mobile-open\):not\(\.df-live-inspector-stats\)\s*\{\s*display:\s*none;/,
    "640px 下实时运行指标栏不得被永久隐藏",
  );
});

test("Console view-trajectories: 区分调度次数(runCount)与对话轮次(turnCount)，并展示工具调用数与大文件体积", async (t) => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCss = (globalThis as Record<string, unknown>).CSS;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const storage = new Map<string, string>();
  storage.set("duoflow_console_locale", "zh-CN");

  Object.assign(globalThis, {
    document: {
      querySelector: () => null,
      getElementById: () => null,
      activeElement: null,
      documentElement: { lang: "zh-CN" },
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
    },
    CSS: { escape: (s: string) => s },
    HTMLElement: class {},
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
  });

  const asset = (name: string) =>
    import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);
  const view = await asset("view-trajectories");
  const { setLocale } = await asset("i18n");
  setLocale("zh-CN");
  t.after(() => view.resetTrajectoriesState());

  const container = createFakeElement("df-view");
  container.dataset.view = "trajectories";
  const splitRoot = createFakeElement("tr-split-root");
  const listEl = createFakeElement("tr-list-scroll");
  const paneEl = createFakeElement("tr-inspector-pane");
  const countEl = createFakeElement("tr-list-count");
  container.registerChild("#tr-split-root", splitRoot);
  container.registerChild("#tr-list-scroll", listEl);
  container.registerChild("#tr-inspector-pane", paneEl);
  container.registerChild("#tr-list-count", countEl);

  const now = Date.now();
  const ctx = {
    trajectories: [
      {
        id: "conv-mega-1000",
        title: "1000 轮工具/技能/自动压缩极限压测 (Window)",
        origin: "window",
        clientName: "DuoFlow Browser window",
        outcome: "completed",
        runCount: 4,
        turnCount: 1012,
        toolCalls: 2097,
        sizeBytes: 24_552_909,
        runSources: ["server-remote"],
        durationMs: 320_000,
        updatedAt: now,
      },
      {
        id: "conv-multi-run-101",
        title: "AI评估指南认知脚手架",
        origin: "https://example.com",
        clientName: "DuoFlow Browser",
        outcome: "completed",
        runCount: 101,
        turnCount: 115,
        toolCalls: 66,
        sizeBytes: 980_000,
        runSources: ["server-remote"],
        durationMs: 12_000,
        updatedAt: now - 10_000,
      },
      {
        id: "conv-single-1",
        title: "单次简单查询",
        origin: "https://example.com",
        clientName: "DuoFlow Browser",
        outcome: "completed",
        runCount: 1,
        turnCount: 1,
        toolCalls: 0,
        sizeBytes: 12_000,
        runSources: ["server-remote"],
        durationMs: 1_200,
        updatedAt: now - 20_000,
      },
    ],
    liveRuns: [],
    clients: [],
    allClients: [],
  };

  view.renderTrajectoriesView(container, ctx, { isPoll: true });
  const listHtml = listEl.innerHTML;

  // 1. 1012 轮极限压测：高亮显示「远控 · 4 次 · 1,012 轮」、工具数「2,097 次工具」与大体积「23.4 MB」
  assert.match(listHtml, /df-pill-accent[^>]*>远控 · 4 次 · 1,012 轮</);
  assert.match(listHtml, /2,097 次工具/);
  assert.match(listHtml, /23\.4 MB/);

  // 2. 101 次调度 / 115 轮对话：同时清晰区分「次」与「轮」
  assert.match(listHtml, />远控 · 101 次 · 115 轮</);
  assert.match(listHtml, /66 次工具/);

  // 3. 单次 1 轮调度：不冗余重复显示「1 轮」
  assert.match(listHtml, />远控 · 1 次</);
  assert.doesNotMatch(listHtml, /远控 · 1 次 · 1 轮/);
});

test("Console view-trajectories: 实时轨迹配对合并工具与模型步骤、渲染 Markdown 与脱敏参数芯片，并支持跳转所属会话", async (t) => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCss = (globalThis as Record<string, unknown>).CSS;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const storage = new Map<string, string>();
  storage.set("duoflow_console_locale", "zh-CN");

  Object.assign(globalThis, {
    document: {
      querySelector: () => null,
      getElementById: () => null,
      activeElement: null,
      documentElement: { lang: "zh-CN" },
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
    },
    CSS: { escape: (s: string) => s },
    HTMLElement: class {},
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
  });

  const asset = (name: string) =>
    import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);
  const view = await asset("view-trajectories");
  const { api } = await asset("api");
  const { consoleWs } = await asset("ws-client");
  const { setLocale } = await asset("i18n");
  setLocale("zh-CN");

  const origSubscribe = consoleWs.subscribe.bind(consoleWs);
  const origGetLiveRun = api.getLiveRun;
  consoleWs.subscribe = () => () => {};

  const now = Date.now();
  const bus = createConsoleEventBus({
    remote: { subscribe: () => () => {} } as unknown as RemoteTaskStore,
    evalJobs: { subscribe: () => () => {} } as unknown as EvalJobStore,
    now: () => now,
  });
  t.after(() => {
    view.resetTrajectoriesState();
    consoleWs.subscribe = origSubscribe;
    api.getLiveRun = origGetLiveRun;
    bus.shutdown();
  });

  const runId = "run_pair_ux_1";
  const convId = "conv_parent_1000";
  bus.ingestLiveTelemetry("ext:1", "DuoFlow Browser window", [
    {
      runId,
      seq: 1,
      conversationId: convId,
      title: "追加对比笔记",
      model: "aigate::dsv4",
      mode: "autonomous",
      source: "server-remote",
      eventType: "run.start",
      ts: now - 120_000,
      data: { prompt: "追加对比笔记" },
    },
    {
      runId,
      seq: 2,
      eventType: "model.request",
      ts: now - 119_000,
      model: "aigate::dsv4",
    },
    {
      runId,
      seq: 3,
      eventType: "model.response",
      ts: now - 10_000,
      model: "aigate::dsv4",
      data: {
        status: "completed",
        durationMs: 109_000,
        inputTokens: 87_200,
        outputTokens: 949,
        totalTokens: 88_149,
        resultPreview: "预检通过：stat = **3,913 B**，使用 `file_system` 追加。",
      },
    },
    {
      runId,
      seq: 4,
      eventType: "tool.call",
      ts: now - 9_500,
      data: {
        callId: "call_fs_1",
        name: "file_system",
        status: "planned",
        argsPreview: '{"action":"append","content":"[REDACTED]","_omittedFields":2}',
      },
    },
    {
      runId,
      seq: 5,
      eventType: "tool.result",
      ts: now - 9_468,
      data: {
        callId: "call_fs_1",
        name: "file_system",
        ok: true,
        status: "completed",
        durationMs: 32,
        resultPreview: "[observation: 387 chars]",
      },
    },
    {
      runId,
      seq: 6,
      eventType: "model.request",
      ts: now - 9_000,
      model: "aigate::dsv4",
    },
  ]);

  const detail = bus.getLiveRun(runId);
  assert.ok(detail);
  assert.equal(detail.steps[2]?.inputTokens, 87_200);
  assert.equal(detail.steps[2]?.outputTokens, 949);

  api.getLiveRun = async () => ({ ok: true, run: detail });

  const container = createFakeElement("df-view");
  container.dataset.view = "trajectories";
  const splitRoot = createFakeElement("tr-split-root");
  const listEl = createFakeElement("tr-list-scroll");
  const paneEl = createFakeElement("tr-inspector-pane");
  const countEl = createFakeElement("tr-list-count");
  container.registerChild("#tr-split-root", splitRoot);
  container.registerChild("#tr-list-scroll", listEl);
  container.registerChild("#tr-inspector-pane", paneEl);
  container.registerChild("#tr-list-count", countEl);

  const ctx = {
    trajectories: [
      {
        id: `conv-${convId}`,
        conversationId: convId,
        title: "1000 轮极限压测",
        outcome: "completed",
        updatedAt: now - 60_000,
      },
    ],
    liveRuns: bus.listLiveRuns(),
    clients: [],
    allClients: [],
  };

  view.renderTrajectoriesView(container, ctx, { isPoll: true });
  const row = listEl.querySelector(`[data-live-run-id="${runId}"]`);
  assert.ok(row);
  row.click();
  await new Promise((resolve) => setTimeout(resolve, 15));

  const html = paneEl.innerHTML;
  // 6 条原始事件应被智能归并为 4 张时间线卡片：run.start + model(req+res) + tool(call+res) + pending model.request
  const cardMatches = html.match(/class="df-live-timeline-item/g) ?? [];
  assert.equal(
    cardMatches.length,
    4,
    "应合并 model.request+response 与 tool.call+result 为 4 张时间线卡片",
  );
  assert.match(html, /<strong>3,913 B<\/strong>/, "model.response 应渲染安全 Markdown 粗体");
  assert.match(
    html,
    /<code class="df-md-code">file_system<\/code>/,
    "model.response 应渲染行内代码",
  );
  assert.match(html, /入 87\.2K · 出 949/, "应展示输入/输出 Token 明细");
  assert.match(html, /已脱敏/, "REDACTED 参数应渲染为友好脱敏芯片");
  assert.match(html, /\+2 项已省略/, "_omittedFields 应渲染为友好省略芯片");
  assert.match(html, /已返回观测 · 387 字符/, "[observation: 387 chars] 应渲染为友好观测徽标");
  assert.doesNotMatch(html, />planned</, "已完成工具不得残留 planned 状态");
  assert.match(html, /正在等待模型生成响应/, "末尾 pending model.request 应显示活跃等待提示");
  assert.match(html, /df-live-activity-bar/, "运行中应展示顶部当前阶段活动条");
  assert.match(listEl.innerHTML, /1 模型 · 1 工具/, "左侧列表应展示本地化模型与工具计数");
  assert.doesNotMatch(listEl.innerHTML, /\{[mt]\}/, "左侧列表计数不得残留未替换占位符");
  assert.match(html, /id="tr-live-open-conv"/, "关联到已归档会话时应显示查看所属会话入口");
  assert.match(html, />远控</, "头部应展示来源标签「远控」");
});
