import { describe, expect, it, vi } from "vitest";

import { createAgentOperationPointer, type OperationPointerOptions } from "./operation-pointer";

// Isolated callback fixture; trusted browser controls are verified separately in MV3 E2E.
function controlFixture(options: OperationPointerOptions) {
  const listeners = new Map<
    string,
    (event: Pick<MouseEvent, "isTrusted" | "stopPropagation">) => void
  >();
  const original = HTMLElement.prototype.addEventListener;
  const spy = vi.spyOn(HTMLElement.prototype, "addEventListener").mockImplementation(function (
    this: HTMLElement,
    type,
    listener,
    listenerOptions,
  ) {
    if (type === "click" && this instanceof HTMLButtonElement && typeof listener === "function") {
      listeners.set(
        this.getAttribute("aria-label") ?? "",
        listener as unknown as (event: Pick<MouseEvent, "isTrusted" | "stopPropagation">) => void,
      );
    }
    original.call(this, type, listener, listenerOptions);
  });
  const pointer = createAgentOperationPointer({
    document,
    window,
    reducedMotion: true,
    ...options,
  });
  spy.mockRestore();
  return {
    pointer,
    click: (label: string) => listeners.get(label)?.({ isTrusted: true, stopPropagation() {} }),
  };
}

describe("Agent operation pointer", () => {
  it("closes the undo window before slow persistence begins", async () => {
    vi.useFakeTimers();
    let finish: ((accepted: boolean) => void) | undefined;
    let saved = true;
    const commit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = (accepted) => {
            if (accepted) saved = false;
            resolve(accepted);
          };
        }),
    );
    const { pointer, click } = controlFixture({ onHideCommit: commit });
    try {
      pointer.initialize();
      click("隐藏 Agent 操作指针");
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
      expect(commit).toHaveBeenCalledOnce();
      expect(
        pointer.root.shadowRoot?.querySelector<HTMLButtonElement>(
          'button[aria-label="撤销隐藏操作指针"]',
        )?.disabled,
      ).toBe(true);
      click("撤销隐藏操作指针");
      pointer.cancelTemporaryClose();
      expect(pointer.root.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe(
        "正在保存隐藏设置",
      );
      finish?.(true);
      await vi.runAllTimersAsync();
      expect(saved).toBe(false);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("restores controls when hiding cannot be persisted", async () => {
    vi.useFakeTimers();
    const { pointer, click } = controlFixture({ onHideCommit: async () => false });
    try {
      pointer.initialize();
      click("隐藏 Agent 操作指针");
      await vi.advanceTimersByTimeAsync(3000);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      expect(
        pointer.root.shadowRoot?.querySelector<HTMLButtonElement>(
          'button[aria-label="隐藏 Agent 操作指针"]',
        )?.hidden,
      ).toBe(false);
      expect(pointer.root.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe(
        "Agent · 待机",
      );
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it.each(["dispose", "disable"])(
    "does not begin persistence after %s invalidates the scheduled callback",
    async (action) => {
      vi.useFakeTimers();
      const commit = vi.fn(async () => true);
      const { pointer, click } = controlFixture({ onHideCommit: commit });
      try {
        pointer.initialize();
        click("隐藏 Agent 操作指针");
        vi.advanceTimersByTime(3000);
        if (action === "dispose") pointer.dispose();
        else pointer.setEnabled(false);
        await vi.runAllTimersAsync();
        expect(commit).not.toHaveBeenCalled();
      } finally {
        pointer.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("parks the status pill in the FAB corner for the legacy (24, 24) position instead of on the prose", () => {
    // The page in the field report: h1 bottom at y=58, the first paragraph starting at y=80.
    const heading = document.createElement("h1");
    heading.textContent = "Herman Melville";
    document.body.append(heading);
    vi.spyOn(heading, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 10, 200, 48));
    const lead = document.createElement("p");
    lead.textContent = "Availing himself of the mild, summer-cool weather...";
    document.body.append(lead);
    vi.spyOn(lead, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 80, 400, 240));

    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const status = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__status",
    );
    if (!status) throw Error("pointer status missing");
    const rect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 164, 32));
    try {
      pointer.moveTo(24, 24);
      const left = Number.parseFloat(status.style.left);
      const top = Number.parseFloat(status.style.top);
      // The pill must not sit on the heading or the paragraph under it: either it moved to the
      // right half, or it sits far below the h1. A bare "top >= 80" would have passed the bug.
      expect(top - (58 + 200) >= 0 || left > 600).toBe(true);
      expect(left).toBeGreaterThan(24);
      expect(left + 164).toBeLessThanOrEqual(window.innerWidth - 8);
      expect(top + 32).toBeLessThanOrEqual(window.innerHeight - 8);
    } finally {
      rect.mockRestore();
      heading.remove();
      lead.remove();
      pointer.dispose();
    }
  });

  it("anchors the control dock at bottom-center instead of the top-left", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const status = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__status",
    );
    if (!status) throw Error("pointer status missing");
    const rect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 240, 44));
    try {
      pointer.setAgentActivity({
        phase: "tool",
        label: "Agent · 执行工具",
        active: true,
        canPause: true,
      });
      pointer.initialize();
      const top = Number.parseFloat(status.style.top);
      const left = Number.parseFloat(status.style.left);
      expect(left).toBe(Math.round((window.innerWidth - 240) / 2));
      expect(top).toBeGreaterThan(400);
      expect(left + 240).toBeLessThanOrEqual(window.innerWidth - 8);
      expect(top + 44).toBeLessThanOrEqual(window.innerHeight - 8);
    } finally {
      rect.mockRestore();
      pointer.dispose();
    }
  });

  it("relocates the cursor and the pill together when a bare moveTo lands on the page prose", () => {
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
    const status = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__status");
    const cursor = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor");
    if (!status || !cursor) throw Error("pointer nodes missing");
    const rect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 164, 32));
    // Match the field report's viewport so the expected numbers are literal.
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);
    try {
      pointer.moveTo(24, 24);
      expect(Number.parseFloat(status.style.top)).toBeGreaterThan(400);
      const translate = cursor.style.transform;
      const x = Number.parseFloat(translate.match(/translate3d\((-?[\d.]+)px/u)?.[1] ?? "NaN");
      const y = Number.parseFloat(
        translate.match(/translate3d\(-?[\d.]+px,\s*(-?[\d.]+)px/u)?.[1] ?? "NaN",
      );
      // Bottom-center park above the dock on a 1440x900 viewport: the cursor follows the dock off the heading.
      expect(x).toBeGreaterThan(500);
      expect(x).toBeLessThan(900);
      expect(y).toBeGreaterThan(600);
    } finally {
      rect.mockRestore();
      heading.remove();
      lead.remove();
      vi.unstubAllGlobals();
      pointer.dispose();
    }
  });

  it("keeps the pause control above a panel when a narrow viewport has no room beside it", () => {
    const host = document.createElement("div");
    host.setAttribute("data-duoflow-root", "");
    const panel = document.createElement("div");
    panel.className = "wa-page-panel";
    host.attachShadow({ mode: "open" }).append(panel);
    document.body.append(host);
    vi.stubGlobal("innerWidth", 600);
    vi.stubGlobal("innerHeight", 500);
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(188, 12, 400, 476));
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const status = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__status",
    );
    if (!status) throw Error("pointer status missing");
    vi.spyOn(status, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 190, 32));
    try {
      pointer.moveTo(124, 458);
      expect(pointer.root.style.zIndex).toBe("2147483643");
    } finally {
      pointer.dispose();
      host.remove();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the pointer and pill outside an open conversation panel", () => {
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
    const status = shadowRoot?.querySelector<HTMLElement>(".wa-agent-operation-pointer__status");
    const cursor = shadowRoot?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor");
    if (!status || !cursor) throw Error("pointer nodes missing");
    const statusRect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 164, 32));
    try {
      // jsdom is 1024x768, so scale the panel to sit at the right edge like 1440x900 would.
      panel.getBoundingClientRect = () => new DOMRect(624, 100, 400, 600);
      pointer.moveTo(900, 700);
      const translate = cursor.style.transform;
      const x = Number.parseFloat(translate.match(/translate3d\((-?[\d.]+)px/u)?.[1] ?? "NaN");
      // The cursor is parked left of the panel (624), never inside it.
      expect(x).toBeLessThan(624);
      const left = Number.parseFloat(status.style.left);
      expect(left + 164).toBeLessThanOrEqual(624);
    } finally {
      statusRect.mockRestore();
      host.remove();
      pointer.dispose();
    }
  });

  it("hides the independent status when a page maximum leaves no safe gutter, then restores it", () => {
    const host = document.createElement("div");
    host.setAttribute("data-duoflow-root", "");
    const panel = document.createElement("div");
    panel.className = "wa-page-panel";
    host.attachShadow({ mode: "open" }).append(panel);
    document.body.append(host);
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(
      new DOMRect(8, 8, window.innerWidth - 16, window.innerHeight - 16),
    );
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const status = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__status",
    );
    if (!status) throw new Error("pointer status missing");
    vi.spyOn(status, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 190, 32));
    try {
      pointer.moveTo(24, 24);
      expect(status.style.visibility).toBe("hidden");
      panel.remove();
      pointer.moveTo(24, 24);
      expect(status.style.visibility).toBe("inherit");
    } finally {
      pointer.dispose();
      host.remove();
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
    const status = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__status");
    if (!cursor || !status) throw Error("pointer nodes missing");
    const statusRect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 164, 32));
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
      statusRect.mockRestore();
      rectSpy.mockRestore();
      target.remove();
      pointer.dispose();
    }
  });

  it("keeps the status and controls within the viewport after edge movement and resize", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const status = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__status",
    );
    if (!status) throw Error("pointer status missing");
    const rect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 240, 44));
    try {
      for (const [x, y] of [
        [0, 0],
        [window.innerWidth, 0],
        [0, window.innerHeight],
        [window.innerWidth, window.innerHeight],
      ] as const) {
        pointer.moveTo(x, y);
        expect(Number.parseFloat(status.style.left)).toBeGreaterThanOrEqual(8);
        expect(Number.parseFloat(status.style.left) + 240).toBeLessThanOrEqual(
          window.innerWidth - 8,
        );
        expect(Number.parseFloat(status.style.top)).toBeGreaterThanOrEqual(8);
        expect(Number.parseFloat(status.style.top) + 44).toBeLessThanOrEqual(
          window.innerHeight - 8,
        );
      }
      vi.stubGlobal("innerWidth", 380);
      vi.stubGlobal("innerHeight", 250);
      window.dispatchEvent(new Event("resize"));
      expect(Number.parseFloat(status.style.left) + 240).toBeLessThanOrEqual(372);
      expect(Number.parseFloat(status.style.top) + 44).toBeLessThanOrEqual(242);
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
      pointer.dispose();
    }
  });
  it("shows session status but ignores scripted pause/hide clicks and ordinary page input", () => {
    const pause = vi.fn(),
      hide = vi.fn(async () => true);
    const pointer = createAgentOperationPointer({
      document,
      window,
      onPause: pause,
      onHideCommit: hide,
      reducedMotion: true,
    });
    try {
      pointer.setAgentActivity({
        phase: "requesting",
        label: "Agent · 等待模型响应",
        active: true,
        canPause: true,
      });
      const button = pointer.root.shadowRoot?.querySelector<HTMLButtonElement>(
        'button[aria-label="暂停 Agent 并由我接管"]',
      );
      expect(button?.hidden).toBe(false);
      expect(pointer.root.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe(
        "Agent · 等待模型响应",
      );
      button?.click();
      pointer.root.shadowRoot
        ?.querySelector<HTMLButtonElement>('button[aria-label="隐藏 Agent 操作指针"]')
        ?.click();
      document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
      expect(pause).not.toHaveBeenCalled();
      expect(hide).not.toHaveBeenCalled();
      pointer.setAgentActivity({
        phase: "completed",
        label: "Agent · 已完成",
        active: false,
        canPause: false,
      });
      expect(button?.hidden).toBe(true);
    } finally {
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
      label: "Agent · 执行工具",
      active: true,
      canPause: true,
    });
    expect(pointer.moveTo(120, 80)).toBe(true);
    expect(pointer.root.classList.contains("is-visible")).toBe(true);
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
      label: "Agent · 执行工具",
      active: true,
      canPause: false,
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
        label: "Agent · 执行工具",
        active: true,
        canPause: true,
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
      label: "Agent · 执行工具",
      active: true,
      canPause: true,
    });
    pointer.setEnabled(true);
    expect(pointer.root.classList.contains("is-visible")).toBe(true);
    expect(window.sessionStorage.getItem("wa_agent_operation_pointer_position_v1")).toContain(
      '"x":180',
    );
    pointer.dispose();
  });

  it("stays hidden while idle or stopped, and only lingers after a run that was already on screen", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      expect(pointer.initialize()).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      pointer.setAgentActivity({
        phase: "aborted",
        label: "Agent · 已停止",
        active: false,
        canPause: false,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
      expect(pointer.moveTo(24, 24)).toBe(true);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);

      pointer.setAgentActivity({
        phase: "tool",
        label: "Agent · 执行工具",
        active: true,
        canPause: true,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      pointer.setAgentActivity({
        phase: "aborted",
        label: "Agent · 已停止",
        active: false,
        canPause: false,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      vi.advanceTimersByTime(2_999);
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      vi.advanceTimersByTime(1);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps the enlarged cursor visible with a thinking tag during passive phases", () => {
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
        label: "Agent · 模型处理中",
        active: true,
        canPause: true,
      });
      expect(pointer.root.dataset.mode).toBe("passive");
      const badge = pointer.root.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__badge",
      );
      expect(badge?.classList.contains("is-shown")).toBe(true);
      expect(badge?.dataset.kind).toBe("thinking");
      expect(badge?.textContent).toContain("思考中");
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
        label: "Agent · 模型处理中",
        active: true,
        canPause: true,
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
      pointer.moveTo(300, 720);
      pointer.setAgentActivity({
        phase: "streaming",
        label: "Agent · 模型处理中",
        active: true,
        canPause: true,
      });
      expect(pointer.root.classList.contains("is-visible")).toBe(true);
      pointer.setAgentActivity({
        phase: "completed",
        label: "Agent · 已完成",
        active: false,
        canPause: false,
      });
      // Overlapping the HUD shortens the idle linger from 4s to 300ms.
      vi.advanceTimersByTime(300);
      expect(pointer.root.classList.contains("is-visible")).toBe(false);
    } finally {
      hud.host.remove();
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("hides the passive status pill only when Mini HUD is running the main session and keeps interactive pills clear of .mini-queued", () => {
    const hud = withMiniHud(new DOMRect(16, 680, 328, 56));
    const hudWrapper = document.createElement("div");
    hudWrapper.setAttribute("data-mini-hud", "");
    hudWrapper.setAttribute("data-running", "");
    const queued = document.createElement("div");
    queued.className = "mini-queued";
    hud.host.shadowRoot?.append(hudWrapper, queued);
    vi.spyOn(queued, "getBoundingClientRect").mockReturnValue(new DOMRect(28, 646, 130, 34));
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    const status = pointer.root.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__status",
    );
    if (!status) throw Error("status node missing");
    const statusRect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 210, 34));
    try {
      pointer.initialize();
      pointer.setAgentActivity({
        phase: "streaming",
        label: "Agent · 模型正在生成回复",
        active: true,
        canPause: true,
        surface: "main",
      });
      // Passive streaming over a running Mini HUD hides the redundant detached status pill.
      expect(status.style.visibility).toBe("hidden");

      // Inline Agent running while Mini HUD is mounted must keep its status/pause pill visible.
      pointer.setAgentActivity({
        phase: "streaming",
        label: "Agent · 行内助手生成中",
        active: true,
        canPause: true,
        surface: "inline",
      });
      expect(status.style.visibility).not.toBe("hidden");

      // Active DOM tool interaction re-shows the status pill clear of `.mini-queued` and `.mini-composer`.
      pointer.setAgentActivity({
        phase: "tool",
        label: "Agent · 执行工具 · click",
        active: true,
        canPause: true,
        surface: "main",
      });
      pointer.showForRect({ left: 80, top: 640, width: 100, height: 30 }, "点击按钮");
      expect(status.style.visibility).not.toBe("hidden");
      const left = Number.parseFloat(status.style.left);
      const top = Number.parseFloat(status.style.top);
      const overlapsQueued = left < 158 && left + 210 > 28 && top < 680 && top + 34 > 646;
      expect(overlapsQueued).toBe(false);
    } finally {
      statusRect.mockRestore();
      hud.host.remove();
      pointer.dispose();
    }
  });

  it("hides immediately instead of flashing Agent 待机 when explicitly cleared (#22b)", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });
    try {
      pointer.initialize();
      pointer.setAgentActivity({
        phase: "streaming",
        label: "Agent · 模型正在生成回复",
        active: true,
        canPause: true,
        surface: "inline",
      });
      pointer.setAgentActivity({
        phase: "idle",
        label: "Agent · 待机",
        active: false,
        canPause: false,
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

  it("pauses the close undo countdown on hover and resumes when the pointer leaves", async () => {
    vi.useFakeTimers();
    const commit = vi.fn(async () => true);
    const { pointer, click } = controlFixture({ onHideCommit: commit });
    try {
      pointer.initialize();
      pointer.setAgentActivity({
        phase: "requesting",
        label: "Agent · 等待模型响应",
        active: true,
        canPause: true,
      });
      click("隐藏 Agent 操作指针");
      const status = pointer.root.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__status",
      );
      expect(status?.textContent).toContain("指针已关闭");
      vi.advanceTimersByTime(1000);
      status?.dispatchEvent(new Event("pointerenter"));
      expect(pointer.root.classList.contains("is-undo-paused")).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(commit).not.toHaveBeenCalled();
      status?.dispatchEvent(new Event("pointerleave"));
      expect(pointer.root.classList.contains("is-undo-paused")).toBe(false);
      await vi.advanceTimersByTimeAsync(2500);
      expect(commit).toHaveBeenCalledOnce();
    } finally {
      pointer.dispose();
      vi.useRealTimers();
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
        label: "Agent · 执行操作",
        active: true,
        canPause: false,
      });
      pointer.showForRect({ left: 100, top: 120, width: 40, height: 24 }, "点击");
      pointer.showForRect({ left: 320, top: 260, width: 40, height: 24 }, "输入");
      const shadow = pointer.root.shadowRoot;
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-path")).toHaveLength(1);
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-dot")).toHaveLength(2);

      const statusText = shadow?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__status-text",
      );
      expect(
        shadow?.querySelector(".wa-agent-operation-pointer__badge")?.classList.contains("is-shown"),
      ).toBe(false);
      expect(statusText?.textContent).toBe("Agent · 输入");

      pointer.setAction("⌨ j");
      expect(statusText?.textContent).toBe("Agent · ⌨ j");

      vi.advanceTimersByTime(1600);
      expect(statusText?.textContent).toBe("Agent · 执行操作");

      vi.advanceTimersByTime(1500);
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-path")).toHaveLength(0);
      expect(shadow?.querySelectorAll(".wa-agent-operation-pointer__trail-dot")).toHaveLength(0);
    } finally {
      pointer.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps the viewport active ambient glow visible during passive operating phases and scales ripple duration in demo pace", () => {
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
        ':host(.is-operating[data-mode="passive"]) .wa-agent-operation-pointer__ambient{opacity:.82!important}',
      );
      expect(styleText).not.toContain(
        ':host([data-mode="passive"]) .wa-agent-operation-pointer__ambient{opacity:0!important}',
      );
      pointer.setAgentActivity({
        phase: "requesting",
        label: "Agent · 等待模型响应",
        active: true,
        canPause: true,
      });
      expect(pointer.root.classList.contains("is-operating")).toBe(true);
      expect(pointer.root.dataset.mode).toBe("passive");

      // Interactive moveTo promotes mode, draws trail, and updates action status without relocating away.
      expect(pointer.moveTo(40, 40, { action: "点击", activate: true })).toBe(true);
      expect(pointer.root.dataset.mode).toBe("interactive");
      expect(
        pointer.root.shadowRoot?.querySelector(".wa-agent-operation-pointer__status-text")
          ?.textContent,
      ).toBe("Agent · 点击");

      pointer.pulse();
      const ring = pointer.root.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__ring",
      );
      expect(pointer.root.classList.contains("is-clicking")).toBe(true);
      expect(ring?.style.getPropertyValue("--wa-pointer-ripple-duration")).toBe("1890ms");
    } finally {
      pointer.dispose();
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
        label: "Agent · 执行操作",
        active: true,
        canPause: true,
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

  it("avoids infinite full-viewport animations, keeps dock and badge clear of targets, and enforces >=28px button targets", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: false });
    const shadow = pointer.root.shadowRoot!;
    const status = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__status")!;
    const badge = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__badge")!;
    const statusRect = vi
      .spyOn(status, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 280, 40));
    const badgeRect = vi
      .spyOn(badge, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 96, 26));
    try {
      const styleText = shadow.querySelector("#webassist-agent-pointer-style")?.textContent ?? "";
      // P1 #1: no continuous full-viewport breathing animation or expensive backdrop-filter blur.
      expect(styleText).not.toContain("ambient-breathe");
      expect(styleText).not.toContain("backdrop-filter:");
      // P1 #2: passthrough CSS rule for CDP trusted clicks.
      expect(styleText).toContain(
        ':host([data-passthrough="1"]) .wa-agent-operation-pointer__status',
      );
      // P3: button hit targets meet >=28px height & >=44px width.
      expect(styleText).toContain("min-width:44px!important;min-height:28px!important");

      pointer.setAgentActivity({
        phase: "tool",
        label: "Agent · 执行操作",
        active: true,
        canPause: true,
      });

      // P1 #2: dock shifts clear of a bottom-center target button.
      const bottomTarget = { left: 430, top: 700, width: 160, height: 40 };
      expect(
        pointer.showForRect(bottomTarget, "右键点击", undefined, {
          effect: "right-click",
          detail: "右键",
        }),
      ).toBe(true);
      const dockLeft = Number.parseFloat(status.style.left);
      const dockTop = Number.parseFloat(status.style.top);
      const dockOverlapsTarget =
        dockLeft < bottomTarget.left + bottomTarget.width &&
        dockLeft + 280 > bottomTarget.left &&
        dockTop < bottomTarget.top + bottomTarget.height &&
        dockTop + 40 > bottomTarget.top;
      expect(dockOverlapsTarget).toBe(false);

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
      statusRect.mockRestore();
      badgeRect.mockRestore();
      pointer.dispose();
    }
  });

  it("fires a GPU-composited spark burst on click/right-click and keeps thinking badge anchored after relocation", () => {
    vi.useFakeTimers();
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: false });
    const shadow = pointer.root.shadowRoot!;
    const burst = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__burst")!;
    const sparks = shadow.querySelectorAll<HTMLElement>(".wa-agent-operation-pointer__spark");
    const badge = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__badge")!;
    const cursor = shadow.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor")!;
    try {
      expect(sparks).toHaveLength(10);
      expect(burst.classList.contains("is-bursting")).toBe(false);

      // Thinking badge stays locked to the cursor's final relocated position (zero drift).
      pointer.moveTo(24, 24);
      pointer.setAgentActivity({
        phase: "requesting",
        label: "Agent · 模型正在思考",
        active: true,
        canPause: true,
      });
      const match = cursor.style.transform.match(/translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/u);
      const cursorX = Number.parseFloat(match?.[1] ?? "NaN") + 8;
      const cursorY = Number.parseFloat(match?.[2] ?? "NaN") + 6;
      const badgeLeft = Number.parseFloat(badge.style.left);
      const badgeTop = Number.parseFloat(badge.style.top);
      expect(Math.abs(badgeLeft - cursorX)).toBeLessThanOrEqual(120);
      expect(Math.abs(badgeTop - cursorY)).toBeLessThanOrEqual(60);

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
        label: "Agent · 执行操作",
        active: true,
        canPause: true,
      });
      pointer.moveTo(140, 180, { action: "点击", activate: true, effect: "click" });
      pointer.moveTo(320, 260, { action: "↓ 向下滚动", activate: true, effect: "scroll-down" });
      expect(shadow.querySelectorAll(".wa-agent-operation-pointer__trail-path")).toHaveLength(1);
      expect(badge.dataset.kind).toBe("scroll");

      // Immediately switching back to passive thinking must NOT clobber the fresh scroll badge.
      pointer.setAgentActivity({
        phase: "requesting",
        label: "Agent · 等待模型响应",
        active: true,
        canPause: true,
      });
      expect(badge.dataset.kind).toBe("scroll");
      expect(badge.textContent).toContain("↓");

      // Once the badge timer finishes, it transitions cleanly to "思考中…".
      vi.advanceTimersByTime(1400);
      expect(badge.dataset.kind).toBe("thinking");
      expect(badge.textContent).toContain("思考中");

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
});
