import { describe, expect, it, vi } from "vitest";

import { createAgentOperationPointer } from "./operation-pointer";

describe("Agent operation pointer", () => {
  it.each(["failure", "disabled", "disposed"])("handles a pending hide when %s", async (result) => {
    vi.useFakeTimers();
    const mouse = vi.spyOn(window, "addEventListener");
    const buttons = vi.spyOn(HTMLButtonElement.prototype, "addEventListener");
    const save = Promise.withResolvers<boolean>();
    const persist = vi.fn(() => save.promise);
    const pointer = createAgentOperationPointer({ document, window, onHideCommit: persist });
    try {
      pointer.setAgentActivity({ phase: "streaming", active: true });
      const shadow = pointer.root.shadowRoot;
      const glyph = shadow?.querySelector("path.wa-agent-operation-pointer__glyph");
      const button = shadow?.querySelector("button");
      const move = mouse.mock.calls.find(([name]) => name === "pointermove")?.[1];
      const click = buttons.mock.calls.find(([name]) => name === "click")?.[1];
      if (!button || !glyph || typeof move !== "function" || typeof click !== "function")
        throw Error("missing pointer controls");
      // jsdom has no SVG hit testing or trusted input. Real pointer movement is covered by MV3 tests.
      vi.stubGlobal(
        "DOMPoint",
        class {
          matrixTransform() {
            return this;
          }
        },
      );
      Object.assign(glyph, {
        getScreenCTM: () => ({ inverse: () => ({}) }),
        isPointInFill: () => true,
      });
      pointer.moveTo(300, 300, { activate: true });
      move.call(window, {
        isTrusted: true,
        pointerType: "mouse",
        clientX: 309,
        clientY: 312,
      } as PointerEvent);
      vi.advanceTimersByTime(119);
      expect(button.classList.contains("is-shown")).toBe(false);
      vi.advanceTimersByTime(1);
      expect(button.classList.contains("is-shown")).toBe(true);
      const event = { isTrusted: true, stopPropagation: vi.fn() } as unknown as MouseEvent;
      click.call(button, event);
      click.call(button, event);
      expect(persist).toHaveBeenCalledTimes(1);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      pointer.setAgentActivity({ phase: "tool", active: true });
      if (result === "disabled") pointer.setEnabled(false);
      if (result === "disposed") pointer.dispose();
      save.resolve(false);
      await save.promise;
      expect(pointer.root.classList.contains("is-visible")).toBe(result === "failure");
      if (result === "failure") expect(pointer.root.dataset.agentPhase).toBe("tool");
    } finally {
      mouse.mockRestore();
      buttons.mockRestore();
      pointer.dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
  it("never mounts a control dock or accepts scripted hide requests", () => {
    const hide = vi.fn();
    const pointer = createAgentOperationPointer({ document, window, onHideCommit: hide });
    try {
      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });
      pointer.moveTo(220, 220, { activate: true, action: "点击" });
      const shadow = pointer.root.shadowRoot!;
      expect(shadow.querySelector(".wa-agent-operation-pointer__status")).toBeNull();
      expect(shadow.querySelectorAll("button")).toHaveLength(1);
      const close = shadow.querySelector("button")!;
      close.click();
      expect(hide).not.toHaveBeenCalled();
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
    } finally {
      pointer.dispose();
    }
  });

  it("relocates the cursor when a bare moveTo lands on the page prose", () => {
    const heading = document.createElement("h1");
    heading.textContent = "Herman Melville";
    document.body.append(heading);
    vi.spyOn(heading, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 10, 200, 48));
    const lead = document.createElement("p");
    lead.textContent = "Availing himself of the mild, summer-cool weather...";
    document.body.append(lead);
    vi.spyOn(lead, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 80, 400, 240));

    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const shadow = pointer.root.shadowRoot;
    const cursor = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor");
    if (!cursor) throw Error("pointer nodes missing");
    // Match the field report's viewport so the expected numbers are literal.
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);
    try {
      pointer.moveTo(24, 24);
      const translate = cursor.style.transform;
      const x = Number.parseFloat(translate.match(/translate3d\((-?[\d.]+)px/u)?.[1] ?? "NaN");
      const y = Number.parseFloat(
        translate.match(/translate3d\(-?[\d.]+px,\s*(-?[\d.]+)px/u)?.[1] ?? "NaN",
      );
      expect(x).toBeGreaterThan(500);
      expect(x).toBeLessThan(900);
      expect(y).toBeGreaterThan(600);
    } finally {
      heading.remove();
      lead.remove();
      vi.unstubAllGlobals();
      pointer.dispose();
    }
  });

  it("keeps the pointer outside an open conversation panel", () => {
    // A panel host carrying .wa-page-panel in its shadow root, as the real page shell does.
    const host = document.createElement("div");
    host.setAttribute("data-duoflow-root", "");
    const shadow = host.attachShadow({ mode: "open" });
    const panel = document.createElement("div");
    panel.className = "wa-page-panel";
    shadow.append(panel);
    document.body.append(host);
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(1028, 189, 400, 630));

    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const shadowRoot = pointer.root.shadowRoot;
    const cursor = shadowRoot?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor");
    if (!cursor) throw Error("pointer nodes missing");
    try {
      // jsdom is 1024x768, so scale the panel to sit at the right edge like 1440x900 would.
      panel.getBoundingClientRect = () => new DOMRect(624, 100, 400, 600);
      pointer.moveTo(900, 700);
      const translate = cursor.style.transform;
      const x = Number.parseFloat(translate.match(/translate3d\((-?[\d.]+)px/u)?.[1] ?? "NaN");
      // The cursor is parked left of the panel (624), never inside it.
      expect(x).toBeLessThan(624);
    } finally {
      host.remove();
      pointer.dispose();
    }
  });

  it("keeps the cursor beside a followed top-left element instead of relocating it", () => {
    const target = document.createElement("button");
    target.textContent = "顶栏链接";
    document.body.append(target);
    const rectSpy = vi
      .spyOn(target, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(40, 20, 80, 24));

    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const shadow = pointer.root.shadowRoot;
    const cursor = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor");
    if (!cursor) throw Error("pointer nodes missing");
    try {
      expect(pointer.showForElement(target)).toBe(true);
      const translate = cursor.style.transform;
      const x = Number.parseFloat(translate.match(/translate3d\((-?[\d.]+)px/u)?.[1] ?? "NaN");
      const y = Number.parseFloat(
        translate.match(/translate3d\(-?[\d.]+px,\s*(-?[\d.]+)px/u)?.[1] ?? "NaN",
      );
      // Stays on the element (its centre is (80, 32)), never parked in the corner.
      expect(x).toBeLessThan(200);
      expect(y).toBeLessThan(200);
    } finally {
      rectSpy.mockRestore();
      target.remove();
      pointer.dispose();
    }
  });

  it("clamps offscreen coordinates without mutating the browser pointer", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      expect(pointer.moveTo(-100, window.innerHeight + 200)).toBe(true);
      expect(
        pointer.root.shadowRoot
          ?.querySelector(".wa-agent-operation-pointer__cursor")
          ?.getAttribute("style"),
      ).toContain(`translate3d(-8px, ${window.innerHeight - 6}px`);
    } finally {
      pointer.dispose();
    }
  });

  it("renders an extension-owned, non-interactive pointer at the requested point", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });

    expect(pointer.root.dataset.duoflowPointerRoot).toBe("true");
    expect(pointer.root.getAttribute("aria-hidden")).toBeNull();
    expect(pointer.root.style.pointerEvents).toBe("none");
    pointer.setAgentActivity({
      phase: "tool",
      active: true,
    });
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    expect(pointer.moveTo(120, 80, { activate: true })).toBe(true);
    expect(pointer.root.classList.contains("is-visible")).toBe(true);
    expect(pointer.root.classList.contains("is-engaged")).toBe(true);
    expect(pointer.root.shadowRoot?.querySelector("svg")).not.toBeNull();
    expect(
      pointer.root.shadowRoot
        ?.querySelector(".wa-agent-operation-pointer__cursor")
        ?.getAttribute("style"),
    ).toContain("translate3d(112px, 74px");

    pointer.dispose();
    expect(document.getElementById("webassist-agent-pointer")).toBeNull();
    expect(document.getElementById("webassist-agent-pointer-style")).toBeNull();
  });

  it("shows a translated frame rectangle and centers the pointer on it", () => {
    window.sessionStorage.setItem(
      "wa_agent_operation_pointer_position_v1",
      JSON.stringify({ x: 48, y: 56 }),
    );
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    pointer.setAgentActivity({
      phase: "tool",
      active: true,
    });
    expect(pointer.showForRect({ left: 240, top: 160, width: 120, height: 60 }, "点击")).toBe(true);
    expect(pointer.root.dataset.action).toBe("点击");
    expect(
      pointer.root.shadowRoot?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor")
        ?.style.transform,
    ).toContain("translate3d(292px, 184px");
    const marker = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__highlight-rect",
    );
    expect(marker?.style.left).toBe("240px");
    expect(marker?.style.top).toBe("160px");
    expect(window.sessionStorage.getItem("wa_agent_operation_pointer_position_v1")).toBe(
      JSON.stringify({ x: 48, y: 56 }),
    );
    pointer.dispose();
    window.sessionStorage.removeItem("wa_agent_operation_pointer_position_v1");
  });

  it("marks a page scroll and clears the previous target highlight without moving the viewport cursor", () => {
    document.body.innerHTML = '<button id="target">Target</button>';
    const target = document.querySelector("#target");
    if (!(target instanceof HTMLButtonElement)) throw new Error("target missing");
    const rect = new DOMRect(120, 180, 100, 40);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(rect);
    vi.spyOn(target, "getClientRects").mockReturnValue(
      Object.assign([rect], {
        item: (index: number) => (index === 0 ? rect : null),
      }) as DOMRectList,
    );
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });
      expect(pointer.showForElement(target, "点击")).toBe(true);
      const cursor = pointer.root.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__cursor",
      );
      const transformBefore = cursor?.style.transform;
      expect(
        pointer.root.shadowRoot?.querySelectorAll(".wa-agent-operation-pointer__highlight-rect"),
      ).toHaveLength(1);
      pointer.setAction("滚动");
      expect(pointer.root.dataset.action).toBe("滚动");
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      expect(cursor?.style.transform).toBe(transformBefore);
      expect(
        pointer.root.shadowRoot?.querySelectorAll(".wa-agent-operation-pointer__highlight-rect"),
      ).toHaveLength(0);
    } finally {
      pointer.dispose();
      document.body.innerHTML = "";
    }
  });

  it("hides immediately when disabled and keeps the page operation independent", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    expect(pointer.moveTo(20, 30)).toBe(true);
    pointer.pulse();
    pointer.setEnabled(false);
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    expect(pointer.moveTo(40, 50)).toBe(false);
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    pointer.setEnabled(true);
    expect(pointer.moveTo(40, 50)).toBe(true);
    pointer.hideNow();
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    pointer.dispose();
  });

  it("restores the last viewport position on initialization and re-enable", () => {
    window.sessionStorage.clear();
    window.sessionStorage.setItem(
      "wa_agent_operation_pointer_position_v1",
      JSON.stringify({ x: 180, y: 90 }),
    );
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });

    expect(pointer.initialize()).toBe(true);
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    expect(pointer.root.dataset.action).toBe("待机");
    expect(
      pointer.root.shadowRoot
        ?.querySelector(".wa-agent-operation-pointer__cursor")
        ?.getAttribute("style"),
    ).toContain("translate3d(172px, 84px");

    pointer.setEnabled(false);
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    pointer.setAgentActivity({
      phase: "tool",
      active: true,
    });
    pointer.setEnabled(true);
    // Re-enabling stays hidden until a real page action engages the page.
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    expect(pointer.moveTo(180, 90, { activate: true })).toBe(true);
    expect(pointer.root.classList.contains("is-visible")).toBe(true);
    expect(window.sessionStorage.getItem("wa_agent_operation_pointer_position_v1")).toContain(
      '"x":180',
    );
    pointer.dispose();
  });

  it("stays hidden while idle, stopped, or chat-only, and lingers briefly only after an engaged page action", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      expect(pointer.initialize()).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      pointer.setAgentActivity({
        phase: "aborted",
        active: false,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.moveTo(24, 24)).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);

      // Chat-only active phases never reveal the pointer or viewport glow.
      pointer.setAgentActivity({
        phase: "requesting",
        active: true,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.root.classList.contains("is-engaged")).toBe(false);
      pointer.setAgentActivity({
        phase: "streaming",
        active: true,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(false);

      // Engaging via a real page action reveals it and lingers briefly on run end.
      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.moveTo(200, 200, { activate: true, action: "点击" })).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      expect(pointer.root.classList.contains("is-engaged")).toBe(true);
      pointer.setAgentActivity({
        phase: "aborted",
        active: false,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      vi.advanceTimersByTime(1_199);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      vi.advanceTimersByTime(1);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.root.classList.contains("is-engaged")).toBe(false);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps the enlarged cursor visible without a thinking tag during passive phases", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      expect(pointer.root.dataset.mode).toBe("passive");
      const svg = pointer.root.shadowRoot?.querySelector<SVGSVGElement>(
        ".wa-agent-operation-pointer__icon",
      );
      expect(svg?.getAttribute("width")).toBe("54");
      expect(svg?.getAttribute("height")).toBe("59");
      pointer.setAgentActivity({
        phase: "streaming",
        active: true,
      });
      expect(pointer.root.dataset.mode).toBe("passive");
      const badge = pointer.root.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__badge",
      );
      expect(badge?.classList.contains("is-shown")).toBe(false);
      // Following a concrete element is what promotes the pointer back to interactive.
      document.body.innerHTML = '<button id="target">Target</button>';
      const target = document.querySelector("#target");
      if (!target) throw new Error("target missing");
      Object.defineProperty(target, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 40, top: 60, width: 120, height: 32, right: 160, bottom: 92 }),
      });
      Object.defineProperty(target, "getClientRects", {
        configurable: true,
        value: () => [{ left: 40, top: 60, width: 120, height: 32, right: 160, bottom: 92 }],
      });
      expect(pointer.showForElement(target, "点击")).toBe(true);
      expect(pointer.root.dataset.mode).toBe("interactive");
      pointer.setAgentActivity({
        phase: "streaming",
        active: true,
      });
      expect(pointer.root.dataset.mode).toBe("passive");
      expect(
        pointer.root.shadowRoot?.querySelectorAll(".wa-agent-operation-pointer__highlight-rect"),
      ).toHaveLength(0);
    } finally {
      pointer.dispose();
      document.body.innerHTML = "";
    }
  });

  it("highlights the real target in an extension-owned overlay without mutating the page", () => {
    const target = document.createElement("button");
    target.textContent = "目标";
    document.body.append(target);
    const rect = { left: 40, top: 60, width: 140, height: 36, right: 180, bottom: 96 };
    Object.defineProperty(target, "getBoundingClientRect", {
      configurable: true,
      value: () => rect,
    });
    Object.defineProperty(target, "getClientRects", { configurable: true, value: () => [rect] });
    const originalStyle = target.getAttribute("style");
    const originalClass = target.className;
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });

    expect(pointer.highlightElement(target, "点击")).toBe(true);
    const overlay = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__highlight",
    );
    const marker = overlay?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__highlight-rect",
    );
    expect(overlay?.classList.contains("is-active")).toBe(true);
    expect(overlay?.dataset.action).toBe("点击");
    expect(marker?.dataset.duoflowOwned).toBe("duoflow");
    expect(marker?.style.pointerEvents).toBe("none");
    expect(marker?.style.left).toBe("40px");
    expect(marker?.style.top).toBe("60px");
    expect(marker?.style.width).toBe("140px");
    expect(marker?.style.height).toBe("36px");
    expect(target.getAttribute("style")).toBe(originalStyle);
    expect(target.className).toBe(originalClass);

    pointer.hideNow();
    expect(overlay?.children).toHaveLength(0);
    pointer.dispose();
  });
});

describe("R8 #6 pointer vs mini HUD overlap", () => {
  function withMiniHud(rect: DOMRect) {
    const host = document.createElement("div");
    host.setAttribute("data-duoflow-root", "");
    const shadow = host.attachShadow({ mode: "open" });
    const composer = document.createElement("div");
    composer.className = "mini-composer";
    shadow.append(composer);
    vi.spyOn(composer, "getBoundingClientRect").mockReturnValue(rect);
    document.body.append(host);
    return { host, composer };
  }

  it("toggles is-hud-overlap when the pointer lands inside the HUD footprint", () => {
    const hud = withMiniHud(new DOMRect(100, 700, 500, 44));
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      pointer.initialize();
      pointer.moveTo(300, 720);
      expect(pointer.root.classList.contains("is-hud-overlap")).toBe(true);
      pointer.moveTo(300, 400);
      expect(pointer.root.classList.contains("is-hud-overlap")).toBe(false);
    } finally {
      hud.host.remove();
      pointer.dispose();
    }
  });

  it("fades out within 300ms when a run ends while the pointer sits on the HUD", async () => {
    vi.useFakeTimers();
    const hud = withMiniHud(new DOMRect(100, 700, 500, 44));
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      pointer.initialize();
      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });
      pointer.moveTo(300, 720, { activate: true });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      pointer.setAgentActivity({
        phase: "completed",
        active: false,
      });
      // Overlapping the HUD shortens the idle linger from 1.2s to 300ms.
      vi.advanceTimersByTime(300);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
    } finally {
      hud.host.remove();
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("hides immediately instead of flashing Agent 待机 when explicitly cleared (#22b)", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      pointer.initialize();
      pointer.setAgentActivity({
        phase: "streaming",
        active: true,
        surface: "inline",
      });
      pointer.setAgentActivity({
        phase: "idle",
        active: false,
      });
      expect(pointer.root.style.opacity).toBe("0");
    } finally {
      pointer.dispose();
    }
  });

  it("promotes click_at (moveTo + pulse) to interactive mode and reveals even before activity syncs", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      expect(pointer.root.dataset.mode).toBe("passive");
      expect(pointer.moveTo(220, 260)).toBe(true);
      pointer.pulse();
      expect(pointer.root.dataset.mode).toBe("interactive");
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      expect(pointer.root.style.visibility).toBe("visible");
    } finally {
      pointer.dispose();
    }
  });

  it("draws fading trajectory trails between interactive targets and flashes action badges", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({
      document,
      window,
      reducedMotion: false,
    });
    try {
      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });
      pointer.showForRect({ left: 100, top: 120, width: 40, height: 24 }, "点击");
      pointer.showForRect({ left: 320, top: 260, width: 40, height: 24 }, "输入");
      const shadow = pointer.root.shadowRoot;
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-path")).toHaveLength(1);
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-dot")).toHaveLength(2);

      expect(
        shadow?.querySelector(".wa-agent-operation-pointer__badge")?.classList.contains("is-shown"),
      ).toBe(false);

      pointer.setAction("⌨ j");
      expect(pointer.root.dataset.action).toBe("⌨ j");

      vi.advanceTimersByTime(1600);

      vi.advanceTimersByTime(1500);
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-path")).toHaveLength(0);
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-dot")).toHaveLength(0);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("gates the viewport ambient glow behind page engagement, auto-hides after idle/streaming, and scales ripple duration in demo pace", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({
      document,
      window,
      reducedMotion: false,
      pace: "demo",
    });
    try {
      const styleText =
        pointer.root.shadowRoot?.querySelector("#webassist-agent-pointer-style")?.textContent ?? "";
      expect(styleText).toContain(
        ':host(.is-engaged.is-operating[data-mode="passive"]) .wa-agent-operation-pointer__ambient{opacity:.52!important}',
      );
      expect(styleText).not.toContain(
        ':host(.is-operating[data-mode="passive"]) .wa-agent-operation-pointer__ambient',
      );
      // Chat-only requesting phase stays completely unengaged & hidden.
      pointer.setAgentActivity({
        runId: "run_1" as never,
        phase: "requesting",
        active: true,
      });
      expect(pointer.root.classList.contains("is-operating")).toBe(true);
      expect(pointer.root.classList.contains("is-engaged")).toBe(false);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.root.dataset.mode).toBe("passive");

      // Interactive moveTo engages the page, reveals glow + cursor, draws trail, and updates action.
      expect(pointer.moveTo(40, 40, { action: "点击", activate: true })).toBe(true);
      expect(pointer.root.classList.contains("is-engaged")).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      expect(pointer.root.dataset.mode).toBe("interactive");
      expect(pointer.root.dataset.action).toBe("点击");

      pointer.pulse();
      const ring = pointer.root.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__ring",
      );
      expect(pointer.root.classList.contains("is-clicking")).toBe(true);
      expect(ring?.style.getPropertyValue("--wa-pointer-ripple-duration")).toBe("1890ms");

      // Approval phase keeps the engaged pointer & amber glow visible without auto-hiding.
      pointer.setAgentActivity({
        runId: "run_1" as never,
        phase: "approval",
        active: true,
      });
      vi.advanceTimersByTime(15_000);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      expect(pointer.root.classList.contains("is-engaged")).toBe(true);

      // Streaming final reply after page actions auto-hides once idle window elapses.
      pointer.setAgentActivity({
        runId: "run_1" as never,
        phase: "streaming",
        active: true,
      });
      vi.advanceTimersByTime(4_000);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.root.classList.contains("is-engaged")).toBe(false);

      // Starting a brand-new run immediately clears any engaged state from the previous run.
      expect(pointer.moveTo(120, 120, { action: "点击", activate: true })).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      pointer.setAgentActivity({
        runId: "run_2" as never,
        phase: "requesting",
        active: true,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.root.classList.contains("is-engaged")).toBe(false);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps cursor and ambient glow hidden during scan-only sweeps and auto-hides once the sweep finishes", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({
      document,
      window,
      reducedMotion: false,
    });
    try {
      pointer.setAgentActivity({ phase: "tool", active: true });
      pointer.triggerScanSweep("扫描页面数据");
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      expect(pointer.root.classList.contains("is-scanning")).toBe(true);
      expect(pointer.root.classList.contains("is-engaged")).toBe(false);
      expect(pointer.root.dataset.scanOnly).toBe("true");
      vi.advanceTimersByTime(900);
      expect(pointer.root.classList.contains("is-scanning")).toBe(false);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.root.dataset.scanOnly).toBeUndefined();
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("renders distinct badges for right-click, double-click, scroll, keycap, and scan sweep", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({
      document,
      window,
      reducedMotion: false,
    });
    try {
      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });
      const shadow = pointer.root.shadowRoot!;
      const badge = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__badge")!;

      pointer.moveTo(220, 180, { action: "右键点击", activate: true, effect: "right-click" });
      pointer.pulse("right-click");
      expect(pointer.root.dataset.effect).toBe("right-click");
      expect(badge.classList.contains("is-shown")).toBe(true);
      expect(badge.dataset.kind).toBe("right-click");
      expect(badge.textContent).toContain("右键");

      pointer.moveTo(260, 220, { action: "双击", activate: true, effect: "double-click" });
      pointer.pulse("double-click");
      expect(badge.dataset.kind).toBe("double-click");
      expect(badge.textContent).toContain("2×");

      pointer.moveTo(300, 320, { action: "↓ 向下滚动", activate: true, effect: "scroll-down" });
      expect(badge.dataset.kind).toBe("scroll");
      expect(badge.textContent).toContain("↓");

      pointer.setAction("⌨ Enter", { effect: "key", detail: "Enter" });
      expect(badge.dataset.kind).toBe("key");
      expect(badge.textContent).toBe("Enter");

      pointer.triggerScanSweep("扫描页面数据");
      expect(pointer.root.classList.contains("is-scanning")).toBe(true);
      vi.advanceTimersByTime(1000);
      expect(pointer.root.classList.contains("is-scanning")).toBe(false);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("avoids infinite full-viewport animations, keeps badges clear of targets", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: false });
    const shadow = pointer.root.shadowRoot!;
    const badge = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__badge")!;
    const badgeRect = vi
      .spyOn(badge, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 96, 26));
    try {
      const styleText = shadow.querySelector("#webassist-agent-pointer-style")?.textContent ?? "";
      // P1 #1: compositor-only thin edge glow & beams (zero full-viewport box-shadow animation or expensive backdrop-filter blur).
      expect(styleText).not.toContain("ambient-breathe");
      expect(styleText).not.toContain("backdrop-filter:");
      expect(shadow.querySelectorAll(".wa-agent-operation-pointer__ambient-edge")).toHaveLength(4);
      expect(shadow.querySelectorAll(".wa-agent-operation-pointer__ambient-beam")).toHaveLength(2);
      // P1 #2: passthrough CSS rule for CDP trusted clicks.
      expect(styleText).toContain(
        ':host([data-passthrough="1"]) .wa-agent-operation-pointer__close',
      );

      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });

      // P2: badge avoids overlapping a wide target button's label.
      const wideTarget = { left: 200, top: 200, width: 220, height: 48 };
      expect(
        pointer.showForRect(wideTarget, "右键点击", undefined, {
          effect: "right-click",
          detail: "右键",
        }),
      ).toBe(true);
      const badgeLeft = Number.parseFloat(badge.style.left);
      const badgeTop = Number.parseFloat(badge.style.top);
      const badgeOverlapsTarget =
        badgeLeft < wideTarget.left + wideTarget.width &&
        badgeLeft + 96 > wideTarget.left &&
        badgeTop < wideTarget.top + wideTarget.height &&
        badgeTop + 26 > wideTarget.top;
      expect(badgeOverlapsTarget).toBe(false);
    } finally {
      badgeRect.mockRestore();
      pointer.dispose();
    }
  });

  it("fires a GPU-composited spark burst on click/right-click and keeps thinking badge hidden after relocation", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: false });
    const shadow = pointer.root.shadowRoot!;
    const burst = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__burst")!;
    const sparks = shadow.querySelectorAll<HTMLElement>(".wa-agent-operation-pointer__spark");
    const badge = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__badge")!;
    try {
      expect(sparks).toHaveLength(10);
      expect(burst.classList.contains("is-bursting")).toBe(false);

      pointer.moveTo(24, 24);
      pointer.setAgentActivity({
        phase: "requesting",
        active: true,
      });
      expect(badge.classList.contains("is-shown")).toBe(false);

      // Left-click triggers spark burst with sky/indigo palette and auto-clears after 1350ms.
      pointer.moveTo(260, 200, { action: "点击", activate: true, effect: "click" });
      pointer.pulse("click");
      expect(burst.classList.contains("is-bursting")).toBe(true);
      expect(burst.style.left).toBe("260px");
      expect(burst.style.top).toBe("200px");
      expect(sparks[0]?.style.backgroundColor).toBeTruthy();

      // Right-click switches burst palette to warm amber/violet.
      const leftColor = sparks[0]?.style.backgroundColor;
      pointer.pulse("right-click");
      expect(sparks[0]?.style.backgroundColor).not.toBe(leftColor);

      vi.advanceTimersByTime(900);
      expect(burst.classList.contains("is-bursting")).toBe(true);
      vi.advanceTimersByTime(500);
      expect(burst.classList.contains("is-bursting")).toBe(false);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("preserves fresh action badges across passive transitions and clears trails with a back cue on popstate", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: false });
    const shadow = pointer.root.shadowRoot!;
    const badge = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__badge")!;
    try {
      pointer.setAgentActivity({
        phase: "tool",
        active: true,
      });
      pointer.moveTo(140, 180, { action: "点击", activate: true, effect: "click" });
      pointer.moveTo(320, 260, { action: "↓ 向下滚动", activate: true, effect: "scroll-down" });
      expect(shadow.querySelectorAll(".wa-agent-operation-pointer__trail-path")).toHaveLength(1);
      expect(badge.dataset.kind).toBe("scroll");

      // Immediately switching back to passive thinking must NOT clobber the fresh scroll badge.
      pointer.setAgentActivity({
        phase: "requesting",
        active: true,
      });
      expect(badge.dataset.kind).toBe("scroll");
      expect(badge.textContent).toContain("↓");

      vi.advanceTimersByTime(1400);
      expect(badge.classList.contains("is-shown")).toBe(false);

      // SPA history back clears stale trails and shows "← 返回上一页".
      window.history.pushState({}, "", "/spa-next");
      pointer.moveTo(220, 200, { action: "点击", activate: true, effect: "click" });
      window.dispatchEvent(new PopStateEvent("popstate"));
      expect(shadow.querySelectorAll(".wa-agent-operation-pointer__trail-path")).toHaveLength(0);
      expect(badge.textContent).toContain("← 返回上一页");

      // Long action badge at bottom-right viewport edge stays strictly inside the visible viewport.
      pointer.moveTo(window.innerWidth - 4, window.innerHeight - 4, {
        action: "脚本操作页面元素",
        activate: true,
        effect: "script",
        detail: "更新页面列表状态",
      });
      const edgeBadgeLeft = Number.parseFloat(badge.style.left);
      const edgeBadgeTop = Number.parseFloat(badge.style.top);
      expect(edgeBadgeLeft).toBeGreaterThanOrEqual(8);
      expect(edgeBadgeLeft).toBeLessThan(window.innerWidth - 60);
      expect(edgeBadgeTop).toBeGreaterThanOrEqual(8);
      expect(edgeBadgeTop).toBeLessThan(window.innerHeight - 24);
    } finally {
      window.history.replaceState({}, "", "/");
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("removes any orphaned #webassist-agent-pointer root from a previous extension reload on mount", () => {
    const stale = document.createElement("div");
    stale.id = "webassist-agent-pointer";
    stale.dataset.duoflowPointerRoot = "true";
    document.documentElement.append(stale);

    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      expect(stale.isConnected).toBe(false);
      expect(
        document.querySelectorAll("#webassist-agent-pointer, [data-duoflow-pointer-root]"),
      ).toHaveLength(1);
    } finally {
      pointer.dispose();
    }
  });

  it("shows a lightweight re-enable hint toast after hover-closing the pointer and auto-dismisses it", async () => {
    vi.useFakeTimers();
    const mouse = vi.spyOn(window, "addEventListener");
    const buttons = vi.spyOn(HTMLButtonElement.prototype, "addEventListener");
    const persist = vi.fn(async () => true);
    const pointer = createAgentOperationPointer({
      document,
      window,
      reducedMotion: false,
      onHideCommit: persist,
    });
    try {
      pointer.setAgentActivity({ phase: "streaming", active: true });
      const shadow = pointer.root.shadowRoot!;
      const glyph = shadow.querySelector("path.wa-agent-operation-pointer__glyph");
      const button = shadow.querySelector("button");
      const move = mouse.mock.calls.find(([name]) => name === "pointermove")?.[1];
      const click = buttons.mock.calls.find(([name]) => name === "click")?.[1];
      if (!button || !glyph || typeof move !== "function" || typeof click !== "function")
        throw Error("missing pointer controls");
      vi.stubGlobal(
        "DOMPoint",
        class {
          matrixTransform() {
            return this;
          }
        },
      );
      Object.assign(glyph, {
        getScreenCTM: () => ({ inverse: () => ({}) }),
        isPointInFill: () => true,
      });

      pointer.moveTo(300, 300, { activate: true });
      move.call(window, {
        isTrusted: true,
        pointerType: "mouse",
        clientX: 309,
        clientY: 312,
      } as PointerEvent);
      vi.advanceTimersByTime(120);
      expect(button.classList.contains("is-shown")).toBe(true);

      const event = { isTrusted: true, stopPropagation: vi.fn() } as unknown as MouseEvent;
      click.call(button, event);
      await vi.advanceTimersByTimeAsync(0);

      const toastHost = document.getElementById("webassist-agent-pointer-toast");
      expect(toastHost).not.toBeNull();
      expect(toastHost?.dataset.duoflowOwned).toBe("duoflow");
      const toastEl = toastHost?.shadowRoot?.querySelector(".toast");
      expect(toastEl?.getAttribute("role")).toBe("status");
      expect(toastEl?.textContent).toContain("已隐藏 Agent 操作指针");
      expect(toastEl?.textContent).toContain("设置");
      expect(toastEl?.classList.contains("is-shown")).toBe(true);

      // Re-enabling immediately clears the toast
      pointer.setEnabled(true);
      expect(document.getElementById("webassist-agent-pointer-toast")).toBeNull();

      // Hover-close again and verify auto-dismiss after timeout + fade-out
      pointer.moveTo(300, 300, { activate: true });
      move.call(window, {
        isTrusted: true,
        pointerType: "mouse",
        clientX: 309,
        clientY: 312,
      } as PointerEvent);
      vi.advanceTimersByTime(120);
      click.call(button, event);
      await vi.advanceTimersByTimeAsync(0);
      expect(document.getElementById("webassist-agent-pointer-toast")).not.toBeNull();

      vi.advanceTimersByTime(3600);
      expect(
        document
          .getElementById("webassist-agent-pointer-toast")
          ?.shadowRoot?.querySelector(".toast")
          ?.classList.contains("is-shown"),
      ).toBe(false);
      vi.advanceTimersByTime(200);
      expect(document.getElementById("webassist-agent-pointer-toast")).toBeNull();
    } finally {
      document.getElementById("webassist-agent-pointer-toast")?.remove();
      mouse.mockRestore();
      buttons.mockRestore();
      pointer.dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("does not extend the idle auto-hide deadline on repeated activity heartbeats and tightens on streaming", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({
      document,
      window,
      reducedMotion: false,
      pace: "normal",
    });
    try {
      pointer.setAgentActivity({ runId: "run_hb" as never, phase: "tool", active: true });
      expect(pointer.moveTo(160, 180, { action: "点击", activate: true })).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);

      // Repeated non-interactive heartbeats every 1.5s must not keep extending the 5s idle window.
      vi.advanceTimersByTime(1_500);
      pointer.setAgentActivity({ runId: "run_hb" as never, phase: "requesting", active: true });
      vi.advanceTimersByTime(1_500);
      pointer.setAgentActivity({ runId: "run_hb" as never, phase: "waiting", active: true });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);

      vi.advanceTimersByTime(2_100);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.root.classList.contains("is-engaged")).toBe(false);

      // Transitioning from a fresh 5s tool idle window into streaming tightens the deadline to 2.2s.
      pointer.setAgentActivity({ runId: "run_hb" as never, phase: "tool", active: true });
      expect(pointer.moveTo(220, 200, { action: "点击", activate: true })).toBe(true);
      vi.advanceTimersByTime(400);
      pointer.setAgentActivity({ runId: "run_hb" as never, phase: "streaming", active: true });
      vi.advanceTimersByTime(2_250);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("auto-dismisses a stale hover-close anchor and hides on pagehide or background tab switch", () => {
    vi.useFakeTimers();
    const mouse = vi.spyOn(window, "addEventListener");
    const pointer = createAgentOperationPointer({
      document,
      window,
      reducedMotion: false,
      pace: "normal",
    });
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    try {
      pointer.setAgentActivity({ runId: "run_anchor" as never, phase: "tool", active: true });
      const shadow = pointer.root.shadowRoot!;
      const glyph = shadow.querySelector("path.wa-agent-operation-pointer__glyph");
      const button = shadow.querySelector("button");
      const move = mouse.mock.calls.find(([name]) => name === "pointermove")?.[1];
      if (!button || !glyph || typeof move !== "function") throw Error("missing pointer controls");
      vi.stubGlobal(
        "DOMPoint",
        class {
          matrixTransform() {
            return this;
          }
        },
      );
      Object.assign(glyph, {
        getScreenCTM: () => ({ inverse: () => ({}) }),
        isPointInFill: () => true,
      });

      pointer.moveTo(300, 300, { activate: true });
      move.call(window, {
        isTrusted: true,
        pointerType: "mouse",
        clientX: 309,
        clientY: 312,
      } as PointerEvent);
      vi.advanceTimersByTime(120);
      expect(button.classList.contains("is-shown")).toBe(true);

      // Even without pointerout/blur (e.g. pointer moved directly into the browser Side Panel),
      // the stale anchor auto-dismisses after 3s so the idle timer eventually hides the pointer.
      vi.advanceTimersByTime(3_050);
      expect(button.classList.contains("is-shown")).toBe(false);
      vi.advanceTimersByTime(2_000);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);

      // Backgrounding the tab hides a non-approval engaged pointer/glow immediately.
      pointer.moveTo(240, 260, { activate: true });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      expect(pointer.root.classList.contains("is-visible")).toBe(false);

      // Pagehide (e.g. entering BFCache) always clears the pointer immediately, even during approval.
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      pointer.setAgentActivity({ runId: "run_anchor" as never, phase: "approval", active: true });
      pointer.moveTo(240, 260, { activate: true });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      window.dispatchEvent(new Event("pagehide"));
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, "visibilityState", originalVisibility);
      } else {
        delete (document as { visibilityState?: unknown }).visibilityState;
      }
      mouse.mockRestore();
      pointer.dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
