import type { PageSnapshot, SnapshotNode } from "../features/page-control/types";
import { fieldValue, isSensitiveField } from "./redaction";

export const MAX_PAGE_SNAPSHOT_NODES = 250;
export const MAX_PAGE_SNAPSHOT_BYTES = 64 * 1024;
const MAX_PAGE_SNAPSHOT_SCAN_NODES = 20_000;
const MAX_PAGE_SNAPSHOT_SCAN_MS = 4_000;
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
  return (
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
    element.tagName.toLowerCase()
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SNAPSHOT_NAME_CHARS);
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
        el instanceof HTMLElement ? el.innerText || el.textContent || "" : (el.textContent ?? "")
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
  const rect = element.getBoundingClientRect();
  const margin = 120;
  return (
    rect.bottom >= -margin &&
    rect.top <= view.innerHeight + margin &&
    rect.right >= -margin &&
    rect.left <= view.innerWidth + margin
  );
}

function isActionableCandidate(
  element: Element,
  ancestorHiddenCache: WeakMap<Element, boolean>,
  options: DomSnapshotOptions,
  view: Window | null,
): boolean {
  if (!element.matches(ACTIONABLE_SELECTOR)) return false;
  if (isHidden(element, ancestorHiddenCache)) {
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
    const value = fieldValue(element);
    const disabled =
      element.matches(":disabled") ||
      element.getAttribute("aria-disabled") === "true" ||
      Boolean(
        associatedSelect && (associatedSelect.disabled || associatedSelect.matches(":disabled")),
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
      (associatedSelect ? "combobox" : implicitRole(element))
    ).slice(0, MAX_SNAPSHOT_ROLE_CHARS);
    const ariaChecked = element.getAttribute("aria-checked");
    const checked =
      element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type)
        ? element.checked
        : ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role) &&
            ["true", "false", "mixed"].includes(ariaChecked ?? "")
          ? ariaChecked === "mixed"
            ? "mixed"
            : ariaChecked === "true"
          : undefined;
    const placeholder = elementPlaceholder(element, isSensitiveField(element));
    const selectName = associatedSelect ? accessibleName(associatedSelect) : "";
    const name =
      associatedSelect && selectName && selectName !== "select"
        ? selectName
        : accessibleName(element);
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
        ? {
            ...(select.selectedOptions[0]?.text
              ? { current: select.selectedOptions[0].text.trim().slice(0, 120) }
              : {}),
            options: [...select.options]
              .slice(0, 8)
              .map((option) => (option.text || option.value).trim().slice(0, 120)),
          }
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

  const snapshot: PageSnapshot = {
    documentId: documentId.slice(0, 128),
    revision,
    url: document.location.href.slice(0, MAX_SNAPSHOT_URL_CHARS),
    title: document.title.slice(0, MAX_SNAPSHOT_TITLE_CHARS),
    truncated: outputTruncated,
    ...(alerts.length > 0 ? { alerts } : {}),
    nodes,
  };
  while (textEncoder.encode(JSON.stringify(snapshot)).byteLength > MAX_PAGE_SNAPSHOT_BYTES) {
    const removed = nodes.pop();
    if (!removed) break;
    elements.delete(removed.index);
    snapshot.truncated = true;
  }
  return { snapshot, elements };
}
