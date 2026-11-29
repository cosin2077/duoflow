import { normalizeUrlPattern } from "../features/skill-recording/compactor";
import type {
  SkillRecordingCandidate,
  SkillRecordingPageContext,
  SkillRecordingPoint,
  SkillRecordingStep,
  SkillRecordingTarget,
} from "../features/skill-recording/types";
import { sanitizeSkillRecordingUrl } from "./skill-recording";

export interface CapturedStepPayload {
  step: Omit<SkillRecordingStep, "id" | "at">;
  coalesceKey?: string;
  pageUrl: string;
  element?: Element;
}

export interface SkillRecordingCaptureOptions {
  document: Document;
  window: Window;
  onCapture: (payload: CapturedStepPayload) => void;
  onStepEffect?: (effect: string) => void;
  onPageContext?: (context: Omit<SkillRecordingPageContext, "id" | "at">) => void;
  onRequestKeyframe?: (reason: "canvas" | "drag" | "state_change", pageUrl: string) => void;
  highlightOnCapture?: boolean;
  framePath?: string;
}

export interface SkillRecordingCaptureHandle {
  start(): void;
  stop(): void;
  isActive(): boolean;
  dispose(): void;
}

const INTERACTIVE_SELECTOR = [
  "a",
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
  '[role="treeitem"]',
  '[role="combobox"]',
  '[contenteditable]:not([contenteditable="false"])',
].join(",");

const SENSITIVE_IDENTITY_PATTERN =
  /password|passwd|secret|token|api[_-]?key|otp|one[-_ ]?time|verification|captcha|cvv|card.?number|ssn|id.?card|身份证|验证码|密码|口令|令牌|秘钥|密钥/iu;
const SENSITIVE_AUTOCOMPLETE_PATTERN = /one-time-code|current-password|new-password|cc-|webauthn/u;
const SENSITIVE_VALUE_PATTERN =
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?86[- ]?)?1[3-9]\d{9}|\b[A-Za-z0-9_-]{32,}\b|\b\d{15,19}\b/iu;

function sanitizedLabel(value: unknown, max = 140): string {
  return String(value ?? "")
    .replace(
      /(password|passwd|passcode|token|secret|api[ _-]?key|otp|验证码|密码)\s*[:=：]\s*[^\s,;，；]+/giu,
      "$1=[已省略]",
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "[邮箱]")
    .replace(/(?:\+?86[- ]?)?1[3-9]\d{9}/gu, "[手机号]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/gu, "[已省略]")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, max);
}

function editableHost(element: Element): Element | null {
  const host = element.closest("[contenteditable]");
  if (host) {
    return (host.getAttribute("contenteditable") ?? "").toLowerCase() === "false" ? null : host;
  }
  return (element as HTMLElement).isContentEditable === true ? element : null;
}

export function isSensitiveElement(target: Element): boolean {
  const field = target.matches("input,textarea,select")
    ? target
    : (editableHost(target) ?? target.closest("input,textarea,select") ?? target);
  return [...new Set([target, field])].some((element) => {
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    const autocomplete = (element.getAttribute("autocomplete") ?? "").toLowerCase();
    const identity = ["name", "id", "placeholder", "aria-label", "autocomplete"]
      .map((key) => element.getAttribute(key) ?? "")
      .join(" ");
    return (
      ["password", "hidden"].includes(type) ||
      SENSITIVE_AUTOCOMPLETE_PATTERN.test(autocomplete) ||
      SENSITIVE_IDENTITY_PATTERN.test(identity)
    );
  });
}

export function isSensitiveSampleValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return SENSITIVE_VALUE_PATTERN.test(trimmed);
}

export function deepEventTarget(event: Event): Element | null {
  if (typeof event.composedPath === "function") {
    for (const node of event.composedPath()) {
      if (node instanceof Element) return node;
    }
  }
  return event.target instanceof Element ? event.target : null;
}

function isWebAssistOwned(element: Element): boolean {
  if (
    element.closest(
      '[data-duoflow-root], [data-wa-owned="duoflow"], [data-duoflow-owned="duoflow"]',
    )
  ) {
    return true;
  }
  const root = element.getRootNode();
  if (root instanceof ShadowRoot && root.host instanceof Element) {
    return isWebAssistOwned(root.host);
  }
  return false;
}

function isCanvasSurface(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  if (tag === "canvas") return true;
  if (tag === "svg") {
    const rect = element.getBoundingClientRect?.();
    if (rect && rect.width >= 120 && rect.height >= 80) return true;
  }
  return false;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, Math.min(1, value)).toFixed(3));
}

function toNormalizedPoint(
  clientX: number,
  clientY: number,
  target: Element | null,
  win: Window,
): SkillRecordingPoint {
  const vw = Math.max(1, win.innerWidth || 1280);
  const vh = Math.max(1, win.innerHeight || 720);
  const point: SkillRecordingPoint = {
    x: clamp01(clientX / vw),
    y: clamp01(clientY / vh),
  };
  if (target) {
    const rect = target.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) {
      point.relX = clamp01((clientX - rect.left) / rect.width);
      point.relY = clamp01((clientY - rect.top) / rect.height);
    }
  }
  return point;
}

function simplifyWaypoints(points: SkillRecordingPoint[], maxPoints = 8): SkillRecordingPoint[] {
  if (points.length <= maxPoints) return points;
  const result: SkillRecordingPoint[] = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i += 1) {
    const picked = points[Math.round(i * step)];
    if (picked) result.push(picked);
  }
  return result;
}

const LIST_ITEM_SELECTOR =
  'li, tr, article, [role="listitem"], [role="row"], [data-testid*="tweet" i], [data-testid*="user" i], [data-testid*="cell" i], [class*="card" i], [class*="item" i]';

const OVERLAY_REVEAL_SELECTOR =
  '[role="menu"], [role="listbox"], [role="tooltip"], [role="dialog"], [class*="submenu" i], [class*="dropdown" i], [class*="popover" i], [class*="tooltip" i], [class*="menu" i]';

function isDraggableSurface(element: Element, win: Window): boolean {
  if (
    element.closest(
      '[draggable="true"], [role="slider"], [role="separator"], [role="scrollbar"], [aria-grabbed], [data-draggable], [data-dnd]',
    )
  ) {
    return true;
  }
  const className = typeof element.className === "string" ? element.className : "";
  if (
    /(?:^|[\s_-])(drag|draggable|slider|knob|thumb|handle|resize|sortable|kanban)(?:$|[\s_-])/iu.test(
      className,
    )
  ) {
    return true;
  }
  if (typeof win.getComputedStyle === "function") {
    const cursor = win.getComputedStyle(element).cursor;
    if (/^(grab|grabbing|move|col-resize|row-resize|[nesw]{1,2}-resize)$/iu.test(cursor)) {
      return true;
    }
  }
  return false;
}

function summarizeCandidateElement(el: Element): string | undefined {
  if (isWebAssistOwned(el) || isSensitiveElement(el)) return undefined;
  const raw = String((el as HTMLElement).innerText ?? el.textContent ?? "");
  if (!raw.trim() || isSensitiveSampleValue(raw)) return undefined;
  const cleaned = sanitizedLabel(raw, 140);
  return cleaned.length >= 2 ? cleaned : undefined;
}

function findRepeatingItemContainer(
  element: Element,
): { item: Element; siblings: Element[] } | null {
  const ownText = summarizeCandidateElement(element);
  const clickedIsActionControl = element.matches('button, a, [role="button"], [role="link"]');
  let fallback: { item: Element; siblings: Element[] } | null = null;
  let node: Element | null = element;
  for (let depth = 0; depth < 7 && node && node !== node.ownerDocument?.body; depth += 1) {
    if (isWebAssistOwned(node)) return null;
    const parent = node.parentElement;
    if (parent && parent !== node.ownerDocument?.body && !isWebAssistOwned(parent)) {
      const siblings = [...parent.children].filter(
        (child) =>
          child.tagName === node!.tagName && !isWebAssistOwned(child) && !isSensitiveElement(child),
      );
      if (siblings.length >= 2) {
        const matchesListSelector = node.matches(LIST_ITEM_SELECTOR);
        const nodeText = summarizeCandidateElement(node);
        const isOnlyOwnButton =
          Boolean(ownText) && Boolean(nodeText) && nodeText === ownText && node !== element;
        const otherSiblings = siblings.filter((s) => s !== node);
        const siblingsShareActionStructure =
          !clickedIsActionControl ||
          otherSiblings.some(
            (s) =>
              Boolean(s.querySelector('button, a, [role="button"], [role="link"], img')) ||
              s.matches('button, a, [role="button"], [role="link"]'),
          );
        const isCardLike =
          (matchesListSelector || siblings.length >= 2) &&
          !isOnlyOwnButton &&
          siblingsShareActionStructure;

        if (isCardLike) {
          // Prefer a container that actually adds card context around an inner action button
          if (
            clickedIsActionControl &&
            node !== element &&
            ownText &&
            nodeText &&
            nodeText.length > ownText.length + 2
          ) {
            return { item: node, siblings };
          }
          if (!fallback && (matchesListSelector || node === element)) {
            fallback = { item: node, siblings };
          }
        }
      }
    }
    node = node.parentElement;
  }
  return fallback;
}

export function collectSiblingCandidates(element: Element): SkillRecordingCandidate[] | undefined {
  const found = findRepeatingItemContainer(element);
  if (!found) return undefined;
  const { item, siblings } = found;
  const idx = siblings.indexOf(item);
  if (idx < 0) return undefined;
  // Collect clicked item plus up to 4 closest siblings (prefer preceding skipped items + immediate next)
  const indices: number[] = [];
  for (let i = Math.max(0, idx - 3); i <= Math.min(siblings.length - 1, idx + 2); i += 1) {
    indices.push(i);
  }
  const candidates: SkillRecordingCandidate[] = [];
  const seen = new Set<string>();
  for (const i of indices) {
    const sibling = siblings[i];
    if (!sibling) continue;
    const text = summarizeCandidateElement(sibling);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    candidates.push({
      text,
      selected: i === idx,
    });
    if (candidates.length >= 5) break;
  }
  return candidates.length >= 2 && candidates.some((c) => c.selected) ? candidates : undefined;
}

function collectVisibleHeadings(doc: Document, win: Window, max = 5): string[] {
  const vh = win.innerHeight || 720;
  const nodes = doc.querySelectorAll("h1, h2, h3, [role='heading'], article strong, article a");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    if (out.length >= max) break;
    if (isWebAssistOwned(node) || isSensitiveElement(node)) continue;
    const rect = node.getBoundingClientRect?.();
    if (rect && (rect.height <= 0 || rect.bottom < 0 || rect.top > vh)) continue;
    const raw = String((node as HTMLElement).innerText ?? node.textContent ?? "");
    if (!raw.trim() || isSensitiveSampleValue(raw)) continue;
    const text = sanitizedLabel(raw, 80);
    if (text.length < 2 || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function samplePageContext(
  doc: Document,
  win: Window,
): Omit<SkillRecordingPageContext, "id" | "at"> {
  const url = sanitizeSkillRecordingUrl(win.location?.href ?? "");
  const urlPattern = normalizeUrlPattern(url);
  const title = sanitizedLabel(doc.title, 140) || undefined;
  const headings = collectVisibleHeadings(doc, win, 5);
  let pageKind: SkillRecordingPageContext["pageKind"] = "page";
  const hasBigCanvas = [...doc.querySelectorAll("canvas")].some((c) => {
    const r = c.getBoundingClientRect?.();
    return Boolean(r && r.width >= 160 && r.height >= 120);
  });
  if (hasBigCanvas) {
    pageKind = "canvas";
  } else if (doc.querySelectorAll("form input, form textarea, form select").length >= 2) {
    pageKind = "form";
  } else if (doc.querySelectorAll("article, [role='listitem'], table tbody tr").length >= 3) {
    pageKind = "list";
  } else if (headings.length >= 1) {
    pageKind = "detail";
  }
  return {
    url,
    urlPattern,
    ...(title ? { title } : {}),
    ...(headings.length > 0 ? { headings } : {}),
    pageKind,
  };
}

function hasVisibleSensitiveField(doc: Document): boolean {
  const inputs = doc.querySelectorAll(
    "input[type='password'], input[autocomplete*='password'], input[autocomplete='one-time-code']",
  );
  for (const el of inputs) {
    const rect = el.getBoundingClientRect?.();
    if (!rect || (rect.width > 0 && rect.height > 0)) return true;
  }
  return false;
}

function findMeaningfulTarget(raw: Element, win: Window): Element | null {
  if (isWebAssistOwned(raw)) return null;
  const canvasHost = raw.closest("canvas, svg");
  if (canvasHost && !isWebAssistOwned(canvasHost) && isCanvasSurface(canvasHost)) {
    return canvasHost;
  }
  const direct = raw.closest(INTERACTIVE_SELECTOR) ?? editableHost(raw);
  if (direct && !isWebAssistOwned(direct)) return direct;

  // Fallback for modern custom UI frameworks (AntD / ElementUI / React clickable divs/lis)
  let node: Element | null = raw;
  for (let depth = 0; depth < 4 && node && node !== node.ownerDocument?.body; depth += 1) {
    if (isWebAssistOwned(node)) return null;
    const htmlEl = node as HTMLElement;
    const text = sanitizedLabel(htmlEl.innerText || node.textContent || "", 80);
    const ariaLabel = node.getAttribute("aria-label") ?? "";
    const testId =
      node.getAttribute("data-testid") ??
      node.getAttribute("data-test") ??
      node.getAttribute("data-cy") ??
      "";
    const hasClickHint =
      node.hasAttribute("tabindex") ||
      node.hasAttribute("data-value") ||
      Boolean(testId) ||
      (typeof win.getComputedStyle === "function" &&
        win.getComputedStyle(node).cursor === "pointer");
    if (hasClickHint && (text || ariaLabel || testId)) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function findSemanticRegion(element: Element): string | undefined {
  const landmark = element.closest(
    'dialog,[role="dialog"],[role="alertdialog"],nav,aside,form,section,article,header,footer,table',
  );
  if (!landmark || landmark === element) return undefined;
  const explicit =
    landmark.getAttribute("aria-label") ||
    landmark.querySelector("h1,h2,h3,h4,legend,caption,[role='heading']")?.textContent ||
    "";
  const cleaned = sanitizedLabel(explicit, 80);
  if (cleaned) return cleaned;
  const role = (landmark.getAttribute("role") || landmark.tagName.toLowerCase()).toLowerCase();
  // Bare structural tags like "section" or "article" without a heading/label add noise without semantic value.
  if (role === "section" || role === "article") return undefined;
  return role;
}

const ANCHOR_CONTAINER_SELECTOR =
  'li, tr, article, [role="listitem"], [role="row"], [role="dialog"], [class*="card" i], [class*="plan" i], [class*="tier" i], [class*="item" i]';

function extractContainerAnchorLabel(
  container: Element,
  element: Element,
  ownName: string,
): string | undefined {
  const heading = container.querySelector(
    'h1, h2, h3, h4, h5, th, legend, [role="heading"], [class*="title" i], [class*="name" i]',
  );
  if (heading && heading !== element && !element.contains(heading)) {
    const label = sanitizedLabel(
      (heading as HTMLElement).innerText || heading.textContent || "",
      60,
    );
    if (label && label !== ownName) return label;
  }
  const img = container.querySelector("img[alt]");
  if (img && img !== element && !element.contains(img)) {
    const alt = sanitizedLabel(img.getAttribute("alt") || "", 60);
    if (alt.length >= 2 && alt !== ownName) return alt;
  }
  // Fallback for Tailwind/utility-class cards without semantic h1-h5 headings
  const textNodes = container.querySelectorAll("p, span, div, strong, b");
  for (const node of textNodes) {
    if (node === element || element.contains(node) || node.contains(element)) continue;
    if (node.closest('button, a, [role="button"], [role="link"]')) continue;
    if (node.children.length > 0) continue;
    const raw = String((node as HTMLElement).innerText ?? node.textContent ?? "").trim();
    if (!raw || isSensitiveSampleValue(raw)) continue;
    const label = sanitizedLabel(raw, 60);
    if (label.length >= 2 && label !== ownName) return label;
  }
  return undefined;
}

function findContextAnchor(element: Element, ownName: string): string | undefined {
  let node: Element | null = element.parentElement;
  for (let depth = 0; depth < 6 && node && node !== node.ownerDocument?.body; depth += 1) {
    if (isWebAssistOwned(node)) return undefined;
    const isNamedContainer = node.matches(ANCHOR_CONTAINER_SELECTOR);
    const parent = node.parentElement;
    const isRepeatingCard =
      !isNamedContainer &&
      Boolean(parent) &&
      parent !== node.ownerDocument?.body &&
      [...parent!.children].filter((c) => c.tagName === node!.tagName).length >= 2 &&
      Boolean(node.querySelector("img, h1, h2, h3, h4, h5"));
    if (isNamedContainer || isRepeatingCard) {
      const label = extractContainerAnchorLabel(node, element, ownName);
      if (label) return label;
    }
    node = node.parentElement;
  }
  return undefined;
}

function buildStableSelector(element: Element): string | undefined {
  const testId =
    element.getAttribute("data-testid") ||
    element.getAttribute("data-test") ||
    element.getAttribute("data-cy");
  if (testId && /^[A-Za-z0-9_.:-]+$/u.test(testId)) {
    const attr = element.hasAttribute("data-testid")
      ? "data-testid"
      : element.hasAttribute("data-test")
        ? "data-test"
        : "data-cy";
    return `[${attr}="${testId}"]`;
  }
  const id = element.getAttribute("id");
  if (id && /^[A-Za-z][A-Za-z0-9_-]{0,60}$/u.test(id) && !/\d{5,}/u.test(id)) {
    return `#${id}`;
  }
  const tag = element.tagName.toLowerCase();
  const name = element.getAttribute("name");
  if (name && /^[A-Za-z][A-Za-z0-9_.-]{0,60}$/u.test(name) && !/\d{5,}/u.test(name)) {
    return `${tag}[name="${name}"]`;
  }
  const ariaLabel = element.getAttribute("aria-label");
  if (ariaLabel && ariaLabel.length <= 60 && !/[\\"\n]/u.test(ariaLabel)) {
    return `${tag}[aria-label="${ariaLabel}"]`;
  }
  return undefined;
}

export function describeRichTarget(element: Element, framePath?: string): SkillRecordingTarget {
  const host = editableHost(element);
  const editable = host !== null || (element as HTMLElement).isContentEditable === true;
  if (host && element !== host && !element.matches("a,button,input,textarea,select")) {
    element = host;
  }
  const tag = element.tagName.toLowerCase();
  const control = element as HTMLInputElement;
  const role =
    element.getAttribute("role") ||
    (tag === "button" ? "button" : tag === "a" ? "link" : tag === "select" ? "combobox" : "");
  const labels = !editable && control.labels ? [...control.labels] : [];
  const enclosingLabel = !editable ? element.closest("label") : null;
  if (enclosingLabel && !labels.includes(enclosingLabel)) labels.push(enclosingLabel);

  const name = sanitizedLabel(
    [
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      ...labels.map((label) => label.innerText || label.textContent || ""),
      ...(!editable ? [(element as HTMLElement).innerText || element.textContent] : []),
    ]
      .filter(Boolean)
      .join(" "),
    140,
  );
  const placeholder = sanitizedLabel(element.getAttribute("placeholder"), 100);
  const fieldName = sanitizedLabel(element.getAttribute("name"), 100);
  const type = sanitizedLabel(element.getAttribute("type"), 32).toLowerCase();
  const testId = sanitizedLabel(
    element.getAttribute("data-testid") ||
      element.getAttribute("data-test") ||
      element.getAttribute("data-cy"),
    100,
  );
  const region = findSemanticRegion(element);
  const anchor = findContextAnchor(element, name);
  const selector = buildStableSelector(element);

  const target: SkillRecordingTarget = { tag };
  if (role) target.role = sanitizedLabel(role, 60);
  if (name) target.name = name;
  if (placeholder) target.placeholder = placeholder;
  if (fieldName && !/\d{4,}/u.test(fieldName)) target.label = fieldName;
  if (
    type &&
    ["file", "checkbox", "radio", "submit", "button", "search", "email", "number"].includes(type)
  ) {
    target.type = type;
  }
  if (testId) target.testId = testId;
  if (region) target.region = region;
  if (anchor && anchor !== region) target.anchor = anchor;
  if (selector) target.selector = selector;
  if (framePath) target.framePath = framePath;
  if (isCanvasSurface(element)) target.isCanvas = true;
  return target;
}

function flashElementHighlight(doc: Document, element: Element): void {
  try {
    const rect = element.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const host = doc.createElement("div");
    host.dataset.waOwned = "duoflow";
    host.dataset.duoflowOwned = "duoflow";
    host.style.cssText =
      [
        "position:fixed",
        `left:${Math.max(0, rect.left - 3)}px`,
        `top:${Math.max(0, rect.top - 3)}px`,
        `width:${Math.max(8, rect.width + 6)}px`,
        `height:${Math.max(8, rect.height + 6)}px`,
        "border:2px solid #6366f1",
        "border-radius:6px",
        "background:rgba(99,102,241,0.12)",
        "box-shadow:0 0 0 4px rgba(99,102,241,0.18)",
        "pointer-events:none",
        "z-index:2147483643",
        "transition:opacity 240ms ease,transform 240ms ease",
        "opacity:1",
      ].join("!important;") + "!important;";
    (doc.documentElement ?? doc.body)?.append(host);
    setTimeout(() => {
      host.style.opacity = "0";
      setTimeout(() => host.remove(), 260);
    }, 320);
  } catch {
    // Best-effort highlight only.
  }
}

export function createSkillRecordingCapture(
  options: SkillRecordingCaptureOptions,
): SkillRecordingCaptureHandle {
  const { document, window, onCapture, onStepEffect, onPageContext, onRequestKeyframe, framePath } =
    options;
  const highlightOnCapture = options.highlightOnCapture ?? true;
  let active = false;
  let composing = false;
  let paramSeq = 0;
  const paramMap = new Map<string, string>();
  let lastClickLabel = "";
  let lastClickAt = 0;
  let suppressClickUntil = 0;
  let lastKeyframeAt = 0;
  let effectWindowUntil = 0;
  let effectReported = false;
  let lastContextUrl = "";
  let contextSampleTimer: ReturnType<typeof setTimeout> | null = null;
  let postClickUrlTimer: ReturnType<typeof setTimeout> | null = null;

  const schedulePageContextIfUrlChanged = (delayMs = 260) => {
    if (!active || !onPageContext) return;
    const currentUrl = sanitizeSkillRecordingUrl(window.location?.href ?? "");
    if (!currentUrl || currentUrl === lastContextUrl) return;
    lastContextUrl = currentUrl;
    if (contextSampleTimer) clearTimeout(contextSampleTimer);
    contextSampleTimer = setTimeout(() => {
      contextSampleTimer = null;
      if (!active) return;
      onPageContext(samplePageContext(document, window));
    }, delayMs);
  };

  // Pointer drag state (supports HTML5 drag, Kanban boards, and <canvas> drawing)
  let dragSession: {
    startElement: Element;
    startX: number;
    startY: number;
    lastSampleX: number;
    lastSampleY: number;
    distancePx: number;
    waypoints: SkillRecordingPoint[];
    isCanvas: boolean;
  } | null = null;

  // Scroll reading/dwell state
  let scrollState: {
    startScrollX: number;
    startScrollY: number;
    lastScrollX: number;
    lastScrollY: number;
    startedAt: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  const maybeRequestKeyframe = (reason: "canvas" | "drag" | "state_change") => {
    if (!onRequestKeyframe) return;
    const now = Date.now();
    if (now - lastKeyframeAt < 1200) return;
    if (hasVisibleSensitiveField(document)) return;
    lastKeyframeAt = now;
    const pageUrl = sanitizeSkillRecordingUrl(window.location?.href ?? "");
    onRequestKeyframe(reason, pageUrl);
  };

  const flushPendingScroll = () => {
    if (!scrollState) return;
    const current = scrollState;
    scrollState = null;
    clearTimeout(current.timer);
    const dx = current.lastScrollX - current.startScrollX;
    const dy = current.lastScrollY - current.startScrollY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const deltaPx = Math.round(Math.max(absX, absY));
    if (deltaPx < 80) return;
    const direction: "down" | "up" | "left" | "right" =
      absY >= absX ? (dy >= 0 ? "down" : "up") : dx >= 0 ? "right" : "left";
    const axisSize = Math.max(
      240,
      absY >= absX ? window.innerHeight || 720 : window.innerWidth || 1280,
    );
    const screens = Number(Math.max(0.2, deltaPx / axisSize).toFixed(1));
    const dwellMs = Math.max(200, Math.min(120_000, Date.now() - current.startedAt));
    const visibleHeadings = collectVisibleHeadings(document, window, 4);
    const dirLabel =
      direction === "down" ? "下" : direction === "up" ? "上" : direction === "right" ? "右" : "左";
    emitCapture({
      action: "scroll",
      scroll: {
        direction,
        deltaPx,
        screens,
        dwellMs,
        ...(visibleHeadings.length > 0 ? { visibleHeadings } : {}),
      },
      instruction: `向${dirLabel}浏览约 ${screens} 屏（停留 ${(dwellMs / 1000).toFixed(1)}s）`,
    });
  };

  // Causal hover buffer: records hover triggers that actually reveal new DOM elements/popovers.
  interface HoverCandidate {
    trigger: Element;
    at: number;
    revealed: Set<Element>;
  }
  const hoverCandidates: HoverCandidate[] = [];
  let mutationObserver: MutationObserver | null = null;

  // Debounced text input buffer so typing doesn't spam one RPC per keystroke.
  let pendingInput: {
    step: Omit<SkillRecordingStep, "id" | "at">;
    element: Element;
    coalesceKey: string;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  const lastCommittedInput = new Map<string, { value: string; at: number }>();

  const nextParam = (key: string, prefix: "input" | "choice") => {
    const full = `${prefix}:${key}`;
    const existing = paramMap.get(full);
    if (existing) return existing;
    paramSeq += 1;
    const name = `${prefix}${paramSeq}`;
    paramMap.set(full, name);
    return name;
  };

  const emitCapture = (
    step: Omit<SkillRecordingStep, "id" | "at">,
    element?: Element,
    coalesceKey?: string,
  ) => {
    const pageUrl = sanitizeSkillRecordingUrl(window.location?.href ?? "");
    schedulePageContextIfUrlChanged(200);
    if (highlightOnCapture && element) flashElementHighlight(document, element);
    onCapture({
      step,
      ...(coalesceKey ? { coalesceKey } : {}),
      pageUrl,
      ...(element ? { element } : {}),
    });
  };

  const flushPendingInput = () => {
    if (!pendingInput) return;
    const current = pendingInput;
    pendingInput = null;
    clearTimeout(current.timer);
    if (current.step.sampleValue !== undefined) {
      lastCommittedInput.set(current.coalesceKey, {
        value: current.step.sampleValue,
        at: Date.now(),
      });
    }
    emitCapture(current.step, current.element, current.coalesceKey);
  };

  const pruneHoverCandidates = (now: number) => {
    while (hoverCandidates.length > 0) {
      const oldest = hoverCandidates[0];
      if (!oldest || now - oldest.at <= 3500) break;
      hoverCandidates.shift();
    }
    while (hoverCandidates.length > 8) {
      hoverCandidates.shift();
    }
  };

  const onPointerOver = (event: Event) => {
    if (!active) return;
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw) || isSensitiveElement(raw)) return;
    const trigger = findMeaningfulTarget(raw, window);
    if (!trigger || isWebAssistOwned(trigger) || isSensitiveElement(trigger)) return;
    const now = Date.now();
    pruneHoverCandidates(now);
    const last = hoverCandidates.at(-1);
    if (last && last.trigger === trigger) {
      last.at = now;
      return;
    }
    hoverCandidates.push({ trigger, at: now, revealed: new Set() });
  };

  const isElementVisibleForEffect = (element: Element): boolean => {
    if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") {
      return false;
    }
    const style = window.getComputedStyle?.(element);
    if (style) {
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse"
      ) {
        return false;
      }
      const opacity = Number.parseFloat(style.opacity);
      if (Number.isFinite(opacity) && opacity <= 0.01) {
        return false;
      }
    }
    if (typeof element.getBoundingClientRect === "function") {
      const rect = element.getBoundingClientRect();
      // In real browsers hidden/collapsed modals report 0x0; in jsdom (where all rects are 0x0) rely on style/attributes above.
      const hasLayoutEngine =
        typeof window.innerWidth === "number" &&
        window.innerWidth > 0 &&
        document.documentElement.getBoundingClientRect().width > 0;
      if (hasLayoutEngine && (rect.width < 4 || rect.height < 4)) {
        return false;
      }
    }
    return true;
  };

  const extractEffectSummary = (element: Element): string | undefined => {
    if (isWebAssistOwned(element) || isSensitiveElement(element)) return undefined;
    const feedbackEl = element.matches(
      'dialog, [role="dialog"], [role="alertdialog"], [role="alert"], [role="status"], [class*="toast" i], [class*="snackbar" i], [class*="notice" i], [class*="modal" i]',
    )
      ? element
      : element.querySelector(
          'dialog, [role="dialog"], [role="alertdialog"], [role="alert"], [role="status"], [class*="toast" i], [class*="snackbar" i]',
        );
    if (!feedbackEl || isWebAssistOwned(feedbackEl)) return undefined;
    if (!isElementVisibleForEffect(feedbackEl)) return undefined;
    const isDialog = feedbackEl.matches(
      'dialog, [role="dialog"], [role="alertdialog"], [class*="modal" i]',
    );
    const titleNode = isDialog ? feedbackEl.querySelector("h1, h2, h3, [role='heading']") : null;
    const rawText = String(
      (titleNode as HTMLElement | null)?.innerText ??
        titleNode?.textContent ??
        (feedbackEl as HTMLElement).innerText ??
        feedbackEl.textContent ??
        "",
    );
    if (!rawText.trim() || isSensitiveSampleValue(rawText)) return undefined;
    const cleaned = sanitizedLabel(rawText, 72);
    if (cleaned.length < 2) return undefined;
    return isDialog ? `打开弹窗「${cleaned}」` : `出现提示「${cleaned}」`;
  };

  const handleMutations = (records: MutationRecord[]) => {
    if (!active) return;
    const now = Date.now();
    // 1. Post-click causal effect observation (Toast / Status / Dialog)
    if (onStepEffect && !effectReported && now <= effectWindowUntil) {
      for (const record of records) {
        if (record.type === "childList") {
          for (const node of record.addedNodes) {
            if (node instanceof Element) {
              const summary = extractEffectSummary(node);
              if (summary) {
                effectReported = true;
                onStepEffect(summary);
                break;
              }
            } else if (node.parentElement) {
              const summary = extractEffectSummary(node.parentElement);
              if (summary) {
                effectReported = true;
                onStepEffect(summary);
                break;
              }
            }
          }
        } else if (record.type === "attributes" && record.target instanceof Element) {
          const summary = extractEffectSummary(record.target);
          if (summary) {
            effectReported = true;
            onStepEffect(summary);
            break;
          }
        }
        if (effectReported) break;
      }
    }

    // 2. Causal hover DOM reveal tracking
    if (hoverCandidates.length === 0) return;
    pruneHoverCandidates(now);
    const latestHover = hoverCandidates.at(-1);
    if (!latestHover || now - latestHover.at > 1500) return;
    for (const record of records) {
      if (record.type === "childList") {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            !isWebAssistOwned(node) &&
            !node.contains(latestHover.trigger) &&
            !node.matches("main, body, html")
          ) {
            latestHover.revealed.add(node);
          }
        }
      } else if (record.type === "attributes" && record.target instanceof Element) {
        if (
          !isWebAssistOwned(record.target) &&
          !record.target.contains(latestHover.trigger) &&
          record.target.matches(OVERLAY_REVEAL_SELECTOR)
        ) {
          latestHover.revealed.add(record.target);
        }
      }
    }
  };

  const findCausalHoverTrigger = (clicked: Element): Element | null => {
    const now = Date.now();
    pruneHoverCandidates(now);
    // Pass 1: exact causal proof via MutationObserver revealed nodes (JS-driven hover menus)
    for (let i = hoverCandidates.length - 1; i >= 0; i -= 1) {
      const candidate = hoverCandidates[i];
      if (!candidate || candidate.trigger === clicked || !candidate.trigger.isConnected) continue;
      if (candidate.revealed.size === 0) continue;
      for (const revealed of candidate.revealed) {
        if (revealed === clicked || revealed.contains(clicked)) {
          return candidate.trigger;
        }
      }
    }
    // Pass 2: pure CSS `:hover` dropdown fallback (no DOM mutation occurred, but clicked item is
    // inside a submenu/dropdown container sharing a wrapper with a recently hovered trigger).
    const menuContainer = clicked.closest(
      '[role="menu"], [role="listbox"], [class*="submenu" i], [class*="dropdown" i], [class*="popover" i], [class*="menu" i]',
    );
    if (menuContainer) {
      for (let i = hoverCandidates.length - 1; i >= 0; i -= 1) {
        const candidate = hoverCandidates[i];
        if (
          !candidate ||
          now - candidate.at > 2500 ||
          candidate.trigger === clicked ||
          !candidate.trigger.isConnected
        ) {
          continue;
        }
        if (menuContainer.contains(candidate.trigger)) continue;
        const sharedWrapper = candidate.trigger.closest(
          '[class*="dropdown" i], [class*="menu" i], li, nav',
        );
        if (
          sharedWrapper &&
          sharedWrapper.contains(menuContainer) &&
          sharedWrapper.contains(clicked)
        ) {
          return candidate.trigger;
        }
      }
    }
    return null;
  };

  const onCompositionStart = () => {
    composing = true;
  };

  const onCompositionEnd = (event: Event) => {
    composing = false;
    onInput(event);
  };

  const onClick = (event: Event) => {
    if (!active || !event.isTrusted) return;
    if (Date.now() < suppressClickUntil) return;
    flushPendingScroll();
    flushPendingInput();
    const raw = deepEventTarget(event);
    if (!raw || isSensitiveElement(raw)) return;
    const target = findMeaningfulTarget(raw, window);
    if (!target || isSensitiveElement(target)) return;

    // Causal hover: if clicking an element that was revealed by hovering a trigger, emit hover first.
    const hoverTrigger = findCausalHoverTrigger(target);
    if (hoverTrigger) {
      const hoverDescribed = describeRichTarget(hoverTrigger, framePath);
      const hoverLabel =
        hoverDescribed.name ||
        hoverDescribed.placeholder ||
        hoverDescribed.label ||
        hoverDescribed.testId ||
        hoverDescribed.role ||
        hoverDescribed.tag ||
        "菜单项";
      emitCapture(
        {
          action: "hover",
          target: hoverDescribed,
          instruction: `悬停在“${hoverLabel}”`,
        },
        hoverTrigger,
      );
    }
    // Always clear hover buffer after a click so stale hovers never leak across navigations.
    hoverCandidates.length = 0;

    const described = describeRichTarget(target, framePath);
    const label =
      described.name ||
      described.placeholder ||
      described.label ||
      described.testId ||
      (described.isCanvas ? "画布区域" : undefined) ||
      described.role ||
      described.tag ||
      "页面元素";
    const mouse = event as MouseEvent;
    const hasCoords =
      typeof mouse.clientX === "number" &&
      typeof mouse.clientY === "number" &&
      (mouse.clientX !== 0 || mouse.clientY !== 0);
    const point = hasCoords
      ? toNormalizedPoint(mouse.clientX, mouse.clientY, target, window)
      : undefined;
    const candidates = collectSiblingCandidates(target);

    lastClickLabel = label;
    lastClickAt = Date.now();
    effectWindowUntil = lastClickAt + 500;
    effectReported = false;
    emitCapture(
      {
        action: "click",
        target: described,
        ...(point ? { point } : {}),
        ...(candidates ? { candidates } : {}),
        instruction: described.isCanvas ? `在画布“${label}”点击` : `点击“${label}”`,
      },
      target,
    );
    if (described.isCanvas) {
      maybeRequestKeyframe("canvas");
    }
    if (postClickUrlTimer) clearTimeout(postClickUrlTimer);
    postClickUrlTimer = setTimeout(() => {
      postClickUrlTimer = null;
      schedulePageContextIfUrlChanged(200);
    }, 180);
  };

  const onContextMenu = (event: Event) => {
    if (!active || !event.isTrusted) return;
    flushPendingScroll();
    flushPendingInput();
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw) || isSensitiveElement(raw)) return;
    const target = findMeaningfulTarget(raw, window) ?? raw;
    if (isWebAssistOwned(target) || isSensitiveElement(target)) return;
    const described = describeRichTarget(target, framePath);
    const label =
      described.name ||
      described.placeholder ||
      described.label ||
      (described.isCanvas ? "画布区域" : undefined) ||
      described.tag ||
      "页面元素";
    const mouse = event as MouseEvent;
    const point =
      typeof mouse.clientX === "number" && typeof mouse.clientY === "number"
        ? toNormalizedPoint(mouse.clientX, mouse.clientY, target, window)
        : undefined;
    const candidates = collectSiblingCandidates(target);
    // Clear hover buffer so menus opened by right-click are never misattributed to a prior hover.
    hoverCandidates.length = 0;
    effectWindowUntil = Date.now() + 500;
    effectReported = false;
    emitCapture(
      {
        action: "right_click",
        target: described,
        ...(point ? { point } : {}),
        ...(candidates ? { candidates } : {}),
        instruction: `右键点击“${label}”`,
      },
      target,
    );
  };

  const onDblClick = (event: Event) => {
    if (!active || !event.isTrusted) return;
    flushPendingScroll();
    flushPendingInput();
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw) || isSensitiveElement(raw)) return;
    const target = findMeaningfulTarget(raw, window) ?? raw;
    if (isWebAssistOwned(target) || isSensitiveElement(target)) return;
    const described = describeRichTarget(target, framePath);
    const label =
      described.name ||
      described.placeholder ||
      described.label ||
      (described.isCanvas ? "画布区域" : undefined) ||
      described.tag ||
      "页面元素";
    const mouse = event as MouseEvent;
    const point =
      typeof mouse.clientX === "number" && typeof mouse.clientY === "number"
        ? toNormalizedPoint(mouse.clientX, mouse.clientY, target, window)
        : undefined;
    emitCapture(
      {
        action: "dblclick",
        target: described,
        ...(point ? { point } : {}),
        instruction: `双击“${label}”`,
      },
      target,
    );
  };

  const onPointerDown = (event: Event) => {
    if (!active || !event.isTrusted) return;
    const ptr = event as PointerEvent;
    if (ptr.button !== undefined && ptr.button !== 0) return;
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw) || isSensitiveElement(raw)) return;
    const tag = raw.tagName.toLowerCase();
    // Avoid misclassifying text selection inside text inputs/textareas as drags
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    const target = findMeaningfulTarget(raw, window) ?? raw;
    if (isWebAssistOwned(target) || isSensitiveElement(target)) return;
    const isCanvas = isCanvasSurface(target);
    const startPt = toNormalizedPoint(ptr.clientX, ptr.clientY, target, window);
    dragSession = {
      startElement: target,
      startX: ptr.clientX,
      startY: ptr.clientY,
      lastSampleX: ptr.clientX,
      lastSampleY: ptr.clientY,
      distancePx: 0,
      waypoints: [startPt],
      isCanvas,
    };
  };

  const onPointerMove = (event: Event) => {
    if (!active || !dragSession) return;
    const ptr = event as PointerEvent;
    const stepDx = ptr.clientX - dragSession.lastSampleX;
    const stepDy = ptr.clientY - dragSession.lastSampleY;
    const stepDist = Math.hypot(stepDx, stepDy);
    if (stepDist < 12) return;
    dragSession.distancePx += stepDist;
    dragSession.lastSampleX = ptr.clientX;
    dragSession.lastSampleY = ptr.clientY;
    if (dragSession.waypoints.length < 40) {
      dragSession.waypoints.push(
        toNormalizedPoint(ptr.clientX, ptr.clientY, dragSession.startElement, window),
      );
    }
  };

  const onPointerUp = (event: Event) => {
    if (!active || !dragSession) return;
    const session = dragSession;
    dragSession = null;
    const ptr = event as PointerEvent;
    const netDist = Math.hypot(ptr.clientX - session.startX, ptr.clientY - session.startY);
    const totalDist = Math.max(netDist, session.distancePx);
    const threshold = session.isCanvas ? 8 : 16;
    if (totalDist < threshold) return;

    // Ignore plain text selection drag on normal paragraphs (user is selecting text to copy)
    const selectionText = window.getSelection?.()?.toString().trim() ?? "";
    if (
      !session.isCanvas &&
      selectionText.length > 0 &&
      !session.startElement.hasAttribute("draggable")
    ) {
      return;
    }

    const endRaw = deepEventTarget(event);
    const endTarget =
      endRaw && !isWebAssistOwned(endRaw) && !isSensitiveElement(endRaw)
        ? (findMeaningfulTarget(endRaw, window) ?? endRaw)
        : undefined;

    // On non-canvas, non-draggable surfaces (e.g. nav cards, links, normal divs), ignore
    // accidental slight mouse slips (< 80px) or drags that start and end on the same element.
    if (!session.isCanvas && !isDraggableSurface(session.startElement, window)) {
      const isPlainControl = session.startElement.matches("a, button");
      if (isPlainControl || totalDist < 80 || !endTarget || endTarget === session.startElement) {
        return;
      }
    }

    flushPendingScroll();
    flushPendingInput();
    suppressClickUntil = Date.now() + 160;
    const fromDescribed = describeRichTarget(session.startElement, framePath);
    const toDescribed =
      endTarget && endTarget !== session.startElement
        ? describeRichTarget(endTarget, framePath)
        : undefined;
    const fromPt =
      session.waypoints[0] ??
      toNormalizedPoint(session.startX, session.startY, session.startElement, window);
    const toPt = toNormalizedPoint(
      ptr.clientX,
      ptr.clientY,
      endTarget ?? session.startElement,
      window,
    );
    const allPts = [...session.waypoints, toPt];
    const simplified = simplifyWaypoints(allPts, 8);
    const fromLabel =
      fromDescribed.name || (session.isCanvas ? "画布" : fromDescribed.tag || "元素");
    const toLabel = toDescribed?.name || toDescribed?.region;
    const instruction = session.isCanvas
      ? `在画布上拖拽绘制（约 ${Math.round(totalDist)}px）`
      : toLabel
        ? `将“${fromLabel}”拖拽到“${toLabel}”`
        : `拖拽“${fromLabel}”（位移 ${Math.round(totalDist)}px）`;

    emitCapture(
      {
        action: "drag",
        target: fromDescribed,
        drag: {
          from: fromPt,
          to: toPt,
          ...(toDescribed ? { toTarget: toDescribed } : {}),
          ...(simplified.length > 2 ? { waypoints: simplified } : {}),
          distancePx: Math.round(totalDist),
          ...(session.isCanvas ? { isCanvas: true } : {}),
        },
        instruction,
      },
      session.startElement,
    );
    maybeRequestKeyframe(session.isCanvas ? "canvas" : "drag");
  };

  const onScroll = () => {
    if (!active) return;
    const sx = window.scrollX ?? 0;
    const sy = window.scrollY ?? 0;
    if (!scrollState) {
      const timer = setTimeout(() => flushPendingScroll(), 650);
      scrollState = {
        startScrollX: sx,
        startScrollY: sy,
        lastScrollX: sx,
        lastScrollY: sy,
        startedAt: Date.now(),
        timer,
      };
    } else {
      scrollState.lastScrollX = sx;
      scrollState.lastScrollY = sy;
      clearTimeout(scrollState.timer);
      scrollState.timer = setTimeout(() => flushPendingScroll(), 650);
    }
  };

  const onCopy = (event: Event) => {
    if (!active || !event.isTrusted) return;
    const raw = deepEventTarget(event);
    if (raw && (isWebAssistOwned(raw) || isSensitiveElement(raw))) return;
    const selected = String(window.getSelection?.()?.toString() ?? "").trim();
    if (selected.length < 2 || isSensitiveSampleValue(selected)) return;
    const cleaned = sanitizedLabel(selected, 180);
    if (!cleaned) return;
    const region = raw ? findSemanticRegion(raw) : undefined;
    emitCapture({
      action: "copy_selection",
      selectionText: cleaned,
      ...(region ? { target: { region } } : {}),
      instruction: `复制文本“${cleaned.slice(0, 36)}${cleaned.length > 36 ? "…" : ""}”`,
    });
  };

  const onInput = (event: Event) => {
    if (!active || !event.isTrusted || composing) return;
    const raw = deepEventTarget(event);
    if (!raw) return;
    const target = findMeaningfulTarget(raw, window);
    if (!target) return;

    const control = target as HTMLInputElement;
    const type = (control.type ?? "").toLowerCase();
    const isTextControl =
      /^(INPUT|TEXTAREA)$/u.test(target.tagName) &&
      !["checkbox", "radio", "file", "button", "submit"].includes(type);
    const isEditable =
      editableHost(target) !== null || (target as HTMLElement).isContentEditable === true;
    if (!isTextControl && !isEditable) return;

    const sensitive = isSensitiveElement(raw) || isSensitiveElement(target);
    const described = describeRichTarget(target, framePath);
    const key = described.selector || JSON.stringify(described);
    const parameter = nextParam(key, "input");
    const fieldLabel = described.name || described.placeholder || described.label || "输入框";

    const rawValue = isTextControl
      ? String(control.value ?? "")
      : String((target as HTMLElement).innerText ?? target.textContent ?? "");
    const valueSensitive = sensitive || isSensitiveSampleValue(rawValue);
    const safeSample = valueSensitive ? undefined : sanitizedLabel(rawValue, 80) || undefined;

    const step: Omit<SkillRecordingStep, "id" | "at"> = {
      action: "input",
      target: described,
      parameter,
      isParameter: true,
      ...(valueSensitive ? { sensitive: true } : {}),
      ...(safeSample ? { sampleValue: safeSample } : {}),
      instruction: valueSensitive ? `在“${fieldLabel}”输入敏感参数` : `在“${fieldLabel}”输入内容`,
    };
    const coalesceKey = `input:${key}`;

    // If switching to a different input field, flush the previous field immediately.
    if (pendingInput && pendingInput.coalesceKey !== coalesceKey) {
      flushPendingInput();
    } else if (pendingInput) {
      clearTimeout(pendingInput.timer);
    }

    // For `change` events (blur/commit), deduplicate identical value already emitted right before blur/Enter.
    if (event.type === "change" || event.type === "compositionend") {
      const prevCommitted = lastCommittedInput.get(coalesceKey);
      if (
        event.type === "change" &&
        prevCommitted &&
        prevCommitted.value === rawValue &&
        Date.now() - prevCommitted.at < 4_000
      ) {
        pendingInput = null;
        return;
      }
      pendingInput = null;
      lastCommittedInput.set(coalesceKey, { value: rawValue, at: Date.now() });
      emitCapture(step, target, coalesceKey);
      return;
    }

    const timer = setTimeout(() => {
      if (pendingInput?.coalesceKey === coalesceKey) {
        lastCommittedInput.set(coalesceKey, { value: rawValue, at: Date.now() });
        flushPendingInput();
      }
    }, 260);
    pendingInput = { step, element: target, coalesceKey, timer };
  };

  const onChange = (event: Event) => {
    if (!active || !event.isTrusted) return;
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw)) return;

    // Hidden `<input type="file">` triggered by clicking a custom styled upload button
    // may not match visible interactive heuristics; always capture it directly.
    if (
      raw.tagName === "INPUT" &&
      ((raw as HTMLInputElement).type ?? "").toLowerCase() === "file"
    ) {
      const described = describeRichTarget(raw, framePath);
      const inheritedLabel =
        lastClickLabel && Date.now() - lastClickAt < 10_000 ? lastClickLabel : "";
      const fieldLabel =
        described.name || described.label || described.placeholder || inheritedLabel || "上传文件";
      emitCapture(
        {
          action: "upload",
          target: described,
          parameter: "attachment",
          isParameter: true,
          instruction: `在“${fieldLabel}”上传文件`,
        },
        raw,
      );
      return;
    }

    const target = findMeaningfulTarget(raw, window);
    if (!target) return;

    const control = target as HTMLInputElement;
    const type = (control.type ?? "").toLowerCase();
    const described = describeRichTarget(target, framePath);
    const fieldLabel = described.name || described.label || described.placeholder || "控件";

    if (type === "file") {
      emitCapture(
        {
          action: "upload",
          target: described,
          parameter: "attachment",
          isParameter: true,
          instruction: `在“${fieldLabel}”上传文件`,
        },
        target,
      );
      return;
    }

    if (type === "checkbox" || type === "radio") {
      emitCapture(
        {
          action: "check",
          target: described,
          state: control.checked,
          instruction: `${control.checked ? "选中" : "取消选中"}“${fieldLabel}”`,
        },
        target,
      );
      return;
    }

    if (target.tagName === "SELECT") {
      const select = target as HTMLSelectElement;
      const selectedText = sanitizedLabel(
        select.selectedOptions?.[0]?.textContent || select.value || "",
        80,
      );
      const sensitive = isSensitiveElement(target) || isSensitiveSampleValue(selectedText);
      const key = described.selector || JSON.stringify(described);
      const parameter = nextParam(key, "choice");
      emitCapture(
        {
          action: "select",
          target: described,
          parameter,
          isParameter: sensitive,
          ...(sensitive ? { sensitive: true } : {}),
          ...(!sensitive && selectedText ? { sampleValue: selectedText } : {}),
          instruction:
            !sensitive && selectedText
              ? `在“${fieldLabel}”选择“${selectedText}”`
              : `在“${fieldLabel}”选择选项`,
        },
        target,
        `select:${key}`,
      );
      return;
    }

    onInput(event);
  };

  const onKeyDown = (event: Event) => {
    if (!active || !event.isTrusted || composing) return;
    const keyboard = event as KeyboardEvent;
    const isCommandK = (keyboard.ctrlKey || keyboard.metaKey) && keyboard.key.toLowerCase() === "k";
    const isSubmitShortcut = (keyboard.ctrlKey || keyboard.metaKey) && keyboard.key === "Enter";
    if (keyboard.key !== "Enter" && keyboard.key !== "Escape" && !isCommandK) return;
    flushPendingInput();
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw)) return;
    // Do not record Enter inside multi-line textarea (normal newline) unless Ctrl/Meta pressed.
    if (keyboard.key === "Enter" && raw.tagName === "TEXTAREA" && !isSubmitShortcut) {
      return;
    }
    const target = findMeaningfulTarget(raw, window) ?? raw;
    const described = describeRichTarget(target, framePath);
    const label =
      described.name || described.placeholder || described.label || described.tag || "页面";
    const keyLabel = isCommandK ? "Cmd/Ctrl+K" : isSubmitShortcut ? "Cmd/Ctrl+Enter" : keyboard.key;
    emitCapture(
      {
        action: "keypress",
        key: keyLabel,
        target: described,
        instruction: isCommandK
          ? "按 Cmd/Ctrl+K 打开命令/搜索面板"
          : isSubmitShortcut
            ? `在“${label}”按 Cmd/Ctrl+Enter 提交`
            : keyboard.key === "Enter"
              ? `在“${label}”按回车确认`
              : `按 Escape 关闭/取消`,
      },
      target,
    );
  };

  const onPaste = (event: Event) => {
    if (!active || !event.isTrusted) return;
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw)) return;
    // Wait a tick for the pasted text to land in the input / contenteditable editor.
    setTimeout(() => {
      if (!active || !raw.isConnected) return;
      onInput({
        type: "input",
        target: raw,
        isTrusted: true,
        composedPath: () => [raw],
      } as unknown as Event);
    }, 80);
  };

  const onHistoryChange = () => {
    schedulePageContextIfUrlChanged(260);
  };

  const start = () => {
    if (active) return;
    active = true;
    composing = false;
    dragSession = null;
    hoverCandidates.length = 0;
    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("dblclick", onDblClick, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("change", onChange, true);
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("copy", onCopy, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("compositionstart", onCompositionStart, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("popstate", onHistoryChange);
    window.addEventListener("hashchange", onHistoryChange);
    if (typeof MutationObserver !== "undefined" && document.body) {
      mutationObserver = new MutationObserver(handleMutations);
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-expanded", "data-state", "hidden", "class", "style"],
      });
    }
    lastContextUrl = sanitizeSkillRecordingUrl(window.location?.href ?? "");
    onPageContext?.(samplePageContext(document, window));
  };

  const stop = () => {
    if (!active) return;
    flushPendingScroll();
    flushPendingInput();
    if (contextSampleTimer) {
      clearTimeout(contextSampleTimer);
      contextSampleTimer = null;
    }
    if (postClickUrlTimer) {
      clearTimeout(postClickUrlTimer);
      postClickUrlTimer = null;
    }
    active = false;
    composing = false;
    dragSession = null;
    hoverCandidates.length = 0;
    mutationObserver?.disconnect();
    mutationObserver = null;
    document.removeEventListener("pointerover", onPointerOver, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("dblclick", onDblClick, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("paste", onPaste, true);
    document.removeEventListener("copy", onCopy, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("compositionstart", onCompositionStart, true);
    document.removeEventListener("compositionend", onCompositionEnd, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("popstate", onHistoryChange);
    window.removeEventListener("hashchange", onHistoryChange);
  };

  return {
    start,
    stop,
    isActive: () => active,
    dispose: stop,
  };
}
