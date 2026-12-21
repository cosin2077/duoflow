import {
  type ClickAtTargetResolution,
  type PageCommand,
  PageControlError,
} from "../features/page-control/types";
import type { ActionCausalDelta, CausalDeltaNetworkItem } from "./action-causal-delta";
import { isSensitiveField } from "./redaction";

export interface NearbyInteractiveCandidate {
  idx?: number;
  label: string;
  x: number;
  y: number;
  distPx: number;
}

export interface ClickOutcome {
  clicked: true;
  label?: string;
  verified: boolean;
  navigation_pending?: true;
  hit?: string;
  message?: string;
  hint?: string;
  nearbyInteractive?: NearbyInteractiveCandidate[];
  canvasBounds?: { left: number; top: number; right: number; bottom: number };
  toasts?: string[];
  validationErrors?: string[];
  network?: CausalDeltaNetworkItem[];
}

export const EXCLUSIVE_PROMPT_GATED_COMMANDS = new Set<PageCommand["type"]>([
  "snapshot",
  "click",
  "clickAt",
  "input",
  "selectOption",
  "check",
  "pressKey",
  "drag",
  "dragPath",
  "batchActions",
  "hover",
  "scroll",
  "uploadFiles",
  "getElementRect",
  "verifyElementHit",
  "verifyElementFocus",
  "resolveClickAt",
]);

export const FAILURE_MONITORED_COMMANDS = new Set<PageCommand["type"]>([
  "click",
  "clickAt",
  "input",
  "selectOption",
  "check",
  "pressKey",
  "drag",
  "dragPath",
  "batchActions",
  "hover",
  "scroll",
  "uploadFiles",
  "verifyElementHit",
  "verifyElementFocus",
  "resolveClickAt",
  "getElementRect",
]);

export const WRITE_SUCCESS_COMMANDS = new Set<PageCommand["type"]>([
  "click",
  "clickAt",
  "input",
  "selectOption",
  "check",
  "pressKey",
  "drag",
  "dragPath",
  "uploadFiles",
]);

export interface BatchStepReceipt {
  index: number;
  action: string;
  ok: boolean;
  label?: string;
  value?: string;
  length?: number;
  selected?: string[];
  selectedLabels?: string[];
  multiple?: boolean;
  checked?: boolean;
  verified?: boolean;
  pressed?: string;
  elapsed?: number;
  status?: number;
  error?: string;
}

export interface BatchActionsOutcome {
  ok: boolean;
  completedCount: number;
  totalSteps: number;
  stoppedReason?: "url_changed";
  failedStepIndex?: number;
  failedAction?: string;
  error?: string;
  steps: BatchStepReceipt[];
  causalDelta: ActionCausalDelta;
}

export interface FrameOperationPointerAction {
  action: string;
  rect: { left: number; top: number; width: number; height: number };
  point?: { x: number; y: number };
  viewportWidth: number;
  viewportHeight: number;
}

export function clickEffectSignature(element: Element): string {
  const stateful = element as Element & {
    value?: unknown;
    checked?: unknown;
    selectedIndex?: unknown;
    open?: unknown;
  };
  return JSON.stringify({
    connected: element.isConnected,
    value: "value" in stateful ? String(stateful.value) : "",
    checked: "checked" in stateful ? Boolean(stateful.checked) : null,
    selectedIndex: "selectedIndex" in stateful ? Number(stateful.selectedIndex) : null,
    open: "open" in stateful ? Boolean(stateful.open) : null,
    expanded: element.getAttribute("aria-expanded"),
    pressed: element.getAttribute("aria-pressed"),
    text: (element.textContent ?? "").slice(0, 500),
  });
}

export function uploadInputName(input: HTMLInputElement): string {
  const labels = input.labels ? [...input.labels] : [];
  const enclosingLabel = input.closest("label");
  if (enclosingLabel && !labels.includes(enclosingLabel)) labels.push(enclosingLabel);
  return [
    input.getAttribute("aria-label"),
    input.getAttribute("title"),
    input.getAttribute("name"),
    ...labels.map((label) => label.innerText || label.textContent || ""),
  ]
    .map((value) =>
      String(value ?? "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter(Boolean)
    .join(" ")
    .slice(0, 240);
}

export function asUploadInput(element: Element | null): HTMLInputElement | null {
  if (!element) return null;
  let target: Element | null = element;
  if (target.tagName === "LABEL") {
    const label = target as HTMLLabelElement;
    target = label.control ?? label.querySelector('input[type="file"]');
  }
  return target?.tagName === "INPUT" && target.getAttribute("type")?.toLowerCase() === "file"
    ? (target as HTMLInputElement)
    : null;
}

export function uploadAccepts(
  input: HTMLInputElement,
  file: { name: string; mimeType: string },
): boolean {
  const accept = (input.getAttribute("accept") ?? "").trim();
  if (!accept) return true;
  const name = file.name.toLowerCase();
  const mimeType = file.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return accept
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
    .some((token) => {
      if (token.startsWith(".")) return name.endsWith(token);
      if (token.endsWith("/*")) return mimeType.startsWith(token.slice(0, -1));
      return token === mimeType;
    });
}

export function isExtensionMutationTarget(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return (
    element !== null &&
    element.closest("[data-duoflow-root], [data-duoflow-owned], .wa-root") !== null
  );
}

export function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

export function mayNavigateCurrentTab(
  target: Element,
  command: { button?: "left" | "right" | "middle"; modifiers?: string[] },
): boolean {
  if ((command.button !== undefined && command.button !== "left") || command.modifiers?.length) {
    return false;
  }
  const link = target.closest("a[href]");
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download")) return false;
  const targetName = (link.getAttribute("target") ?? "").trim().toLowerCase();
  const windowName = (link.ownerDocument.defaultView?.name ?? "").trim().toLowerCase();
  if (!["", "_self", "_top", "_parent", windowName].includes(targetName)) return false;
  return link.protocol === "http:" || link.protocol === "https:";
}

export function coordinateActionTarget(target: Element): Element {
  return (
    target.closest(
      'a[href],button,input,select,textarea,[contenteditable],[tabindex],[role="button"],[role="link"],[role="menuitem"]',
    ) ?? target
  );
}

export function deepElementFromPoint(document: Document, x: number, y: number): Element | null {
  let hit = document.elementFromPoint?.(x, y) ?? null;
  while (hit?.shadowRoot?.elementFromPoint) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

export function isAcceptableElementHit(element: Element, hit: Element | null): boolean {
  if (!hit) return false;
  if (hit === element || element.contains(hit)) return true;
  const hitLabel = hit.closest("label");
  if (hitLabel) {
    const labelControl = "control" in hitLabel ? (hitLabel as HTMLLabelElement).control : null;
    if (labelControl === element) return true;
    const htmlFor = hitLabel.getAttribute("for");
    if (htmlFor && element.id === htmlFor && hitLabel.getRootNode() === element.getRootNode()) {
      return true;
    }
  }
  if (element.tagName === "LABEL") {
    const control = "control" in element ? (element as HTMLLabelElement).control : null;
    if (control && (hit === control || control.contains(hit))) return true;
  }
  return false;
}

export function resolveUnobstructedHitPoint(
  document: Document,
  element: Element,
  rect: DOMRect,
): { x: number; y: number } | undefined {
  if (typeof document.elementFromPoint !== "function") return undefined;
  const view = document.defaultView;
  const vw = view?.innerWidth ?? 0;
  const vh = view?.innerHeight ?? 0;
  const candidates: Array<{ x: number; y: number }> = [];
  const push = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (vw > 0 && (x < 0 || x >= vw)) return;
    if (vh > 0 && (y < 0 || y >= vh)) return;
    candidates.push({ x, y });
  };

  push(rect.left + rect.width / 2, rect.top + rect.height / 2);

  const clientRects =
    typeof element.getClientRects === "function" ? [...element.getClientRects()] : [];
  for (const box of clientRects.slice(0, 4)) {
    if (box.width > 1 && box.height > 1) {
      push(box.left + box.width / 2, box.top + box.height / 2);
    }
  }

  const visLeft = vw > 0 ? Math.max(rect.left, 0) : rect.left;
  const visRight = vw > 0 ? Math.min(rect.right, vw - 1) : rect.right;
  const visTop = vh > 0 ? Math.max(rect.top, 0) : rect.top;
  const visBottom = vh > 0 ? Math.min(rect.bottom, vh - 1) : rect.bottom;
  const visW = visRight - visLeft;
  const visH = visBottom - visTop;
  if (visW > 2 && visH > 2) {
    for (const [rx, ry] of [
      [0.5, 0.5],
      [0.2, 0.5],
      [0.8, 0.5],
      [0.5, 0.25],
      [0.5, 0.75],
      [0.15, 0.25],
      [0.85, 0.75],
    ] as const) {
      push(visLeft + visW * rx, visTop + visH * ry);
    }
  }

  for (const pt of candidates) {
    const hit = deepElementFromPoint(document, pt.x, pt.y);
    if (isAcceptableElementHit(element, hit)) return pt;
  }
  return undefined;
}

export function isOwnedByDocumentTree(element: Element, topDocument: Document): boolean {
  if (!element.isConnected) return false;
  if (element.ownerDocument === topDocument) return true;
  try {
    let curDoc: Document | null = element.ownerDocument;
    let depth = 0;
    while (curDoc && curDoc !== topDocument && depth < 4) {
      const frameEl: Element | null = curDoc.defaultView?.frameElement ?? null;
      if (!frameEl?.isConnected) return false;
      curDoc = frameEl.ownerDocument;
      depth += 1;
    }
    return curDoc === topDocument;
  } catch {
    return false;
  }
}

export function elementTopViewportRect(
  element: Element,
  topDocument: Document,
): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
  const rect = element.getBoundingClientRect();
  if (element.ownerDocument === topDocument) {
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  }
  let offsetX = 0;
  let offsetY = 0;
  try {
    let curDoc: Document | null = element.ownerDocument;
    let depth = 0;
    while (curDoc && curDoc !== topDocument && depth < 4) {
      const frameEl: Element | null = curDoc.defaultView?.frameElement ?? null;
      if (!frameEl) break;
      const fRect = frameEl.getBoundingClientRect();
      offsetX += fRect.left;
      offsetY += fRect.top;
      curDoc = frameEl.ownerDocument;
      depth += 1;
    }
  } catch {
    /* Cross-origin frame boundary */
  }
  return {
    left: rect.left + offsetX,
    top: rect.top + offsetY,
    right: rect.right + offsetX,
    bottom: rect.bottom + offsetY,
    width: rect.width,
    height: rect.height,
  };
}

export function clickTargetStillMatches(
  document: Document,
  element: Element,
  x: number,
  y: number,
  link: HTMLAnchorElement | null,
  href: string,
): boolean {
  if (!isOwnedByDocumentTree(element, document)) return false;
  if (element.closest("a[href]") !== link || (link?.href ?? "") !== href) return false;
  const rect = elementTopViewportRect(element, document);
  const latestX = rect.left + rect.width / 2;
  const latestY = rect.top + rect.height / 2;
  if (Math.abs(latestX - x) > 2 || Math.abs(latestY - y) > 2) return false;
  const top = deepElementFromPoint(
    element.ownerDocument,
    element.getBoundingClientRect().left + rect.width / 2,
    element.getBoundingClientRect().top + rect.height / 2,
  );
  return !top || isAcceptableElementHit(element, top) || isExtensionMutationTarget(top);
}

export function notifyReadingAidChange(
  document: Document,
  detail:
    | { action: "upsert"; record: Extract<PageCommand, { type: "renderReadingAid" }>["record"] }
    | { action: "remove"; ids: string[] },
): void {
  document.defaultView?.dispatchEvent(new CustomEvent("__wa_ra", { detail }));
}

export function hitDescription(element: Element): string {
  const className = typeof element.className === "string" ? element.className.trim() : "";
  const classHint = className
    ? `.${className.split(/\s+/u).filter(Boolean).slice(0, 2).join(".")}`
    : "";
  return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : classHint}`;
}

export function clickTargetRisk(element: Element): ClickAtTargetResolution["risk"] {
  const control =
    element.closest("button,input,select,textarea,a[href],[role='button'],[role='link']") ??
    element;
  const tag = control.tagName.toLowerCase();
  const type = control.getAttribute("type")?.toLowerCase() ?? "";
  if (type === "submit" || type === "password" || type === "file" || type === "image") {
    return "page-commit";
  }
  const formId = control.getAttribute("form");
  const form =
    control.closest("form") ?? (formId ? element.ownerDocument.getElementById(formId) : null);
  if (tag === "button" && (!type || type === "submit") && form) {
    return "page-commit";
  }
  if (
    form &&
    (form.getAttribute("method")?.toLowerCase() === "post" ||
      control.getAttribute("formmethod")?.toLowerCase() === "post") &&
    (tag === "button" || tag === "input" || control.getAttribute("role") === "button")
  ) {
    return "page-commit";
  }
  const semantics = [
    control.textContent,
    control.getAttribute("value"),
    control.getAttribute("aria-label"),
    control.getAttribute("title"),
    control.getAttribute("name"),
  ]
    .filter(Boolean)
    .join(" ");
  if (
    /(?:submit|send|delete|remove|purchase|checkout|pay|buy|upload|confirm|提交|发送|删除|移除|购买|支付|上传|确认)/iu.test(
      semantics,
    )
  ) {
    return "page-commit";
  }
  if (element.closest("a[href]")) return "navigation";
  return "page-reversible";
}

/** Enter on a form field (or Ctrl/Cmd+Enter in a textarea/editor) can submit; treat as a commit. */
export function keyTargetRisk(
  element: Element,
  key: string,
  modifiers: readonly string[],
): "page-reversible" | "page-commit" {
  if (!/^(enter|numpadenter)$/iu.test(key)) return "page-reversible";
  if (element.closest("form")) return "page-commit";
  const editable =
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable);
  if (!editable)
    return clickTargetRisk(element) === "page-commit" ? "page-commit" : "page-reversible";
  // Single-line inputs and chat-style editors commonly send on Enter.
  if (element instanceof HTMLTextAreaElement && modifiers.length === 0) return "page-reversible";
  return "page-commit";
}

/** Short human label for tool cards. Never reads typed values of text fields. */
export function elementDisplayLabel(element: Element): string | undefined {
  const control = element.closest("button,input,select,textarea,a,[role]") ?? element;
  const isButtonInput =
    control instanceof HTMLInputElement && /^(submit|button|reset)$/u.test(control.type);
  const labels =
    "labels" in control && (control as HTMLInputElement).labels
      ? [...((control as HTMLInputElement).labels ?? [])].map((label) => label.textContent)
      : [];
  const isField =
    control instanceof HTMLInputElement ||
    control instanceof HTMLTextAreaElement ||
    control instanceof HTMLSelectElement;
  return [
    control.getAttribute("aria-label"),
    ...labels,
    isButtonInput ? (control as HTMLInputElement).value : undefined,
    control.getAttribute("placeholder"),
    control.getAttribute("title"),
    control.getAttribute("alt"),
    isField ? control.getAttribute("name") : control.textContent,
  ]
    .map((value) => value?.replace(/\s+/gu, " ").trim())
    .find(Boolean)
    ?.slice(0, 40);
}

/** Human-readable approval facts: control label and a redacted summary of the owning form. */
export function commitTargetFacts(element: Element): {
  label?: string;
  formAction?: string;
  method?: string;
  fields?: Array<{ name: string; value: string }>;
} {
  const control = element.closest("button,input,select,textarea,a,[role='button']") ?? element;
  const label = [
    control.getAttribute("aria-label"),
    control instanceof HTMLInputElement ? control.value : control.textContent,
    control.getAttribute("title"),
    control.getAttribute("name"),
  ]
    .map((value) => value?.replace(/\s+/gu, " ").trim())
    .find(Boolean)
    ?.slice(0, 160);
  const form =
    (control as HTMLButtonElement | HTMLInputElement).form ?? control.closest("form") ?? undefined;
  if (!form) return label ? { label } : {};
  const fields: Array<{ name: string; value: string }> = [];
  for (const field of form.elements) {
    if (fields.length >= 12) break;
    if (
      !(field instanceof HTMLInputElement) &&
      !(field instanceof HTMLTextAreaElement) &&
      !(field instanceof HTMLSelectElement)
    )
      continue;
    const type = field instanceof HTMLInputElement ? field.type : "";
    if (["submit", "button", "reset", "image", "hidden", "file"].includes(type)) continue;
    if ((type === "checkbox" || type === "radio") && !(field as HTMLInputElement).checked) continue;
    const name = (field.name || field.id || field.getAttribute("aria-label") || "").slice(0, 80);
    if (!name) continue;
    // Show what the user is about to send (phone, email, address…); mask only real secrets.
    const autocomplete = field.getAttribute("autocomplete")?.toLowerCase() ?? "";
    const sensitive =
      type === "password" ||
      /^cc-|one-time-code|current-password|new-password/u.test(autocomplete) ||
      /pass(word|code)?|secret|token|otp|cvv|cvc|card.?num|密码|验证码/iu.test(name);
    const raw = sensitive ? "••••" : field.value.replace(/\s+/gu, " ").trim();
    fields.push({ name, value: raw.length > 120 ? `${raw.slice(0, 117)}…` : raw });
  }
  return {
    ...(label ? { label } : {}),
    formAction: form.action.slice(0, 400),
    method: (form.getAttribute("method") || "get").toUpperCase().slice(0, 10),
    fields,
  };
}

export function isElementHtml(element: Element): element is HTMLElement {
  if (element instanceof HTMLElement) return true;
  const view = element.ownerDocument.defaultView;
  return Boolean(view?.HTMLElement && element instanceof view.HTMLElement);
}

export function isInputElementCrossRealm(element: Element): element is HTMLInputElement {
  if (element instanceof HTMLInputElement) return true;
  const view = element.ownerDocument.defaultView;
  return Boolean(view?.HTMLInputElement && element instanceof view.HTMLInputElement);
}

export function isTextAreaElementCrossRealm(element: Element): element is HTMLTextAreaElement {
  if (element instanceof HTMLTextAreaElement) return true;
  const view = element.ownerDocument.defaultView;
  return Boolean(view?.HTMLTextAreaElement && element instanceof view.HTMLTextAreaElement);
}

/**
 * Returns the inner editable element of a same-origin iframe:
 * 1. If an editable control (`<input>`, `<textarea>`, `[contenteditable]`, nested shadow/iframe)
 *    is currently focused inside the iframe (`frameDoc.activeElement`), return it directly.
 * 2. Otherwise fall back to rich-text iframe editors (`designMode="on"`, editable body, `[contenteditable]`).
 */
export function editableIframeTarget(element: Element, depth = 0): HTMLElement | undefined {
  if (depth > 3) return undefined;
  const view = element.ownerDocument.defaultView;
  const isIframe =
    element instanceof HTMLIFrameElement ||
    Boolean(view?.HTMLIFrameElement && element instanceof view.HTMLIFrameElement);
  if (!isIframe) return undefined;
  try {
    const frameDoc = (element as HTMLIFrameElement).contentDocument;
    if (!frameDoc) return undefined;
    // Prefer the actually focused editable control inside the same-origin iframe (e.g. after click_at)
    let frameActive: Element | null = frameDoc.activeElement;
    while (frameActive?.shadowRoot?.activeElement) {
      frameActive = frameActive.shadowRoot.activeElement;
    }
    if (frameActive && frameActive !== frameDoc.body && frameActive !== frameDoc.documentElement) {
      const nested = editableIframeTarget(frameActive, depth + 1);
      if (nested) return nested;
      if (isElementHtml(frameActive) && textEditable(frameActive)) {
        return frameActive;
      }
    }
    if (frameDoc.designMode === "on" && frameDoc.body) return frameDoc.body;
    if (
      frameDoc.body &&
      (frameDoc.body.isContentEditable ||
        (frameDoc.body.hasAttribute("contenteditable") &&
          frameDoc.body.getAttribute("contenteditable")?.toLowerCase() !== "false"))
    ) {
      return frameDoc.body;
    }
    const editable = frameDoc.querySelector("[contenteditable]:not([contenteditable='false'])");
    return editable && isElementHtml(editable) ? editable : undefined;
  } catch {
    return undefined;
  }
}

export function isCrossOriginIframe(element: Element): boolean {
  if (!(element instanceof HTMLIFrameElement)) return false;
  try {
    return element.contentDocument === null;
  } catch {
    return true;
  }
}

export function elementText(element: Element): string {
  const iframeEditable = editableIframeTarget(element);
  if (iframeEditable) {
    if (isSensitiveField(iframeEditable)) {
      throw new PageControlError("PERMISSION_DENIED", "拒绝读取敏感字段");
    }
    return (iframeEditable.innerText || iframeEditable.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 50_000);
  }
  if (isSensitiveField(element)) {
    throw new PageControlError("PERMISSION_DENIED", "拒绝读取敏感字段");
  }
  const value =
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
      ? element.value
      : "";
  return ((element as HTMLElement).innerText || value || element.textContent || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 50_000);
}

export function textEditable(element: Element): boolean {
  if (isInputElementCrossRealm(element))
    return ![
      "button",
      "submit",
      "reset",
      "image",
      "hidden",
      "file",
      "checkbox",
      "radio",
      "color",
      "range",
    ].includes(element.type);
  if (isTextAreaElementCrossRealm(element)) return true;
  if (editableIframeTarget(element)) return true;
  return (
    isElementHtml(element) &&
    (element.isContentEditable === true ||
      (element.hasAttribute("contenteditable") &&
        element.getAttribute("contenteditable")?.toLowerCase() !== "false"))
  );
}

export function pageText(
  document: Document,
  maxChars: number,
): { text: string; truncated: boolean } {
  const body = document.body.cloneNode(true);
  if (!(body instanceof HTMLElement)) return { text: "", truncated: false };
  for (const excluded of body.querySelectorAll(
    "script,style,noscript,[data-duoflow-root],[data-duoflow-modification]",
  )) {
    excluded.remove();
  }
  const complete = (body.textContent ?? "").replace(/\s+/g, " ").trim();
  return { text: complete.slice(0, maxChars), truncated: complete.length > maxChars };
}

export function pageHtml(
  document: Document,
  selector: string | undefined,
  maxLength: number,
  offset = 0,
): {
  html: string;
  totalLength: number;
  offset: number;
  nextOffset: number | null;
  truncated: boolean;
} {
  let complete: string;
  if (selector) {
    let elements: Element[];
    try {
      elements = [...document.querySelectorAll(selector)];
    } catch {
      throw new PageControlError("NOT_FOUND", "The html selector is invalid");
    }
    complete = elements.map((element) => element.outerHTML).join("");
  } else {
    complete = document.documentElement?.outerHTML ?? "";
  }
  const start = Math.max(0, Math.min(offset, complete.length));
  const end = Math.min(complete.length, start + maxLength);
  const truncated = end < complete.length;
  return {
    html: complete.slice(start, end),
    totalLength: complete.length,
    offset: start,
    nextOffset: truncated ? end : null,
    truncated,
  };
}

export function isClickableTargetReady(document: Document, element: Element): boolean {
  if (!isVisible(element)) return false;
  const control = element.closest(
    "button,a,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=tab],[role=option]",
  );
  if (
    !control ||
    !isVisible(control) ||
    ("disabled" in control && Boolean((control as HTMLButtonElement).disabled)) ||
    control.matches(":disabled") ||
    control.getAttribute("aria-disabled") === "true"
  ) {
    return false;
  }
  const view = document.defaultView;
  for (let current: Element | null = control; current; current = current.parentElement) {
    if (current.hasAttribute("inert")) return false;
  }
  if (
    view?.getComputedStyle(control).pointerEvents === "none" ||
    (element !== control && view?.getComputedStyle(element).pointerEvents === "none")
  ) {
    return false;
  }
  const rect = control.getBoundingClientRect();
  const docRect = document.documentElement?.getBoundingClientRect?.();
  const hasLayoutGeometry =
    (docRect !== undefined && (docRect.width > 0 || docRect.height > 0)) ||
    rect.width > 0 ||
    rect.height > 0 ||
    rect.left !== 0 ||
    rect.top !== 0 ||
    typeof document.elementFromPoint === "function";
  if (hasLayoutGeometry && (rect.width <= 0 || rect.height <= 0)) {
    return false;
  }
  if (typeof document.elementFromPoint === "function") {
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    if (
      view &&
      typeof view.innerWidth === "number" &&
      view.innerWidth > 0 &&
      view.innerHeight > 0
    ) {
      if (centerX < 0 || centerY < 0 || centerX > view.innerWidth || centerY > view.innerHeight) {
        return false;
      }
    }
    let hit = document.elementFromPoint(centerX, centerY);
    while (hit?.shadowRoot?.elementFromPoint) {
      const inner = hit.shadowRoot.elementFromPoint(centerX, centerY);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit) return false;
    if (
      hit !== control &&
      !control.contains(hit) &&
      hit !== element &&
      !element.contains(hit) &&
      !isExtensionMutationTarget(hit)
    ) {
      return false;
    }
  }
  return true;
}

export function isVisible(element: Element): boolean {
  if (!(element instanceof HTMLElement) || !element.isConnected || element.hidden) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style?.display !== "none" && style?.visibility !== "hidden" && style?.opacity !== "0";
}

const SENSITIVE_STORAGE_TERMS = new Set([
  "auth",
  "authentication",
  "authorization",
  "cookie",
  "jwt",
  "key",
  "password",
  "passwd",
  "secret",
  "token",
]);

export function containsSensitiveTerm(value: string): boolean {
  const terms = value
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z\d]+/u)
    .filter(Boolean);
  return (
    terms.some((term) => SENSITIVE_STORAGE_TERMS.has(term)) ||
    terms.some((term) => /^(?:api|access|private|public|client)key$/u.test(term)) ||
    /\b(?:bearer|basic)\s+[a-z\d._~+/-]+=*/iu.test(value) ||
    /\beyJ[a-z\d_-]*\.[a-z\d_-]+\.[a-z\d_-]+\b/iu.test(value)
  );
}

export function redactStorageValue(key: string, value: string, reveal = false) {
  if (reveal) {
    return { value: value.slice(0, 20_000), truncated: value.length > 20_000 };
  }
  const redacted = containsSensitiveTerm(key) || containsSensitiveTerm(value);
  return redacted
    ? { value: "[redacted]", redacted: true, truncated: false }
    : { value: value.slice(0, 2_000), truncated: value.length > 2_000 };
}

export function storageEntries(storage: Storage, reveal = false) {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key !== null)
    .sort()
    .map((key) => {
      const complete = storage.getItem(key) ?? "";
      return { key, ...redactStorageValue(key, complete, reveal) };
    });
}

export function cookieEntries(document: Document) {
  return document.cookie
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const separator = part.indexOf("=");
      const rawName = separator < 0 ? part : part.slice(0, separator);
      try {
        return { key: decodeURIComponent(rawName) };
      } catch {
        return { key: rawName };
      }
    });
}
