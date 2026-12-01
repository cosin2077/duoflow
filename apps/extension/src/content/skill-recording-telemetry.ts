import type {
  DomElementCategory,
  DomSetElement,
  DomSetSnapshot,
  PointerTraceEvent,
} from "../features/skill-recording/types";
import { sanitizeSkillRecordingUrl } from "./skill-recording";
import {
  deepEventTarget,
  isSensitiveElement,
  isSensitiveSampleValue,
} from "./skill-recording-capture";

const DOM_SET_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "textarea",
  "select",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[role="listitem"]',
  '[contenteditable]:not([contenteditable="false"])',
  "canvas",
].join(",");

const MAX_DOM_SET_ELEMENTS = 60;
const POINTER_MOVE_THROTTLE_MS = 50;
const POINTER_MOVE_MIN_DELTA_PX = 4;
const HOVER_DWELL_THRESHOLD_MS = 350;
const HOVER_STILL_RADIUS_PX = 8;
const DRAG_MIN_DISTANCE_PX = 16;
const FLUSH_INTERVAL_MS = 400;

export interface SkillRecordingTelemetryBatch {
  pointerEvents?: PointerTraceEvent[];
  domSnapshot?: DomSetSnapshot;
}

export interface SkillRecordingTelemetryOptions {
  document: Document;
  window: Window;
  onFlush: (batch: SkillRecordingTelemetryBatch) => void;
  now?: () => number;
}

export interface SkillRecordingTelemetryHandle {
  start(recordingStartedAt: number): void;
  stop(): void;
  isActive(): boolean;
  captureSnapshotNow(): void;
  dispose(): void;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, Math.min(1, value)).toFixed(4));
}

function isOwnedUi(element: Element): boolean {
  if (
    element.closest(
      '[data-duoflow-root], [data-wa-owned="duoflow"], [data-duoflow-owned="duoflow"]',
    )
  ) {
    return true;
  }
  const root = element.getRootNode();
  if (root instanceof ShadowRoot && root.host instanceof Element) {
    return isOwnedUi(root.host);
  }
  return false;
}

function cleanText(raw: unknown, max = 100): string | undefined {
  const str = String(raw ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!str || isSensitiveSampleValue(str)) return undefined;
  return str.slice(0, max);
}

function classifyElement(el: Element): DomElementCategory {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute("role") ?? "").toLowerCase();
  if (
    role === "menuitem" ||
    role === "menuitemcheckbox" ||
    role === "menuitemradio" ||
    role === "option"
  ) {
    return "menu";
  }
  if (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    role === "textbox" ||
    role === "combobox"
  ) {
    return "input";
  }
  if ((el as HTMLElement).isContentEditable) return "input";
  if (
    tag === "button" ||
    role === "button" ||
    role === "tab" ||
    role === "switch" ||
    role === "checkbox" ||
    role === "radio"
  ) {
    return "button";
  }
  if (tag === "a" || role === "link") return "link";
  if (role === "listitem" || tag === "li") return "item";
  return "other";
}

function compactSelector(el: Element): string | undefined {
  const testId = el.getAttribute("data-testid") ?? el.getAttribute("data-test-id");
  if (testId && testId.length <= 80) {
    return `[data-testid="${testId.replace(/"/gu, '\\"')}"]`;
  }
  if (el.id && el.id.length <= 64 && !/^\d/u.test(el.id)) {
    return `#${el.id.replace(/[^a-zA-Z0-9_-]/gu, (ch) => `\\${ch}`)}`;
  }
  const tag = el.tagName.toLowerCase();
  const aria = el.getAttribute("aria-label")?.trim();
  if (aria && aria.length <= 60 && !isSensitiveSampleValue(aria)) {
    return `${tag}[aria-label="${aria.replace(/"/gu, '\\"')}"]`;
  }
  const nameAttr = el.getAttribute("name")?.trim();
  if (nameAttr && nameAttr.length <= 60) {
    return `${tag}[name="${nameAttr.replace(/"/gu, '\\"')}"]`;
  }
  const role = el.getAttribute("role")?.trim();
  if (role) return `${tag}[role="${role}"]`;
  return tag;
}

function elementLabel(el: Element, sensitive: boolean): string | undefined {
  if (sensitive) return undefined;
  const aria = cleanText(el.getAttribute("aria-label"), 100);
  if (aria) return aria;
  const title = cleanText(el.getAttribute("title"), 100);
  if (title) return title;
  const placeholder = cleanText(el.getAttribute("placeholder"), 80);
  if (placeholder) return placeholder;
  if (el instanceof HTMLInputElement) {
    if (["button", "submit", "reset"].includes(el.type)) {
      return cleanText(el.value, 80);
    }
    return undefined;
  }
  return cleanText((el as HTMLElement).innerText ?? el.textContent, 100);
}

function isElementVisible(el: Element, win: Window, rect: DOMRect): boolean {
  if (rect.width < 4 || rect.height < 4) return false;
  const vw = win.innerWidth || 1280;
  const vh = win.innerHeight || 720;
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) return false;
  if (typeof win.getComputedStyle === "function") {
    const style = win.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      (style.opacity !== "" && Number(style.opacity) === 0)
    ) {
      return false;
    }
  }
  return true;
}

export function createSkillRecordingTelemetry(
  options: SkillRecordingTelemetryOptions,
): SkillRecordingTelemetryHandle {
  const { document: doc, window: win, onFlush } = options;
  const now = options.now ?? Date.now;

  // Stable per-document element IDs so [12] remains [12] across frames & scrolls.
  const elementIds = new WeakMap<Element, number>();
  let nextElementId = 1;
  const getElementId = (el: Element | null): number | undefined => {
    if (!el || isOwnedUi(el)) return undefined;
    const interactive = el.closest(DOM_SET_SELECTOR) ?? el;
    if (isOwnedUi(interactive)) return undefined;
    let id = elementIds.get(interactive);
    if (id === undefined) {
      id = nextElementId++;
      elementIds.set(interactive, id);
    }
    return id;
  };

  let active = false;
  let disposed = false;
  let recordingStartedAt = 0;
  let pendingEvents: PointerTraceEvent[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let postActionSnapshotTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollSnapshotTimer: ReturnType<typeof setTimeout> | undefined;

  let lastMoveAt = 0;
  let lastMoveX = -999;
  let lastMoveY = -999;
  let lastPointerNormX = 0.5;
  let lastPointerNormY = 0.5;
  let lastHoveredElement: Element | null = null;
  let hoverAnchorX = -999;
  let hoverAnchorY = -999;
  let hoverStartAt = 0;
  let hoverReportedForAnchor = false;

  let pointerDownState: {
    x: number;
    y: number;
    normX: number;
    normY: number;
    button: number;
    t: number;
    elementId?: number;
    dragStarted: boolean;
  } | null = null;

  let wheelAccumY = 0;
  let wheelAccumX = 0;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;

  const relTime = () => Math.max(0, Math.round(now() - recordingStartedAt));

  const toNorm = (clientX: number, clientY: number) => {
    const vw = Math.max(1, win.innerWidth || 1280);
    const vh = Math.max(1, win.innerHeight || 720);
    return { x: clamp01(clientX / vw), y: clamp01(clientY / vh) };
  };

  const flush = (domSnapshot?: DomSetSnapshot) => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (pendingEvents.length === 0 && !domSnapshot) return;
    const eventsToSend = pendingEvents.length > 0 ? pendingEvents : undefined;
    pendingEvents = [];
    onFlush({
      ...(eventsToSend ? { pointerEvents: eventsToSend } : {}),
      ...(domSnapshot ? { domSnapshot } : {}),
    });
  };

  const scheduleFlush = () => {
    if (flushTimer !== undefined) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      flush();
    }, FLUSH_INTERVAL_MS);
  };

  const pushEvent = (event: PointerTraceEvent, immediate = false) => {
    if (!active) return;
    pendingEvents.push(event);
    if (immediate || pendingEvents.length >= 40) {
      flush();
    } else {
      scheduleFlush();
    }
  };

  const buildSimplifiedDomSet = (focusedElement?: Element | null): DomSetSnapshot => {
    const vw = Math.max(1, Math.round(win.innerWidth || 1280));
    const vh = Math.max(1, Math.round(win.innerHeight || 720));
    const candidates = new Set<Element>();
    for (const node of doc.querySelectorAll(DOM_SET_SELECTOR)) {
      candidates.add(node);
    }
    // Always include password/sensitive inputs even if they didn't match above
    for (const node of doc.querySelectorAll(
      'input[type="password"], [autocomplete*="password"], [autocomplete="one-time-code"]',
    )) {
      candidates.add(node);
    }
    if (focusedElement && !isOwnedUi(focusedElement)) {
      candidates.add(focusedElement.closest(DOM_SET_SELECTOR) ?? focusedElement);
    }
    if (lastHoveredElement && !isOwnedUi(lastHoveredElement)) {
      candidates.add(lastHoveredElement.closest(DOM_SET_SELECTOR) ?? lastHoveredElement);
    }

    const focusedId = getElementId(focusedElement ?? lastHoveredElement);
    const scored: Array<{ priority: number; el: DomSetElement }> = [];

    for (const node of candidates) {
      if (isOwnedUi(node)) continue;
      const rect = node.getBoundingClientRect?.();
      if (!rect || !isElementVisible(node, win, rect)) continue;

      const id = getElementId(node);
      if (id === undefined) continue;

      const sensitive = isSensitiveElement(node);
      const normRect = {
        x: Number((rect.left / vw).toFixed(4)),
        y: Number((rect.top / vh).toFixed(4)),
        w: Number((rect.width / vw).toFixed(4)),
        h: Number((rect.height / vh).toFixed(4)),
      };
      const centerX = normRect.x + normRect.w / 2;
      const centerY = normRect.y + normRect.h / 2;
      const dist = Math.hypot(centerX - lastPointerNormX, centerY - lastPointerNormY);
      const isFocused = id === focusedId;

      const name = elementLabel(node, sensitive);
      const placeholder = sensitive ? undefined : cleanText(node.getAttribute("placeholder"), 80);
      const role = node.getAttribute("role")?.trim().slice(0, 64) || undefined;
      const type = node.getAttribute("type")?.trim().slice(0, 32) || undefined;
      const selector = compactSelector(node);

      // Prioritize: sensitive (must mask!) > active/focused > near pointer > named controls
      let priority = 100 - Math.min(80, dist * 90);
      if (sensitive) priority += 1_000;
      if (isFocused) priority += 500;
      if (name || placeholder) priority += 20;

      scored.push({
        priority,
        el: {
          id,
          tag: node.tagName.toLowerCase().slice(0, 32),
          category: classifyElement(node),
          ...(role ? { role } : {}),
          ...(name ? { name } : {}),
          ...(placeholder ? { placeholder } : {}),
          ...(type ? { type } : {}),
          ...(selector ? { selector } : {}),
          rect: normRect,
          ...(sensitive ? { sensitive: true } : {}),
          ...(isFocused ? { focused: true } : {}),
        },
      });
    }

    scored.sort((a, b) => b.priority - a.priority);
    const elements = scored.slice(0, MAX_DOM_SET_ELEMENTS).map((entry) => entry.el);

    return {
      t: relTime(),
      url: sanitizeSkillRecordingUrl(win.location?.href ?? ""),
      ...(doc.title ? { title: doc.title.trim().slice(0, 200) } : {}),
      viewport: { width: vw, height: vh },
      scroll: {
        x: Math.max(0, Math.round(win.scrollX || 0)),
        y: Math.max(0, Math.round(win.scrollY || 0)),
      },
      elements,
    };
  };

  const emitSnapshot = (focusedElement?: Element | null) => {
    if (!active) return;
    flush(buildSimplifiedDomSet(focusedElement));
  };

  const schedulePostActionSnapshot = (focusedElement?: Element | null, delayMs = 260) => {
    if (postActionSnapshotTimer !== undefined) clearTimeout(postActionSnapshotTimer);
    postActionSnapshotTimer = setTimeout(() => {
      postActionSnapshotTimer = undefined;
      emitSnapshot(focusedElement);
    }, delayMs);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!active) return;
    const target = deepEventTarget(event);
    if (target && isOwnedUi(target)) return;

    const currentTime = now();
    const { x, y } = toNorm(event.clientX, event.clientY);
    lastPointerNormX = x;
    lastPointerNormY = y;
    lastHoveredElement = target;

    // Detect drag start if button is held down and pointer moved beyond threshold
    if (pointerDownState && !pointerDownState.dragStarted) {
      const dragDist = Math.hypot(
        event.clientX - pointerDownState.x,
        event.clientY - pointerDownState.y,
      );
      if (dragDist >= DRAG_MIN_DISTANCE_PX) {
        pointerDownState.dragStarted = true;
        pushEvent({
          t: pointerDownState.t,
          kind: "drag_start",
          x: pointerDownState.normX,
          y: pointerDownState.normY,
          button: pointerDownState.button,
          ...(pointerDownState.elementId ? { elementId: pointerDownState.elementId } : {}),
        });
      }
    }

    // Hover dwell tracking: reset anchor when pointer moves > HOVER_STILL_RADIUS_PX
    const distFromAnchor = Math.hypot(event.clientX - hoverAnchorX, event.clientY - hoverAnchorY);
    if (distFromAnchor > HOVER_STILL_RADIUS_PX) {
      hoverAnchorX = event.clientX;
      hoverAnchorY = event.clientY;
      hoverStartAt = currentTime;
      hoverReportedForAnchor = false;
      if (hoverTimer !== undefined) clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        hoverTimer = undefined;
        if (!active || hoverReportedForAnchor) return;
        hoverReportedForAnchor = true;
        const dwellMs = Math.max(HOVER_DWELL_THRESHOLD_MS, Math.round(now() - hoverStartAt));
        const hoverElId = getElementId(lastHoveredElement);
        const sensitive = lastHoveredElement ? isSensitiveElement(lastHoveredElement) : false;
        const lbl = lastHoveredElement ? elementLabel(lastHoveredElement, sensitive) : undefined;
        pushEvent({
          t: relTime(),
          kind: "hover",
          x: lastPointerNormX,
          y: lastPointerNormY,
          dwellMs,
          ...(hoverElId ? { elementId: hoverElId } : {}),
          ...(lbl ? { label: lbl } : {}),
        });
        // Capture DOM Set in case hovering revealed a tooltip/dropdown menu!
        emitSnapshot(lastHoveredElement);
      }, HOVER_DWELL_THRESHOLD_MS);
    }

    if (
      currentTime - lastMoveAt < POINTER_MOVE_THROTTLE_MS &&
      Math.hypot(event.clientX - lastMoveX, event.clientY - lastMoveY) < POINTER_MOVE_MIN_DELTA_PX
    ) {
      return;
    }
    lastMoveAt = currentTime;
    lastMoveX = event.clientX;
    lastMoveY = event.clientY;

    const elId = getElementId(target);
    pushEvent({
      t: relTime(),
      kind: "move",
      x,
      y,
      ...(elId ? { elementId: elId } : {}),
    });
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!active) return;
    const target = deepEventTarget(event);
    if (target && isOwnedUi(target)) return;
    const { x, y } = toNorm(event.clientX, event.clientY);
    const elId = getElementId(target);
    const t = relTime();
    pointerDownState = {
      x: event.clientX,
      y: event.clientY,
      normX: x,
      normY: y,
      button: event.button,
      t,
      ...(elId ? { elementId: elId } : {}),
      dragStarted: false,
    };
    pushEvent({
      t,
      kind: "down",
      x,
      y,
      button: event.button,
      ...(elId ? { elementId: elId } : {}),
    });
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!active) return;
    const target = deepEventTarget(event);
    const down = pointerDownState;
    pointerDownState = null;
    if (target && isOwnedUi(target)) return;
    const { x, y } = toNorm(event.clientX, event.clientY);
    const elId = getElementId(target);
    const t = relTime();

    if (down?.dragStarted) {
      pushEvent(
        {
          t,
          kind: "drag_end",
          x,
          y,
          fromX: down.normX,
          fromY: down.normY,
          button: down.button,
          ...(elId ? { elementId: elId } : {}),
        },
        true,
      );
      emitSnapshot(target);
      schedulePostActionSnapshot(target, 300);
      return;
    }

    pushEvent({
      t,
      kind: "up",
      x,
      y,
      button: event.button,
      ...(elId ? { elementId: elId } : {}),
    });
  };

  const onClick = (event: MouseEvent) => {
    if (!active) return;
    const target = deepEventTarget(event);
    if (target && isOwnedUi(target)) return;
    const { x, y } = toNorm(event.clientX, event.clientY);
    const elId = getElementId(target);
    const sensitive = target ? isSensitiveElement(target) : false;
    const lbl = target ? elementLabel(target, sensitive) : undefined;
    pushEvent(
      {
        t: relTime(),
        kind: "click",
        x,
        y,
        button: event.button,
        ...(elId ? { elementId: elId } : {}),
        ...(lbl ? { label: lbl } : {}),
      },
      true,
    );
    emitSnapshot(target);
    schedulePostActionSnapshot(target, 300);
  };

  const onDblClick = (event: MouseEvent) => {
    if (!active) return;
    const target = deepEventTarget(event);
    if (target && isOwnedUi(target)) return;
    const { x, y } = toNorm(event.clientX, event.clientY);
    const elId = getElementId(target);
    const sensitive = target ? isSensitiveElement(target) : false;
    const lbl = target ? elementLabel(target, sensitive) : undefined;
    pushEvent(
      {
        t: relTime(),
        kind: "dblclick",
        x,
        y,
        button: event.button,
        ...(elId ? { elementId: elId } : {}),
        ...(lbl ? { label: lbl } : {}),
      },
      true,
    );
    emitSnapshot(target);
    schedulePostActionSnapshot(target, 300);
  };

  const onContextMenu = (event: MouseEvent) => {
    if (!active) return;
    const target = deepEventTarget(event);
    if (target && isOwnedUi(target)) return;
    const { x, y } = toNorm(event.clientX, event.clientY);
    const elId = getElementId(target);
    const sensitive = target ? isSensitiveElement(target) : false;
    const lbl = target ? elementLabel(target, sensitive) : undefined;
    pushEvent(
      {
        t: relTime(),
        kind: "right_click",
        x,
        y,
        button: 2,
        ...(elId ? { elementId: elId } : {}),
        ...(lbl ? { label: lbl } : {}),
      },
      true,
    );
    emitSnapshot(target);
    schedulePostActionSnapshot(target, 280);
  };

  const onWheel = (event: WheelEvent) => {
    if (!active) return;
    wheelAccumY += event.deltaY;
    wheelAccumX += event.deltaX;
    if (wheelTimer !== undefined) return;
    wheelTimer = setTimeout(() => {
      wheelTimer = undefined;
      const dy = Math.round(wheelAccumY);
      const dx = Math.round(wheelAccumX);
      wheelAccumY = 0;
      wheelAccumX = 0;
      if (Math.abs(dy) < 20 && Math.abs(dx) < 20) return;
      pushEvent({
        t: relTime(),
        kind: "wheel",
        x: lastPointerNormX,
        y: lastPointerNormY,
        deltaY: Math.max(-50_000, Math.min(50_000, dy)),
        deltaX: Math.max(-50_000, Math.min(50_000, dx)),
      });
      if (scrollSnapshotTimer !== undefined) clearTimeout(scrollSnapshotTimer);
      scrollSnapshotTimer = setTimeout(() => {
        scrollSnapshotTimer = undefined;
        emitSnapshot();
      }, 320);
    }, 220);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!active) return;
    const target = deepEventTarget(event);
    if (target && isOwnedUi(target)) return;
    const isSpecial =
      [
        "Enter",
        "Escape",
        "Tab",
        "Backspace",
        "Delete",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
      ].includes(event.key) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey;
    if (!isSpecial) return;
    const mods = [
      event.ctrlKey ? "Ctrl" : "",
      event.metaKey ? "Meta" : "",
      event.altKey ? "Alt" : "",
      event.shiftKey ? "Shift" : "",
    ]
      .filter(Boolean)
      .join("+");
    const keyLabel = mods ? `${mods}+${event.key}` : event.key;
    const elId = getElementId(target);
    pushEvent(
      {
        t: relTime(),
        kind: "keydown",
        key: keyLabel.slice(0, 40),
        ...(elId ? { elementId: elId } : {}),
      },
      event.key === "Enter" || event.key === "Escape",
    );
    if (event.key === "Enter" || event.key === "Escape") {
      schedulePostActionSnapshot(target, 300);
    }
  };

  const onInput = (event: Event) => {
    if (!active) return;
    const target = deepEventTarget(event);
    if (!target || isOwnedUi(target)) return;
    const sensitive = isSensitiveElement(target);
    const elId = getElementId(target);
    const rawVal =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
        ? target.value
        : ((target as HTMLElement).innerText ?? "");
    const safeVal =
      sensitive || isSensitiveSampleValue(rawVal) ? "[REDACTED]" : cleanText(rawVal, 100);
    pushEvent({
      t: relTime(),
      kind: "input",
      ...(elId ? { elementId: elId } : {}),
      ...(safeVal ? { label: safeVal } : {}),
    });
  };

  const onPageHide = () => {
    if (active) flush();
  };

  const attach = () => {
    doc.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    doc.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    doc.addEventListener("pointerup", onPointerUp, { capture: true, passive: true });
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("dblclick", onDblClick, true);
    doc.addEventListener("contextmenu", onContextMenu, true);
    win.addEventListener("wheel", onWheel, { capture: true, passive: true });
    doc.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("input", onInput, true);
    win.addEventListener("pagehide", onPageHide);
  };

  const detach = () => {
    doc.removeEventListener("pointermove", onPointerMove, true);
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("pointerup", onPointerUp, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("dblclick", onDblClick, true);
    doc.removeEventListener("contextmenu", onContextMenu, true);
    win.removeEventListener("wheel", onWheel, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("input", onInput, true);
    win.removeEventListener("pagehide", onPageHide);
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (hoverTimer !== undefined) {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
    }
    if (postActionSnapshotTimer !== undefined) {
      clearTimeout(postActionSnapshotTimer);
      postActionSnapshotTimer = undefined;
    }
    if (scrollSnapshotTimer !== undefined) {
      clearTimeout(scrollSnapshotTimer);
      scrollSnapshotTimer = undefined;
    }
    if (wheelTimer !== undefined) {
      clearTimeout(wheelTimer);
      wheelTimer = undefined;
    }
  };

  return {
    start(startedAt: number) {
      if (disposed) return;
      recordingStartedAt = startedAt;
      if (active) return;
      active = true;
      attach();
      // Emit initial DOM Set snapshot immediately so frame 0 has full element boxes!
      emitSnapshot();
    },
    stop() {
      if (!active) return;
      flush();
      active = false;
      detach();
    },
    isActive() {
      return active;
    },
    captureSnapshotNow() {
      emitSnapshot();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (active) {
        flush();
        active = false;
        detach();
      }
    },
  };
}
