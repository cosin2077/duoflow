import type { PageSnapshot, SnapshotNode } from "../features/page-control/types";
import { fieldValue, isSensitiveField } from "./redaction";

export const MAX_PAGE_SNAPSHOT_NODES = 250;
export const MAX_PAGE_SNAPSHOT_BYTES = 64 * 1024;
const MAX_PAGE_SNAPSHOT_SCAN_NODES = 20_000;
const MAX_PAGE_SNAPSHOT_SCAN_MS = 4_000;
const MAX_OUTLINE_CHARS = 11_000;
const MAX_OUTLINE_SCAN_NODES = 12_000;
const MAX_OUTLINE_SCAN_MS = 1_200;
const MAX_OUTLINE_STYLE_CHECKS = 40;
const MAX_PRIORITY_DIALOG_NODES = 60;
const MAX_PRIORITY_FORM_CONTROL_NODES = 100;
const MAX_OPEN_SHADOW_DEPTH = 64;
const MODAL_DIALOG_CONTAINER_SELECTOR = "[role='alertdialog'], [aria-modal='true']";
const DIALOG_CONTAINER_SELECTOR =
  "dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true']";
const PRIORITY_CONTROL_ROLES = new Set([
  "button",
  "textbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "searchbox",
  "slider",
  "spinbutton",
  "tab",
]);
const MAX_SNAPSHOT_VALUE_CHARS = 512;
const MAX_SNAPSHOT_NAME_CHARS = 240;
const MAX_SNAPSHOT_ERROR_CHARS = 200;
const MAX_SNAPSHOT_ALERTS = 5;
const MAX_ALERT_RAW_TEXT_CHARS = 600;
const MAX_SNAPSHOT_ROLE_CHARS = 64;
const MAX_SNAPSHOT_URL_CHARS = 2_000;
const MAX_SNAPSHOT_TITLE_CHARS = 240;
const ALERT_NOTICE_SELECTOR =
  "[role='alert'], [role='status'], [aria-live='assertive'], [aria-live='polite']";
const textEncoder = new TextEncoder();

const ACTIONABLE_SELECTOR = [
  "a[href]",
  "button",
  "input:not([type='hidden'])",
  "textarea",
  "select",
  "summary",
  "details",
  "label",
  "iframe",
  "[contenteditable]:not([contenteditable='false'])",
  "[onclick]",
  "[tabindex]",
  "[aria-haspopup]",
  "[role='button']",
  "[role='link']",
  "[role='textbox']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='combobox']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='option']",
  "[role='searchbox']",
  "[role='slider']",
  "[role='tab']",
  "[role='switch']",
  "[aria-selected]",
  "[data-selectable]",
  "[data-choice-selectable]",
  "li[data-value]",
  "[role='listbox'] > *",
  "[role='listbox'] [data-value]",
  "[role='menu'] [data-value]",
].join(",");

function implicitRole(element: Element): string {
  const tag = element.tagName;
  if (tag === "A") return "link";
  if (tag === "BUTTON" || tag === "SUMMARY") return "button";
  if (tag === "IFRAME") return "iframe";
  if (tag === "TEXTAREA") return "textbox";
  if (tag === "SELECT") {
    const select = element as HTMLSelectElement;
    return select.multiple || select.size > 1 ? "listbox" : "combobox";
  }
  if (tag === "DETAILS") return "group";
  if (tag === "LABEL") return "label";
  if (tag === "INPUT") {
    const type = (element.getAttribute("type") || "text").toLowerCase();
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (["button", "submit", "reset", "image", "file"].includes(type)) return "button";
    if (type === "range") return "slider";
    if (type === "search") return "searchbox";
    if (type === "number") return "spinbutton";
    return "textbox";
  }
  if (
    element.hasAttribute("contenteditable") &&
    element.getAttribute("contenteditable") !== "false"
  ) {
    return "textbox";
  }
  if (
    element.hasAttribute("data-selectable") ||
    element.hasAttribute("data-choice-selectable") ||
    element.hasAttribute("aria-selected") ||
    (tag === "LI" && element.hasAttribute("data-value")) ||
    (element.hasAttribute("data-value") &&
      element.closest("[role='listbox'], [role='menu']") !== null) ||
    element.parentElement?.getAttribute("role") === "listbox"
  ) {
    return "option";
  }
  if (isCompactIconGeometry(element)) {
    return "button";
  }
  return "interactive";
}

function isAncestorHidden(element: Element, cache?: WeakMap<Element, boolean>): boolean {
  const visited: Element[] = [];
  for (let current: Element | null = element; current; ) {
    const cached = cache?.get(current);
    if (cached !== undefined) {
      for (const node of visited) cache?.set(node, cached);
      return cached;
    }
    visited.push(current);
    if (
      current.hasAttribute("data-duoflow-root") ||
      current.hasAttribute("data-duoflow-owned") ||
      current.hasAttribute("hidden") ||
      current.getAttribute("aria-hidden") === "true" ||
      current.hasAttribute("inert")
    ) {
      for (const node of visited) cache?.set(node, true);
      return true;
    }
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.visibility === "collapse" ||
      style?.opacity === "0"
    ) {
      for (const node of visited) cache?.set(node, true);
      return true;
    }
    const root = current.getRootNode();
    current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  for (const node of visited) cache?.set(node, false);
  return false;
}

function isHidden(element: Element, ancestorCache?: WeakMap<Element, boolean>): boolean {
  if (isAncestorHidden(element, ancestorCache)) return true;
  if (element.getClientRects().length > 0) {
    const bounds = element.getBoundingClientRect();
    if (bounds.width < 2 && bounds.height < 2) return true;
  }
  return false;
}

const REAL_ACTIONABLE_TRIGGER_SELECTOR = [
  "a[href]",
  "button",
  "input:not([type='hidden'])",
  "textarea",
  "select",
  "[role='combobox']",
  "[role='listbox']",
  "[role='button']",
  "[aria-haspopup]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");
const CUSTOM_SELECT_PROXY_SELECTOR =
  "input, [data-value], [data-selectable], [data-choice-selectable], [role='listbox'], [role='option']";
const BROAD_CONTAINER_TAGS = new Set([
  "HTML",
  "BODY",
  "MAIN",
  "FORM",
  "SECTION",
  "ARTICLE",
  "NAV",
  "HEADER",
  "FOOTER",
  "TABLE",
  "TBODY",
  "TR",
  "UL",
  "OL",
  "FIELDSET",
]);

function normalizedElementText(element: Element): string {
  const raw =
    element instanceof HTMLElement
      ? element.innerText || element.textContent || ""
      : (element.textContent ?? "");
  return raw.replace(/\s+/gu, " ").trim();
}

/**
 * Custom dropdown libraries (Selectize, Choices.js, Tom Select, Chosen, etc.) often hide the
 * native `<select>` (`display: none`) and render a plain visible `<div>` trigger with no
 * `role="combobox"` or `tabindex` (and an off-screen/opacity-0 proxy `<input>`).
 * Recall that visible replacement trigger when no semantic actionable control is already visible.
 */
function findCustomSelectTrigger(
  select: HTMLSelectElement,
  ancestorCache: WeakMap<Element, boolean>,
): Element | undefined {
  if (select.disabled || select.matches(":disabled")) return undefined;
  const root = select.getRootNode();
  const parent = select.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  if (!parent || isAncestorHidden(parent, ancestorCache)) return undefined;

  const next = select.nextElementSibling;
  let container: Element | null = null;
  if (next && !isHidden(next, ancestorCache)) {
    container = next;
  } else if (
    select.parentElement &&
    select.parentElement.children.length <= 4 &&
    !BROAD_CONTAINER_TAGS.has(select.parentElement.tagName) &&
    !isHidden(select.parentElement, ancestorCache)
  ) {
    container = select.parentElement;
  }
  if (!container) return undefined;

  // If the replacement widget already exposes a visible semantic control, let normal collection handle it.
  if (
    container.matches(REAL_ACTIONABLE_TRIGGER_SELECTOR) ||
    [...container.querySelectorAll(REAL_ACTIONABLE_TRIGGER_SELECTOR)].some(
      (desc) => desc !== select && !isHidden(desc, ancestorCache),
    )
  ) {
    return undefined;
  }

  // Require a library-agnostic structural or value signal so unrelated sibling text blocks are never matched.
  const hasProxyMarker = container.querySelector(CUSTOM_SELECT_PROXY_SELECTOR) !== null;
  const selectedText = (select.selectedOptions[0]?.text ?? select.options[0]?.text ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  const containerText = normalizedElementText(container);
  const matchesOptionText =
    selectedText.length > 0 &&
    containerText.length > 0 &&
    containerText.length <= MAX_SNAPSHOT_NAME_CHARS &&
    containerText.includes(selectedText);
  if (!hasProxyMarker && !matchesOptionText) return undefined;

  let trigger: Element = container;
  for (let depth = 0; depth < 2; depth += 1) {
    if (trigger.querySelector(":scope > input, :scope > [data-value]")) break;
    const visibleChildren = [...trigger.children].filter(
      (child) => child !== select && !isHidden(child, ancestorCache),
    );
    if (visibleChildren.length !== 1) break;
    const onlyChild = visibleChildren[0];
    if (!onlyChild || onlyChild.tagName === "OPTION") break;
    trigger = onlyChild;
  }
  return isHidden(trigger, ancestorCache) ? undefined : trigger;
}

function isHiddenFileUploadInput(
  element: Element,
  ancestorCache?: WeakMap<Element, boolean>,
): boolean {
  if (!(element instanceof HTMLInputElement) || element.type.toLowerCase() !== "file") {
    return false;
  }
  if (element.disabled || element.matches(":disabled")) return false;
  for (let current: Element | null = element; current; ) {
    if (
      current.hasAttribute("data-duoflow-root") ||
      current.hasAttribute("data-duoflow-owned") ||
      current.hasAttribute("inert")
    ) {
      return false;
    }
    const root = current.getRootNode();
    current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  // Always require the parent/ancestor container to be visible first so a file input
  // inside a closed/display:none modal cannot be recalled by an external visible <label>.
  const root = element.getRootNode();
  const parent = element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  return parent !== null && !isAncestorHidden(parent, ancestorCache);
}

/**
 * Custom-styled checkboxes and radios (e.g., React TodoMVC `.toggle`) commonly set
 * `opacity: 0` on the native `<input>` while keeping a real interactive hit-box
 * (`pointer-events !== "none"` and bounding box `>= 6x6`) layered over custom visuals.
 */
function isOpacityZeroInteractiveToggle(
  element: Element,
  ancestorCache?: WeakMap<Element, boolean>,
): boolean {
  if (
    !(element instanceof HTMLInputElement) ||
    (element.type !== "checkbox" && element.type !== "radio")
  ) {
    return false;
  }
  if (
    element.hasAttribute("data-duoflow-root") ||
    element.hasAttribute("data-duoflow-owned") ||
    element.hasAttribute("hidden") ||
    element.getAttribute("aria-hidden") === "true" ||
    element.hasAttribute("inert")
  ) {
    return false;
  }
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (
    !style ||
    style.opacity !== "0" ||
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.visibility === "collapse" ||
    style.pointerEvents === "none"
  ) {
    return false;
  }
  const root = element.getRootNode();
  const parent = element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  if (!parent || isAncestorHidden(parent, ancestorCache)) return false;
  const bounds = element.getBoundingClientRect();
  return bounds.width >= 6 && bounds.height >= 6;
}

function findSiblingToggleLabelText(input: HTMLInputElement): string {
  if (input.type !== "checkbox" && input.type !== "radio") return "";
  const isUsableSiblingLabel = (el: Element | null): el is HTMLLabelElement => {
    if (!(el instanceof HTMLLabelElement)) return false;
    if (el.htmlFor && el.htmlFor !== input.id) return false;
    if (el.control && el.control !== input) return false;
    if (isHidden(el)) return false;
    return true;
  };
  let label: HTMLLabelElement | null = null;
  if (isUsableSiblingLabel(input.nextElementSibling)) {
    label = input.nextElementSibling;
  } else if (isUsableSiblingLabel(input.previousElementSibling)) {
    label = input.previousElementSibling;
  } else if (input.parentElement) {
    const togglesInParent = input.parentElement.querySelectorAll(
      'input[type="checkbox"], input[type="radio"]',
    );
    if (togglesInParent.length === 1) {
      for (const child of input.parentElement.children) {
        if (isUsableSiblingLabel(child)) {
          label = child;
          break;
        }
      }
    }
  }
  return label ? normalizedElementText(label) : "";
}

function isNativeModalDialog(element: Element): boolean {
  if (element.tagName !== "DIALOG" || !element.hasAttribute("open")) return false;
  try {
    return element.matches(":modal");
  } catch {
    return false;
  }
}

function activeDialogPriority(
  element: Element,
  ancestorCache?: WeakMap<Element, boolean>,
): 0 | 1 | 2 {
  let matchedNonModal = false;
  for (let current: Element | null = element; current; ) {
    if (current.matches(DIALOG_CONTAINER_SELECTOR) && !isHidden(current, ancestorCache)) {
      if (current.matches(MODAL_DIALOG_CONTAINER_SELECTOR) || isNativeModalDialog(current)) {
        return 0;
      }
      matchedNonModal = true;
    }
    const root = current.getRootNode();
    current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return matchedNonModal ? 1 : 2;
}

function isPriorityFormControl(element: Element): boolean {
  const tag = element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") {
    return true;
  }
  if (
    element.hasAttribute("contenteditable") &&
    element.getAttribute("contenteditable") !== "false"
  ) {
    return true;
  }
  const explicitRole = element.getAttribute("role")?.trim().split(/\s+/u)[0];
  return explicitRole !== undefined && PRIORITY_CONTROL_ROLES.has(explicitRole);
}

function elementPlaceholder(element: Element, sensitive: boolean): string {
  if (sensitive) return "";
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return (element.placeholder || "").trim().slice(0, 120);
  }
  return (
    element.getAttribute("data-placeholder") ||
    element.getAttribute("aria-placeholder") ||
    ""
  )
    .trim()
    .slice(0, 120);
}

function accessibleName(element: Element): string {
  const sensitive = isSensitiveField(element);
  const root = element.getRootNode();
  const getLabelText = (id: string): string => {
    const target =
      root instanceof ShadowRoot
        ? root.getElementById(id)
        : element.ownerDocument.getElementById(id);
    return target?.textContent ?? "";
  };
  const labelledBy = element
    .getAttribute("aria-labelledby")
    ?.split(/\s+/u)
    .map(getLabelText)
    .filter(Boolean)
    .join(" ");
  const labels =
    "labels" in element
      ? [...((element as HTMLInputElement).labels ?? [])]
          .map((label) => label.innerText || label.textContent || "")
          .filter(Boolean)
          .join(" ")
      : "";
  const input = element instanceof HTMLInputElement ? element : undefined;
  const placeholder = elementPlaceholder(element, sensitive);
  const textContent = isSensitiveField(element)
    ? ""
    : "innerText" in element
      ? String(element.innerText ?? "")
      : (element.textContent ?? "");
  const baseName = (
    labelledBy ||
    element.getAttribute("aria-label") ||
    element.getAttribute("alt") ||
    (sensitive ? "" : element.getAttribute("title")) ||
    labels ||
    (input
      ? placeholder ||
        input.name ||
        (["button", "submit", "reset", "image"].includes(input.type) ? input.value : "")
      : element instanceof HTMLTextAreaElement
        ? placeholder || element.name
        : element instanceof HTMLSelectElement
          ? element.name
          : placeholder) ||
    textContent ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  if (input && (input.type === "checkbox" || input.type === "radio") && !labels) {
    const siblingText = findSiblingToggleLabelText(input);
    if (siblingText) {
      if (!baseName) {
        return siblingText.slice(0, MAX_SNAPSHOT_NAME_CHARS);
      }
      if (!baseName.toLowerCase().includes(siblingText.toLowerCase())) {
        return `${baseName} ${siblingText}`.slice(0, MAX_SNAPSHOT_NAME_CHARS);
      }
    }
  }
  if (!baseName && isCompactIconGeometry(element)) {
    return inferUnsemanticIconLabel(element).slice(0, MAX_SNAPSHOT_NAME_CHARS);
  }
  return (baseName || element.tagName.toLowerCase()).slice(0, MAX_SNAPSHOT_NAME_CHARS);
}

function elementErrorMessage(
  element: Element,
  invalid: boolean,
  ancestorCache?: WeakMap<Element, boolean>,
): string | undefined {
  const rawIds = [
    element.getAttribute("aria-errormessage"),
    ...(invalid ? [element.getAttribute("aria-describedby")] : []),
  ]
    .filter((value): value is string => Boolean(value))
    .flatMap((value) => value.trim().split(/\s+/u))
    .filter(Boolean);
  if (rawIds.length === 0) return undefined;
  const root = element.getRootNode();
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const id of rawIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const target =
      root instanceof ShadowRoot
        ? root.getElementById(id)
        : element.ownerDocument.getElementById(id);
    if (!target || isHidden(target, ancestorCache)) continue;
    const text = (target.innerText || target.textContent || "").replace(/\s+/gu, " ").trim();
    if (text) parts.push(text);
  }
  if (parts.length === 0) return undefined;
  return parts.join(" ").slice(0, MAX_SNAPSHOT_ERROR_CHARS);
}

function collectVisibleAlerts(
  document: Document,
  options: DomSnapshotOptions,
  ancestorCache: WeakMap<Element, boolean>,
): string[] {
  let roots: Array<Document | Element> = [document];
  if (options.selector) {
    try {
      const matched = [...document.querySelectorAll(options.selector)];
      if (matched.length === 0) return [];
      roots = matched;
    } catch {
      return [];
    }
  }
  const view = document.defaultView;
  const alerts: string[] = [];
  const seenText = new Set<string>();
  const visited = new Set<Element>();
  for (const root of roots) {
    const candidates: Element[] = [];
    if (root.nodeType === 1 && (root as Element).matches(ALERT_NOTICE_SELECTOR)) {
      candidates.push(root as Element);
    }
    candidates.push(...root.querySelectorAll(ALERT_NOTICE_SELECTOR));
    for (const el of candidates) {
      if (alerts.length >= MAX_SNAPSHOT_ALERTS) return alerts;
      if (visited.has(el)) continue;
      visited.add(el);
      if (isHidden(el, ancestorCache)) continue;
      if (options.viewportOnly && !isInViewport(el, view)) continue;
      const raw = (
        (el instanceof HTMLElement
          ? el.innerText || el.textContent || ""
          : (el.textContent ?? "")) ||
        el.getAttribute("aria-label") ||
        ""
      )
        .replace(/\s+/gu, " ")
        .trim();
      if (!raw || raw.length > MAX_ALERT_RAW_TEXT_CHARS) continue;
      const text = raw.slice(0, MAX_SNAPSHOT_ERROR_CHARS);
      if (seenText.has(text)) continue;
      seenText.add(text);
      alerts.push(text);
    }
  }
  return alerts;
}

export interface DomSnapshotOptions {
  viewportOnly?: boolean;
  selector?: string;
  /** Elements present in the previous snapshot on the same URL, used to mark newly appeared controls with `*`. */
  previousElements?: ReadonlySet<Element>;
}

export interface ElementFingerprint {
  tag: string;
  role: string;
  name: string;
  type: string;
  placeholder: string;
  testId: string;
  ariaLabel: string;
  sensitive: boolean;
}

export function elementFingerprint(element: Element): ElementFingerprint {
  const sensitive = isSensitiveField(element);
  const role = (
    element.getAttribute("role")?.trim().split(/\s+/u)[0] || implicitRole(element)
  ).slice(0, MAX_SNAPSHOT_ROLE_CHARS);
  const type =
    element instanceof HTMLInputElement || element instanceof HTMLButtonElement
      ? (element.type || "").toLowerCase()
      : "";
  const placeholder = elementPlaceholder(element, sensitive);
  return {
    tag: element.tagName.toLowerCase(),
    role,
    name: accessibleName(element),
    type,
    placeholder,
    testId: (element.getAttribute("data-testid") || "").trim().slice(0, 120),
    ariaLabel: (element.getAttribute("aria-label") || "").trim().slice(0, 120),
    sensitive,
  };
}

export function fingerprintsMatch(left: ElementFingerprint, right: ElementFingerprint): boolean {
  return (
    left.tag === right.tag &&
    left.role === right.role &&
    left.name === right.name &&
    left.type === right.type &&
    left.placeholder === right.placeholder &&
    left.testId === right.testId &&
    left.ariaLabel === right.ariaLabel &&
    left.sensitive === right.sensitive
  );
}

export function findUniqueReboundElement(
  document: Document,
  target: ElementFingerprint,
): Element | undefined {
  // Never auto-rebind sensitive fields (passwords, OTP, payment inputs)
  if (target.sensitive) return undefined;
  // Require at least one semantic anchor beyond bare tag/role to avoid ambiguous rebinds
  if (!target.name && !target.testId && !target.ariaLabel && !target.placeholder) return undefined;
  const { elements } = collectBoundedElements(document);
  let matched: Element | undefined;
  for (const candidate of elements) {
    if (fingerprintsMatch(elementFingerprint(candidate), target)) {
      if (matched !== undefined) return undefined; // Ambiguous (>= 2 matches) -> refuse rebind
      matched = candidate;
    }
  }
  return matched;
}

function isInViewport(element: Element, view: Window | null): boolean {
  if (!view?.innerWidth || !view.innerHeight) return true;
  if (element.getClientRects().length === 0) return false;
  const rawRect = element.getBoundingClientRect();
  let offsetX = 0;
  let offsetY = 0;
  try {
    let curWin: Window | null = element.ownerDocument.defaultView;
    let depth = 0;
    while (curWin && curWin !== view && curWin.frameElement && depth < 4) {
      const fRect = curWin.frameElement.getBoundingClientRect();
      offsetX += fRect.left;
      offsetY += fRect.top;
      curWin = curWin.frameElement.ownerDocument.defaultView;
      depth += 1;
    }
  } catch {
    /* Cross-origin frame boundary */
  }
  const top = rawRect.top + offsetY;
  const bottom = rawRect.bottom + offsetY;
  const left = rawRect.left + offsetX;
  const right = rawRect.right + offsetX;
  // Require strict positive overlap with the visible viewport so rows that have already
  // scrolled off the top (bottom <= 0) never pollute viewportOnly post-scroll snapshots.
  return bottom > 2 && top < view.innerHeight - 2 && right > 2 && left < view.innerWidth - 2;
}

const UNSEMANTIC_ICON_TAGS = new Set(["DIV", "SPAN", "I", "SVG", "LI"]);
const CLOSE_ICON_TEXT_RE = /^[×✕✖╳]$/u;
const CLOSE_ICON_HINT_RE =
  /\b(close|dismiss|cancel|cross|modal-close|popup-close|dialog-close)\b|close-?x|dy-account-close/iu;

function iconHintTokens(element: Element): string {
  const parts: string[] = [];
  const push = (value: string | null | undefined) => {
    if (value && value.trim()) parts.push(value.trim());
  };
  push(element.id);
  push(typeof element.className === "string" ? element.className : element.getAttribute("class"));
  push(element.getAttribute("data-testid"));
  push(element.getAttribute("data-id"));
  push(element.getAttribute("data-action"));
  push(element.getAttribute("data-icon"));
  push(element.getAttribute("data-e2e"));
  return parts.join(" ");
}

function isCrossSvgIcon(element: Element): boolean {
  const svg = element.tagName.toUpperCase() === "SVG" ? element : element.querySelector("svg");
  if (!svg) return false;
  const lines = svg.querySelectorAll("line");
  if (lines.length === 2) {
    const l1 = lines[0]!;
    const l2 = lines[1]!;
    const dx1 = Number(l1.getAttribute("x2")) - Number(l1.getAttribute("x1"));
    const dy1 = Number(l1.getAttribute("y2")) - Number(l1.getAttribute("y1"));
    const dx2 = Number(l2.getAttribute("x2")) - Number(l2.getAttribute("x1"));
    const dy2 = Number(l2.getAttribute("y2")) - Number(l2.getAttribute("y1"));
    if (
      Number.isFinite(dx1) &&
      Number.isFinite(dy1) &&
      Number.isFinite(dx2) &&
      Number.isFinite(dy2) &&
      Math.abs(dx1) >= 4 &&
      Math.abs(dy1) >= 4 &&
      Math.abs(dx2) >= 4 &&
      Math.abs(dy2) >= 4 &&
      dx1 * dy1 * (dx2 * dy2) < 0
    ) {
      return true;
    }
  }
  return false;
}

function isTopRightModalIcon(element: Element): boolean {
  if (!isCompactIconGeometry(element)) return false;
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const vw = view.innerWidth || 0;
  const vh = view.innerHeight || 0;
  if (vw < 300 || vh < 300) return false;
  const rect = element.getBoundingClientRect();
  for (
    let cur = element.parentElement, depth = 0;
    cur && depth < 6 && cur !== element.ownerDocument.body;
    cur = cur.parentElement, depth += 1
  ) {
    const cr = cur.getBoundingClientRect();
    if (cr.width < 260 || cr.height < 160) continue;
    // Must be a centered card/modal (not full-width topbar)
    if (cr.width > vw * 0.92 || cr.top < 24) continue;
    const nearTop = rect.top - cr.top >= -4 && rect.top - cr.top <= 48;
    const nearRight = cr.right - rect.right >= -4 && cr.right - rect.right <= 48;
    if (nearTop && nearRight) {
      return true;
    }
  }
  return false;
}

export function isCloseIconControl(element: Element): boolean {
  const label = (element.getAttribute("aria-label") || element.getAttribute("title") || "").trim();
  if (/关闭|close|dismiss/iu.test(label)) return true;
  const text = (element.textContent ?? "").replace(/\s+/gu, "").trim();
  if (CLOSE_ICON_TEXT_RE.test(text)) return true;
  const hints = iconHintTokens(element);
  if (CLOSE_ICON_HINT_RE.test(hints)) return true;
  if (isCrossSvgIcon(element)) return true;
  return isTopRightModalIcon(element);
}

function inferUnsemanticIconLabel(element: Element): string {
  if (isCloseIconControl(element)) return "关闭图标 (close)";
  const semanticId =
    element.getAttribute("data-id") ||
    element.getAttribute("data-icon") ||
    element.getAttribute("data-action") ||
    element.getAttribute("data-testid") ||
    element.getAttribute("data-e2e") ||
    "";
  const cleanId = semanticId.trim().slice(0, 48);
  if (cleanId) return `图标按钮 (${cleanId})`;
  return "图标按钮";
}

function isCompactIconGeometry(element: Element): boolean {
  if (!UNSEMANTIC_ICON_TAGS.has(element.tagName.toUpperCase())) return false;
  if (element.getClientRects().length === 0) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 12 || rect.height < 12 || rect.width > 64 || rect.height > 64) return false;
  if (rect.width * rect.height > 4096) return false;
  const text = (element.textContent ?? "").replace(/\s+/gu, "").trim();
  if (text.length > 2) return false;
  const isSvgSelf = element.tagName.toUpperCase() === "SVG";
  const hasSvgChild = !isSvgSelf && element.querySelector("svg") !== null;
  const hasCloseGlyph = text.length === 1 && CLOSE_ICON_TEXT_RE.test(text);
  if (!isSvgSelf && !hasSvgChild && !hasCloseGlyph) return false;
  if (!isSvgSelf && element.querySelector(REAL_ACTIONABLE_TRIGGER_SELECTOR) !== null) return false;
  return true;
}

/**
 * Recalls visible, unsemantic icon-only controls (`<div style="cursor:pointer"><svg/></div>`
 * such as modal close `×` buttons or compact toolbar SVG icons) that lack native button/role
 * markup and would otherwise be invisible to `page_snapshot`.
 */
function isUnsemanticInteractiveIcon(
  element: Element,
  ancestorCache: WeakMap<Element, boolean>,
  view: Window | null,
): boolean {
  if (!view || !isCompactIconGeometry(element)) return false;
  if (isHidden(element, ancestorCache)) return false;
  const style = view.getComputedStyle(element);
  if (style.cursor !== "pointer" || style.pointerEvents === "none") return false;
  // Deduplicate: skip if an immediate compact ancestor is already actionable or itself a pointer icon wrapper.
  for (
    let parent = element.parentElement, depth = 0;
    parent && depth < 2;
    parent = parent.parentElement, depth += 1
  ) {
    if (parent.matches(ACTIONABLE_SELECTOR)) {
      const prect = parent.getBoundingClientRect();
      if (prect.width <= 96 && prect.height <= 96) return false;
    }
    if (isCompactIconGeometry(parent)) {
      const pstyle = view.getComputedStyle(parent);
      if (pstyle.cursor === "pointer" && pstyle.pointerEvents !== "none") return false;
    }
  }
  return true;
}

/**
 * Recalls visible, unsemantic clickable short-text tabs/pills (`<span style="cursor:pointer">综合</span>`,
 * Vue/React `vui_tabs` / sort chips) that lack native button/role markup.
 */
function isUnsemanticPointerTextTab(
  element: Element,
  ancestorCache: WeakMap<Element, boolean>,
  view: Window | null,
): boolean {
  if (!view) return false;
  const tag = element.tagName.toUpperCase();
  if (tag !== "SPAN" && tag !== "DIV" && tag !== "LI") return false;
  if (element.childElementCount > 3) return false;
  if (element.querySelector(REAL_ACTIONABLE_TRIGGER_SELECTOR) !== null) return false;
  const text = (element.textContent ?? "").replace(/\s+/gu, " ").trim();
  if (text.length < 1 || text.length > 24) return false;
  if (element.getClientRects().length === 0) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 18 || rect.height < 16 || rect.width > 220 || rect.height > 52) return false;
  if (isHidden(element, ancestorCache)) return false;
  const elView = element.ownerDocument.defaultView ?? view;
  const style = elView.getComputedStyle(element);
  if (style.cursor !== "pointer" || style.pointerEvents === "none") return false;
  // Require direct or non-inherited pointer styling (avoid indexing every child span inside a pointer card)
  const parent = element.parentElement;
  if (parent) {
    if (parent.matches(ACTIONABLE_SELECTOR)) return false;
    const pStyle = elView.getComputedStyle(parent);
    if (pStyle.cursor === "pointer") {
      // Allow if parent is a broad container (tab bar / list) rather than a compact single button wrapper
      const pRect = parent.getBoundingClientRect();
      if (pRect.width <= 240 && pRect.height <= 60) return false;
    }
  }
  return true;
}

function isActionableCandidate(
  element: Element,
  ancestorHiddenCache: WeakMap<Element, boolean>,
  options: DomSnapshotOptions,
  view: Window | null,
): boolean {
  if (!element.matches(ACTIONABLE_SELECTOR)) {
    if (
      !isUnsemanticInteractiveIcon(element, ancestorHiddenCache, view) &&
      !isUnsemanticPointerTextTab(element, ancestorHiddenCache, view)
    ) {
      return false;
    }
    return !options.viewportOnly || isInViewport(element, view);
  }
  if (isHidden(element, ancestorHiddenCache)) {
    if (isOpacityZeroInteractiveToggle(element, ancestorHiddenCache)) {
      return !options.viewportOnly || isInViewport(element, view);
    }
    if (!isHiddenFileUploadInput(element, ancestorHiddenCache)) return false;
    if (!options.viewportOnly) return true;
    const input = element as HTMLInputElement;
    const labels = input.labels ? [...input.labels] : [];
    if (
      labels.some((label) => !isHidden(label, ancestorHiddenCache) && isInViewport(label, view))
    ) {
      return true;
    }
    const root = element.getRootNode();
    const parent = element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    return parent !== null && isInViewport(parent, view);
  }
  return !options.viewportOnly || isInViewport(element, view);
}

function hasDialogAncestorInDom(element: Element): boolean {
  for (let current: Element | null = element; current; ) {
    if (current.matches(DIALOG_CONTAINER_SELECTOR)) return true;
    const root = current.getRootNode();
    current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return false;
}

function collectBoundedElements(
  document: Document,
  options: DomSnapshotOptions = {},
): {
  elements: Element[];
  truncated: boolean;
  customSelectByTrigger: Map<Element, HTMLSelectElement>;
} {
  const allInOrder: Element[] = [];
  const modalDialogElements: Element[] = [];
  const nonModalDialogElements: Element[] = [];
  const formControlElements: Element[] = [];
  const customSelectByTrigger = new Map<Element, HTMLSelectElement>();
  let totalCollected = 0;
  let scanned = 0;
  let scanTruncated = false;
  const scanDeadline =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now() + MAX_PAGE_SNAPSHOT_SCAN_MS
      : Date.now() + MAX_PAGE_SNAPSHOT_SCAN_MS;
  const nowMs = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  const ancestorHiddenCache = new WeakMap<Element, boolean>();
  const view = document.defaultView;

  let startRoots: Array<Document | Element> = [document];
  if (options.selector) {
    try {
      const matched = [...document.querySelectorAll(options.selector)];
      if (matched.length === 0) return { elements: [], truncated: false, customSelectByTrigger };
      // Drop matches nested inside another matched ancestor so each subtree is walked once.
      const matchedSet = new Set<Element>(matched);
      startRoots = matched.filter((el) => {
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (matchedSet.has(p)) return false;
        }
        return true;
      });
    } catch {
      return { elements: [], truncated: false, customSelectByTrigger };
    }
  }

  let hasDialogInDocument = startRoots.some(
    (root) =>
      (root.nodeType === 1 && (root as Element).matches(DIALOG_CONTAINER_SELECTOR)) ||
      root.querySelector(DIALOG_CONTAINER_SELECTOR) !== null,
  );
  const collectedSet = new Set<Element>();

  const shouldSkipLowPriorityStyleCheck = (element: Element): boolean => {
    if (totalCollected <= MAX_PAGE_SNAPSHOT_NODES) return false;
    if (isPriorityFormControl(element)) return false;
    if (hasDialogInDocument && hasDialogAncestorInDom(element)) return false;
    return true;
  };

  const recordCandidate = (element: Element, forcePriorityFormControl = false): void => {
    if (collectedSet.has(element)) return;
    collectedSet.add(element);
    totalCollected += 1;
    if (allInOrder.length < MAX_PAGE_SNAPSHOT_NODES) {
      allInOrder.push(element);
    }
    const dialogTier = hasDialogInDocument ? activeDialogPriority(element, ancestorHiddenCache) : 2;
    if (dialogTier === 0) {
      if (modalDialogElements.length < MAX_PRIORITY_DIALOG_NODES) {
        modalDialogElements.push(element);
      }
      return;
    }
    if (dialogTier === 1) {
      if (nonModalDialogElements.length < MAX_PRIORITY_DIALOG_NODES) {
        nonModalDialogElements.push(element);
      }
      return;
    }
    if (forcePriorityFormControl || isPriorityFormControl(element)) {
      if (formControlElements.length < MAX_PRIORITY_FORM_CONTROL_NODES) {
        formControlElements.push(element);
      }
    }
  };

  const inspectElement = (element: Element): void => {
    if (
      !shouldSkipLowPriorityStyleCheck(element) &&
      isActionableCandidate(element, ancestorHiddenCache, options, view)
    ) {
      recordCandidate(element);
      return;
    }
    if (element instanceof HTMLSelectElement && isHidden(element, ancestorHiddenCache)) {
      const trigger = findCustomSelectTrigger(element, ancestorHiddenCache);
      if (trigger && (!options.viewportOnly || isInViewport(trigger, view))) {
        customSelectByTrigger.set(trigger, element);
        recordCandidate(trigger, true);
      }
    }
  };

  const visit = (root: Document | Element | ShadowRoot, shadowDepth = 0): void => {
    const ownerDocument: Document =
      root.nodeType === 9 ? (root as Document) : (root as Element | ShadowRoot).ownerDocument;
    if (shadowDepth > 0 && !hasDialogInDocument) {
      hasDialogInDocument = root.querySelector(DIALOG_CONTAINER_SELECTOR) !== null;
    }
    if (root.nodeType === 1) {
      inspectElement(root as Element);
    }
    const walker = ownerDocument.createTreeWalker(
      root,
      ownerDocument.defaultView?.NodeFilter.SHOW_ELEMENT ?? 1,
    );
    let current = walker.nextNode();
    while (current) {
      scanned += 1;
      if (
        scanned > MAX_PAGE_SNAPSHOT_SCAN_NODES ||
        ((scanned & 255) === 0 && nowMs() >= scanDeadline)
      ) {
        scanTruncated = true;
        return;
      }
      const element = current as Element;
      inspectElement(element);
      if (element.shadowRoot) {
        if (shadowDepth >= MAX_OPEN_SHADOW_DEPTH) {
          scanTruncated = true;
          return;
        }
        visit(element.shadowRoot, shadowDepth + 1);
      } else if (
        element.tagName.toUpperCase() === "IFRAME" &&
        shadowDepth < MAX_OPEN_SHADOW_DEPTH &&
        !isHidden(element, ancestorHiddenCache)
      ) {
        try {
          const frameDoc = (element as HTMLIFrameElement).contentDocument;
          if (frameDoc?.body) {
            visit(frameDoc.body, shadowDepth + 1);
          }
        } catch {
          /* Cross-origin iframe */
        }
      }
      if (scanTruncated) return;
      current = walker.nextNode();
    }
  };

  for (const startRoot of startRoots) {
    visit(startRoot);
    if (scanTruncated) break;
  }

  if (totalCollected <= MAX_PAGE_SNAPSHOT_NODES) {
    if (modalDialogElements.length === 0) {
      return { elements: allInOrder, truncated: scanTruncated, customSelectByTrigger };
    }
    const modalSet = new Set(modalDialogElements);
    return {
      elements: [...modalDialogElements, ...allInOrder.filter((el) => !modalSet.has(el))],
      truncated: scanTruncated,
      customSelectByTrigger,
    };
  }

  const prioritized: Element[] = [];
  const seen = new Set<Element>();
  const appendUpToCap = (bucket: Element[], maxFromBucket = MAX_PAGE_SNAPSHOT_NODES) => {
    let added = 0;
    for (const el of bucket) {
      if (prioritized.length >= MAX_PAGE_SNAPSHOT_NODES || added >= maxFromBucket) break;
      if (seen.has(el)) continue;
      seen.add(el);
      prioritized.push(el);
      added += 1;
    }
  };
  // Tier 0: Top-layer modal dialogs (dialog[open], alertdialog, aria-modal=true)
  appendUpToCap(modalDialogElements, MAX_PRIORITY_DIALOG_NODES);
  // Tier 1: Non-modal [role=dialog] panels
  appendUpToCap(nonModalDialogElements, MAX_PRIORITY_DIALOG_NODES);
  // Tier 2: Reserved form/control budget so forms after large navs are never starved
  appendUpToCap(formControlElements, MAX_PRIORITY_FORM_CONTROL_NODES);
  // Tier 3: Fill remaining slots in original DOM order so overflow controls (e.g. button #101)
  // before links are never crowded out by lower-order links
  appendUpToCap(allInOrder);
  return { elements: prioritized, truncated: true, customSelectByTrigger };
}

export function createDomSnapshot(
  document: Document,
  documentId: string,
  revision: number,
  options: DomSnapshotOptions = {},
): { snapshot: PageSnapshot; elements: Map<number, Element> } {
  const {
    elements: actionable,
    truncated,
    customSelectByTrigger,
  } = collectBoundedElements(document, options);
  const ancestorHiddenCache = new WeakMap<Element, boolean>();
  const alerts = collectVisibleAlerts(document, options, ancestorHiddenCache);
  const elements = new Map<number, Element>();
  const nodes: SnapshotNode[] = [];
  let snapshotBytes = 2;
  let outputTruncated = truncated;
  for (const element of actionable) {
    const index = nodes.length + 1;
    const associatedSelect =
      element instanceof HTMLSelectElement ? undefined : customSelectByTrigger.get(element);
    const select = element instanceof HTMLSelectElement ? element : associatedSelect;
    const hiddenLabelControl =
      element instanceof HTMLLabelElement &&
      element.control instanceof HTMLInputElement &&
      ["checkbox", "radio"].includes(element.control.type) &&
      isHidden(element.control, ancestorHiddenCache) &&
      !isOpacityZeroInteractiveToggle(element.control, ancestorHiddenCache)
        ? element.control
        : undefined;
    const value = fieldValue(element);
    const disabled =
      element.matches(":disabled") ||
      element.getAttribute("aria-disabled") === "true" ||
      Boolean(
        associatedSelect && (associatedSelect.disabled || associatedSelect.matches(":disabled")),
      ) ||
      Boolean(
        hiddenLabelControl &&
          (hiddenLabelControl.disabled || hiddenLabelControl.matches(":disabled")),
      );
    const invalid =
      element.getAttribute("aria-invalid") === "true" ||
      associatedSelect?.getAttribute("aria-invalid") === "true";
    const error =
      elementErrorMessage(element, invalid, ancestorHiddenCache) ??
      (associatedSelect
        ? elementErrorMessage(associatedSelect, invalid, ancestorHiddenCache)
        : undefined);
    const role = (
      element.getAttribute("role")?.trim().split(/\s+/u)[0] ||
      (associatedSelect
        ? "combobox"
        : hiddenLabelControl
          ? hiddenLabelControl.type
          : implicitRole(element))
    ).slice(0, MAX_SNAPSHOT_ROLE_CHARS);
    const ariaChecked = element.getAttribute("aria-checked");
    const checked =
      element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type)
        ? element.checked
        : hiddenLabelControl
          ? hiddenLabelControl.checked
          : ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role) &&
              ["true", "false", "mixed"].includes(ariaChecked ?? "")
            ? ariaChecked === "mixed"
              ? "mixed"
              : ariaChecked === "true"
            : undefined;
    const placeholder = elementPlaceholder(element, isSensitiveField(element));
    const selectName = associatedSelect ? accessibleName(associatedSelect) : "";
    let name =
      associatedSelect && selectName && selectName !== "select"
        ? selectName
        : accessibleName(element);
    if (hiddenLabelControl && name.length <= 3) {
      const hint = (
        hiddenLabelControl.getAttribute("aria-label") ||
        hiddenLabelControl.getAttribute("title") ||
        hiddenLabelControl.value ||
        ""
      )
        .replace(/\s+/gu, " ")
        .trim();
      if (hint && !name.toLowerCase().includes(hint.toLowerCase())) {
        name = (name ? `${name} (${hint})` : hint).slice(0, MAX_SNAPSHOT_NAME_CHARS);
      }
    }
    const isElementOrMenuScrollable = (el: Element): boolean => {
      const win = el.ownerDocument.defaultView;
      if (!win) return false;
      const check = (candidate: Element): boolean => {
        if (!(candidate instanceof HTMLElement)) return false;
        if (candidate.scrollHeight <= candidate.clientHeight + 8) return false;
        const style = win.getComputedStyle(candidate);
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          ["auto", "scroll", "overlay"].includes(style.overflowY)
        );
      };
      if (check(el)) return true;
      if (
        el.matches(
          "[role='combobox'], [role='listbox'], [role='menu'], [aria-haspopup], [tabindex]",
        )
      ) {
        for (const child of el.querySelectorAll("ul, ol, div, [role='listbox'], [role='menu']")) {
          if (check(child)) return true;
        }
      }
      return false;
    };
    const scrollable = isElementOrMenuScrollable(element);
    const node: SnapshotNode = {
      index,
      tag: element.tagName.toLowerCase(),
      role,
      name,
      ...(value === undefined
        ? {}
        : {
            value:
              value.length > MAX_SNAPSHOT_VALUE_CHARS
                ? `${value.slice(0, MAX_SNAPSHOT_VALUE_CHARS)}…`
                : value,
          }),
      ...(element instanceof HTMLInputElement && element.type
        ? { type: element.type }
        : element instanceof HTMLButtonElement && element.getAttribute("type")?.trim()
          ? { type: element.type }
          : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(checked === undefined ? {} : { checked }),
      ...(select && value !== "[redacted]" && !isSensitiveField(select)
        ? (() => {
            const selectedTexts = [...select.selectedOptions]
              .map((option) => (option.text || option.value).trim())
              .filter(Boolean);
            const current = select.multiple
              ? selectedTexts.join(", ").slice(0, 160)
              : (selectedTexts[0] ?? "").slice(0, 120);
            return {
              ...(current ? { current } : {}),
              options: [...select.options]
                .slice(0, 12)
                .map((option) => (option.text || option.value).trim().slice(0, 120)),
            };
          })()
        : {}),
      ...(disabled ? { disabled: true } : {}),
      ...(invalid ? { invalid: true } : {}),
      ...(error ? { error } : {}),
      ...(element instanceof HTMLIFrameElement ? { frameBoundary: true } : {}),
      ...(scrollable ? { scrollable: true as const } : {}),
    };
    const nodeBytes = textEncoder.encode(JSON.stringify(node)).byteLength;
    const separatorBytes = nodes.length === 0 ? 0 : 1;
    if (snapshotBytes + separatorBytes + nodeBytes > MAX_PAGE_SNAPSHOT_BYTES) {
      outputTruncated = true;
      break;
    }
    elements.set(index, element);
    nodes.push(node);
    snapshotBytes += separatorBytes + nodeBytes;
  }

  const surfaceMetrics = computeSurfaceMetrics(document, nodes);

  const snapshot: PageSnapshot = {
    documentId: documentId.slice(0, 128),
    revision,
    url: document.location.href.slice(0, MAX_SNAPSHOT_URL_CHARS),
    title: document.title.slice(0, MAX_SNAPSHOT_TITLE_CHARS),
    truncated: outputTruncated,
    ...(alerts.length > 0 ? { alerts } : {}),
    surfaceMetrics,
    nodes,
  };
  while (textEncoder.encode(JSON.stringify(snapshot)).byteLength > MAX_PAGE_SNAPSHOT_BYTES) {
    const removed = nodes.pop();
    if (!removed) break;
    elements.delete(removed.index);
    snapshot.truncated = true;
  }
  const outlineResult = buildReadingOrderOutline(
    document,
    nodes,
    elements,
    options,
    ancestorHiddenCache,
  );
  if (outlineResult.outline) {
    snapshot.outline = outlineResult.outline;
    if (outlineResult.truncated) snapshot.truncated = true;
    // Keep total serialized PageSnapshot strictly within MAX_PAGE_SNAPSHOT_BYTES (64 KiB)
    // by shrinking outline monotonically first, then popping trailing nodes if needed.
    const suffix = "\n... (outline truncated to fit snapshot byte budget) ...";
    let outlineBudget = outlineResult.outline.length;
    while (textEncoder.encode(JSON.stringify(snapshot)).byteLength > MAX_PAGE_SNAPSHOT_BYTES) {
      if (snapshot.outline !== undefined && outlineBudget > 512) {
        outlineBudget = Math.max(512, Math.floor(outlineBudget * 0.65));
        snapshot.outline = `${outlineResult.outline.slice(0, outlineBudget)}${suffix}`;
        snapshot.truncated = true;
        continue;
      }
      const removed = nodes.pop();
      if (!removed) {
        delete snapshot.outline;
        break;
      }
      elements.delete(removed.index);
      snapshot.truncated = true;
    }
  }
  return { snapshot, elements };
}

const OUTLINE_SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG",
  "HEAD",
  "META",
  "LINK",
  "TITLE",
]);
const OUTLINE_HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);
const OUTLINE_BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIALOG",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "THEAD",
  "TFOOT",
  "TR",
  "UL",
]);

function clipOutlineText(text: string, max: number): string {
  const compact = text.replace(/\s+/gu, " ").trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

function formatOutlineControl(node: SnapshotNode, isNew: boolean, element?: Element): string {
  const prefix = isNew ? "*" : "";
  const name = clipOutlineText(node.name, 140);
  const parts = [`${prefix}[${node.index}] ${node.role}`];
  if (name) parts.push(`"${name.replace(/"/gu, "'")}"`);
  if (node.value !== undefined && node.value !== "") {
    parts.push(`= ${JSON.stringify(clipOutlineText(node.value, 100))}`);
  } else if (node.placeholder) {
    parts.push(`placeholder=${JSON.stringify(clipOutlineText(node.placeholder, 60))}`);
  }
  const states: string[] = [];
  if (
    node.tag === "input" &&
    (node.type === "file" ||
      node.type === "date" ||
      node.type === "time" ||
      node.type === "datetime-local" ||
      node.type === "password")
  ) {
    states.push(node.type);
  }
  if (node.checked === true) states.push("checked");
  else if (node.checked === false) states.push("unchecked");
  else if (node.checked === "mixed") states.push("mixed");
  if (element instanceof HTMLSelectElement && element.multiple) states.push("multiple");
  if (node.disabled) states.push("disabled");
  if (node.invalid) states.push("invalid");
  if (node.scrollable) states.push("scrollable");
  if (node.frameBoundary) states.push("iframe");
  if (states.length > 0) parts.push(`(${states.join(", ")})`);
  if (node.current && node.current !== node.value) {
    parts.push(`selected=${JSON.stringify(clipOutlineText(node.current, 120))}`);
  }
  if (node.options && node.options.length > 0) {
    const shown = node.options.slice(0, 10).map((opt) => clipOutlineText(opt, 48));
    const more = node.options.length > 10 ? ` | …+${node.options.length - 10}` : "";
    parts.push(`options: ${shown.join(" | ")}${more}`);
  }
  if (node.error) {
    parts.push(`error=${JSON.stringify(clipOutlineText(node.error, 80))}`);
  }
  return parts.join(" ");
}

function fitOutlineLines(lines: readonly string[], budget: number): number {
  let size = 0;
  for (let i = 0; i < lines.length; i += 1) {
    size += (lines[i]?.length ?? 0) + 1;
    if (size > budget) return i;
  }
  return lines.length;
}

function buildReadingOrderOutline(
  document: Document,
  nodes: readonly SnapshotNode[],
  elements: ReadonlyMap<number, Element>,
  options: DomSnapshotOptions,
  ancestorHiddenCache: WeakMap<Element, boolean>,
): { outline: string; truncated: boolean } {
  const nodeByElement = new Map<Element, SnapshotNode>();
  const nodeByIndex = new Map<number, SnapshotNode>();
  for (const node of nodes) {
    nodeByIndex.set(node.index, node);
    const el = elements.get(node.index);
    if (el) nodeByElement.set(el, node);
  }
  // Track which ancestor elements contain at least one collected actionable control so
  // clicking a card wrapper still descends to inner controls while leaf links/buttons do not duplicate text.
  const ancestorsOfControls = new Set<Element>();
  for (const el of nodeByElement.keys()) {
    let cur: Element | null = el.parentElement;
    while (cur) {
      if (ancestorsOfControls.has(cur)) break;
      ancestorsOfControls.add(cur);
      const root = cur.getRootNode();
      cur = cur.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
  }

  let root: Element | null = null;
  if (options.selector) {
    try {
      root = document.querySelector(options.selector);
    } catch {
      root = null;
    }
  }
  root = root ?? document.body ?? document.documentElement;
  const view = document.defaultView;
  const previousElements = options.previousElements;

  const lines: string[] = [];
  const emittedIndices = new Set<number>();
  let textBuf: string[] = [];
  let scanned = 0;
  let styleChecks = 0;
  const deadline = Date.now() + MAX_OUTLINE_SCAN_MS;
  let scanTruncated = false;

  const isOutlineElementHidden = (el: Element): boolean => {
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
    if (el instanceof HTMLElement) {
      const s = el.style;
      if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return true;
    }
    const cached = ancestorHiddenCache.get(el);
    if (cached !== undefined) return cached;
    if (
      styleChecks < MAX_OUTLINE_STYLE_CHECKS &&
      (OUTLINE_BLOCK_TAGS.has(el.tagName) || OUTLINE_HEADING_TAGS.has(el.tagName))
    ) {
      styleChecks += 1;
      return isHidden(el, ancestorHiddenCache);
    }
    return false;
  };

  const flushText = () => {
    if (textBuf.length === 0) return;
    const joined = textBuf.join(" ").replace(/\s+/gu, " ").trim();
    textBuf = [];
    if (!joined) return;
    const prev = lines.at(-1);
    if (prev && prev.toLowerCase() === joined.toLowerCase()) return;
    lines.push(joined.length > 400 ? `${joined.slice(0, 400)}…` : joined);
  };

  const walk = (node: Node, shadowDepth: number, insideLabelLower: string, inTableRow: boolean) => {
    if (scanTruncated) return;
    scanned += 1;
    if (scanned > MAX_OUTLINE_SCAN_NODES || (scanned % 256 === 0 && Date.now() > deadline)) {
      scanTruncated = true;
      return;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      const compact = (node.textContent ?? "").replace(/\s+/gu, " ").trim();
      if (!compact) return;
      if (insideLabelLower.length > 0 && insideLabelLower.includes(compact.toLowerCase())) return;
      textBuf.push(compact);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName;
    if (OUTLINE_SKIP_TAGS.has(tag)) return;
    if (el.hasAttribute("data-duoflow-root") || el.hasAttribute("data-duoflow-owned")) return;

    const snapNode = nodeByElement.get(el);
    const hasNestedControls = ancestorsOfControls.has(el);

    if (!snapNode && isOutlineElementHidden(el)) {
      // Hidden container may still host a recalled hidden <input type="file">
      if (!hasNestedControls) return;
    }
    if (
      options.viewportOnly &&
      !hasNestedControls &&
      !isInViewport(el, view) &&
      (snapNode !== undefined || OUTLINE_BLOCK_TAGS.has(tag) || OUTLINE_HEADING_TAGS.has(tag))
    ) {
      return;
    }

    if (snapNode) {
      flushText();
      emittedIndices.add(snapNode.index);
      const isNew = Boolean(previousElements && !previousElements.has(el));
      const controlLine = formatOutlineControl(snapNode, isNew, el);
      // Avoid duplicate standalone label line directly preceding the labeled control
      const prevLine = lines.at(-1);
      if (
        prevLine &&
        snapNode.name &&
        prevLine.toLowerCase() === snapNode.name.replace(/\s+/gu, " ").trim().toLowerCase()
      ) {
        lines.pop();
      }
      lines.push(controlLine);
      if (
        !hasNestedControls &&
        (tag === "SELECT" ||
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "BUTTON" ||
          tag === "OPTION" ||
          tag === "IFRAME")
      ) {
        return;
      }
      const nextInside = `${insideLabelLower} ${snapNode.name.toLowerCase()} ${(snapNode.value ?? "").toLowerCase()}`;
      for (const child of el.childNodes) {
        walk(child, shadowDepth, nextInside, inTableRow);
      }
      if (el.shadowRoot && shadowDepth < MAX_OPEN_SHADOW_DEPTH) {
        for (const child of el.shadowRoot.childNodes) {
          walk(child, shadowDepth + 1, nextInside, inTableRow);
        }
      }
      flushText();
      return;
    }

    if (OUTLINE_HEADING_TAGS.has(tag)) {
      flushText();
      const headingText = clipOutlineText(normalizedElementText(el), 180);
      if (headingText) {
        lines.push(`## ${headingText}`);
      }
      if (!hasNestedControls) return;
      const nextInside = `${insideLabelLower} ${headingText.toLowerCase()}`;
      for (const child of el.childNodes) {
        walk(child, shadowDepth, nextInside, inTableRow);
      }
      flushText();
      return;
    }

    if (tag === "TABLE" && !options.selector) {
      flushText();
      const ownRows: Element[] = [];
      for (const child of el.children) {
        const childTag = child.tagName;
        if (childTag === "TR") {
          if (!isOutlineElementHidden(child) || ancestorsOfControls.has(child)) ownRows.push(child);
        } else if (childTag === "THEAD" || childTag === "TBODY" || childTag === "TFOOT") {
          for (const row of child.children) {
            if (row.tagName !== "TR") continue;
            if (!isOutlineElementHidden(row) || ancestorsOfControls.has(row)) ownRows.push(row);
          }
        }
      }
      const TABLE_COMPRESS_THRESHOLD = 40;
      const TABLE_KEEP_HEAD = 25;
      const TABLE_KEEP_TAIL = 5;
      if (ownRows.length > TABLE_COMPRESS_THRESHOLD) {
        const headers: string[] = [];
        for (const row of ownRows.slice(0, 2)) {
          for (const cell of row.children) {
            if (cell.tagName !== "TH") continue;
            const text = clipOutlineText(normalizedElementText(cell), 40);
            if (text && headers.length < 8) headers.push(text);
          }
          if (headers.length > 0) break;
        }
        const headerPart = headers.length > 0 ? ` | Columns: ${headers.join(" | ")}` : "";
        lines.push(`[Table: ${ownRows.length} rows${headerPart}]`);
        for (const row of ownRows.slice(0, TABLE_KEEP_HEAD)) {
          walk(row, shadowDepth, insideLabelLower, false);
        }
        const omittedRows = ownRows.slice(TABLE_KEEP_HEAD, ownRows.length - TABLE_KEEP_TAIL);
        for (const omittedRow of omittedRows) {
          for (const descendant of omittedRow.querySelectorAll("*")) {
            const snapNode = nodeByElement.get(descendant);
            if (snapNode && !(previousElements && !previousElements.has(descendant))) {
              emittedIndices.add(snapNode.index);
            }
          }
        }
        lines.push(
          `... (${omittedRows.length} more table rows omitted; use table filters, pagination, or run_js/get_page_text to inspect all ${ownRows.length} rows) ...`,
        );
        for (const row of ownRows.slice(ownRows.length - TABLE_KEEP_TAIL)) {
          walk(row, shadowDepth, insideLabelLower, false);
        }
        flushText();
        return;
      }
    }

    if (tag === "TR") {
      flushText();
      const cellParts: string[] = [];
      const rowControls: string[] = [];
      for (const cell of el.children) {
        if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
        if (isOutlineElementHidden(cell) && !ancestorsOfControls.has(cell)) continue;
        const cellSnap = nodeByElement.get(cell);
        if (cellSnap) {
          emittedIndices.add(cellSnap.index);
          rowControls.push(
            formatOutlineControl(
              cellSnap,
              Boolean(previousElements && !previousElements.has(cell)),
              cell,
            ),
          );
          continue;
        }
        const beforeCount = lines.length;
        walk(cell, shadowDepth, insideLabelLower, true);
        flushText();
        const added = lines.splice(beforeCount);
        const flat = added.join(" ").trim();
        if (flat) cellParts.push(flat);
      }
      if (cellParts.length > 0) {
        lines.push(clipOutlineText(cellParts.join(" | "), 420));
      }
      for (const rc of rowControls) lines.push(rc);
      return;
    }

    const isBlock = OUTLINE_BLOCK_TAGS.has(tag) && !inTableRow;
    if (isBlock) flushText();
    for (const child of el.childNodes) {
      walk(child, shadowDepth, insideLabelLower, inTableRow);
    }
    if (el.shadowRoot && shadowDepth < MAX_OPEN_SHADOW_DEPTH) {
      for (const child of el.shadowRoot.childNodes) {
        walk(child, shadowDepth + 1, insideLabelLower, inTableRow);
      }
    } else if (tag === "IFRAME" && shadowDepth < MAX_OPEN_SHADOW_DEPTH) {
      try {
        const frameDoc = (el as HTMLIFrameElement).contentDocument;
        if (frameDoc?.body) {
          for (const child of frameDoc.body.childNodes) {
            walk(child, shadowDepth + 1, insideLabelLower, inTableRow);
          }
        }
      } catch {
        /* Cross-origin iframe */
      }
    }
    if (isBlock) flushText();
  };

  if (root) {
    walk(root, 0, "", false);
    flushText();
  }

  // Ensure every collected actionable [idx] is represented (e.g. hidden file inputs or portaled dialogs)
  for (const node of nodes) {
    if (emittedIndices.has(node.index)) continue;
    const el = elements.get(node.index);
    const isNew = Boolean(previousElements && el && !previousElements.has(el));
    lines.push(formatOutlineControl(node, isNew, el));
  }

  if (lines.length === 0) {
    return { outline: "", truncated: scanTruncated };
  }

  const totalFits = fitOutlineLines(lines, MAX_OUTLINE_CHARS);
  if (totalFits >= lines.length) {
    return { outline: lines.join("\n"), truncated: scanTruncated };
  }

  // Keep 80% head + 20% tail so bottom Save/Submit/Apply/Pagination buttons are never lost
  const headCount = fitOutlineLines(lines, Math.floor(MAX_OUTLINE_CHARS * 0.8));
  const reversed = [...lines].reverse();
  const tailCount = fitOutlineLines(reversed, Math.floor(MAX_OUTLINE_CHARS * 0.2));
  const safeTail = Math.min(tailCount, Math.max(0, lines.length - headCount));
  const omitted = Math.max(0, lines.length - headCount - safeTail);
  const combined = [
    ...lines.slice(0, headCount),
    `... (${omitted} lines omitted; use selector/viewportOnly or get_page_text for middle section) ...`,
    ...(safeTail > 0 ? lines.slice(lines.length - safeTail) : []),
  ];
  return { outline: combined.join("\n"), truncated: true };
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function computeSurfaceMetrics(
  document: Document,
  nodes: readonly SnapshotNode[],
): { domCoverage: number; hasCanvas: boolean; domSignature: string } {
  let labeled = 0;
  const sigParts: string[] = [document.location?.pathname ?? "", document.location?.hash ?? ""];
  for (const node of nodes) {
    const hasLabel = Boolean(node.name.trim() || node.placeholder?.trim() || node.value?.trim());
    if (hasLabel) labeled += 1;
    if (sigParts.length < 48) {
      sigParts.push(`${node.role}:${node.name.slice(0, 24)}:${node.checked ?? ""}`);
    }
  }
  let hasCanvas = false;
  for (const canvas of document.querySelectorAll("canvas")) {
    const rect = canvas.getBoundingClientRect?.();
    const width = rect?.width || (canvas as HTMLCanvasElement).width || 0;
    const height = rect?.height || (canvas as HTMLCanvasElement).height || 0;
    if (width * height >= 40_000) {
      hasCanvas = true;
      break;
    }
  }
  const domCoverage =
    nodes.length === 0 ? (hasCanvas ? 0 : 1) : Number((labeled / nodes.length).toFixed(2));
  return {
    domCoverage,
    hasCanvas,
    domSignature: fnv1aHex(sigParts.join("|")),
  };
}
