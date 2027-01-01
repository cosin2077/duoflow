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

  const syncDynamicChildren = (nextHtml: string) => {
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

    if (id === "tr-inspector-pane") {
      children.delete("[data-live-run-banner-id]");
      children.delete("#tr-running-open-remote");
      children.delete("#tr-continue-chat");
      const bannerMatch = nextHtml.match(/data-live-run-banner-id="([^"]+)"/);
      if (bannerMatch?.[1]) {
        const banner = createFakeElement("tr-running-banner");
        banner.setAttribute("data-live-run-banner-id", bannerMatch[1]);
        children.set("[data-live-run-banner-id]", banner);
      }
      if (nextHtml.includes('id="tr-running-open-remote"')) {
        children.set("#tr-running-open-remote", createFakeElement("tr-running-open-remote"));
      }
      if (nextHtml.includes('id="tr-continue-chat"')) {
        children.set("#tr-continue-chat", createFakeElement("tr-continue-chat"));
      }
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
      syncDynamicChildren(html);
    },
    get renderCount() {
      return renderCount;
    },
    resetRenderCount() {
      renderCount = 0;
    },
    registerChild(selector: string, child: FakeElement) {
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
      if (selector === "[data-traj-id]") {
        const matches = [...html.matchAll(/data-traj-id="([^"]+)"/g)];
        return matches.map((m) => {
          const row = createFakeElement();
          row.setAttribute("data-traj-id", m[1] ?? "");
          children.set(`[data-traj-id="${m[1]}"]`, row);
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

function setupFakeDom(t: test.TestContext) {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevCss = (globalThis as Record<string, unknown>).CSS;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const storage = new Map<string, string>();
  storage.set("df.console.locale", "zh-CN");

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
}

test("Server ConsoleEventBus: 运行中 live run 超时未归档清理，且同会话新 run.start 自动清除旧终态 run", () => {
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
    // 1. 同一会话旧 run 已完成后，新 run.start 应自动清除旧终态，避免同会话堆叠多个「刚完成」
    bus.ingestLiveTelemetry("client-1", "Chrome", [
      {
        runId: "run_prev_done",
        conversationId: "conv_shared_1",
        title: "First turn",
        eventType: "run.start",
        ts: clock,
      },
      {
        runId: "run_prev_done",
        conversationId: "conv_shared_1",
        eventType: "run.end",
        ts: clock + 5_000,
        data: { status: "completed" },
      },
    ]);
    assert.equal(bus.listLiveRuns().length, 1);

    clock += 10_000;
    bus.ingestLiveTelemetry("client-1", "Chrome", [
      {
        runId: "run_next_active",
        conversationId: "conv_shared_1",
        title: "Second turn",
        eventType: "run.start",
        ts: clock,
      },
    ]);
    const active = bus.listLiveRuns();
    assert.equal(active.length, 1, "同会话新 run 启动后应仅保留新的运行中记录");
    assert.equal(active[0]?.runId, "run_next_active");

    // 2. 超过 IDLE_RUNNING_TTL_MS (10 分钟) 无遥测心跳 -> 发出 reason=expired
    clock += 10 * 60 * 1000 + 5_000;
    assert.equal(bus.listLiveRuns().length, 0);

    const removed = events.find(
      (ev): ev is Extract<ConsoleBusEvent, { type: "live_run.removed" }> =>
        ev.type === "live_run.removed" && ev.runId === "run_next_active",
    );
    assert.ok(removed, "应发出 live_run.removed 事件");
    assert.equal(removed.finalizedTrajectoryId, null);
    assert.equal(removed.reason, "expired");
  } finally {
    unsub();
    bus.shutdown();
  }
});

test("Console view-trajectories (方向 A): 不分裂渲染独立运行区，同会话以单一卡片+运行中徽章与详情轻提示条呈现，且单定时器平滑计时无多余重绘", async (t) => {
  setupFakeDom(t);
  const asset = (name: string) =>
    import(new URL(`../../assets/console/${name}.js`, import.meta.url).href);
  const view = await asset("view-trajectories");
  const { setLocale } = await asset("i18n");
  const { api } = await asset("api");
  setLocale("zh-CN");

  const origGetTrajectory = api.getTrajectory;
  const origGetTrajectoryOverview = api.getTrajectoryOverview;
  const origGetTrajectoryEvents = api.getTrajectoryEvents;
  const convId = "conversation_mega_1000";
  const trajId = `conv-${convId}`;
  const startedAt = Date.now() - 12_000;

  const mockTrajectoryDoc = {
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: "completed",
    meta: {
      id: trajId,
      conversationId: convId,
      title: "1000 轮极限压测 (Window)",
      clientId: "ext:win",
      clientName: "DuoFlow Browser window",
      origin: "https://t3.1002047.xyz",
      provider: { model: "aigate::dsv4" },
    },
    runs: [
      {
        runId: "run_prev_255",
        traceId: `trace_${convId}`,
        outcome: "completed",
        startedAt: startedAt - 60_000,
        endedAt: startedAt - 30_000,
        durationMs: 30_000,
      },
    ],
    diagnostics: {
      runCount: 255,
      turnCount: 1248,
      toolCalls: 2725,
      totalTokens: 107_389_898,
    },
  };
  api.getTrajectory = async () => mockTrajectoryDoc;
  api.getTrajectoryOverview = async () => ({
    ok: true,
    sizeBytes: 33_029_321,
    trajectory: mockTrajectoryDoc,
    sections: { runs: 1, messages: 2 },
    timelineCounts: { all: 2, conv: 2, runs: 1, errors: 0 },
  });
  api.getTrajectoryEvents = async () => ({
    ok: true,
    filter: "all",
    offset: 0,
    limit: 40,
    total: 0,
    hasMore: false,
    items: [],
  });

  const intervals: Array<() => void> = [];
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  let clearCount = 0;
  (globalThis as Record<string, unknown>).setInterval = (fn: () => void) => {
    intervals.push(fn);
    return intervals.length as unknown as ReturnType<typeof setInterval>;
  };
  (globalThis as Record<string, unknown>).clearInterval = () => {
    clearCount += 1;
  };

  t.after(() => {
    view.resetTrajectoriesState();
    api.getTrajectory = origGetTrajectory;
    api.getTrajectoryOverview = origGetTrajectoryOverview;
    api.getTrajectoryEvents = origGetTrajectoryEvents;
    (globalThis as Record<string, unknown>).setInterval = origSetInterval;
    (globalThis as Record<string, unknown>).clearInterval = origClearInterval;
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

  const navigated: Array<{ view: string; params: Record<string, unknown> }> = [];
  const trajItem = {
    id: trajId,
    conversationId: convId,
    title: "1000 轮极限压测 (Window)",
    origin: "https://t3.1002047.xyz",
    clientId: "ext:win",
    clientName: "DuoFlow Browser window",
    model: "aigate::dsv4",
    outcome: "completed",
    runCount: 255,
    turnCount: 1248,
    toolCalls: 2725,
    totalTokens: 107_389_898,
    sizeBytes: 33_029_321,
    runSources: ["server-remote"],
    receivedAt: startedAt - 20_000,
  };

  const liveRunRunning = {
    runId: "run_live_256",
    conversationId: convId,
    clientId: "ext:win",
    clientName: "DuoFlow Browser window",
    title: "本轮 prompt 不应分裂成新卡",
    status: "running",
    startedAt,
    updatedAt: startedAt + 5_000,
    durationMs: 12_000,
  };
  const liveRunDone = {
    runId: "run_live_255_stale",
    conversationId: convId,
    clientId: "ext:win",
    clientName: "DuoFlow Browser window",
    title: "刚完成残留卡不应出现",
    status: "completed",
    startedAt: startedAt - 40_000,
    updatedAt: startedAt - 10_000,
    durationMs: 30_000,
  };

  const ctx = {
    trajectories: [trajItem],
    liveRuns: [liveRunRunning, liveRunDone],
    clients: [{ clientId: "ext:win", clientName: "DuoFlow Browser window", online: true }],
    allClients: [{ clientId: "ext:win", clientName: "DuoFlow Browser window", online: true }],
    navigate(nextView: string, params: Record<string, unknown>) {
      navigated.push({ view: nextView, params });
    },
  };

  // 1. 列表只渲染 1 张同会话卡片：无顶部独立「运行中」区块，无「刚完成」卡片
  view.renderTrajectoriesView(container, ctx, { isPoll: true });
  assert.doesNotMatch(listEl.innerHTML, /df-live-runs-section/, "不应渲染顶部独立运行中区块");
  assert.doesNotMatch(listEl.innerHTML, /data-live-run-id/, "不应把单次 run 分裂成独立列表项");
  const trajRows = listEl.innerHTML.match(/data-traj-id="/g) ?? [];
  assert.equal(trajRows.length, 1, "同一会话在列表中只应出现 1 张轨迹卡片");
  assert.match(listEl.innerHTML, /is-live-running/, "运行中轨迹行应带绿色运行态标识");
  assert.match(listEl.innerHTML, /df-traj-running-pill.*运行中/, "运行中轨迹行应显示运行中徽章");

  // 2. 点开轨迹详情 -> 头部显示运行中徽章 + 轻量运行中提示条 + 跳转远程操控按钮
  const row = listEl.querySelector(`[data-traj-id="${trajId}"]`);
  assert.ok(row);
  row.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.match(paneEl.innerHTML, /df-traj-running-pill.*运行中/, "详情头部应显示运行中徽章");
  assert.match(paneEl.innerHTML, /df-traj-running-banner/, "详情头部下方应展示轻量运行中提示条");
  const openRemoteBtn = paneEl.querySelector("#tr-running-open-remote");
  assert.ok(openRemoteBtn, "支持远控时应提供「前往远程操控查看」快捷按钮");
  openRemoteBtn.click();
  assert.equal(navigated.length, 1);
  assert.equal(navigated[0]?.view, "remote");
  assert.equal(navigated[0]?.params.convId, convId);

  // 3. 单一定时器同步更新列表与详情计时，且高频单步事件不触发整页重绘
  assert.equal(intervals.length, 1, "仅应创建一个实时计时定时器");
  const elapsedNodes = container.querySelectorAll("[data-live-elapsed-start]");
  assert.equal(elapsedNodes.length, 2, "列表行与详情提示条应各有一个实时计时节点");
  listEl.resetRenderCount();
  paneEl.resetRenderCount();

  // 模拟中间推来 3 个普通步骤更新（runId 与 running 状态不变）-> 0 次重绘
  for (let i = 1; i <= 3; i += 1) {
    ctx.liveRuns = [{ ...liveRunRunning, updatedAt: Date.now() + i * 1000 }];
    view.handleLiveRunEventFromWs({ kind: "updated", run: ctx.liveRuns[0] }, ctx);
  }
  assert.equal(listEl.renderCount, 0, "运行态未变更的普通步骤推送不应重绘列表");
  assert.equal(paneEl.renderCount, 0, "运行态未变更的普通步骤推送不应重绘详情");

  // 定时器推进仅更新 textContent，不重绘 DOM
  const realNow = Date.now;
  Date.now = () => startedAt + 65_000;
  try {
    intervals[0]?.();
  } finally {
    Date.now = realNow;
  }
  assert.equal(listEl.renderCount, 0);
  assert.equal(paneEl.renderCount, 0);
  for (const node of elapsedNodes) {
    assert.equal(node.textContent, "1m 5s");
  }

  // 4. 运行结束后自动清除运行中徽章、提示条与定时器
  ctx.liveRuns = [];
  view.handleLiveRunEventFromWs({ kind: "removed", runId: liveRunRunning.runId }, ctx);
  assert.doesNotMatch(listEl.innerHTML, /df-traj-running-pill/, "结束后列表应移除运行中徽章");
  assert.doesNotMatch(paneEl.innerHTML, /df-traj-running-banner/, "结束后详情应移除运行中提示条");
  assert.ok(clearCount >= 1, "无运行中轨迹后应清理计时器");

  // 5. CSS 已移除废弃的独立实时详情样式，并包含精简运行提示条样式
  const cssPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../assets/console/console.css",
  );
  const cssText = fs.readFileSync(cssPath, "utf8");
  assert.match(cssText, /\.df-traj-running-banner\s*\{/);
  assert.doesNotMatch(cssText, /\.df-live-runs-section\s*\{/);
  assert.doesNotMatch(cssText, /\.df-live-inspector\s*\{/);
});

test("Console view-trajectories: 区分调度次数(runCount)与对话轮次(turnCount)，并展示工具调用数与大文件体积", async (t) => {
  setupFakeDom(t);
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

  assert.match(listHtml, /df-pill-accent[^>]*>远控 · 4 次 · 1,012 轮</);
  assert.match(listHtml, /2,097 次工具/);
  assert.match(listHtml, /23\.4 MB/);
  assert.match(listHtml, />远控 · 101 次 · 115 轮</);
  assert.match(listHtml, /66 次工具/);
  assert.match(listHtml, />远控 · 1 次</);
  assert.doesNotMatch(listHtml, /远控 · 1 次 · 1 轮/);
});
