import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
} from "react";

export const UI_ROOT_SELECTOR = ".wa-root";
export const UI_OVERLAY_ROOT_ATTRIBUTE = "data-duoflow-overlay-root";
export const UI_SHADOW_MOUNT_ATTRIBUTE = "data-duoflow-shadow-mount";

/** Mount extension surfaces behind an open ShadowRoot so host page styles cannot bleed in. */
export function ensureOpenUiShadowRoot(
  host: HTMLElement,
  inlineStyles: readonly string[] = [],
): HTMLElement {
  const existing = host.shadowRoot?.querySelector<HTMLElement>(`[${UI_SHADOW_MOUNT_ATTRIBUTE}]`);
  if (existing) return existing;
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  if (inlineStyles.length === 0) {
    for (const style of globalThis.document.head?.querySelectorAll("style") ?? []) {
      if (style.textContent) shadow.append(style.cloneNode(true));
    }
  }
  for (const text of inlineStyles) {
    if (!text) continue;
    const style = host.ownerDocument.createElement("style");
    style.textContent = text;
    shadow.append(style);
  }
  const mount = host.ownerDocument.createElement("div");
  mount.className = "wa-root";
  mount.setAttribute(UI_SHADOW_MOUNT_ATTRIBUTE, "");
  shadow.append(mount);
  installTooltipPlacement(mount);
  return mount;
}

/**
 * Query an element in the extension-owned UI tree.
 *
 * Callers should pass the nearest root (ShadowRoot or container) when they
 * already have one. Falling back to the document is intentional for trusted
 * extension pages (options/side-panel); page content must use its own root.
 */
export function $ui<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = globalThis.document,
): T | null {
  return root.querySelector<T>(selector);
}

export function $$ui<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = globalThis.document,
): T[] {
  return [...root.querySelectorAll<T>(selector)];
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export type UiRootOwner = HTMLElement | ShadowRoot | Document;

export interface UiRootController {
  readonly ownerDocument: Document;
  getRootElement(): HTMLElement | null;
  getOverlayContainer(node?: Node | null): HTMLElement;
  getActiveElement(): Element | null;
  contains(node: Node | null): boolean;
}

function isShadowRoot(node: Node | null): node is ShadowRoot {
  return node instanceof ShadowRoot;
}

function ownerDocumentFor(node: Node): Document {
  return node instanceof Document ? node : (node.ownerDocument ?? globalThis.document);
}

function rootElementWithin(owner: UiRootOwner): HTMLElement | null {
  if (owner instanceof HTMLElement && owner.matches(UI_ROOT_SELECTOR)) return owner;
  return owner.querySelector<HTMLElement>(UI_ROOT_SELECTOR);
}

/** Walk activeElement through every open ShadowRoot boundary. */
export function deepActiveElement(
  scope: Document | ShadowRoot = globalThis.document,
): Element | null {
  let active: Element | null = scope.activeElement;
  while (active) {
    const shadowRoot = active.shadowRoot;
    const nested = shadowRoot?.activeElement;
    if (!nested || nested === active) break;
    active = nested;
  }
  return active;
}

function isHiddenFromFocus(element: HTMLElement): boolean {
  for (let current: Element | null = element; current; ) {
    if (
      (current instanceof HTMLElement && (current.hidden || current.inert)) ||
      current.getAttribute("aria-hidden") === "true"
    ) {
      return true;
    }
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.visibility === "collapse"
    ) {
      return true;
    }
    const root = current.getRootNode();
    current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return false;
}

export function getFocusableElements(container: ParentNode): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => !isHiddenFromFocus(element),
  );
}

export function findUiRoot(node: Node | null | undefined): HTMLElement | null {
  if (!node) return null;
  if (node instanceof HTMLElement && node.matches(UI_ROOT_SELECTOR)) return node;
  if (node instanceof Element) {
    const closest = node.closest<HTMLElement>(UI_ROOT_SELECTOR);
    if (closest) return closest;
  }
  return rootElementWithin(node.getRootNode() as UiRootOwner);
}

export function ensureUiOverlayContainer(root: HTMLElement | ShadowRoot): HTMLElement {
  installTooltipPlacement(root);
  const existing = [...root.children].find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.hasAttribute(UI_OVERLAY_ROOT_ATTRIBUTE),
  );
  if (existing) return existing;

  const overlay = root.ownerDocument.createElement("div");
  overlay.className = "wa-overlay-root";
  overlay.setAttribute(UI_OVERLAY_ROOT_ATTRIBUTE, "");
  root.append(overlay);
  return overlay;
}

const tooltipPlacementRoots = new WeakSet<HTMLElement | ShadowRoot>();
const tooltipMeasureContexts = new WeakMap<Document, CanvasRenderingContext2D | null>();

function getTooltipMeasureContext(doc: Document): CanvasRenderingContext2D | null {
  if (tooltipMeasureContexts.has(doc)) return tooltipMeasureContexts.get(doc) ?? null;
  const context = doc.createElement("canvas").getContext("2d");
  tooltipMeasureContexts.set(doc, context);
  return context;
}

function visibleTooltipBounds(
  target: HTMLElement,
  view: Window,
): { left: number; top: number; right: number; bottom: number } {
  const vv = view.visualViewport;
  const viewWidth =
    (vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : 0) || view.innerWidth || 1024;
  const viewHeight =
    (vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : 0) || view.innerHeight || 768;
  let left = 0;
  let top = 0;
  let right = viewWidth;
  let bottom = viewHeight;
  let parent: HTMLElement | null = target.parentElement;
  while (parent) {
    const style = view.getComputedStyle(parent);
    const clipsX =
      style.overflowX === "hidden" ||
      style.overflowX === "clip" ||
      style.overflowX === "auto" ||
      style.overflowX === "scroll";
    const clipsY =
      style.overflowY === "hidden" ||
      style.overflowY === "clip" ||
      style.overflowY === "auto" ||
      style.overflowY === "scroll";
    if (clipsX || clipsY) {
      const rect = parent.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        if (clipsX) {
          left = Math.max(left, rect.left);
          right = Math.min(right, rect.right);
        }
        if (clipsY) {
          top = Math.max(top, rect.top);
          bottom = Math.min(bottom, rect.bottom);
        }
      }
    }
    parent = parent.parentElement;
  }
  if (right <= left + 16) {
    left = 0;
    right = viewWidth;
  }
  if (bottom <= top + 16) {
    top = 0;
    bottom = viewHeight;
  }
  return { left, top, right, bottom };
}

function installTooltipPlacement(root: HTMLElement | ShadowRoot): void {
  if (tooltipPlacementRoots.has(root)) return;
  tooltipPlacementRoots.add(root);
  const positionTarget = (target: HTMLElement) => {
    const view = target.ownerDocument.defaultView;
    if (!view) return;
    const rect = target.getBoundingClientRect();
    const bounds = visibleTooltipBounds(target, view);
    const text = target.dataset.tip ?? "";
    const isWrapped = target.classList.contains("wa-risk-lite-badge");
    const availableWidth = Math.max(80, bounds.right - bounds.left - 16);
    const maxTipWidth = isWrapped ? Math.min(260, availableWidth) : availableWidth;
    let tipWidth = Math.min(maxTipWidth, Math.max(48, text.length * 11 + 16));
    let tipHeight = 24;
    if (typeof view.CanvasRenderingContext2D !== "undefined") {
      const style = view.getComputedStyle(target);
      const context = getTooltipMeasureContext(target.ownerDocument);
      if (context) {
        const fontSize = style.getPropertyValue("--wa-font-2xs").trim() || "11px";
        context.font = `${fontSize} ${style.fontFamily}`;
        const rawWidth = Math.ceil(context.measureText(text).width) + 20;
        tipWidth = Math.min(rawWidth, maxTipWidth);
        if (isWrapped) {
          const lines = Math.max(1, Math.ceil(rawWidth / Math.max(1, maxTipWidth - 20)));
          tipHeight = lines * 17 + 16;
        }
      }
    } else if (isWrapped) {
      const lines = Math.max(1, Math.ceil((text.length * 11) / Math.max(1, maxTipWidth - 20)));
      tipHeight = lines * 17 + 16;
    }
    const left = Math.max(
      bounds.left + 8,
      Math.min(rect.left + rect.width / 2 - tipWidth / 2, bounds.right - 8 - tipWidth),
    );
    target.style.setProperty("--wa-tip-left", `${Math.round(left - rect.left)}px`);
    target.style.setProperty("--wa-tip-shift", "0px");
    target.style.setProperty("--wa-tip-viewport-left", `${Math.round(left)}px`);
    target.dataset.tipViewportPositioned = "";

    // Flip vertically whenever the tip would cross either the viewport or an enclosing clip container.
    const fitsAbove = rect.top - tipHeight >= bounds.top;
    const fitsBelow = rect.bottom + tipHeight <= bounds.bottom;
    if (!fitsAbove && fitsBelow) target.dataset.tipPlacement = "bottom";
    else if (!fitsBelow && fitsAbove) target.dataset.tipPlacement = "top";
    else if (!fitsAbove && !fitsBelow) {
      const spaceAbove = rect.top - bounds.top;
      const spaceBelow = bounds.bottom - rect.bottom;
      target.dataset.tipPlacement = spaceBelow >= spaceAbove ? "bottom" : "top";
    } else {
      delete target.dataset.tipPlacement;
    }
    const rawTop =
      target.dataset.tipPlacement === "bottom" ? rect.bottom + 4 : rect.top - tipHeight;
    const clampedTop = Math.max(
      bounds.top + 4,
      Math.min(rawTop, Math.max(bounds.top + 4, bounds.bottom - tipHeight - 4)),
    );
    target.style.setProperty("--wa-tip-viewport-top", `${Math.round(clampedTop)}px`);
  };
  const update = (event: Event) => {
    let target = event
      .composedPath()
      .find(
        (item): item is HTMLElement =>
          item instanceof HTMLElement && item.matches(":where(button, label, summary)[data-tip]"),
      );
    // Disabled buttons suppress pointerover in Chromium and dispatch it to their parent;
    // only run elementFromPoint when the hovered container actually holds a disabled tip button.
    if (
      !target &&
      event.target instanceof Element &&
      event.target.querySelector("button:disabled[data-tip]") &&
      "clientX" in event &&
      "clientY" in event &&
      typeof event.clientX === "number" &&
      typeof event.clientY === "number"
    ) {
      const hitRoot = root instanceof ShadowRoot ? root : root.ownerDocument;
      const underPointer =
        typeof hitRoot.elementFromPoint === "function"
          ? hitRoot.elementFromPoint(event.clientX, event.clientY)
          : null;
      const candidate = underPointer?.closest(":where(button, label, summary)[data-tip]");
      if (candidate instanceof HTMLElement) target = candidate;
    }
    if (!target) return;
    positionTarget(target);
  };
  let scrollFrame = 0;
  const updateOnScroll = () => {
    if (scrollFrame) return;
    const view =
      root instanceof ShadowRoot
        ? root.host.ownerDocument.defaultView
        : root.ownerDocument.defaultView;
    const raf = view?.requestAnimationFrame ?? ((cb: FrameRequestCallback) => setTimeout(cb, 16));
    scrollFrame = raf(() => {
      scrollFrame = 0;
      const hovered = root.querySelector<HTMLElement>(
        ".wa-message-actions button[data-tip-viewport-positioned]:hover",
      );
      if (hovered) positionTarget(hovered);
    });
  };
  root.addEventListener("pointerover", update, true);
  root.addEventListener("focusin", update, true);
  root.addEventListener("scroll", updateOnScroll, { capture: true, passive: true });
}

export function getUiOverlayContainer(node: Node): HTMLElement {
  const root = findUiRoot(node);
  if (root) return ensureUiOverlayContainer(root);

  const rootNode = node.getRootNode();
  if (isShadowRoot(rootNode)) return ensureUiOverlayContainer(rootNode);

  const document = ownerDocumentFor(node);
  return document.body ?? document.documentElement;
}

interface ScrollLockState {
  count: number;
  body: HTMLElement;
  previousOverflow: string;
}

const scrollLocks = new WeakMap<Document, ScrollLockState>();

export function lockDocumentScroll(document: Document): () => void {
  const body = document.body;
  if (!body) return () => undefined;

  const current = scrollLocks.get(document);
  if (current) {
    current.count += 1;
  } else {
    scrollLocks.set(document, {
      count: 1,
      body,
      previousOverflow: body.style.overflow,
    });
    body.style.overflow = "hidden";
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const state = scrollLocks.get(document);
    if (!state) return;
    state.count -= 1;
    if (state.count > 0) return;
    state.body.style.overflow = state.previousOverflow;
    scrollLocks.delete(document);
  };
}

export function createUiRootController(container: HTMLElement): UiRootController {
  const ownerDocument = container.ownerDocument ?? globalThis.document;
  const getRootElement = () =>
    container.matches(UI_ROOT_SELECTOR)
      ? container
      : container.querySelector<HTMLElement>(UI_ROOT_SELECTOR);
  const getTooltipRoot = () => {
    const root = getRootElement();
    if (root) installTooltipPlacement(root);
    return root;
  };
  return {
    ownerDocument,
    getRootElement: getTooltipRoot,
    getOverlayContainer(node) {
      const root = getTooltipRoot();
      if (root) return ensureUiOverlayContainer(root);
      return getUiOverlayContainer(node ?? container);
    },
    getActiveElement: () => deepActiveElement(ownerDocument),
    contains(node) {
      const root = getRootElement();
      return Boolean(node && (root?.contains(node) || container.contains(node)));
    },
  };
}

const UiRootContext = createContext<UiRootController | null>(null);

export function UiRootProvider({
  container,
  children,
}: {
  container: HTMLElement;
  children?: ReactNode;
}) {
  const controller = useMemo(() => createUiRootController(container), [container]);
  useLayoutEffect(() => installTooltipPlacement(container), [container]);
  return createElement(UiRootContext.Provider, { value: controller }, children);
}

export function useUiRoot(): UiRootController {
  const context = useContext(UiRootContext);
  const fallback = useMemo(() => createUiRootController(document.body), []);
  return context ?? fallback;
}
