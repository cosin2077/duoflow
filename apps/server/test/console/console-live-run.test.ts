import assert from "node:assert/strict";
import test from "node:test";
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
