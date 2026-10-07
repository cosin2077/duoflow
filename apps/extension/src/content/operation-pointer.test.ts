import { describe, expect, it, vi } from "vitest";

import { createAgentOperationPointer } from "./operation-pointer";

describe("Agent operation pointer", () => {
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
      ).toContain(`translate3d(-5px, ${window.innerHeight - 3}px`);
    } finally {
      pointer.dispose();
    }
  });

  it("renders an extension-owned, non-interactive pointer at the requested point", () => {
    const pointer = createAgentOperationPointer({ document, window, reducedMotion: true });

    expect(pointer.root.dataset.webAssistPointerRoot).toBe("true");
    expect(pointer.root.getAttribute("aria-hidden")).toBeNull();
    expect(pointer.root.style.pointerEvents).toBe("none");
    expect(pointer.moveTo(120, 80)).toBe(true);
    expect(pointer.root.classList.contains("is-visible")).toBe(true);
    expect(pointer.root.shadowRoot?.querySelector("svg")).not.toBeNull();
    expect(
      pointer.root.shadowRoot
        ?.querySelector(".wa-agent-operation-pointer__cursor")
        ?.getAttribute("style"),
    ).toContain("translate3d(115px, 77px");

    pointer.dispose();
    expect(document.getElementById("webassist-agent-pointer")).toBeNull();
    expect(document.getElementById("webassist-agent-pointer-style")).toBeNull();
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
    expect(pointer.root.dataset.action).toBe("待机");
    expect(
      pointer.root.shadowRoot
        ?.querySelector(".wa-agent-operation-pointer__cursor")
        ?.getAttribute("style"),
    ).toContain("translate3d(175px, 87px");

    pointer.setEnabled(false);
    expect(pointer.root.classList.contains("is-visible")).toBe(false);
    pointer.setEnabled(true);
    expect(pointer.root.classList.contains("is-visible")).toBe(true);
    expect(window.sessionStorage.getItem("wa_agent_operation_pointer_position_v1")).toContain(
      '"x":180',
    );
    pointer.dispose();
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
    expect(marker?.dataset.webAssistOwned).toBe("web-assist");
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
