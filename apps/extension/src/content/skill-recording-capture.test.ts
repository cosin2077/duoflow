import { afterEach, describe, expect, it } from "vitest";
import { type CapturedStepPayload, createSkillRecordingCapture } from "./skill-recording-capture";

function trustedEvent(
  type: string,
  target: EventTarget,
  extra: Record<string, unknown> = {},
): Event {
  return {
    type,
    target,
    isTrusted: true,
    composedPath: () => [target],
    ...extra,
  } as unknown as Event;
}

describe("createSkillRecordingCapture (v2)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("captures ARIA custom dropdown options, data-testid, semantic region, Enter keypress, and Chinese IME cleanly", () => {
    const captured: CapturedStepPayload[] = [];
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const doc = {
      addEventListener(type: string, fn: (e: Event) => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: (e: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      createElement: document.createElement.bind(document),
      documentElement: document.documentElement,
      body: document.body,
    } as unknown as Document;

    const emit = (type: string, target: EventTarget, extra?: Record<string, unknown>) => {
      const event = trustedEvent(type, target, extra);
      for (const fn of listeners.get(type) ?? []) fn(event);
    };

    const handle = createSkillRecordingCapture({
      document: doc,
      window,
      highlightOnCapture: false,
      onCapture: (payload) => captured.push(payload),
    });
    handle.start();

    // 1. Custom ARIA option inside a dialog region with data-testid
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-label", "工时筛选");
    const option = document.createElement("div");
    option.setAttribute("role", "option");
    option.setAttribute("data-testid", "status-approved");
    option.textContent = "已审核";
    dialog.append(option);
    document.body.append(dialog);

    emit("click", option);

    // 2. Chinese IME typing: intermediate inputs during composition are ignored, final compositionend is captured
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "搜索工单";
    search.value = "gong";
    document.body.append(search);

    emit("compositionstart", search);
    emit("input", search);
    search.value = "工单审批";
    emit("compositionend", search);
    emit("keydown", search, { key: "Enter" });

    // 3. Password field never records sampleValue
    const pwd = document.createElement("input");
    pwd.type = "password";
    pwd.name = "password";
    pwd.value = "super-secret-123";
    document.body.append(pwd);
    emit("input", pwd);

    handle.dispose();

    expect(captured.map((c) => c.step.action)).toEqual(["click", "input", "keypress", "input"]);
    expect(captured[0]?.step.target).toMatchObject({
      role: "option",
      name: "已审核",
      testId: "status-approved",
      region: "工时筛选",
      selector: '[data-testid="status-approved"]',
    });
    expect(captured[1]?.step.sampleValue).toBe("工单审批");
    expect(captured[2]?.step.key).toBe("Enter");
    expect(captured[3]?.step.sensitive).toBe(true);
    expect(captured[3]?.step.sampleValue).toBeUndefined();
    expect(JSON.stringify(captured)).not.toContain("super-secret-123");
  });

  it("captures causal hover only when hover reveals a clicked submenu, and extracts card anchor", async () => {
    const captured: CapturedStepPayload[] = [];
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const doc = {
      addEventListener(type: string, fn: (e: Event) => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: (e: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      createElement: document.createElement.bind(document),
      documentElement: document.documentElement,
      body: document.body,
    } as unknown as Document;

    const emit = (type: string, target: EventTarget, extra?: Record<string, unknown>) => {
      const event = trustedEvent(type, target, extra);
      for (const fn of listeners.get(type) ?? []) fn(event);
    };

    const handle = createSkillRecordingCapture({
      document: doc,
      window,
      highlightOnCapture: false,
      onCapture: (payload) => captured.push(payload),
    });
    handle.start();

    // Unrelated hover should produce zero steps.
    const randomBtn = document.createElement("button");
    randomBtn.textContent = "关于我们";
    document.body.append(randomBtn);
    emit("pointerover", randomBtn);

    // Hovering "产品" reveals a submenu containing "价格方案".
    const menuTrigger = document.createElement("button");
    menuTrigger.textContent = "产品";
    document.body.append(menuTrigger);
    emit("pointerover", menuTrigger);

    const submenu = document.createElement("div");
    submenu.setAttribute("role", "menu");
    const pricingLink = document.createElement("a");
    pricingLink.textContent = "价格方案";
    submenu.append(pricingLink);
    document.body.append(submenu);

    // Wait a microtask for MutationObserver to observe the newly added submenu.
    await new Promise((resolve) => setTimeout(resolve, 20));
    emit("click", pricingLink);

    // Card anchor disambiguation for duplicate "立即选择" buttons.
    const card = document.createElement("div");
    card.className = "pricing-card";
    const heading = document.createElement("h3");
    heading.textContent = "专业版";
    const chooseBtn = document.createElement("button");
    chooseBtn.textContent = "立即选择";
    card.append(heading, chooseBtn);
    document.body.append(card);
    emit("click", chooseBtn);

    handle.dispose();

    expect(captured.map((c) => c.step.action)).toEqual(["hover", "click", "click"]);
    expect(captured[0]?.step.instruction).toBe("悬停在“产品”");
    expect(captured[1]?.step.instruction).toBe("点击“价格方案”");
    expect(captured[2]?.step.target?.anchor).toBe("专业版");
  });

  it("extracts outer card anchor and sibling cards for nested card action buttons, ignores accidental non-draggable drags, and captures SPA page context", async () => {
    const captured: CapturedStepPayload[] = [];
    const pageContexts: Array<{ url: string; headings?: string[] | undefined }> = [];
    const keyframes: string[] = [];
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const doc = {
      title: "AI Pose Gallery",
      addEventListener(type: string, fn: (e: Event) => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: (e: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      querySelectorAll: document.querySelectorAll.bind(document),
      createElement: document.createElement.bind(document),
      documentElement: document.documentElement,
      body: document.body,
    } as unknown as Document;

    const emit = (type: string, target: EventTarget, extra?: Record<string, unknown>) => {
      const event = trustedEvent(type, target, extra);
      for (const fn of listeners.get(type) ?? []) fn(event);
    };

    const handle = createSkillRecordingCapture({
      document: doc,
      window,
      highlightOnCapture: false,
      onCapture: (payload) => captured.push(payload),
      onPageContext: (ctx) => pageContexts.push({ url: ctx.url, headings: ctx.headings }),
      onRequestKeyframe: (reason) => keyframes.push(reason),
    });
    handle.start();

    // 1. Nested card button ("加入配方") inside .card-actions wrapper should climb to the outer card.
    const grid = document.createElement("div");
    grid.className = "gallery-grid";
    const card1 = document.createElement("div");
    card1.className = "pose-card";
    card1.innerHTML = `<div class="card-title-item">SPR-0001 学院风穿搭</div><div class="card-action-item"><button>加入配方</button></div>`;
    const card2 = document.createElement("div");
    card2.className = "pose-card";
    card2.innerHTML = `<div class="card-title-item">SPR-0002 春季穿搭</div><div class="card-action-item"><button>加入配方</button></div>`;
    grid.append(card1, card2);
    document.body.append(grid);

    const addBtn2 = card2.querySelector("button")!;
    emit("click", addBtn2);

    expect(captured).toHaveLength(1);
    expect(captured[0]?.step.target?.anchor).toBe("SPR-0002 春季穿搭");
    const cands = captured[0]?.step.candidates ?? [];
    expect(cands).toHaveLength(2);
    expect(cands.find((c) => c.selected)?.text).toContain("SPR-0002 春季穿搭");
    expect(cands.find((c) => !c.selected)?.text).toContain("SPR-0001 学院风穿搭");

    // 2. Accidental 49px slip on a non-draggable nav div should NOT emit drag or request keyframe.
    const navCard = document.createElement("div");
    navCard.textContent = "三大参考图库";
    document.body.append(navCard);
    emit("pointerdown", navCard, { button: 0, clientX: 100, clientY: 100 });
    emit("pointermove", navCard, { button: 0, clientX: 149, clientY: 100 });
    emit("pointerup", navCard, { button: 0, clientX: 149, clientY: 100 });
    expect(captured.some((c) => c.step.action === "drag")).toBe(false);
    expect(keyframes).toHaveLength(0);

    // 3. SPA route change via history.pushState should trigger a second pageContext snapshot.
    const initialCount = pageContexts.length;
    window.history.pushState({}, "", "/costumes");
    const routeHeading = document.createElement("h1");
    routeHeading.textContent = "服装穿搭库";
    document.body.append(routeHeading);
    emit("click", addBtn2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pageContexts.length).toBeGreaterThan(initialCount);
    expect(pageContexts.at(-1)?.url).toContain("/costumes");

    handle.dispose();
  });
});
