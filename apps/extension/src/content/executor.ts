import { PRODUCT_NAME } from "@duoflow/brand";
import type { PageAnnotationRecord } from "@duoflow/contracts";
import type { LifecycleHookCommand, LifecycleHookManager } from "../features/agent/lifecycle-hooks";
import type {
  OperationPointerActivity,
  OperationPointerSessionSource,
} from "../features/agent/operation-pointer-state";
import type {
  PageAutomationCommand,
  PageAutomationManager,
} from "../features/agent/page-automation";
import type { NativeHttpSource } from "../features/page-control/native-http-observer";
import {
  type BatchActionsCommand,
  type ClickAtCommand,
  type ClickAtTargetResolution,
  type ClickCommand,
  ClickCommandSchema,
  type DragCommand,
  type DragPathCommand,
  type InputCommand,
  type PageCommand,
  PageCommandSchema,
  PageControlError,
  type PageSnapshot,
  type PointerEffect,
  type ResolveClickAtCommand,
} from "../features/page-control/types";
import { base64ByteLength, uploadFileSizeViolation } from "../features/page-control/upload-policy";
import {
  type PageAnnotationMutationHandler,
  type PageAnnotationRefreshHandler,
  PageAnnotationRenderer,
  type PageAnnotationRetryHandler,
  ResearchAnchorRenderer,
} from "../features/research/annotation-renderer";
import { createTextQuoteForText } from "../features/research/text-quote";
import { abortableDelay } from "../platform/async/abortable-delay";
import { pageUiStateFor } from "../platform/ui/page-ui-state";
import { preferredScrollBehavior } from "../platform/ui/reduced-motion";
import {
  type ActionCausalDelta,
  type CausalDeltaCapture,
  type CausalDeltaNetworkItem,
  startCausalDeltaCapture,
} from "./action-causal-delta";
import { type CoachOverlay, createCoachOverlay } from "./coach-overlay";
import { waitForDocumentReady } from "./document-ready";
import {
  checkElement,
  clickElementAt,
  dragElement,
  hoverElement,
  inputElement,
  pressElementKey,
  selectElementOptions,
  uploadElementFiles,
} from "./dom-actions";
import {
  createDomSnapshot,
  type DomSnapshotOptions,
  type ElementFingerprint,
  elementFingerprint,
  findUniqueReboundElement,
  fingerprintsMatch,
  isCloseIconControl,
} from "./dom-snapshot";
import { createHumanTakeoverGuard, type HumanTakeoverGuard } from "./human-takeover-guard";
import { observeMonitor } from "./monitor-observation";
import { MouseActivityTracker } from "./mouse-activity";
import { type NetworkObservation, NetworkObserver, NetworkReplayError } from "./network-observer";
import { type AgentOperationPointer, createAgentOperationPointer } from "./operation-pointer";
import { PageContentService } from "./page-content";
import { extractReadablePageContent } from "./page-export";
import { PageModificationRegistry, type RunUiTool } from "./page-modifications";
import { resolveUserPasswordTarget } from "./password-target";
import { fieldValue, isSensitiveField } from "./redaction";
import {
  closeAllSandboxVerifications,
  closeSandboxVerification,
  scrollSandboxVerification,
  verifyInSandbox,
} from "./sandbox-verifier";
import { createSkillRecordingController, type SkillRecordingController } from "./skill-recording";
import {
  createSkillRecordingBar,
  SKILL_RECORDING_FINISH_EVENT,
  type SkillRecordingBar,
  type SkillRecordingFinishDetail,
} from "./skill-recording-bar";

interface NearbyInteractiveCandidate {
  idx?: number;
  label: string;
  x: number;
  y: number;
  distPx: number;
}

interface ClickOutcome {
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

const EXCLUSIVE_PROMPT_GATED_COMMANDS = new Set<PageCommand["type"]>([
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

const FAILURE_MONITORED_COMMANDS = new Set<PageCommand["type"]>([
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

const WRITE_SUCCESS_COMMANDS = new Set<PageCommand["type"]>([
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

interface BatchStepReceipt {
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

interface BatchActionsOutcome {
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

function clickEffectSignature(element: Element): string {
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

function uploadInputName(input: HTMLInputElement): string {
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

function asUploadInput(element: Element | null): HTMLInputElement | null {
  if (!element) return null;
  if (element.tagName === "LABEL") {
    const label = element as HTMLLabelElement;
    element = label.control ?? label.querySelector('input[type="file"]');
  }
  return element?.tagName === "INPUT" && element.getAttribute("type")?.toLowerCase() === "file"
    ? (element as HTMLInputElement)
    : null;
}

function uploadAccepts(input: HTMLInputElement, file: { name: string; mimeType: string }): boolean {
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

function isExtensionMutationTarget(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return (
    element !== null &&
    element.closest("[data-duoflow-root], [data-duoflow-owned], .wa-root") !== null
  );
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

function mayNavigateCurrentTab(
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

function coordinateActionTarget(target: Element): Element {
  return (
    target.closest(
      'a[href],button,input,select,textarea,[contenteditable],[tabindex],[role="button"],[role="link"],[role="menuitem"]',
    ) ?? target
  );
}

function deepElementFromPoint(document: Document, x: number, y: number): Element | null {
  let hit = document.elementFromPoint?.(x, y) ?? null;
  while (hit?.shadowRoot?.elementFromPoint) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

function isAcceptableElementHit(element: Element, hit: Element | null): boolean {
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

function resolveUnobstructedHitPoint(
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

function isOwnedByDocumentTree(element: Element, topDocument: Document): boolean {
  if (!element.isConnected) return false;
  if (element.ownerDocument === topDocument) return true;
  try {
    let curDoc: Document | null = element.ownerDocument;
    let depth = 0;
    while (curDoc && curDoc !== topDocument && depth < 4) {
      const frameEl: Element | null = curDoc.defaultView?.frameElement ?? null;
      if (!frameEl || !frameEl.isConnected) return false;
      curDoc = frameEl.ownerDocument;
      depth += 1;
    }
    return curDoc === topDocument;
  } catch {
    return false;
  }
}

function elementTopViewportRect(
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

function clickTargetStillMatches(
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

function notifyReadingAidChange(
  document: Document,
  detail:
    | { action: "upsert"; record: Extract<PageCommand, { type: "renderReadingAid" }>["record"] }
    | { action: "remove"; ids: string[] },
): void {
  document.defaultView?.dispatchEvent(new CustomEvent("__wa_ra", { detail }));
}

function hitDescription(element: Element): string {
  const className = typeof element.className === "string" ? element.className.trim() : "";
  const classHint = className
    ? `.${className.split(/\s+/u).filter(Boolean).slice(0, 2).join(".")}`
    : "";
  return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : classHint}`;
}

function clickTargetRisk(element: Element): ClickAtTargetResolution["risk"] {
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

export { clickTargetRisk };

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

function isElementHtml(element: Element): element is HTMLElement {
  if (element instanceof HTMLElement) return true;
  const view = element.ownerDocument.defaultView;
  return Boolean(view?.HTMLElement && element instanceof view.HTMLElement);
}

function isInputElementCrossRealm(element: Element): element is HTMLInputElement {
  if (element instanceof HTMLInputElement) return true;
  const view = element.ownerDocument.defaultView;
  return Boolean(view?.HTMLInputElement && element instanceof view.HTMLInputElement);
}

function isTextAreaElementCrossRealm(element: Element): element is HTMLTextAreaElement {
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
function editableIframeTarget(element: Element, depth = 0): HTMLElement | undefined {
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

function isCrossOriginIframe(element: Element): boolean {
  if (!(element instanceof HTMLIFrameElement)) return false;
  try {
    return element.contentDocument === null;
  } catch {
    return true;
  }
}

function elementText(element: Element): string {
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

function textEditable(element: Element): boolean {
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

function pageText(document: Document, maxChars: number): { text: string; truncated: boolean } {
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

function pageHtml(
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

function isClickableTargetReady(document: Document, element: Element): boolean {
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

function isVisible(element: Element): boolean {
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

function containsSensitiveTerm(value: string): boolean {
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

function redactStorageValue(key: string, value: string, reveal = false) {
  if (reveal) {
    return { value: value.slice(0, 20_000), truncated: value.length > 20_000 };
  }
  const redacted = containsSensitiveTerm(key) || containsSensitiveTerm(value);
  return redacted
    ? { value: "[redacted]", redacted: true, truncated: false }
    : { value: value.slice(0, 2_000), truncated: value.length > 2_000 };
}

function storageEntries(storage: Storage, reveal = false) {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key !== null)
    .sort()
    .map((key) => {
      const complete = storage.getItem(key) ?? "";
      return { key, ...redactStorageValue(key, complete, reveal) };
    });
}

function cookieEntries(document: Document) {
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

export class ContentPageExecutor {
  private readonly lifetime = new AbortController();
  private revision = 0;
  private elements = new Map<number, Element>();
  private readonly snapshotHistory = new Map<
    number,
    {
      url: string;
      entries: Map<number, { element: Element; fingerprint: ElementFingerprint }>;
    }
  >();
  private readonly modifications: PageModificationRegistry;
  private readonly mouseActivity: MouseActivityTracker;
  private readonly network: NetworkObserver;
  private trajectoryObservers:
    | {
        network(entry: NetworkObservation): void;
        pointer(data: { kind: string; x: number; y: number }): void;
      }
    | undefined;
  private readonly researchAnchorRenderer = new ResearchAnchorRenderer();
  private readonly pageAnnotationRenderer: PageAnnotationRenderer;
  private readonly pageAnnotations = new Map<string, PageAnnotationRecord>();
  private pendingPageAnnotationReconcile:
    | { batchId: string; records: Map<string, PageAnnotationRecord> }
    | undefined;
  private readonly researchAnchors = new Map<
    string,
    Extract<PageCommand, { type: "renderReadingAid" }>["record"]
  >();
  private readonly coordinateTargetTokens = new WeakMap<
    Element,
    { actionTarget: Element; token: string }
  >();
  private readonly pageContent: PageContentService;
  private readonly pageResourceLeases = new Map<string, () => void>();
  private readonly pendingUploadTargets = new Map<
    string,
    { element: HTMLInputElement; expiresAt: number }
  >();
  private operationPointer: AgentOperationPointer | undefined;
  private operationPointerEnabled = true;
  private scrollGlideStep = 0;
  private operationPointerActivity: OperationPointerActivity = {
    phase: "idle",
    active: false,
  };
  private operationPointerActions: Parameters<OperationPointerSessionSource["update"]>[1] = {};
  private frameOperationPointerTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly relayFrameOperationPointer:
    | ((action: FrameOperationPointerAction) => void)
    | undefined;
  readonly operationPointerSource: OperationPointerSessionSource = (() => {
    const getDocumentId = () => this.documentId;
    return {
      get documentId() {
        return getDocumentId();
      },
      update: (activity, actions) => {
        this.operationPointerActivity = { ...activity };
        this.operationPointerActions = actions;
        if (activity.active) this.clearFrameOperationPointerTimer();
        this.operationPointer?.setAgentActivity(this.operationPointerActivity);
        if (activity.active) {
          this.getHumanTakeoverGuard()?.setActive(true);
        } else {
          this.humanTakeoverGuard?.setActive(false);
        }
      },
      clear: () => {
        this.operationPointerActions = {};
        this.operationPointerActivity = {
          phase: "idle",
          active: false,
        };
        this.operationPointer?.setAgentActivity(this.operationPointerActivity);
        this.humanTakeoverGuard?.setActive(false);
      },
    };
  })();
  private operationPointerPace: "normal" | "demo" = "normal";
  private humanTakeoverGuard: HumanTakeoverGuard | undefined;
  private coachOverlay: CoachOverlay | undefined;
  private skillRecording: SkillRecordingController | undefined;
  private skillRecordingBar: SkillRecordingBar | undefined;
  private skillRecordingConversationId: string | undefined;
  private lastVisualRegions = new Map<
    string,
    {
      id: string;
      label: string;
      x: number;
      y: number;
      width: number;
      height: number;
      markCount: number;
    }
  >();
  private lastVisualGroundingViewport:
    | { width: number; height: number; scrollY: number; capturedAt: number }
    | undefined;
  private readonly releasePageUi: () => void;

  constructor(
    private readonly document: Document,
    readonly documentId: string,
    runUiTool?: RunUiTool,
    private readonly pageAutomation?: PageAutomationManager,
    private readonly lifecycleHooks?: LifecycleHookManager,
    options: {
      nativeHttp?: NativeHttpSource;
      isPageNetworkHookEnabled?: () => boolean;
      retryPageAnnotation?: PageAnnotationRetryHandler;
      mutatePageAnnotations?: PageAnnotationMutationHandler;
      refreshPageAnnotation?: PageAnnotationRefreshHandler;
      relayFrameOperationPointer?: (action: FrameOperationPointerAction) => void;
    } = {},
  ) {
    this.relayFrameOperationPointer = options.relayFrameOperationPointer;
    this.pageAnnotationRenderer = new PageAnnotationRenderer(
      options.retryPageAnnotation
        ? async (record) => {
            const updated = await options.retryPageAnnotation?.(record);
            if (!updated) throw new PageControlError("NOT_FOUND", "重试未返回标注记录");
            this.pageAnnotations.set(updated.id, updated);
            return updated;
          }
        : undefined,
      document,
      true,
      options.mutatePageAnnotations,
      options.refreshPageAnnotation,
    );
    this.modifications = new PageModificationRegistry(document, runUiTool);
    this.mouseActivity = new MouseActivityTracker(document);
    this.network = new NetworkObserver(
      document.defaultView?.performance ?? performance,
      document.defaultView ?? window,
      document,
      options.nativeHttp,
      options.isPageNetworkHookEnabled,
    );
    this.pageContent = new PageContentService(document, documentId, (index) => this.resolve(index));
    this.releasePageUi = pageUiStateFor(document).subscribe(() => {
      if (!pageUiStateFor(document).snapshot()) return;
      this.operationPointer?.dispose();
      this.operationPointer = undefined;
    });
  }

  snapshot(options: DomSnapshotOptions = {}): PageSnapshot {
    const previousSnapshot = this.snapshotHistory.get(this.revision);
    const previousElements =
      previousSnapshot &&
      previousSnapshot.url === this.document.location.href &&
      this.elements.size > 0
        ? new Set(this.elements.values())
        : undefined;
    this.revision += 1;
    const result = createDomSnapshot(this.document, this.documentId, this.revision, {
      ...options,
      ...(previousElements ? { previousElements } : {}),
    });
    this.elements = result.elements;
    const entries = new Map<number, { element: Element; fingerprint: ElementFingerprint }>();
    for (const [idx, element] of result.elements.entries()) {
      entries.set(idx, { element, fingerprint: elementFingerprint(element) });
    }
    this.snapshotHistory.set(this.revision, {
      url: this.document.location.href,
      entries,
    });
    while (this.snapshotHistory.size > 4) {
      const oldest = this.snapshotHistory.keys().next().value;
      if (oldest === undefined) break;
      this.snapshotHistory.delete(oldest);
    }
    const observedJsonApis = this.network.summarizeObservedJsonApis(5);
    return observedJsonApis.length > 0 ? { ...result.snapshot, observedJsonApis } : result.snapshot;
  }

  dispose(): void {
    this.releasePageUi();
    this.lifetime.abort(new PageControlError("STALE_TARGET", "页面执行器已关闭"));
    closeAllSandboxVerifications(this.document);
    this.pageAutomation?.dispose("executor_dispose");
    this.lifecycleHooks?.dispose("executor_dispose");
    this.mouseActivity.dispose();
    this.network.dispose();
    this.researchAnchorRenderer.clear();
    this.pageAnnotationRenderer.dispose();
    this.pageAnnotations.clear();
    this.pendingPageAnnotationReconcile = undefined;
    this.researchAnchors.clear();
    for (const release of this.pageResourceLeases.values()) release();
    this.pageResourceLeases.clear();
    this.pendingUploadTargets.clear();
    this.pageContent.dispose();
    this.stopScriptObserver?.();
    this.stopScriptObserver = undefined;
    this.pendingClickDiff?.dispose();
    this.pendingClickDiff = undefined;
    this.clearFrameOperationPointerTimer();
    this.operationPointer?.dispose();
    this.operationPointer = undefined;
    this.humanTakeoverGuard?.dispose();
    this.humanTakeoverGuard = undefined;
    this.coachOverlay?.dispose();
    this.coachOverlay = undefined;
    this.skillRecordingBar?.dispose();
    this.skillRecordingBar = undefined;
    this.skillRecording?.dispose();
    this.skillRecording = undefined;
  }

  setPageAnnotationHighlightEngine(engine: "mark" | "highlight"): void {
    this.pageAnnotationRenderer.setHighlightEngine(engine);
  }

  setOperationPointerEnabled(enabled: boolean): void {
    this.operationPointerEnabled = enabled;
    if (!enabled) {
      this.clearFrameOperationPointerTimer();
      this.operationPointer?.dispose();
      this.operationPointer = undefined;
      return;
    }
    this.operationPointer?.setEnabled(true);
    this.operationPointer?.setAgentActivity(this.operationPointerActivity);
  }

  setOperationPointerPace(pace: "normal" | "demo"): void {
    this.operationPointerPace = pace === "demo" ? "demo" : "normal";
    this.operationPointer?.setPace(this.operationPointerPace);
  }

  initializeOperationPointer(): void {
    const pointer = this.getOperationPointer();
    pointer?.initialize();
  }

  showOperationPointerFromFrame(
    rect: FrameOperationPointerAction["rect"],
    action: string,
    point?: FrameOperationPointerAction["point"],
  ): boolean {
    const pointer = this.getOperationPointer();
    if (!pointer) return false;
    const parentRunExists = this.operationPointerActivity.runId !== undefined;
    const parentRunActive = parentRunExists && this.operationPointerActivity.active;
    pointer.setAgentActivity(
      parentRunExists
        ? this.operationPointerActivity
        : {
            phase: "tool",
            surface: "main",
            active: true,
          },
    );
    const shown = pointer.showForRect(rect, action, point);
    if (!shown || parentRunActive) return shown;
    this.clearFrameOperationPointerTimer();
    this.frameOperationPointerTimer = setTimeout(() => {
      this.frameOperationPointerTimer = undefined;
      if (this.operationPointer !== pointer) return;
      pointer.setAgentActivity(this.operationPointerActivity);
      pointer.hideNow();
    }, 4_000);
    return true;
  }

  private clearFrameOperationPointerTimer(): void {
    if (this.frameOperationPointerTimer === undefined) return;
    clearTimeout(this.frameOperationPointerTimer);
    this.frameOperationPointerTimer = undefined;
  }

  setTrajectoryObservers(observers: typeof this.trajectoryObservers): void {
    this.trajectoryObservers = observers;
    this.network.observe(observers?.network);
  }
  private getOperationPointer(): AgentOperationPointer | undefined {
    if (
      !this.operationPointerEnabled ||
      this.lifetime.signal.aborted ||
      pageUiStateFor(this.document).snapshot()
    )
      return undefined;
    if (this.operationPointer && !this.operationPointer.root.isConnected) {
      this.operationPointer.dispose();
      this.operationPointer = undefined;
    }
    if (this.operationPointer === undefined) {
      const options = { document: this.document, enabled: true } as const;
      this.operationPointer = createAgentOperationPointer({
        ...options,
        pace: this.operationPointerPace,
        onActivity: (data) => this.trajectoryObservers?.pointer(data),
        onHideCommit: () => this.operationPointerActions.hide?.() ?? Promise.resolve(false),
        ...(this.document.defaultView === null ? {} : { window: this.document.defaultView }),
      });
      this.operationPointer.setAgentActivity(this.operationPointerActivity);
    }
    return this.operationPointer;
  }

  private stopScriptObserver: (() => void) | undefined;
  private pendingClickDiff: CausalDeltaCapture | undefined;

  private startClickDiffObserver(targetElement?: Element): void {
    this.pendingClickDiff?.dispose();
    this.pendingClickDiff = undefined;
    if (this.document.visibilityState === "hidden") return;
    const capture = startCausalDeltaCapture(this.document, this.network, {
      targetElement,
      quietMs: 60,
      maxLifetimeMs: 5_000,
    });
    this.pendingClickDiff = {
      dispose: () => {
        capture.dispose();
        if (this.pendingClickDiff?.dispose === capture.dispose) {
          this.pendingClickDiff = undefined;
        }
      },
      collect: async (settleMs) => {
        try {
          return await capture.collect(settleMs);
        } finally {
          if (this.pendingClickDiff) {
            this.pendingClickDiff = undefined;
          }
        }
      },
    };
  }

  private finishScriptPointerObserver(action?: string): void {
    const finish = this.stopScriptObserver;
    this.stopScriptObserver = undefined;
    if (finish) {
      finish();
      return;
    }
    if (action) {
      if (
        this.operationPointerActivity.runId !== undefined &&
        !this.operationPointerActivity.active
      ) {
        return;
      }
      this.getOperationPointer()?.triggerScanSweep(action);
    }
  }

  private startScriptPointerObserver(action: string): void {
    this.stopScriptObserver?.();
    this.stopScriptObserver = undefined;
    if (!this.operationPointerEnabled || this.lifetime.signal.aborted) return;

    const doc = this.document;
    const view = doc.defaultView;
    let observedInteraction = false;
    let lastCueAt = 0;
    let lastMutatedElement: Element | undefined;
    let lastScrollY = view?.scrollY ?? 0;

    const now = () => Date.now();
    const canEmit = () => {
      const t = now();
      if (t - lastCueAt < 120) return false;
      lastCueAt = t;
      return true;
    };

    const isVisiblePageTarget = (node: Node | null): node is Element => {
      if (!(node instanceof Element) || !node.isConnected || isExtensionMutationTarget(node))
        return false;
      const rect = node.getBoundingClientRect();
      const vw = view?.innerWidth || 1024;
      const vh = view?.innerHeight || 768;
      return (
        rect.width >= 12 &&
        rect.height >= 10 &&
        rect.width < vw * 0.96 &&
        rect.bottom > 0 &&
        rect.top < vh &&
        rect.right > 0 &&
        rect.left < vw
      );
    };

    const onInteraction = (event: Event) => {
      // Only visualize script-synthesized events; never hijack the user's own mouse/keyboard.
      if (event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Element) || !isVisiblePageTarget(target)) return;
      observedInteraction = true;
      if (!canEmit()) return;
      const pointer = this.getOperationPointer();
      if (!pointer) return;
      if (event.type === "contextmenu") {
        pointer.showForElement(target, "脚本右键", { effect: "right-click", detail: "JS 右键" });
        pointer.pulse("right-click", "JS 右键");
      } else if (event.type === "dblclick") {
        pointer.showForElement(target, "脚本双击", { effect: "double-click", detail: "2× JS" });
        pointer.pulse("double-click", "2× JS");
      } else if (event.type === "click") {
        pointer.showForElement(target, "脚本点击", { effect: "script", detail: "点击" });
        pointer.pulse("script", "点击");
      } else if (event.type === "input" || event.type === "change") {
        pointer.showForElement(target, "脚本输入", { effect: "type", detail: "JS 输入" });
      } else if (event.type === "focusin") {
        pointer.showForElement(target, "脚本聚焦", { effect: "script", detail: "聚焦" });
      }
    };

    const onScroll = (event: Event) => {
      // Ignore scrolls driven by the user's own recent wheel/pointer/keyboard input so manual
      // scrolling during run_js never wakes up the agent pointer or ambient glow.
      if (this.humanTakeoverGuard?.hasRecentHumanActivity(500)) return;
      observedInteraction = true;
      if (!canEmit()) return;
      const pointer = this.getOperationPointer();
      if (!pointer) return;
      const currentY = view?.scrollY ?? 0;
      const effect: PointerEffect = currentY < lastScrollY ? "scroll-up" : "scroll-down";
      lastScrollY = currentY;
      const scrollLabel = effect === "scroll-up" ? "↑ 脚本上滚" : "↓ 脚本下滚";
      const target = event.target;
      if (
        target instanceof Element &&
        target !== doc.documentElement &&
        target !== doc.body &&
        isVisiblePageTarget(target)
      ) {
        pointer.showForElement(target, scrollLabel, { effect });
      } else if (view) {
        pointer.moveTo(Math.round(view.innerWidth * 0.52), Math.round(view.innerHeight * 0.6), {
          action: scrollLabel,
          activate: true,
          effect,
        });
      }
    };

    const eventTypes = ["click", "dblclick", "contextmenu", "input", "change", "focusin"] as const;
    for (const type of eventTypes) {
      doc.addEventListener(type, onInteraction, true);
    }
    doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
    view?.addEventListener("scroll", onScroll, { capture: true, passive: true });

    let observer: MutationObserver | undefined;
    if (typeof MutationObserver === "function" && doc.body) {
      observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "childList") {
            for (const added of record.addedNodes) {
              if (isVisiblePageTarget(added)) {
                lastMutatedElement = added;
                return;
              }
            }
          }
          if (isVisiblePageTarget(record.target)) {
            lastMutatedElement = record.target;
          }
        }
      });
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "aria-expanded", "aria-selected", "open", "checked"],
      });
    }

    let cleaned = false;
    const safetyTimer = setTimeout(() => {
      if (!cleaned) this.finishScriptPointerObserver();
    }, 30_000);

    this.stopScriptObserver = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(safetyTimer);
      for (const type of eventTypes) {
        doc.removeEventListener(type, onInteraction, true);
      }
      doc.removeEventListener("scroll", onScroll, true);
      view?.removeEventListener("scroll", onScroll, true);
      observer?.disconnect();

      if (!observedInteraction) {
        if (
          this.operationPointerActivity.runId !== undefined &&
          !this.operationPointerActivity.active
        ) {
          return;
        }
        const pointer = this.getOperationPointer();
        if (!pointer) return;
        if (lastMutatedElement && isVisiblePageTarget(lastMutatedElement)) {
          pointer.showForElement(lastMutatedElement, action, {
            effect: "script",
            detail: "已更新",
          });
        } else {
          pointer.triggerScanSweep(action);
        }
      }
    };
  }

  private showOperationPointer(
    element: Element,
    action: string,
    pulse = false,
    point?: FrameOperationPointerAction["point"],
    effect?: PointerEffect,
    detail?: string,
  ): void {
    // Hidden background tabs cannot display visual pointer animations; skip DOM overlay work & reflows.
    if (this.document.visibilityState === "hidden") return;
    if (!this.operationPointerEnabled) {
      const rect = element.getBoundingClientRect();
      const view = this.document.defaultView;
      if (rect.width > 0 && rect.height > 0 && view) {
        this.relayFrameOperationPointer?.({
          action,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          ...(point ? { point } : {}),
          viewportWidth: view.innerWidth,
          viewportHeight: view.innerHeight,
        });
      }
      return;
    }
    const pointer = this.getOperationPointer();
    const pointerOpts = {
      ...(effect === undefined ? {} : { effect }),
      ...(detail === undefined ? {} : { detail }),
    };
    if (pointer?.showForElement(element, action, pointerOpts) && pulse) {
      pointer.pulse(effect, detail);
    }
  }

  private operationSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
  }

  private async dwellForDemoPointer(signal?: AbortSignal): Promise<void> {
    if (
      !this.operationPointerEnabled ||
      this.operationPointerPace !== "demo" ||
      this.operationPointer?.reducedMotion ||
      this.document.visibilityState === "hidden"
    ) {
      return;
    }
    const opSignal = this.operationSignal(signal);
    if (opSignal.aborted) throw abortError(opSignal);
    await new Promise<void>((resolve, reject) => {
      const view = this.document.defaultView;
      const onAbort = () => {
        if (view) view.clearTimeout(timer);
        else globalThis.clearTimeout(timer);
        reject(abortError(opSignal));
      };
      const done = () => {
        opSignal.removeEventListener("abort", onAbort);
        resolve();
      };
      const timer = view ? view.setTimeout(done, 260) : globalThis.setTimeout(done, 260);
      opSignal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async waitForScrollTargetStable(target: Element, signal: AbortSignal): Promise<void> {
    const view = this.document.defaultView;
    if (!view) return;
    if (signal.aborted) {
      throw abortError(signal);
    }
    // Chrome pauses requestAnimationFrame in background tabs; avoid stalling 2.5s per click/scroll.
    if (this.document.visibilityState === "hidden") {
      if (!target.isConnected) {
        throw new PageControlError("STALE_TARGET", "点击前页面目标已失效");
      }
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const started = view.performance.now();
      let previous: DOMRect | undefined;
      let stableFrames = 0;
      let animationFrame: number | undefined;
      let timeout: number | undefined;
      let rafStallTimer: number | undefined;
      let settled = false;
      const cleanup = () => {
        if (animationFrame !== undefined) view.cancelAnimationFrame(animationFrame);
        if (timeout !== undefined) view.clearTimeout(timeout);
        if (rafStallTimer !== undefined) view.clearTimeout(rafStallTimer);
        signal.removeEventListener("abort", onAbort);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const finishOnRafStall = () => {
        if (settled) return;
        if (!target.isConnected) {
          settled = true;
          cleanup();
          reject(new PageControlError("STALE_TARGET", "点击前页面目标已失效"));
          return;
        }
        finish();
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(abortError(signal));
      };
      const sample = () => {
        animationFrame = undefined;
        if (rafStallTimer !== undefined) {
          view.clearTimeout(rafStallTimer);
          rafStallTimer = undefined;
        }
        if (signal.aborted) {
          onAbort();
          return;
        }
        if (!target.isConnected) {
          settled = true;
          cleanup();
          reject(new PageControlError("STALE_TARGET", "点击前页面目标已失效"));
          return;
        }
        const rect = target.getBoundingClientRect();
        if (
          previous &&
          Math.abs(rect.left - previous.left) < 0.5 &&
          Math.abs(rect.top - previous.top) < 0.5
        ) {
          stableFrames += 1;
        } else {
          stableFrames = 0;
        }
        previous = rect;
        if (
          (stableFrames >= 4 && view.performance.now() - started >= 80) ||
          view.performance.now() - started >= 2500
        ) {
          finish();
          return;
        }
        rafStallTimer = view.setTimeout(finishOnRafStall, 150);
        animationFrame = view.requestAnimationFrame(sample);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      timeout = view.setTimeout(finish, 2500);
      // Chrome pauses rAF in occluded/background windows even when visibilityState === "visible";
      // bail out quickly if rAF stops ticking instead of blocking 2.5s per click/scroll.
      rafStallTimer = view.setTimeout(finishOnRafStall, 150);
      animationFrame = view.requestAnimationFrame(sample);
    });
  }

  private hideOperationPointer(): void {
    if (!this.operationPointerEnabled) this.operationPointer?.hideNow();
  }

  private getHumanTakeoverGuard(): HumanTakeoverGuard | undefined {
    if (this.lifetime.signal.aborted) return undefined;
    if (!this.humanTakeoverGuard) {
      this.humanTakeoverGuard = createHumanTakeoverGuard({
        document: this.document,
        ...(this.document.defaultView === null ? {} : { window: this.document.defaultView }),
        onEmergencyStop: () => {
          void this.operationPointerActions.cancel?.();
        },
      });
    }
    return this.humanTakeoverGuard;
  }

  private getCoachOverlay(): CoachOverlay {
    if (!this.coachOverlay) {
      this.coachOverlay = createCoachOverlay({
        document: this.document,
        ...(this.document.defaultView === null ? {} : { window: this.document.defaultView }),
      });
    }
    return this.coachOverlay;
  }

  private async waitIfExclusivePromptOpen(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw abortError(signal);
    const guard = this.humanTakeoverGuard;
    if (!guard || this.document.visibilityState === "hidden") return;
    await guard.waitIfPaused(signal);
  }

  async click(command: ClickCommand, signal?: AbortSignal): Promise<ClickOutcome> {
    const operationSignal = this.operationSignal(signal);
    if (operationSignal.aborted) throw abortError(operationSignal);
    const parsed = ClickCommandSchema.parse({ type: "click", ...command });
    const target = this.resolve(parsed.index, parsed.revision);
    // Fail closed: submit/commit clicks run only when the background vouches for approval.
    if (!parsed.commitApproved && clickTargetRisk(target) === "page-commit") {
      throw new PageControlError(
        "PERMISSION_DENIED",
        "该点击可能提交表单或产生不可撤销操作，需要用户批准后执行",
      );
    }
    target.scrollIntoView?.({ block: "center", inline: "center" });
    await this.waitForScrollTargetStable(target, operationSignal);
    if (operationSignal.aborted) throw abortError(operationSignal);
    const bounds = target.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    const link = target.closest("a[href]") as HTMLAnchorElement | null;
    const href = link?.href ?? "";
    const clickEffect: PointerEffect =
      parsed.button === "right"
        ? "right-click"
        : (parsed.clickCount ?? 1) >= 2
          ? "double-click"
          : "click";
    const clickAction =
      clickEffect === "right-click" ? "右键点击" : clickEffect === "double-click" ? "双击" : "点击";
    await this.waitIfExclusivePromptOpen(operationSignal);
    this.showOperationPointer(target, clickAction, true, undefined, clickEffect);
    await this.dwellForDemoPointer(operationSignal);
    try {
      if (!clickTargetStillMatches(this.document, target, x, y, link, href)) {
        throw new PageControlError(
          "STALE_TARGET",
          "点击前目标位置或链接已变化，请重新获取页面快照后重试",
        );
      }
      (target as Element & { focus?: () => void }).focus?.();
      if (!clickTargetStillMatches(this.document, target, x, y, link, href)) {
        throw new PageControlError(
          "STALE_TARGET",
          "聚焦后点击目标已变化，请重新获取页面快照后重试",
        );
      }
      const label = elementDisplayLabel(target);
      const outcome = await this.observeClickEffect(
        target,
        () => clickElementAt(target, x, y, parsed),
        undefined,
        mayNavigateCurrentTab(target, parsed),
      );
      return label ? { ...outcome, label } : outcome;
    } finally {
      this.hideOperationPointer();
    }
  }

  private resolveActiveInputTarget(): Element {
    let focused = this.document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    if (
      !focused ||
      ((focused === this.document.body || focused === this.document.documentElement) &&
        !textEditable(focused))
    ) {
      throw new PageControlError(
        "STALE_TARGET",
        "当前页面没有聚焦的可输入元素，请先用 idx 指定或点击输入框后重试",
      );
    }
    return focused;
  }

  async input(command: InputCommand): Promise<void> {
    const resolved =
      command.index === undefined
        ? this.resolveActiveInputTarget()
        : this.resolve(command.index, command.revision);
    const target = editableIframeTarget(resolved) ?? resolved;
    const detail = isSensitiveField(target)
      ? "••••"
      : command.value.length > 0
        ? `${command.value.length} 字符`
        : undefined;
    this.showOperationPointer(resolved, "输入", false, undefined, "type", detail);
    try {
      inputElement(target, command.value, {
        ...(command.allowSensitive === undefined ? {} : { allowSensitive: command.allowSensitive }),
        ...(command.mode === undefined ? {} : { mode: command.mode }),
      });
    } finally {
      this.hideOperationPointer();
    }
  }

  async execute(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const command = PageCommandSchema.parse(input);
    if (EXCLUSIVE_PROMPT_GATED_COMMANDS.has(command.type) && this.humanTakeoverGuard?.isPaused()) {
      await this.waitIfExclusivePromptOpen(this.operationSignal(signal));
    }
    if (
      ["snapshot", "getPageText", "getPageHtml", "resolveText", "extractReadableContent"].includes(
        command.type,
      )
    ) {
      await waitForDocumentReady(this.document, this.lifetime.signal);
    }
    try {
      const result = await this.executeCommand(command, input, signal);
      if (command.type === "batchActions") {
        const outcome = result as BatchActionsOutcome;
        const failedStep = outcome.steps.find((step) => !step.ok);
        if (failedStep) {
          this.humanTakeoverGuard?.recordActionFailure({
            action: `batch:${failedStep.action}`,
            ...(failedStep.error === undefined ? {} : { message: failedStep.error }),
          });
        } else if (outcome.completedCount > 0) {
          this.humanTakeoverGuard?.recordActionSuccess();
        }
      } else if (
        WRITE_SUCCESS_COMMANDS.has(command.type) ||
        (command.type === "observeClickDiff" && command.phase === "collect")
      ) {
        this.humanTakeoverGuard?.recordActionSuccess();
      }
      return result;
    } catch (error) {
      if (
        FAILURE_MONITORED_COMMANDS.has(command.type) &&
        !(error instanceof DOMException && error.name === "AbortError")
      ) {
        const code = error instanceof PageControlError ? error.code : undefined;
        const message = error instanceof Error ? error.message : String(error ?? "");
        // Page-owned overlays/modals occluding clicks (e.g. site login dialogs) are NOT human
        // interference; never open the blocking human-takeover modal for occlusion errors.
        const isPageOcclusion =
          code === "STALE_TARGET" && /遮挡|covered by|视口高度/u.test(message);
        const outcome = isPageOcclusion
          ? undefined
          : this.humanTakeoverGuard?.recordActionFailure({
              action: command.type,
              ...(code === undefined ? {} : { code }),
              message,
            });
        if (error instanceof PageControlError && outcome) {
          if (outcome.promptOpened) {
            throw new PageControlError(
              error.code,
              `${error.message}（已弹出页面独占请求弹窗，正在等待用户确认将页面交给 Agent）`,
            );
          }
          if (outcome.humanInterference) {
            throw new PageControlError(
              error.code,
              `${error.message}（检测到页面同时有用户操作，可能影响了本次执行）`,
            );
          }
        }
      }
      throw error;
    }
  }

  private async executeCommand(
    command: PageCommand,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    switch (command.type) {
      case "snapshot":
        return this.snapshot({
          ...(command.viewportOnly === undefined ? {} : { viewportOnly: command.viewportOnly }),
          ...(command.selector === undefined ? {} : { selector: command.selector }),
        });
      case "classifyTarget": {
        const target =
          command.index === undefined
            ? (this.document.activeElement ?? this.document.body)
            : this.resolve(command.index, command.revision);
        const risk =
          command.key === undefined
            ? clickTargetRisk(target)
            : keyTargetRisk(target, command.key, command.modifiers);
        return {
          risk,
          hit: hitDescription(target).slice(0, 200),
          ...(risk === "page-commit" ? commitTargetFacts(target) : {}),
        };
      }
      case "click":
        return this.click(command, signal);
      case "clickAt":
        return this.clickAt(command, signal);
      case "resolveClickAt": {
        const resolution = this.resolveClickAt(command).resolution;
        if (
          command.expectedTargetToken !== undefined &&
          command.expectedTargetToken !== resolution.targetToken
        ) {
          throw new PageControlError("STALE_TARGET", "The coordinate target has changed");
        }
        return resolution;
      }
      case "input": {
        const operationSignal = this.operationSignal(signal);
        await this.waitIfExclusivePromptOpen(operationSignal);
        await this.input(command);
        let label: string | undefined;
        let readback: { value: string; length: number } | undefined;
        try {
          const el =
            command.index === undefined
              ? this.resolveActiveInputTarget()
              : this.resolve(command.index, command.revision);
          label = elementDisplayLabel(el);
          const iframeEditable = editableIframeTarget(el);
          const readableTarget = iframeEditable ?? el;
          if (!isSensitiveField(readableTarget)) {
            const raw = iframeEditable
              ? (iframeEditable.innerText || iframeEditable.textContent || "").trim()
              : fieldValue(el);
            if (typeof raw === "string") {
              readback = {
                value: raw.length > 500 ? `${raw.slice(0, 500)}…` : raw,
                length: raw.length,
              };
            }
          }
        } catch {
          label = undefined;
        }
        return {
          input: true,
          ...(label ? { label } : {}),
          ...(readback ? readback : {}),
        };
      }
      case "pressKey": {
        const target =
          command.index === undefined
            ? (this.document.activeElement ?? this.document.body)
            : this.resolve(command.index, command.revision);
        // Fail closed: a submitting key needs the background to vouch for approval.
        if (
          !command.commitApproved &&
          keyTargetRisk(target, command.key, command.modifiers) === "page-commit"
        ) {
          throw new PageControlError(
            "PERMISSION_DENIED",
            "该按键可能提交表单或发送内容，需要用户批准后执行",
          );
        }
        const keyCombo = command.modifiers?.length
          ? `${command.modifiers.map((mod) => mod.toUpperCase()).join("+")}+${command.key}`
          : command.key;
        const keyLabel = `⌨ ${keyCombo}`;
        if (command.index !== undefined) {
          this.showOperationPointer(target, keyLabel, true, undefined, "key", keyCombo);
        } else {
          const pointer = this.getOperationPointer();
          pointer?.setAction(keyLabel, { effect: "key", detail: keyCombo });
          pointer?.pulse("key", keyCombo);
        }
        try {
          pressElementKey(target, command.key, command.modifiers);
          return {
            pressed: command.key,
            ...(this.document.visibilityState === "hidden" ? { backgroundTab: true } : {}),
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "selectOption": {
        const operationSignal = this.operationSignal(signal);
        const target = this.resolve(command.index, command.revision);
        await this.waitIfExclusivePromptOpen(operationSignal);
        this.showOperationPointer(target, "选择");
        try {
          const outcome = selectElementOptions(target, command.values);
          return {
            selected: outcome.selected,
            selectedLabels: outcome.selectedLabels,
            ...(outcome.multiple ? { multiple: true } : {}),
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "hover": {
        const target = this.resolve(command.index, command.revision);
        this.humanTakeoverGuard?.suppressFor(1_500);
        this.showOperationPointer(target, "悬停");
        try {
          hoverElement(target);
          return { hovered: true };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "hoverAt": {
        const { target, clientX, clientY } = this.resolveClickAt({
          type: "resolveClickAt",
          x: command.x,
          y: command.y,
          space: command.space,
          ...(command.originX === undefined ? {} : { originX: command.originX }),
          ...(command.originY === undefined ? {} : { originY: command.originY }),
        });
        this.humanTakeoverGuard?.suppressFor(1_500);
        const pointer = this.getOperationPointer();
        if (pointer) {
          pointer.moveTo(clientX, clientY, { action: "悬停", activate: false });
        }
        try {
          hoverElement(target);
          return {
            hovered: true,
            hit: hitDescription(target).slice(0, 200),
            coordinates: { x: Math.round(clientX), y: Math.round(clientY) },
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "check": {
        const operationSignal = this.operationSignal(signal);
        const target = this.resolve(command.index, command.revision);
        await this.waitIfExclusivePromptOpen(operationSignal);
        this.showOperationPointer(target, command.checked ? "勾选" : "切换", true);
        try {
          return { checked: checkElement(target, command.checked) };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "drag":
        this.showOperationPointerForDrag(command);
        try {
          this.drag(command);
          return { dragged: true };
        } finally {
          this.hideOperationPointer();
        }
      case "getVisionMasks":
        return this.getVisionMasks();
      case "getVisualMarks":
        return this.getVisualMarks({
          ...(command.level === undefined ? {} : { level: command.level }),
          ...(command.maxMarks === undefined ? {} : { maxMarks: command.maxMarks }),
          ...(command.refresh === undefined ? {} : { refresh: command.refresh }),
          ...(command.regionId === undefined ? {} : { regionId: command.regionId }),
          ...(command.region === undefined ? {} : { region: command.region }),
        });
      case "dragPath":
        return this.dragPath(command, signal);
      case "sendKeys":
      case "cdpScroll":
      case "cdpBatch":
        throw new PageControlError(
          "PERMISSION_DENIED",
          `${command.type} requires trusted CDP execution on the top-level document`,
        );
      case "prepareUploadTarget": {
        this.prunePendingUploadTargets();
        if (this.pendingUploadTargets.size >= 10) {
          throw new PageControlError("PERMISSION_DENIED", "待处理的文件上传过多，请稍后重试");
        }
        const element = this.resolveUploadInput(command);
        if (element.matches(":disabled")) {
          throw new PageControlError("PERMISSION_DENIED", "上传控件当前处于禁用状态");
        }
        const uploadTargetToken = crypto.randomUUID();
        this.pendingUploadTargets.set(uploadTargetToken, {
          element,
          expiresAt: Date.now() + 120_000,
        });
        return { uploadTargetToken };
      }
      case "releaseUploadTarget": {
        this.pendingUploadTargets.delete(command.uploadTargetToken);
        return { released: true };
      }
      case "uploadFiles": {
        this.prunePendingUploadTargets();
        const pending = command.uploadTargetToken
          ? this.pendingUploadTargets.get(command.uploadTargetToken)
          : undefined;
        if (command.uploadTargetToken) this.pendingUploadTargets.delete(command.uploadTargetToken);
        const target = command.uploadTargetToken
          ? pending?.element
          : this.resolveUploadInput(command);
        if (!target) {
          throw new PageControlError("NOT_FOUND", "上传控件状态已过期，请刷新页面快照后重试");
        }
        if (!this.document.contains(target) || target.type.toLowerCase() !== "file") {
          throw new PageControlError("NOT_FOUND", "上传控件已被移除或失效，请刷新页面快照后重试");
        }
        if (target.matches(":disabled")) {
          throw new PageControlError("PERMISSION_DENIED", "上传控件已禁用，请刷新页面快照后重试");
        }
        if (!target.multiple && command.files.length > 1) {
          throw new PageControlError(
            "PERMISSION_DENIED",
            "上传控件不支持多个文件，或控件状态已变化",
          );
        }
        const files = command.files.map((file) => {
          const size = base64ByteLength(file.base64);
          if (!uploadAccepts(target, file)) {
            throw new PageControlError(
              "PERMISSION_DENIED",
              `文件 ${file.name} 不符合当前上传控件 accept=${target.accept || "(未指定)"}`,
            );
          }
          return { ...file, size };
        });
        const sizeViolation = uploadFileSizeViolation(
          files.map(({ name, size }) => ({ name, bytes: size })),
        );
        if (sizeViolation) throw new PageControlError("PERMISSION_DENIED", sizeViolation);
        this.showOperationPointer(target, "上传", true);
        try {
          uploadElementFiles(target, command.files);
          const names = files.map(({ name }) => name);
          return {
            status: "control_filled",
            serverConfirmed: false,
            fileCount: files.length,
            files: files.map(({ name, size, fileRef, revision }) => ({
              name,
              bytes: size,
              ...(fileRef === undefined ? {} : { fileRef }),
              ...(revision === undefined ? {} : { revision }),
            })),
            message: `已将 ${files.length} 个文件填入上传控件：${names.join(", ")}。网站是否已完成上传尚未确认；结果不明确时不要自动重复上传。`,
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "scroll": {
        const view = this.document.defaultView;
        const docEl = this.document.documentElement;
        const isScrollableElement = (candidate: Element | null): candidate is HTMLElement => {
          if (!view || !(candidate instanceof HTMLElement)) return false;
          if (candidate === docEl || candidate === this.document.body) return false;
          if (isExtensionMutationTarget(candidate)) return false;
          if (candidate.scrollHeight <= candidate.clientHeight + 4) return false;
          const style = view.getComputedStyle(candidate);
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            ["auto", "scroll", "overlay"].includes(style.overflowY)
          );
        };
        const findScrollableForElement = (element: Element): HTMLElement | undefined => {
          if (isScrollableElement(element)) return element;
          let bestChild: HTMLElement | undefined;
          let bestChildArea = 0;
          for (const descendant of element.querySelectorAll("*")) {
            if (!isScrollableElement(descendant)) continue;
            const rect = descendant.getBoundingClientRect();
            const area = Math.max(1, rect.width * rect.height);
            if (area > bestChildArea) {
              bestChildArea = area;
              bestChild = descendant;
            }
          }
          if (bestChild) return bestChild;
          let current: Element | null = element.parentElement;
          while (current) {
            if (isScrollableElement(current)) return current;
            const root = current.getRootNode();
            current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
          }
          return undefined;
        };
        const findScrollableAtPoint = (x: number, y: number): HTMLElement | undefined => {
          const vw = view?.innerWidth || docEl.clientWidth || 0;
          const vh = view?.innerHeight || docEl.clientHeight || 0;
          const px = x > 0 && x <= 1 && y > 0 && y <= 1 && vw > 0 && vh > 0 ? x * vw : x;
          const py = x > 0 && x <= 1 && y > 0 && y <= 1 && vw > 0 && vh > 0 ? y * vh : y;
          let current: Element | null = deepElementFromPoint(this.document, px, py);
          while (current) {
            if (isScrollableElement(current)) return current;
            const root = current.getRootNode();
            current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
          }
          return undefined;
        };
        const visibleViewportArea = (
          element: HTMLElement,
        ): { area: number; left: number; top: number; right: number; bottom: number } => {
          const rect = element.getBoundingClientRect();
          const vw = view?.innerWidth || docEl.clientWidth || 0;
          const vh = view?.innerHeight || docEl.clientHeight || 0;
          if (vw <= 0 || vh <= 0) {
            return {
              area: Math.max(0, rect.width * rect.height),
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
            };
          }
          const left = Math.max(0, rect.left);
          const top = Math.max(0, rect.top);
          const right = Math.min(vw, rect.right);
          const bottom = Math.min(vh, rect.bottom);
          const width = Math.max(0, right - left);
          const height = Math.max(0, bottom - top);
          return { area: width * height, left, top, right, bottom };
        };
        const isContainerVisuallyReachable = (container: HTMLElement): boolean => {
          if (typeof this.document.elementFromPoint !== "function") return true;
          const vw = view?.innerWidth || docEl.clientWidth || 0;
          const vh = view?.innerHeight || docEl.clientHeight || 0;
          if (vw <= 0 || vh <= 0) return true;
          const vis = visibleViewportArea(container);
          const visW = vis.right - vis.left;
          const visH = vis.bottom - vis.top;
          if (visW < 16 || visH < 16) return false;
          const probes: Array<[number, number]> = [
            [vis.left + visW * 0.5, vis.top + visH * 0.5],
            [vis.left + visW * 0.25, vis.top + visH * 0.5],
            [vis.left + visW * 0.75, vis.top + visH * 0.5],
            [vis.left + visW * 0.5, vis.top + visH * 0.25],
            [vis.left + visW * 0.5, vis.top + visH * 0.75],
          ];
          let sawAnyHit = false;
          for (const [px, py] of probes) {
            const hit = deepElementFromPoint(
              this.document,
              Math.min(vw - 1, Math.max(0, px)),
              Math.min(vh - 1, Math.max(0, py)),
            );
            if (!hit) continue;
            sawAnyHit = true;
            if (hit === container || container.contains(hit)) return true;
          }
          // In non-layout test environments (e.g. JSDOM), elementFromPoint may always return null.
          return !sawAnyHit;
        };
        const scrollContainerSync = (
          container: HTMLElement,
          direction: "up" | "down" | "left" | "right" | "top" | "bottom" | undefined,
          stepY: number | undefined,
        ) => {
          const occluded = !isContainerVisuallyReachable(container);
          const beforeTop = container.scrollTop;
          const beforeLeft = container.scrollLeft;
          const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
          const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
          let nextTop = beforeTop;
          if (direction === "left" || direction === "right") {
            const amount =
              stepY ?? Math.round((container.clientWidth || view?.innerWidth || 400) * 0.6);
            const nextLeft = Math.max(
              0,
              Math.min(maxLeft, Math.round(beforeLeft + (direction === "left" ? -amount : amount))),
            );
            container.scrollLeft = nextLeft;
          } else if (direction === "top") {
            nextTop = 0;
          } else if (direction === "bottom") {
            nextTop = maxTop;
          } else if (direction) {
            const amount =
              stepY ?? Math.round((container.clientHeight || view?.innerHeight || 400) * 0.8);
            nextTop = beforeTop + (direction === "up" ? -amount : amount);
          } else {
            container.scrollLeft += command.x ?? 0;
            nextTop = beforeTop + (command.y ?? 0);
          }
          const clamped = Math.max(0, Math.min(maxTop, Math.round(nextTop)));
          container.scrollTop = clamped;
          const afterTop = container.scrollTop;
          const afterLeft = container.scrollLeft;
          return {
            target: hitDescription(container),
            moved: Math.abs(afterTop - beforeTop) > 1 || Math.abs(afterLeft - beforeLeft) > 1,
            scrollTop: Math.round(afterTop),
            maxScrollTop: Math.round(maxTop),
            atTop: afterTop <= 1,
            atBottom: afterTop >= maxTop - 1,
            ...(occluded
              ? {
                  occluded: true,
                  hint: "该滚动容器当前被上层弹窗/遮罩覆盖，屏幕上可能看不到变化；请调用 page_snapshot({ viewportOnly: true }) 定位前台可见区域元素，或调用 scroll({ direction, x, y }) 直接传入目标区域的屏幕坐标",
                }
              : {}),
          };
        };

        let containerReceipt:
          | {
              target: string;
              moved: boolean;
              scrollTop: number;
              maxScrollTop: number;
              atTop: boolean;
              atBottom: boolean;
              occluded?: boolean;
              hint?: string;
            }
          | undefined;
        if (command.index !== undefined) {
          const element = this.resolve(command.index, command.revision);
          const operationSignal = this.operationSignal(signal);
          if (operationSignal.aborted) throw abortError(operationSignal);
          const explicitStepY =
            command.y !== undefined && Number.isFinite(command.y) && Math.abs(command.y) > 0
              ? Math.abs(command.y)
              : undefined;
          const innerTarget =
            command.direction !== undefined ? findScrollableForElement(element) : undefined;
          if (innerTarget) {
            containerReceipt = scrollContainerSync(innerTarget, command.direction, explicitStepY);
            this.showOperationPointer(innerTarget, "滚动");
          } else {
            if ("scrollIntoView" in element && typeof element.scrollIntoView === "function") {
              const beforeRect = element.getBoundingClientRect();
              const vw = view?.innerWidth || docEl.clientWidth || 0;
              const vh = view?.innerHeight || docEl.clientHeight || 0;
              const alreadyInViewport =
                vw > 0 &&
                vh > 0 &&
                beforeRect.width > 0 &&
                beforeRect.height > 0 &&
                beforeRect.top >= 0 &&
                beforeRect.left >= 0 &&
                beforeRect.bottom <= vh &&
                beforeRect.right <= vw;
              if (!alreadyInViewport) {
                element.scrollIntoView({ block: "center", inline: "center" });
                await this.waitForScrollTargetStable(element, operationSignal);
              }
            }
            this.showOperationPointer(element, "滚动");
          }
        } else {
          const pointTarget =
            command.direction !== undefined &&
            command.x !== undefined &&
            command.y !== undefined &&
            command.x > 0 &&
            command.y > 0
              ? findScrollableAtPoint(command.x, command.y)
              : undefined;
          if (pointTarget) {
            containerReceipt = scrollContainerSync(pointTarget, command.direction, undefined);
            this.showOperationPointer(pointTarget, "滚动");
          } else {
            const docScrollable =
              view !== null &&
              view !== undefined &&
              docEl.scrollHeight > (view.innerHeight || 0) + 4;
            const findInnerScrollable = (
              root: ParentNode = this.document,
            ): HTMLElement | undefined => {
              if (!view) return undefined;
              let bestVisible: HTMLElement | undefined;
              let bestVisibleArea = 0;
              let bestFallback: HTMLElement | undefined;
              let bestFallbackArea = 0;
              const candidates = root.querySelectorAll("*");
              for (const candidate of candidates) {
                if (!isScrollableElement(candidate)) continue;
                const vis = visibleViewportArea(candidate);
                if (isContainerVisuallyReachable(candidate)) {
                  if (vis.area >= bestVisibleArea) {
                    bestVisibleArea = vis.area;
                    bestVisible = candidate;
                  }
                } else {
                  const rect = candidate.getBoundingClientRect();
                  const area = rect.width * rect.height;
                  if (area > bestFallbackArea) {
                    bestFallbackArea = area;
                    bestFallback = candidate;
                  }
                }
              }
              return bestVisible ?? bestFallback;
            };
            const findForegroundModalScrollable = (): HTMLElement | undefined => {
              if (!view || typeof this.document.elementFromPoint !== "function") return undefined;
              const vw = view.innerWidth || docEl.clientWidth || 0;
              const vh = view.innerHeight || docEl.clientHeight || 0;
              if (vw <= 0 || vh <= 0) return undefined;
              let current: Element | null = deepElementFromPoint(this.document, vw * 0.5, vh * 0.5);
              while (current && current !== this.document.body && current !== docEl) {
                if (current instanceof HTMLElement && !isExtensionMutationTarget(current)) {
                  const style = view.getComputedStyle(current);
                  const isModalLayer =
                    current.getAttribute("role") === "dialog" ||
                    current.getAttribute("aria-modal") === "true" ||
                    (style.position === "fixed" &&
                      visibleViewportArea(current).area >= vw * vh * 0.25);
                  if (isModalLayer) {
                    if (isScrollableElement(current) && isContainerVisuallyReachable(current)) {
                      return current;
                    }
                    const modalScrollable = findInnerScrollable(current);
                    if (modalScrollable && isContainerVisuallyReachable(modalScrollable)) {
                      return modalScrollable;
                    }
                    return undefined;
                  }
                }
                current = current.parentElement;
              }
              return undefined;
            };
            const scrollTarget =
              findForegroundModalScrollable() ??
              (docScrollable ? undefined : findInnerScrollable());
            const pointerForScroll = this.getOperationPointer();
            const scrollBehavior: ScrollBehavior =
              pointerForScroll?.reducedMotion || this.document.visibilityState === "hidden"
                ? "auto"
                : "smooth";
            const explicitStepY =
              command.y !== undefined && Number.isFinite(command.y) && Math.abs(command.y) > 0
                ? Math.abs(command.y)
                : undefined;
            if (scrollTarget) {
              containerReceipt = scrollContainerSync(
                scrollTarget,
                command.direction,
                explicitStepY,
              );
            } else {
              const beforeTop = Math.round(view?.scrollY ?? docEl.scrollTop ?? 0);
              const viewportH = view?.innerHeight || docEl.clientHeight || 0;
              const maxTop = Math.max(0, Math.round(docEl.scrollHeight - viewportH));
              if (command.direction === "left" || command.direction === "right") {
                const amount =
                  Math.abs(command.x ?? 0) > 0
                    ? Math.abs(command.x)
                    : Math.round((view?.innerWidth ?? 600) * 0.6);
                view?.scrollBy({
                  left: command.direction === "left" ? -amount : amount,
                  behavior: scrollBehavior,
                });
              } else if (command.direction === "top") {
                view?.scrollTo({ top: 0, behavior: scrollBehavior });
              } else if (command.direction === "bottom") {
                view?.scrollTo({
                  top: docEl.scrollHeight,
                  behavior: scrollBehavior,
                });
              } else if (command.direction) {
                const amount = explicitStepY ?? Math.round((view?.innerHeight ?? 0) * 0.8);
                view?.scrollBy({
                  top: command.direction === "up" ? -amount : amount,
                  behavior: scrollBehavior,
                });
              } else {
                view?.scrollBy({ left: command.x, top: command.y, behavior: scrollBehavior });
              }
              if (docScrollable && view) {
                let afterTop = Math.round(view.scrollY ?? docEl.scrollTop ?? 0);
                if (
                  scrollBehavior === "smooth" &&
                  this.document.visibilityState !== "hidden" &&
                  !signal?.aborted
                ) {
                  let lastMeasured = afterTop;
                  let stagnantCount = 0;
                  for (let step = 0; step < 6 && !signal?.aborted; step += 1) {
                    await new Promise<void>((resolve) => setTimeout(resolve, 45));
                    const nextMeasured = Math.round(view.scrollY ?? docEl.scrollTop ?? 0);
                    if (nextMeasured === lastMeasured) {
                      stagnantCount += 1;
                      if (nextMeasured !== beforeTop || stagnantCount >= 2) {
                        afterTop = nextMeasured;
                        break;
                      }
                    } else {
                      stagnantCount = 0;
                      lastMeasured = nextMeasured;
                      afterTop = nextMeasured;
                    }
                  }
                }
                const refreshedMaxTop = Math.max(
                  0,
                  Math.round(docEl.scrollHeight - (view.innerHeight || docEl.clientHeight || 0)),
                );
                containerReceipt = {
                  target: "window",
                  moved: Math.abs(afterTop - beforeTop) > 1,
                  scrollTop: afterTop,
                  maxScrollTop: refreshedMaxTop || maxTop,
                  atTop: afterTop <= 1,
                  atBottom:
                    (refreshedMaxTop || maxTop) > 0 && afterTop >= (refreshedMaxTop || maxTop) - 1,
                };
              }
            }
          }
        }
        if (command.index === undefined && !containerReceipt) {
          const scrollEffect: PointerEffect =
            command.direction === "top"
              ? "scroll-top"
              : command.direction === "bottom"
                ? "scroll-bottom"
                : command.direction === "up" ||
                    (command.direction === undefined && (command.y ?? 0) < 0)
                  ? "scroll-up"
                  : "scroll-down";
          const scrollLabel =
            command.direction === "top"
              ? "⤒ 回到顶部"
              : command.direction === "bottom"
                ? "⤓ 滚到底部"
                : scrollEffect === "scroll-up"
                  ? "↑ 向上滚动"
                  : "↓ 向下滚动";
          const pointer = this.getOperationPointer();
          if (pointer && view) {
            const goingUp = scrollEffect === "scroll-up" || scrollEffect === "scroll-top";
            this.scrollGlideStep = (this.scrollGlideStep + 1) % 2;
            const targetYRatio = goingUp
              ? this.scrollGlideStep === 0
                ? 0.44
                : 0.36
              : this.scrollGlideStep === 0
                ? 0.6
                : 0.68;
            pointer.moveTo(
              Math.round(view.innerWidth * 0.52),
              Math.round(view.innerHeight * targetYRatio),
              { action: scrollLabel, activate: true, effect: scrollEffect },
            );
          } else {
            pointer?.setAction(scrollLabel, { effect: scrollEffect });
          }
        }
        return {
          scrolled: true,
          ...(containerReceipt ?? {}),
          ...(this.document.visibilityState === "hidden" ? { backgroundTab: true } : {}),
        };
      }
      case "getElementText":
        return { text: elementText(this.resolve(command.index, command.revision)) };
      case "getElementRect": {
        const element = this.resolve(command.index, command.revision);
        if (command.pointerAction) this.showOperationPointer(element, command.pointerAction);
        const localRect = element.getBoundingClientRect();
        const rect = elementTopViewportRect(element, this.document);
        if (rect.width <= 0 || rect.height <= 0) {
          this.humanTakeoverGuard?.recordActionFailure({
            action: "getElementRect",
            code: "NOT_FOUND",
            message: "目标元素不可见或已移出视口",
          });
        }
        const offsetX = rect.left - localRect.left;
        const offsetY = rect.top - localRect.top;
        const rawHitPoint =
          element.ownerDocument === this.document
            ? resolveUnobstructedHitPoint(this.document, element, localRect)
            : resolveUnobstructedHitPoint(element.ownerDocument, element, localRect);
        const hitPoint = rawHitPoint
          ? { x: rawHitPoint.x + offsetX, y: rawHitPoint.y + offsetY }
          : undefined;
        const view = this.document.defaultView;
        const docEl = this.document.documentElement;
        const vw = view?.innerWidth || docEl?.clientWidth || 0;
        const vh = view?.innerHeight || docEl?.clientHeight || 0;
        const inViewport =
          vw > 0 &&
          vh > 0 &&
          rect.width > 0 &&
          rect.height > 0 &&
          rect.top >= 0 &&
          rect.left >= 0 &&
          rect.bottom <= vh &&
          rect.right <= vw;
        return {
          x: rect.left + (view?.scrollX ?? 0),
          y: rect.top + (view?.scrollY ?? 0),
          viewportX: rect.left,
          viewportY: rect.top,
          width: rect.width,
          height: rect.height,
          ...(hitPoint ? { hitX: hitPoint.x, hitY: hitPoint.y } : {}),
          ...(inViewport ? { inViewport: true } : {}),
          disabled:
            ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) ||
            element.matches(":disabled") ||
            element.getAttribute("aria-disabled") === "true",
          readOnly:
            (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
            element.readOnly,
          sensitive: isSensitiveField(element),
          editable: textEditable(element),
          constrainedInput:
            element instanceof HTMLInputElement &&
            ["date", "time", "datetime-local", "month", "week", "range", "color"].includes(
              element.type.toLowerCase(),
            ),
          combobox: element.getAttribute("role") === "combobox",
          ...(this.document.visibilityState === "hidden" ? { backgroundTab: true } : {}),
        };
      }
      case "pointerCue": {
        this.humanTakeoverGuard?.suppressFor(3_000);
        if (command.scriptPhase === "start") {
          this.startScriptPointerObserver(command.action);
          return { shown: true };
        }
        if (command.scriptPhase === "end") {
          this.finishScriptPointerObserver(command.action);
          return { shown: true };
        }
        if (this.document.visibilityState === "hidden") {
          return { shown: false, backgroundTab: true };
        }
        const pointer = this.getOperationPointer();
        if (command.index !== undefined) {
          const element = this.resolve(command.index, command.revision);
          this.showOperationPointer(
            element,
            command.action,
            command.pulse,
            undefined,
            command.effect,
            command.detail,
          );
        } else if (command.x !== undefined && command.y !== undefined) {
          let hitStack: Element[] = [];
          try {
            hitStack = this.document.elementsFromPoint?.(command.x, command.y) ?? [];
          } catch {
            hitStack = [];
          }
          if (hitStack.length === 0) {
            const topTarget = this.document.elementFromPoint?.(command.x, command.y);
            if (topTarget) hitStack.push(topTarget);
          }
          const target = hitStack.find((element) => !isExtensionMutationTarget(element));
          if (pointer) {
            const cueOpts = {
              ...(command.effect === undefined ? {} : { effect: command.effect }),
              ...(command.detail === undefined ? {} : { detail: command.detail }),
            };
            pointer.moveTo(command.x, command.y, {
              action: command.action,
              activate: true,
              ...cueOpts,
            });
            if (target) {
              pointer.highlightElement(target, command.action, command.effect);
            } else {
              pointer.showForRect(
                { left: command.x - 16, top: command.y - 16, width: 32, height: 32 },
                command.action,
                { x: command.x, y: command.y },
                cueOpts,
              );
            }
            if (command.pulse) pointer.pulse(command.effect, command.detail);
          } else if (target) {
            this.showOperationPointer(
              target,
              command.action,
              command.pulse,
              {
                x: command.x,
                y: command.y,
              },
              command.effect,
              command.detail,
            );
          }
        } else {
          pointer?.setAction(command.action, {
            ...(command.effect === undefined ? {} : { effect: command.effect }),
            ...(command.detail === undefined ? {} : { detail: command.detail }),
          });
          if (command.pulse) pointer?.pulse(command.effect, command.detail);
        }
        if (command.dwell) await this.dwellForDemoPointer(signal);
        return { shown: true };
      }
      case "verifyElementHit": {
        const element = this.resolve(command.index, command.revision);
        const hitDoc = element.ownerDocument;
        const localRect = element.getBoundingClientRect();
        const topRect = elementTopViewportRect(element, this.document);
        const hitX =
          hitDoc === this.document ? command.x : command.x - (topRect.left - localRect.left);
        const hitY =
          hitDoc === this.document ? command.y : command.y - (topRect.top - localRect.top);
        let hit = deepElementFromPoint(hitDoc, hitX, hitY);
        if (!isAcceptableElementHit(element, hit) && command.dismissActiveInput === true) {
          const active = this.document.activeElement;
          const isModalBlocker =
            hit !== null &&
            (hit.tagName === "IFRAME" ||
              hit.closest(
                "[aria-modal='true'], [role='alertdialog'], [role='dialog'], dialog[open]",
              ) !== null);
          if (
            !isModalBlocker &&
            active instanceof HTMLElement &&
            active !== element &&
            !active.contains(element) &&
            !element.contains(active) &&
            (active instanceof HTMLInputElement ||
              active instanceof HTMLTextAreaElement ||
              active.getAttribute("role") === "combobox")
          ) {
            active.blur();
            hit = deepElementFromPoint(this.document, command.x, command.y);
          }
        }
        if (!isAcceptableElementHit(element, hit)) {
          if (hit && !isExtensionMutationTarget(hit)) {
            const blockerDesc = hitDescription(hit);
            const blockerText = (hit.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 60);
            const detail = blockerText ? `${blockerDesc} ("${blockerText}")` : blockerDesc;
            throw new PageControlError(
              "STALE_TARGET",
              `目标元素被 ${detail} 遮挡（covered by ${detail}）；请先关闭遮挡层或刷新页面快照后重试`,
            );
          }
          throw new PageControlError(
            "STALE_TARGET",
            "The target is covered or changed; refresh the page snapshot before retrying",
          );
        }
        return { verified: true };
      }
      case "verifyElementFocus": {
        let focused = this.document.activeElement;
        while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
        if (command.index === undefined) {
          if (
            !focused ||
            ((focused === this.document.body || focused === this.document.documentElement) &&
              !textEditable(focused))
          ) {
            throw new PageControlError(
              "STALE_TARGET",
              "当前页面没有聚焦的可输入元素，请先用 idx 指定或点击输入框后重试",
            );
          }
          const frameEditable = editableIframeTarget(focused);
          const effectiveTarget = frameEditable ?? focused;
          if (
            command.allowSensitive !== true &&
            (isSensitiveField(focused) || isSensitiveField(effectiveTarget))
          ) {
            throw new PageControlError("PERMISSION_DENIED", "敏感字段需要用户直接输入");
          }
          if (frameEditable) {
            const frameActive = (focused as HTMLIFrameElement).contentDocument?.activeElement;
            if (frameActive !== frameEditable && !frameEditable.contains(frameActive ?? null)) {
              frameEditable.focus();
            }
            return { verified: true };
          }
          if (isCrossOriginIframe(focused)) {
            return { verified: true };
          }
          if (
            !textEditable(focused) ||
            focused.matches(":disabled") ||
            focused.getAttribute("aria-disabled") === "true" ||
            ((isInputElementCrossRealm(focused) || isTextAreaElementCrossRealm(focused)) &&
              focused.readOnly)
          ) {
            throw new PageControlError("PERMISSION_DENIED", "目标不是可编辑文本控件");
          }
          return { verified: true };
        }
        const element = this.resolve(command.index, command.revision);
        const frameEditable = editableIframeTarget(element);
        if (
          !focused ||
          (command.allowSensitive !== true &&
            (isSensitiveField(focused) ||
              isSensitiveField(element) ||
              (frameEditable ? isSensitiveField(frameEditable) : false)))
        )
          throw new PageControlError("PERMISSION_DENIED", "敏感字段需要用户直接输入");
        if (frameEditable && focused === element) {
          const frameActive = (element as HTMLIFrameElement).contentDocument?.activeElement;
          if (frameActive !== frameEditable && !frameEditable.contains(frameActive ?? null)) {
            frameEditable.focus();
          }
          return { verified: true };
        }
        const withinEditor =
          element instanceof HTMLElement &&
          element.isContentEditable &&
          focused instanceof HTMLElement &&
          focused.isContentEditable &&
          element.contains(focused);
        const comboboxAssociated = (() => {
          if (element.getAttribute("role") !== "combobox") return false;
          if (element.contains(focused)) return true;
          const ownedIds = [
            element.getAttribute("aria-controls"),
            element.getAttribute("aria-owns"),
          ]
            .filter((v): v is string => Boolean(v))
            .flatMap((v) => v.trim().split(/\s+/u));
          for (const id of ownedIds) {
            const controlled = this.document.getElementById(id);
            if (controlled && (controlled === focused || controlled.contains(focused))) {
              return true;
            }
          }
          const parent = element.parentElement;
          if (
            parent &&
            parent !== this.document.body &&
            parent !== this.document.documentElement &&
            parent.tagName !== "MAIN" &&
            parent.contains(focused)
          ) {
            return true;
          }
          return false;
        })();
        const comboboxRedirected =
          comboboxAssociated &&
          textEditable(focused) &&
          !focused.matches(":disabled") &&
          focused.getAttribute("aria-disabled") !== "true" &&
          !(
            (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) &&
            focused.readOnly
          );
        if (focused !== element && !withinEditor && !comboboxRedirected)
          throw new PageControlError("STALE_TARGET", "输入焦点已变化，请重新读取页面");
        if (
          (!comboboxRedirected && !textEditable(element)) ||
          element.matches(":disabled") ||
          element.getAttribute("aria-disabled") === "true" ||
          ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
            element.readOnly)
        )
          throw new PageControlError("PERMISSION_DENIED", "目标不是可编辑文本控件");
        return { verified: true };
      }
      case "observeClickDiff": {
        let targetEl: Element | undefined;
        if (command.index !== undefined) {
          try {
            targetEl = this.resolve(command.index, command.revision);
          } catch {
            targetEl = undefined;
          }
        }
        const formatClickDiff = (delta: ActionCausalDelta) => ({
          added: delta.added,
          ...(delta.targetState ? { targetState: delta.targetState } : {}),
          ...(delta.toasts ? { toasts: delta.toasts } : {}),
          ...(delta.validationErrors ? { validationErrors: delta.validationErrors } : {}),
          ...(delta.network ? { network: delta.network } : {}),
          ...(delta.urlChanged ? { urlChanged: delta.urlChanged } : {}),
          ...(delta.focusMovedTo ? { focusMovedTo: delta.focusMovedTo } : {}),
        });
        if (command.phase === "start") {
          this.humanTakeoverGuard?.suppressFor(3_000);
          this.operationPointer?.root.setAttribute("data-passthrough", "1");
          this.startClickDiffObserver(targetEl);
          return { started: true };
        }
        if (command.phase === "collect") {
          this.humanTakeoverGuard?.endSuppression(350);
          this.operationPointer?.root.removeAttribute("data-passthrough");
          if (this.document.visibilityState === "hidden") {
            this.pendingClickDiff?.dispose();
            this.pendingClickDiff = undefined;
            return { added: [] };
          }
          const active = this.pendingClickDiff;
          if (!active) return { added: [] };
          return formatClickDiff(await active.collect(command.settleMs));
        }
        if (this.document.visibilityState === "hidden") {
          return { added: [] };
        }
        this.startClickDiffObserver(targetEl);
        const active = this.pendingClickDiff;
        return active ? formatClickDiff(await active.collect(command.settleMs)) : { added: [] };
      }
      case "getPageText": {
        if (
          typeof input === "object" &&
          input !== null &&
          Object.keys(input).every((key) => key === "type" || key === "maxChars")
        ) {
          return pageText(this.document, command.maxChars ?? 12_000);
        }
        return this.pageContent.read(command);
      }
      case "resolveText":
        return this.pageContent.resolve(command);
      case "extractReadableContent": {
        const targetElement =
          command.scope === "element" && command.index !== undefined
            ? this.resolve(command.index, command.revision)
            : undefined;
        return extractReadablePageContent(this.document, {
          scope: command.scope,
          ...(command.selector === undefined ? {} : { selector: command.selector }),
          ...(targetElement === undefined ? {} : { targetElement }),
          embedImages: command.embedImages,
          maxPendingImages: command.maxPendingImages,
        });
      }
      case "getPageHtml":
        return pageHtml(this.document, command.selector, command.maxLength, command.offset);
      case "getMouseActivity":
        return this.mouseActivity.snapshot(command.limit);
      case "resolveTextQuote":
        return createTextQuoteForText(command.text, this.document.body);
      case "retainPageResource": {
        if (!command.authorizedResourceRefs.includes(command.ref)) {
          throw new PageControlError("PERMISSION_DENIED", "页面资源未被主 Agent 授权");
        }
        const release = this.pageContent.retain(command.ref, {
          ownerConvId: command.ownerConvId,
          ...(command.pageKey === undefined ? {} : { pageKey: command.pageKey }),
        });
        const leaseId = `page_lease_${crypto.randomUUID()}`;
        this.pageResourceLeases.set(leaseId, release);
        return { leaseId };
      }
      case "releasePageResource": {
        const release = this.pageResourceLeases.get(command.leaseId);
        if (!release) return { released: false };
        this.pageResourceLeases.delete(command.leaseId);
        release();
        return { released: true };
      }
      case "resolveAnnotationTarget":
        return this.pageContent.resolveAnnotationTarget({
          kind: command.kind,
          ref: command.ref,
          ownerConvId: command.ownerConvId,
          ...(command.pageKey === undefined ? {} : { pageKey: command.pageKey }),
          authorizedResourceRefs: command.authorizedResourceRefs,
        });
      case "renderPageAnnotations": {
        if (command.action === "beginReconcile") {
          this.pendingPageAnnotationReconcile = {
            batchId: command.batchId as string,
            records: new Map(),
          };
          return { staged: true };
        }
        if (command.action === "appendReconcile") {
          const pending = this.pendingPageAnnotationReconcile;
          if (!pending || pending.batchId !== command.batchId) {
            throw new PageControlError("STALE_TARGET", "页面标注加载已被更新任务取代");
          }
          for (const record of command.records ?? []) {
            pending.records.set(record.id, record);
          }
          return { staged: true, count: pending.records.size };
        }
        if (command.action === "commitReconcile") {
          const pending = this.pendingPageAnnotationReconcile;
          if (!pending || pending.batchId !== command.batchId) {
            throw new PageControlError("STALE_TARGET", "页面标注加载已被更新任务取代");
          }
          this.pageAnnotations.clear();
          for (const [id, record] of pending.records) {
            this.pageAnnotations.set(id, record);
          }
          this.pendingPageAnnotationReconcile = undefined;
          const results = this.pageAnnotationRenderer.render(
            [...this.pageAnnotations.values()],
            this.document.body,
          );
          return { coverage: { storage: true, dom: true }, results };
        }
        if (command.action === "clear") {
          this.pendingPageAnnotationReconcile = undefined;
          if (command.id === undefined) {
            this.pageAnnotations.clear();
          } else {
            this.pageAnnotations.delete(command.id);
          }
        } else if (command.action === "reconcile") {
          this.pendingPageAnnotationReconcile = undefined;
          this.pageAnnotations.clear();
          for (const record of command.records ?? []) this.pageAnnotations.set(record.id, record);
        }
        if (command.action === "verify") {
          return {
            ok: true,
            coverage: { storage: true, dom: true },
            results: this.pageAnnotationRenderer.verify(command.records ?? [], this.document.body),
          };
        }
        const recordsToRender =
          command.action === "reveal" && command.records !== undefined
            ? command.records
            : [...this.pageAnnotations.values()];
        const results = this.pageAnnotationRenderer.render(recordsToRender, this.document.body);
        if (command.action === "reveal") {
          const record =
            command.id === undefined
              ? undefined
              : (command.records?.find((candidate) => candidate.id === command.id) ??
                this.pageAnnotations.get(command.id));
          const mark = record
            ? [...this.document.querySelectorAll<HTMLElement>("[data-duoflow-annotation-v3]")].find(
                (candidate) => candidate.dataset.duoflowAnnotationV3 === record.id,
              )
            : undefined;
          mark?.scrollIntoView?.({
            block: "center",
            behavior: preferredScrollBehavior(this.document.defaultView),
          });
          return {
            ok: true,
            revealed: Boolean(mark),
            coverage: { storage: true, dom: true },
            results,
          };
        }
        return { ok: true, coverage: { storage: true, dom: true }, results };
      }
      case "renderReadingAid": {
        this.researchAnchors.set(command.record.id, command.record);
        const unresolved = this.researchAnchorRenderer.render(
          [...this.researchAnchors.values()],
          this.document.body,
        );
        if (unresolved.some(({ id }) => id === command.record.id)) {
          this.researchAnchors.delete(command.record.id);
          this.researchAnchorRenderer.render(
            [...this.researchAnchors.values()],
            this.document.body,
          );
          throw new PageControlError("NOT_FOUND", "The reading aid text could not be located");
        }
        notifyReadingAidChange(this.document, { action: "upsert", record: command.record });
        return { rendered: true, count: this.researchAnchors.size };
      }
      case "clearReadingAid": {
        let removed = 0;
        for (const id of command.ids) {
          if (this.researchAnchors.delete(id)) removed += 1;
        }
        this.researchAnchorRenderer.render([...this.researchAnchors.values()], this.document.body);
        notifyReadingAidChange(this.document, { action: "remove", ids: command.ids });
        return { removed };
      }
      case "revealResearchAnchor": {
        const detail: { id: string; revealed: boolean } = { id: command.id, revealed: false };
        this.document.defaultView?.dispatchEvent(new CustomEvent("__wa_rar", { detail }));
        return { revealed: detail.revealed };
      }
      case "wait":
        await new Promise((resolve) => setTimeout(resolve, command.milliseconds));
        return { waited: command.milliseconds };
      case "observeMonitor":
        return observeMonitor(this.document, command.selector);
      case "validatePasswordTarget": {
        const inputs = command.selectors.map((selector) =>
          resolveUserPasswordTarget(this.document, selector),
        );
        if (new Set(inputs).size !== inputs.length) throw new Error("多个密码字段不能填写同一目标");
        return { valid: true };
      }
      case "waitFor": {
        const started = Date.now();
        const matches = () => {
          let element: Element | null;
          try {
            element = this.document.querySelector(command.selector);
          } catch {
            throw new PageControlError("NOT_FOUND", "The wait selector is invalid");
          }
          if (command.state === "present") return element !== null;
          if (command.state === "gone") return element === null;
          if (command.state === "visible") return element !== null && isVisible(element);
          if (command.state === "hidden") return element !== null && !isVisible(element);
          return element !== null && isClickableTargetReady(this.document, element);
        };
        while (!matches() && Date.now() - started < command.timeout) {
          await abortableDelay(
            Math.min(command.poll, Math.max(0, command.timeout - (Date.now() - started))),
            this.lifetime.signal,
          );
        }
        const elapsed = Date.now() - started;
        return {
          matched: matches(),
          state: command.state,
          elapsed: command.timeout === 0 ? 0 : elapsed,
        };
      }
      case "storage": {
        if (command.area === "cookie") {
          const entries = cookieEntries(this.document);
          if (command.action === "list") {
            return { area: command.area, count: entries.length, entries };
          }
          if (command.action === "get") {
            return {
              area: command.area,
              key: command.key,
              exists: entries.some(({ key }) => key === command.key),
            };
          }
          if (command.action === "set") {
            this.document.cookie = `${encodeURIComponent(command.key ?? "")}=${encodeURIComponent(command.value ?? "")}; path=/; max-age=31536000; SameSite=Lax`;
            return { area: command.area, set: command.key };
          }
          const targets =
            command.action === "clear" ? entries.map(({ key }) => key) : [command.key];
          for (const key of targets) {
            if (key) {
              this.document.cookie = `${encodeURIComponent(key)}=; path=/; max-age=0; SameSite=Lax`;
            }
          }
          return command.action === "clear"
            ? { area: command.area, cleared: targets.length }
            : { area: command.area, removed: command.key };
        }
        const storage =
          command.area === "sessionStorage"
            ? this.document.defaultView?.sessionStorage
            : this.document.defaultView?.localStorage;
        if (!storage) throw new PageControlError("NOT_FOUND", "Page storage is unavailable");
        if (command.action === "list") {
          const entries = storageEntries(storage, command.reveal === true);
          return { area: command.area, count: entries.length, entries };
        }
        if (command.action === "get") {
          const key = command.key ?? "";
          const value = storage.getItem(key);
          const exposed =
            value === null
              ? { value: null }
              : redactStorageValue(key, value, command.reveal === true);
          return {
            area: command.area,
            key: command.key,
            value: exposed.value,
            ...("redacted" in exposed ? { redacted: exposed.redacted } : {}),
          };
        }
        if (command.action === "set") {
          storage.setItem(command.key ?? "", command.value ?? "");
          return { area: command.area, set: command.key };
        }
        if (command.action === "remove") {
          storage.removeItem(command.key ?? "");
          return { area: command.area, removed: command.key };
        }
        const count = storage.length;
        storage.clear();
        return { area: command.area, cleared: count };
      }
      case "addElement": {
        const reference =
          command.parentIndex === undefined
            ? undefined
            : this.resolve(command.parentIndex, command.revision);
        return {
          modificationId: this.modifications.addElement(
            command.ownerId,
            reference,
            command.position,
            command.element,
          ),
        };
      }
      case "addHtml": {
        let anchor: Element | undefined;
        if (command.anchorIndex !== undefined) {
          anchor = this.resolve(command.anchorIndex, command.revision);
        } else if (command.anchorSelector !== undefined) {
          try {
            anchor = this.document.querySelector(command.anchorSelector) ?? undefined;
          } catch {
            throw new PageControlError("NOT_FOUND", "The HTML anchor selector is invalid");
          }
          if (!anchor) throw new PageControlError("NOT_FOUND", "The HTML anchor was not found");
        }
        return {
          modificationId: this.modifications.addHtml(
            command.ownerId,
            anchor,
            command.position,
            command.html,
          ),
        };
      }
      case "removeElement":
        return {
          modificationId: this.modifications.removeElement(
            command.ownerId,
            this.resolve(command.index, command.revision),
          ),
        };
      case "setStyle":
        return {
          modificationId: this.modifications.setStyle(
            command.ownerId,
            this.resolve(command.index, command.revision),
            command.styles,
          ),
        };
      case "injectCss":
        return { modificationId: this.modifications.injectCss(command.ownerId, command.css) };
      case "createUi": {
        let anchor: Element | undefined;
        if (command.anchorIndex !== undefined && command.revision !== undefined) {
          anchor = this.resolve(command.anchorIndex, command.revision);
        } else if (command.anchorSelector !== undefined) {
          try {
            anchor = this.document.querySelector(command.anchorSelector) ?? undefined;
          } catch {
            throw new PageControlError("NOT_FOUND", "The UI anchor selector is invalid");
          }
          if (!anchor) throw new PageControlError("NOT_FOUND", "The UI anchor was not found");
        }
        return {
          modificationId: this.modifications.createUi(
            command.ownerId,
            command.spec,
            anchor,
            command.position,
            command.ownerConversationId,
            command.ownerRunId,
          ),
        };
      }
      case "cleanupModifications":
        return { removed: this.modifications.cleanup(command.ownerId) };
      case "networkLog":
        if (command.action === "clear") return this.network.clear();
        if (command.action === "inspect") {
          if (!command.networkId) {
            throw new PageControlError("NOT_FOUND", "inspect 操作需要指定 networkId");
          }
          return this.network.inspect({
            networkId: command.networkId,
            ...(command.jsonPath === undefined ? {} : { jsonPath: command.jsonPath }),
            ...(command.fields === undefined ? {} : { fields: command.fields }),
            ...(command.sampleLimit === undefined ? {} : { sampleLimit: command.sampleLimit }),
            ...(command.includeFullProjected === undefined
              ? {}
              : { includeFullProjected: command.includeFullProjected }),
          });
        }
        return this.network.read({
          ...(command.entryType === undefined ? {} : { type: command.entryType }),
          limit: command.limit,
          ...(command.urlIncludes === undefined ? {} : { urlIncludes: command.urlIncludes }),
          ...(command.method === undefined ? {} : { method: command.method }),
          ...(command.statusRange === undefined ? {} : { statusRange: command.statusRange }),
          ...(command.sinceMs === undefined ? {} : { sinceMs: command.sinceMs }),
          ...(command.hasJsonBody === undefined ? {} : { hasJsonBody: command.hasJsonBody }),
        });
      case "replayObservedGet":
        try {
          return await this.network.replayObservedGet(
            {
              networkId: command.networkId,
              queryVariants: command.queryVariants,
              ...(command.jsonPath === undefined ? {} : { jsonPath: command.jsonPath }),
              ...(command.fields === undefined ? {} : { fields: command.fields }),
              maxConcurrency: command.maxConcurrency,
              ...(command.includeFullMerged === undefined
                ? {}
                : { includeFullMerged: command.includeFullMerged }),
            },
            this.operationSignal(signal),
          );
        } catch (error) {
          if (error instanceof NetworkReplayError) {
            throw new PageControlError(error.code, error.message);
          }
          throw error;
        }
      case "verifyCode":
        return verifyInSandbox(this.document, {
          signal: signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
          kind: command.kind,
          source: command.source,
          timeout: command.timeout,
          visual: command.visual,
          ...(command.width === undefined ? {} : { width: command.width }),
          ...(command.height === undefined ? {} : { height: command.height }),
        });
      case "closeVerification":
        return { closed: closeSandboxVerification(this.document, command.id) };
      case "scrollVerification":
        return scrollSandboxVerification(
          this.document,
          command.id,
          command.left,
          command.top,
          signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
        ).then(({ left, top }) => ({ scrolled: true, left, top }));
      case "managePageAutomations":
        return (
          this.pageAutomation?.manage(command.command as PageAutomationCommand, {
            ...(command.command.confirmed === undefined
              ? {}
              : { confirmed: command.command.confirmed }),
          }) ?? { ok: false, code: "unavailable", error: "页面自动化未在当前文档启用" }
        );
      case "manageLifecycleHooks":
        return (
          this.lifecycleHooks?.manage(command.command as LifecycleHookCommand, {
            ...(command.command.confirmed === undefined
              ? {}
              : { confirmed: command.command.confirmed }),
          }) ?? { ok: false, code: "unavailable", error: "生命周期 Hook 未在当前文档启用" }
        );
      case "manageSkillRecording":
        return this.manageSkillRecording(command);
      case "batchActions":
        return this.executeBatchActions(command, signal);
      case "guideOverlay": {
        const overlay = this.getCoachOverlay();
        if (command.action === "clear") {
          return overlay.clear();
        }
        const resolvedSteps = (command.steps ?? []).map((step, i) => ({
          number: i + 1,
          idx: step.idx,
          element: this.resolve(step.idx, step.revision ?? command.revision),
          label: step.label,
          note: step.note,
          allowExecute: step.allowExecute,
        }));
        return overlay.show(resolvedSteps, command.title);
      }
      case "exclusiveControl": {
        if (command.action === "reportFailure") {
          const outcome = this.humanTakeoverGuard?.recordActionFailure({
            ...(command.actionName === undefined ? {} : { action: command.actionName }),
            ...(command.code === undefined ? {} : { code: command.code }),
            ...(command.detail === undefined ? {} : { message: command.detail }),
          });
          return (
            outcome ?? {
              humanInterference: false,
              promptOpened: false,
              mode: "coexisting",
            }
          );
        }
        const guard = this.getHumanTakeoverGuard();
        if (!guard) {
          return {
            granted: false,
            mode: "coexisting",
            reason: command.reason ?? "agent_requested",
          };
        }
        return guard.requestExclusiveControl({
          ...(command.reason === undefined ? {} : { reason: command.reason }),
          ...(command.detail === undefined ? {} : { detail: command.detail }),
          signal: this.operationSignal(signal),
        });
      }
    }
  }

  private async executeBatchActions(
    command: BatchActionsCommand,
    signal?: AbortSignal,
  ): Promise<BatchActionsOutcome> {
    const operationSignal = this.operationSignal(signal);
    if (operationSignal.aborted) throw abortError(operationSignal);
    const initialUrl = this.document.location.href;
    const batchNetCursor = this.network.cursor();
    const causalCapture = startCausalDeltaCapture(this.document, this.network, {
      maxLifetimeMs: 30_000,
    });
    const steps: BatchStepReceipt[] = [];
    let completedCount = 0;
    let sawSettlingAction = false;
    let stoppedReason: "url_changed" | undefined;

    try {
      for (let index = 0; index < command.steps.length; index += 1) {
        if (operationSignal.aborted) throw abortError(operationSignal);
        await this.humanTakeoverGuard?.waitIfPaused(operationSignal);
        if (index > 0 && command.stopOnUrlChange && this.document.location.href !== initialUrl) {
          stoppedReason = "url_changed";
          break;
        }
        const step = command.steps[index]!;
        const stepRevision =
          "revision" in step && step.revision !== undefined ? step.revision : command.revision;

        try {
          if (step.action === "input") {
            await this.input({
              ...(step.idx === undefined ? {} : { index: step.idx }),
              ...(stepRevision === undefined ? {} : { revision: stepRevision }),
              value: step.text,
              ...(step.mode === undefined ? {} : { mode: step.mode }),
              allowSensitive: true,
            });
            let label: string | undefined;
            let readback: { value: string; length: number } | undefined;
            let rawValue: string | undefined;
            try {
              const el =
                step.idx === undefined
                  ? this.resolveActiveInputTarget()
                  : this.resolve(step.idx, stepRevision);
              label = elementDisplayLabel(el);
              const iframeEditable = editableIframeTarget(el);
              const readableTarget = iframeEditable ?? el;
              if (!isSensitiveField(readableTarget)) {
                const raw = iframeEditable
                  ? (iframeEditable.innerText || iframeEditable.textContent || "").trim()
                  : fieldValue(el);
                if (typeof raw === "string") {
                  rawValue = raw;
                  readback = {
                    value: raw.length > 500 ? `${raw.slice(0, 500)}…` : raw,
                    length: raw.length,
                  };
                }
              }
            } catch {
              label = undefined;
            }
            if (
              step.expectValue !== undefined &&
              rawValue !== undefined &&
              rawValue !== step.expectValue
            ) {
              throw new PageControlError(
                "STALE_TARGET",
                `输入回读不匹配: 期望 "${step.expectValue}"，实际 "${rawValue.slice(0, 80)}"`,
              );
            }
            steps.push({
              index,
              action: "input",
              ok: true,
              ...(label ? { label } : {}),
              ...(readback ? readback : {}),
            });
          } else if (step.action === "select") {
            sawSettlingAction = true;
            const target = this.resolve(step.idx, stepRevision);
            this.showOperationPointer(target, "选择");
            let outcome: ReturnType<typeof selectElementOptions>;
            try {
              outcome = selectElementOptions(target, step.values);
            } finally {
              this.hideOperationPointer();
            }
            steps.push({
              index,
              action: "select",
              ok: true,
              selected: outcome.selected,
              selectedLabels: outcome.selectedLabels,
              ...(outcome.multiple ? { multiple: true } : {}),
            });
          } else if (step.action === "check") {
            sawSettlingAction = true;
            const target = this.resolve(step.idx, stepRevision);
            this.showOperationPointer(target, step.checked ? "勾选" : "切换", true);
            let checked = false;
            try {
              checked = checkElement(target, step.checked);
            } finally {
              this.hideOperationPointer();
            }
            steps.push({ index, action: "check", ok: true, checked });
          } else if (step.action === "click") {
            sawSettlingAction = true;
            const outcome = await this.click(
              {
                index: step.idx,
                ...(stepRevision === undefined ? {} : { revision: stepRevision }),
                button: step.button,
                clickCount: step.clickCount,
                modifiers: step.modifiers,
                commitApproved: command.commitApproved === true,
              },
              operationSignal,
            );
            steps.push({
              index,
              action: "click",
              ok: true,
              ...(outcome.label ? { label: outcome.label } : {}),
              verified: outcome.verified,
            });
          } else if (step.action === "pressKey") {
            sawSettlingAction = true;
            const target =
              step.idx === undefined
                ? (this.document.activeElement ?? this.document.body)
                : this.resolve(step.idx, stepRevision);
            if (
              !command.commitApproved &&
              keyTargetRisk(target, step.key, step.modifiers) === "page-commit"
            ) {
              throw new PageControlError(
                "PERMISSION_DENIED",
                "该按键可能提交表单或发送内容，需要用户批准后执行",
              );
            }
            const keyCombo = step.modifiers.length
              ? `${step.modifiers.map((mod) => mod.toUpperCase()).join("+")}+${step.key}`
              : step.key;
            const keyLabel = `⌨ ${keyCombo}`;
            if (step.idx !== undefined) {
              this.showOperationPointer(target, keyLabel, true, undefined, "key", keyCombo);
            } else {
              const pointer = this.getOperationPointer();
              pointer?.setAction(keyLabel, { effect: "key", detail: keyCombo });
              pointer?.pulse("key", keyCombo);
            }
            try {
              pressElementKey(target, step.key, step.modifiers);
            } finally {
              this.hideOperationPointer();
            }
            steps.push({ index, action: "pressKey", ok: true, pressed: step.key });
          } else if (step.action === "hover") {
            const target = this.resolve(step.idx, stepRevision);
            this.showOperationPointer(target, "悬停");
            try {
              hoverElement(target);
            } finally {
              this.hideOperationPointer();
            }
            steps.push({ index, action: "hover", ok: true });
          } else if (step.action === "scroll") {
            await this.execute(
              {
                type: "scroll",
                ...(step.idx === undefined ? {} : { index: step.idx }),
                ...(stepRevision === undefined ? {} : { revision: stepRevision }),
                ...(step.direction === undefined ? {} : { direction: step.direction }),
                x: step.x ?? 0,
                y: step.y ?? 0,
              },
              operationSignal,
            );
            steps.push({ index, action: "scroll", ok: true });
          } else if (step.action === "waitFor") {
            const waited = (await this.execute(
              {
                type: "waitFor",
                selector: step.selector,
                state: step.state,
                timeout: step.timeoutMs,
                poll: 100,
              },
              operationSignal,
            )) as { matched: boolean; state: string; elapsed: number };
            if (!waited.matched) {
              throw new Error(`等待选择器 ${step.selector} (${step.state}) 超时`);
            }
            steps.push({ index, action: "waitFor", ok: true, elapsed: waited.elapsed });
          } else if (step.action === "waitNetwork") {
            const matched = await this.network.waitForNetworkMatch({
              sinceOrder: batchNetCursor,
              ...(step.urlIncludes === undefined ? {} : { urlIncludes: step.urlIncludes }),
              ...(step.method === undefined ? {} : { method: step.method }),
              ...(step.statusMin === undefined ? {} : { statusMin: step.statusMin }),
              ...(step.statusMax === undefined ? {} : { statusMax: step.statusMax }),
              timeoutMs: step.timeoutMs,
              signal: operationSignal,
            });
            if (!matched.matched) {
              throw new Error(
                `等待网络请求${step.urlIncludes ? ` (${step.urlIncludes})` : ""}超时`,
              );
            }
            steps.push({
              index,
              action: "waitNetwork",
              ok: true,
              elapsed: matched.elapsedMs,
              ...(matched.entry?.status !== undefined ? { status: matched.entry.status } : {}),
            });
          }
          completedCount += 1;
        } catch (error) {
          // Security/permission errors and aborts must always fail closed instead of being swallowed.
          if (
            (error instanceof PageControlError && error.code === "PERMISSION_DENIED") ||
            operationSignal.aborted
          ) {
            causalCapture.dispose();
            throw error;
          }
          const message = error instanceof Error ? error.message : String(error);
          steps.push({ index, action: step.action, ok: false, error: message });
          if (command.onError === "abort") {
            const causalDelta = await causalCapture.collect(
              sawSettlingAction ? Math.min(command.settleMs, 240) : 0,
            );
            return {
              ok: false,
              completedCount,
              totalSteps: command.steps.length,
              failedStepIndex: index,
              failedAction: step.action,
              error: message,
              steps,
              causalDelta,
            };
          }
        }
      }

      const causalDelta = await causalCapture.collect(sawSettlingAction ? command.settleMs : 0);
      return {
        ok: true,
        completedCount,
        totalSteps: command.steps.length,
        ...(stoppedReason ? { stoppedReason } : {}),
        steps,
        causalDelta,
      };
    } catch (error) {
      causalCapture.dispose();
      throw error;
    }
  }

  private drag(command: DragCommand): void {
    const source = this.resolve(command.sourceIndex, command.revision);
    if (command.targetIndex !== undefined) {
      const target = this.resolve(command.targetIndex, command.revision);
      if (this.operationPointer) this.operationPointer.highlightElement(target, "拖拽");
      else this.showOperationPointer(target, "拖拽");
      dragElement(source, target, command.mode);
      return;
    }
    const bounds = source.getBoundingClientRect();
    const target = this.document.elementFromPoint?.(
      bounds.left + bounds.width / 2 + command.deltaX,
      bounds.top + bounds.height / 2 + command.deltaY,
    );
    if (!target) throw new PageControlError("NOT_FOUND", "The drag destination is unavailable");
    if (this.operationPointer) this.operationPointer.highlightElement(target, "拖拽");
    else this.showOperationPointer(target, "拖拽");
    dragElement(source, target, command.mode);
  }

  private showOperationPointerForDrag(command: DragCommand): void {
    const source = this.resolve(command.sourceIndex, command.revision);
    this.showOperationPointer(source, "拖拽");
  }

  private getVisionMasks(): {
    viewportWidth: number;
    viewportHeight: number;
    devicePixelRatio: number;
    masks: { x: number; y: number; width: number; height: number }[];
  } {
    const view = this.document.defaultView;
    const vw = Math.max(1, view?.innerWidth ?? this.document.documentElement?.clientWidth ?? 1280);
    const vh = Math.max(1, view?.innerHeight ?? this.document.documentElement?.clientHeight ?? 720);
    const dpr = Math.max(1, Number(view?.devicePixelRatio ?? 1) || 1);
    const masks: { x: number; y: number; width: number; height: number }[] = [];
    const seen = new Set<string>();
    const pad = 4;
    const viewportArea = vw * vh;

    const pushRect = (rect: DOMRect | undefined, allowFullViewport: boolean) => {
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const x1 = Math.max(0, Math.floor(rect.left - pad));
      const y1 = Math.max(0, Math.floor(rect.top - pad));
      const x2 = Math.min(vw, Math.ceil(rect.right + pad));
      const y2 = Math.min(vh, Math.ceil(rect.bottom + pad));
      const w = x2 - x1;
      const h = y2 - y1;
      if (w <= 0 || h <= 0) return;
      if (!allowFullViewport && ((w >= vw - 8 && h >= vh - 8) || w * h >= viewportArea * 0.7)) {
        return;
      }
      const key = `${x1},${y1},${w},${h}`;
      if (seen.has(key)) return;
      seen.add(key);
      masks.push({ x: x1, y: y1, width: w, height: h });
    };

    // 1. Sensitive form controls are ALWAYS masked (fail-closed, never exempted by size).
    const sensitiveInputSelector = [
      'input[type="password"]',
      'input[autocomplete*="cc-"]',
      'input[autocomplete="current-password"]',
      'input[autocomplete="new-password"]',
      'input[autocomplete="one-time-code"]',
    ].join(", ");
    for (const el of this.document.querySelectorAll(sensitiveInputSelector)) {
      pushRect(el.getBoundingClientRect?.(), true);
    }

    // 2. DuoFlow extension UI overlays: skip transparent full-viewport Shadow DOM wrappers
    //    (e.g. #duoflow-page-shell-host, #webassist-agent-pointer) and mask only bounded visible
    //    widgets/badges so the page viewport is never blacked out.
    const ownedOverlaySelector = [
      "[data-duoflow-owned]",
      "[data-duoflow-root]",
      "#duoflow-page-shell-host",
      "#webassist-agent-pointer",
      "#webassist-agent-pointer-toast",
      "#webassist-skill-recording-bar",
      "#webassist-human-takeover-guard",
    ].join(", ");
    for (const el of this.document.querySelectorAll(ownedOverlaySelector)) {
      const rect = el.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      const isFullViewportWrapper =
        (rect.width >= vw - 8 && rect.height >= vh - 8) ||
        rect.width * rect.height >= viewportArea * 0.7;
      if (!isFullViewportWrapper) {
        pushRect(rect, false);
        continue;
      }
      // Inspect Shadow DOM children for actual bounded floating controls (FAB, toast, dialog)
      const shadow = el instanceof HTMLElement ? el.shadowRoot : null;
      if (!shadow) continue;
      for (const child of shadow.querySelectorAll(
        '[role="dialog"], [role="status"], [role="alert"], [role="toolbar"], .toast, .pill, .wa-fab, button',
      )) {
        const style = view?.getComputedStyle?.(child);
        if (
          style &&
          (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")
        ) {
          continue;
        }
        pushRect(child.getBoundingClientRect?.(), false);
      }
    }
    return { viewportWidth: vw, viewportHeight: vh, devicePixelRatio: dpr, masks };
  }

  private getVisualMarks(
    options: {
      level?: "overview" | "detail";
      maxMarks?: number;
      refresh?: "always" | "auto";
      regionId?: string;
      region?: { x: number; y: number; width: number; height: number };
    } = {},
  ): {
    documentId: string;
    revision: number;
    viewportWidth: number;
    viewportHeight: number;
    level: "overview" | "detail";
    hasCanvas: boolean;
    hasForegroundModal: boolean;
    totalForegroundMarks: number;
    canvasRects: { x: number; y: number; width: number; height: number }[];
    regions: {
      id: string;
      label: string;
      x: number;
      y: number;
      width: number;
      height: number;
      markCount: number;
    }[];
    cropViewportRect?: { x: number; y: number; width: number; height: number };
    marks: {
      idx: number;
      x: number;
      y: number;
      width: number;
      height: number;
      category: "close" | "input" | "button" | "link";
      label?: string;
    }[];
  } {
    const level: "overview" | "detail" =
      options.level ?? (options.region || options.regionId ? "detail" : "overview");
    const refresh = options.refresh ?? "auto";
    const defaultMax = level === "detail" ? 40 : 12;
    const maxMarks = options.maxMarks ?? defaultMax;
    const view = this.document.defaultView;
    const vw = Math.max(1, view?.innerWidth ?? this.document.documentElement?.clientWidth ?? 1280);
    const vh = Math.max(1, view?.innerHeight ?? this.document.documentElement?.clientHeight ?? 720);

    const lastHist = this.snapshotHistory.get(this.revision);
    const sameUrl = lastHist?.url === this.document.location.href;
    let connectedCount = 0;
    for (const el of this.elements.values()) {
      if (el.isConnected) connectedCount += 1;
    }
    const shouldRefresh =
      refresh === "always" ||
      this.elements.size === 0 ||
      !sameUrl ||
      connectedCount < Math.ceil(this.elements.size * 0.6);

    if (shouldRefresh) {
      this.snapshot({ viewportOnly: true });
    }

    const deepHitAt = (x: number, y: number): Element | null => {
      let current: Element | null = this.document.elementFromPoint?.(x, y) ?? null;
      let depth = 0;
      while (current && depth < 6) {
        const sr = (current as HTMLElement).shadowRoot;
        if (!sr || typeof sr.elementFromPoint !== "function") break;
        const inner = sr.elementFromPoint(x, y);
        if (!inner || inner === current) break;
        current = inner;
        depth += 1;
      }
      return current;
    };

    // Detect if a foreground fixed modal/dialog is covering viewport center
    const centerHit = deepHitAt(vw * 0.5, vh * 0.5);
    let foregroundModalRoot: Element | null = null;
    for (
      let cur: Element | null = centerHit;
      cur && cur !== this.document.body && cur !== this.document.documentElement;
      cur = cur.parentElement
    ) {
      if (isExtensionMutationTarget(cur)) continue;
      const role = cur.getAttribute("role");
      const style = view?.getComputedStyle(cur);
      const rect = cur.getBoundingClientRect();
      const isModal =
        role === "dialog" ||
        role === "alertdialog" ||
        cur.getAttribute("aria-modal") === "true" ||
        cur.tagName === "DIALOG" ||
        (style?.position === "fixed" && rect.width * rect.height >= vw * vh * 0.15);
      if (isModal) {
        foregroundModalRoot = cur;
        break;
      }
    }

    // Detect visible <canvas> elements >= 80x80 for automatic coordinate grid assistance
    const canvasRects: { x: number; y: number; width: number; height: number }[] = [];
    for (const canvas of this.document.querySelectorAll("canvas")) {
      if (isExtensionMutationTarget(canvas)) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 80) continue;
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) continue;
      const cx = Math.max(1, Math.min(vw - 1, rect.left + rect.width / 2));
      const cy = Math.max(1, Math.min(vh - 1, rect.top + rect.height / 2));
      const hit = deepHitAt(cx, cy);
      if (hit && hit !== canvas && !canvas.contains(hit) && foregroundModalRoot) continue;
      canvasRects.push({
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.min(vw, Math.round(rect.width)),
        height: Math.min(vh, Math.round(rect.height)),
      });
    }

    const categorize = (el: Element): "close" | "input" | "button" | "link" => {
      if (isCloseIconControl(el)) return "close";
      const tag = el.tagName;
      const role = (el.getAttribute("role") || "").toLowerCase();
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        el.hasAttribute("contenteditable") ||
        role === "textbox" ||
        role === "searchbox" ||
        role === "combobox"
      ) {
        return "input";
      }
      if (tag === "A" || role === "link") return "link";
      return "button";
    };

    const isReachableForeground = (
      el: Element,
      rect: { left: number; top: number; width: number; height: number },
    ): boolean => {
      if (el.ownerDocument !== this.document) return true;
      if (typeof this.document.elementFromPoint !== "function") return true;
      const cx = Math.max(1, Math.min(vw - 1, rect.left + rect.width / 2));
      const cy = Math.max(1, Math.min(vh - 1, rect.top + rect.height / 2));
      const hit = deepHitAt(cx, cy);
      if (!hit) return true;
      if (isExtensionMutationTarget(hit)) return false;
      return hit === el || el.contains(hit) || hit.contains(el);
    };

    this.lastVisualGroundingViewport = {
      width: vw,
      height: vh,
      scrollY: view?.scrollY ?? 0,
      capturedAt: Date.now(),
    };

    type ScoredMark = {
      idx: number;
      x: number;
      y: number;
      width: number;
      height: number;
      category: "close" | "input" | "button" | "link";
      label?: string;
      priority: number;
    };

    const topBarThresholdY = Math.min(120, Math.round(vh * 0.16));

    const collectMarks = (): ScoredMark[] => {
      const collected: ScoredMark[] = [];
      for (const [idx, el] of this.elements.entries()) {
        if (!isOwnedByDocumentTree(el, this.document) || isExtensionMutationTarget(el)) continue;
        if (el.getClientRects().length === 0) continue;
        const rect = elementTopViewportRect(el, this.document);
        if (rect.width < 6 || rect.height < 6) continue;
        if (rect.right <= 2 || rect.bottom <= 2 || rect.left >= vw - 2 || rect.top >= vh - 2) {
          continue;
        }
        if (rect.width * rect.height >= vw * vh * 0.45) continue;
        if (foregroundModalRoot && !foregroundModalRoot.contains(el)) continue;
        if (!isReachableForeground(el, rect)) continue;

        const category = categorize(el);
        const label = elementDisplayLabel(el);
        const hasLabel = Boolean(label && label.trim().length > 0);
        const cy = rect.top + rect.height / 2;
        const inTopBar = cy <= topBarThresholdY;
        const isTinyUnlabelledFeedWidget =
          !inTopBar && !hasLabel && (rect.width < 24 || rect.height < 24);
        const isTopPrimaryCta =
          inTopBar &&
          hasLabel &&
          /(?:登录|注册|投稿|发布|搜索|login|sign\s*in|sign\s*up|search|upload|create|post)/iu.test(
            label ?? "",
          );
        // Tiered priority calibrated across Bilibili / YouTube / Douyin / Canvas workbenches:
        // 0: modal close X, 1: inputs/searchboxes, 1.5: top-bar primary CTAs (search/login/publish),
        // 2: top-bar primary controls (toolbar icons/nav), 3: labeled primary buttons,
        // 4: icon buttons (>=20px), 5: primary links,
        // 6: tiny unlabelled feed-card corner sub-icons (demoted in Level 0, fully shown in Level 1).
        const priority =
          category === "close"
            ? 0
            : category === "input"
              ? 1
              : isTopPrimaryCta
                ? 1.5
                : inTopBar && (category === "button" || hasLabel)
                  ? 2
                  : category === "button" && hasLabel && rect.width >= 24 && rect.height >= 22
                    ? 3
                    : category === "button" && !isTinyUnlabelledFeedWidget
                      ? 4
                      : category === "link" && !isTinyUnlabelledFeedWidget
                        ? 5
                        : 6;
        collected.push({
          idx,
          x: Math.max(0, Math.round(rect.left)),
          y: Math.max(0, Math.round(rect.top)),
          width: Math.min(vw, Math.round(rect.width)),
          height: Math.min(vh, Math.round(rect.height)),
          category,
          ...(label ? { label: label.slice(0, 60) } : {}),
          priority,
        });
      }
      return collected;
    };

    let allMarks = collectMarks();
    if (allMarks.length === 0 && !shouldRefresh && refresh === "auto") {
      this.snapshot({ viewportOnly: true });
      allMarks = collectMarks();
    }

    const totalForegroundMarks = allMarks.length;

    const intersectsBox = (
      m: { x: number; y: number; width: number; height: number },
      box: { x: number; y: number; width: number; height: number },
    ): boolean => {
      const cx = m.x + m.width / 2;
      const cy = m.y + m.height / 2;
      return cx >= box.x && cx <= box.x + box.width && cy >= box.y && cy <= box.y + box.height;
    };

    // Build Level 0 macro regions (semantic landmarks + geometric layout bands) for non-modal pages
    const buildMacroRegions = (): {
      id: string;
      label: string;
      x: number;
      y: number;
      width: number;
      height: number;
      markCount: number;
    }[] => {
      if (foregroundModalRoot) return [];
      if (totalForegroundMarks <= maxMarks && canvasRects.length === 0) return [];

      const rawCandidates: Array<{
        label: string;
        x: number;
        y: number;
        width: number;
        height: number;
        isCanvas?: boolean;
      }> = [];

      const addBox = (
        label: string,
        x: number,
        y: number,
        w: number,
        h: number,
        isCanvas = false,
      ) => {
        const rx = Math.max(0, Math.round(x));
        const ry = Math.max(0, Math.round(y));
        const rw = Math.min(vw - rx, Math.round(w));
        const rh = Math.min(vh - ry, Math.round(h));
        if (rw < 100 || rh < 56) return;
        rawCandidates.push({ label, x: rx, y: ry, width: rw, height: rh, isCanvas });
      };

      // 1. Top header / toolbar band
      const topMarks = allMarks.filter((m) => m.y + m.height / 2 <= topBarThresholdY);
      if (topMarks.length >= 2) {
        const maxBottom = Math.min(
          Math.round(vh * 0.2),
          Math.max(...topMarks.map((m) => m.y + m.height)) + 8,
        );
        addBox("顶部栏", 0, 0, vw, Math.max(56, maxBottom));
      }

      // Helper: verify a sidebar column is a real navigation/panel column rather than
      // wide multi-column feed cards (e.g. Bilibili's 4-col homepage grid) getting sliced in half.
      const isGenuineColumn = (
        marks: ScoredMark[],
        colStartX: number,
        colEndX: number,
        side: "left" | "right",
      ): boolean => {
        const minMarks = side === "right" ? 4 : 3;
        if (marks.length < minMarks) return false;
        const widths = marks.map((m) => m.width).sort((a, b) => a - b);
        const medianWidth = widths[Math.floor(widths.length / 2)] ?? 0;
        const colW = Math.max(1, colEndX - colStartX);
        if (medianWidth > Math.min(220, colW * 0.92)) return false;
        const overflowing = marks.filter((m) =>
          side === "left" ? m.x + m.width > colEndX + 24 : m.x < colStartX - 24,
        ).length;
        if (overflowing / marks.length > 0.3) return false;
        // Reject false sidebars that slice through a multi-column card grid (e.g. Bilibili's 4-col homepage):
        // if wide card elements (>= 180px) exist in this column AND similar-width cards sit at the same Y outside it,
        // this column is part of the main feed grid rather than an independent sidebar.
        const wideInCol = marks.filter((m) => m.width >= 180 && m.height >= 40);
        if (wideInCol.length > 0) {
          const hasHorizontalGridPeer = wideInCol.some((wm) =>
            allMarks.some(
              (other) =>
                other !== wm &&
                Math.abs(other.y - wm.y) <= 36 &&
                Math.abs(other.width - wm.width) <= 60 &&
                (side === "left"
                  ? other.x >= colEndX - 16
                  : other.x + other.width <= colStartX + 16),
            ),
          );
          if (hasHorizontalGridPeer) return false;
        }
        // Require vertical spread (a real sidebar stacks items vertically, not a single row)
        const ys = marks.map((m) => m.y + m.height / 2);
        const ySpan = Math.max(...ys) - Math.min(...ys);
        return ySpan >= 90;
      };

      // 2. Left sidebar navigation column (semantic <aside>/<nav> or verified narrow stacked column)
      const topEndY = rawCandidates[0]?.height ?? 0;
      const leftWidth = Math.min(240, Math.round(vw * 0.21));
      const leftMarks = allMarks.filter(
        (m) => m.y + m.height / 2 > topEndY && m.x + m.width / 2 <= leftWidth,
      );
      if (isGenuineColumn(leftMarks, 0, leftWidth, "left")) {
        const tightRight = Math.min(
          leftWidth,
          Math.max(140, Math.max(...leftMarks.map((m) => m.x + m.width)) + 16),
        );
        addBox("左侧栏", 0, topEndY, tightRight, vh - topEndY);
      }

      // 3. Visible <canvas> boards get dedicated regions so Level 1 can zoom directly into them
      for (let i = 0; i < Math.min(2, canvasRects.length); i += 1) {
        const cr = canvasRects[i]!;
        addBox(
          canvasRects.length > 1 ? `画板${i + 1}` : "画板区",
          cr.x,
          cr.y,
          cr.width,
          cr.height,
          true,
        );
      }

      // 4. Right sidebar / comment drawer column (only when genuine narrow column, not feed cards)
      const rightStartX = Math.round(vw * 0.72);
      const rightMarks = allMarks.filter(
        (m) =>
          m.y + m.height / 2 > topEndY &&
          m.x + m.width / 2 >= rightStartX &&
          !canvasRects.some((cr) => intersectsBox(m, cr)),
      );
      if (isGenuineColumn(rightMarks, rightStartX, vw, "right")) {
        addBox("右侧栏", rightStartX, topEndY, vw - rightStartX, vh - topEndY);
      }

      // 5. Primary central content area (split cleanly upper/lower if very dense >= 28 marks)
      const leftCand = rawCandidates.find((c) => c.label === "左侧栏");
      const rightCand = rawCandidates.find((c) => c.label === "右侧栏");
      const mainX = leftCand ? leftCand.x + leftCand.width : 0;
      const mainRight = rightCand ? rightCand.x : vw;
      const mainW = mainRight - mainX;
      const mainH = vh - topEndY;
      if (
        mainW >= 240 &&
        mainH >= 160 &&
        !canvasRects.some((cr) => cr.width * cr.height >= mainW * mainH * 0.5)
      ) {
        const mainBox = { x: mainX, y: topEndY, width: mainW, height: mainH };
        const mainMarks = allMarks.filter((m) => intersectsBox(m, mainBox));
        if (mainMarks.length >= 28 && mainH >= 360) {
          const midY = topEndY + Math.round(mainH * 0.5);
          addBox("主内容区·上", mainX, topEndY, mainW, midY - topEndY);
          addBox("主内容区·下", mainX, midY, mainW, vh - midY);
        } else if (mainMarks.length >= 3) {
          addBox("主内容区", mainX, topEndY, mainW, mainH);
        }
      }

      // Deduplicate & assign R1..Rn IDs
      const regions: {
        id: string;
        label: string;
        x: number;
        y: number;
        width: number;
        height: number;
        markCount: number;
      }[] = [];
      let nextIdx = 1;
      for (const cand of rawCandidates) {
        const count = allMarks.filter((m) => intersectsBox(m, cand)).length;
        if (!cand.isCanvas && count < 2) continue;
        regions.push({
          id: `R${nextIdx}`,
          label: cand.label,
          x: cand.x,
          y: cand.y,
          width: cand.width,
          height: cand.height,
          markCount: count,
        });
        nextIdx += 1;
        if (regions.length >= 6) break;
      }
      return regions;
    };

    // Level 1: Detail drill-down for a specific regionId or normalized region rect
    if (level === "detail" && (options.regionId || options.region)) {
      let cropBox: { x: number; y: number; width: number; height: number } | undefined;
      if (options.regionId) {
        const normalizedId = options.regionId.trim().toUpperCase();
        const cached = this.lastVisualRegions.get(normalizedId);
        if (cached) {
          cropBox = { x: cached.x, y: cached.y, width: cached.width, height: cached.height };
        } else {
          // Rebuild macro regions on demand if cache was empty
          const rebuilt = buildMacroRegions();
          this.lastVisualRegions.clear();
          for (const r of rebuilt) this.lastVisualRegions.set(r.id.toUpperCase(), r);
          const found = this.lastVisualRegions.get(normalizedId);
          if (found) {
            cropBox = { x: found.x, y: found.y, width: found.width, height: found.height };
          }
        }
      }
      if (!cropBox && options.region) {
        const rawX = Math.round(options.region.x * vw);
        const rawY = Math.round(options.region.y * vh);
        const rawW = Math.max(120, Math.round(options.region.width * vw));
        const rawH = Math.max(120, Math.round(options.region.height * vh));
        const x = Math.max(0, Math.min(vw - 120, rawX));
        const y = Math.max(0, Math.min(vh - 120, rawY));
        cropBox = {
          x,
          y,
          width: Math.min(vw - x, rawW),
          height: Math.min(vh - y, rawH),
        };
      }
      const effectiveCrop = cropBox ?? { x: 0, y: 0, width: vw, height: vh };
      const localMarks = allMarks
        .filter((m) => intersectsBox(m, effectiveCrop))
        .sort((a, b) => a.priority - b.priority || a.idx - b.idx)
        .slice(0, maxMarks)
        .map(({ priority: _p, ...rest }) => rest);
      const localCanvases = canvasRects.filter(
        (c) =>
          c.x < effectiveCrop.x + effectiveCrop.width &&
          c.x + c.width > effectiveCrop.x &&
          c.y < effectiveCrop.y + effectiveCrop.height &&
          c.y + c.height > effectiveCrop.y,
      );
      return {
        documentId: this.documentId,
        revision: this.revision,
        viewportWidth: vw,
        viewportHeight: vh,
        level: "detail",
        hasCanvas: localCanvases.length > 0,
        hasForegroundModal: Boolean(foregroundModalRoot),
        totalForegroundMarks,
        canvasRects: localCanvases,
        regions: [],
        cropViewportRect: effectiveCrop,
        marks: localMarks,
      };
    }

    // Level 0: Progressive Overview (decluttered landmarks + macro regions)
    const regions = buildMacroRegions();
    this.lastVisualRegions.clear();
    for (const r of regions) this.lastVisualRegions.set(r.id.toUpperCase(), r);

    allMarks.sort((a, b) => a.priority - b.priority || a.idx - b.idx);
    let selectedMarks: ScoredMark[];
    if (foregroundModalRoot) {
      // Foreground modal is already compact and focused: expose up to 16 modal controls cleanly.
      selectedMarks = allMarks.slice(0, Math.max(maxMarks, 16));
    } else if (allMarks.length <= maxMarks) {
      selectedMarks = allMarks;
    } else {
      // Empirically calibrated Level 0 decluttering across dense sites (Bilibili/YouTube/Douyin):
      // 1. Horizontal strip cap: top-bar allows up to 5 landmarks (nav/search/login/CTA);
      //    body rows cap repetitive strips (e.g. 10 category tabs) to 3 representatives.
      // 2. Vertical column strip cap: cap sidebar lists to 4 representatives so top-bar/main CTAs remain visible.
      // 3. Repeating card-widget cap: cap identical-size body widgets (e.g. feed card corner icons) to 2.
      const rowBuckets = new Map<number, number>();
      const colBuckets = new Map<number, number>();
      const bodyWidgetBuckets = new Map<string, number>();
      const decluttered: ScoredMark[] = [];
      for (const m of allMarks) {
        if (decluttered.length >= maxMarks) break;
        const isHighSignal = m.category === "close" || m.category === "input";
        if (!isHighSignal) {
          const cy = m.y + m.height / 2;
          const cx = m.x + m.width / 2;
          const inTopBar = cy <= topBarThresholdY;
          const rowKey = Math.round(cy / 28);
          const rowCap = inTopBar ? 5 : 3;
          const inRow = rowBuckets.get(rowKey) ?? 0;
          if (inRow >= rowCap) continue;

          if (!inTopBar) {
            const colKey = Math.round(cx / 64);
            const inCol = colBuckets.get(colKey) ?? 0;
            if (inCol >= 4) continue;

            const sizeSig = `${m.category}:${Math.round(m.width / 8)}x${Math.round(m.height / 8)}`;
            const sameWidget = bodyWidgetBuckets.get(sizeSig) ?? 0;
            if (sameWidget >= 2) continue;

            colBuckets.set(colKey, inCol + 1);
            bodyWidgetBuckets.set(sizeSig, sameWidget + 1);
          }
          rowBuckets.set(rowKey, inRow + 1);
        }
        decluttered.push(m);
      }
      selectedMarks = decluttered;
    }

    return {
      documentId: this.documentId,
      revision: this.revision,
      viewportWidth: vw,
      viewportHeight: vh,
      level: "overview",
      hasCanvas: canvasRects.length > 0,
      hasForegroundModal: Boolean(foregroundModalRoot),
      totalForegroundMarks,
      canvasRects,
      regions,
      marks: selectedMarks.map(({ priority: _p, ...rest }) => rest),
    };
  }

  private findNearbyInteractiveCandidates(
    clientX: number,
    clientY: number,
    maxRadiusPx = 72,
  ): NearbyInteractiveCandidate[] {
    const view = this.document.defaultView;
    const vw = Math.max(1, view?.innerWidth ?? this.document.documentElement?.clientWidth ?? 1280);
    const vh = Math.max(1, view?.innerHeight ?? this.document.documentElement?.clientHeight ?? 720);
    if (this.elements.size === 0) {
      this.snapshot({ viewportOnly: true });
    }
    const candidates: NearbyInteractiveCandidate[] = [];
    for (const [idx, el] of this.elements.entries()) {
      if (!el.isConnected || isExtensionMutationTarget(el)) continue;
      if (el.getClientRects().length === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 6 || rect.height < 6) continue;
      if (rect.width * rect.height >= vw * vh * 0.45) continue;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
      const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
      const dist = Math.hypot(dx, dy);
      if (dist > maxRadiusPx) continue;
      const label =
        elementDisplayLabel(el) ||
        (isCloseIconControl(el) ? "关闭图标 (close)" : el.tagName.toLowerCase());
      candidates.push({
        idx,
        label: label.slice(0, 60),
        x: Number((Math.max(0, Math.min(vw, cx)) / vw).toFixed(3)),
        y: Number((Math.max(0, Math.min(vh, cy)) / vh).toFixed(3)),
        distPx: Math.round(dist),
      });
    }
    candidates.sort((a, b) => a.distPx - b.distPx);
    return candidates.slice(0, 3);
  }

  private async dragPath(
    command: DragPathCommand,
    signal?: AbortSignal,
  ): Promise<{ dragged: true; dispatchedPoints: number }> {
    const operationSignal = this.operationSignal(signal);
    if (operationSignal.aborted) throw abortError(operationSignal);
    const view = this.document.defaultView;
    const vw = Math.max(1, view?.innerWidth ?? 1280);
    const vh = Math.max(1, view?.innerHeight ?? 720);
    const toViewport = (pt: { x: number; y: number }) =>
      command.space === "normalized"
        ? { x: Math.round(pt.x * vw), y: Math.round(pt.y * vh) }
        : { x: Math.round(pt.x), y: Math.round(pt.y) };

    const waypoints = command.points.map(toViewport);
    const first = waypoints[0];
    const last = waypoints.at(-1);
    if (!first || !last) {
      throw new PageControlError("NOT_FOUND", "dragPath requires at least 2 points");
    }

    const startTarget =
      this.document.elementFromPoint?.(first.x, first.y) ??
      this.document.body ??
      this.document.documentElement;
    if (!startTarget) {
      throw new PageControlError("NOT_FOUND", "No element found at dragPath start point");
    }

    const dispatch = (target: Element, type: string, x: number, y: number, buttons: number) => {
      const common = {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons,
      };
      if (type.startsWith("pointer") && typeof PointerEvent !== "undefined") {
        target.dispatchEvent(
          new PointerEvent(type, {
            ...common,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
          }),
        );
      } else if (typeof MouseEvent !== "undefined") {
        target.dispatchEvent(new MouseEvent(type, common));
      }
    };

    const nextFrame = () =>
      new Promise<void>((resolve) => {
        if (typeof view?.requestAnimationFrame === "function") {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          view.requestAnimationFrame(finish);
          // Fallback timer when tab is backgrounded and RAF is throttled
          setTimeout(finish, 20);
        } else {
          setTimeout(resolve, 16);
        }
      });

    const pointer = this.getOperationPointer();
    let dispatchedPoints = 0;
    try {
      pointer?.moveTo(first.x, first.y);
      dispatch(startTarget, "pointerdown", first.x, first.y, 1);
      dispatch(startTarget, "mousedown", first.x, first.y, 1);
      dispatchedPoints += 1;

      const stepsPerSeg = Math.max(1, Math.min(20, command.stepsPerSegment ?? 4));
      for (let seg = 0; seg < waypoints.length - 1; seg += 1) {
        const a = waypoints[seg]!;
        const b = waypoints[seg + 1]!;
        for (let step = 1; step <= stepsPerSeg; step += 1) {
          if (operationSignal.aborted) throw abortError(operationSignal);
          await nextFrame();
          const ratio = step / stepsPerSeg;
          const x = Math.round(a.x + (b.x - a.x) * ratio);
          const y = Math.round(a.y + (b.y - a.y) * ratio);
          const hit = this.document.elementFromPoint?.(x, y) ?? startTarget;
          pointer?.moveTo(x, y);
          dispatch(hit, "pointermove", x, y, 1);
          dispatch(hit, "mousemove", x, y, 1);
          dispatchedPoints += 1;
        }
      }

      await nextFrame();
      const endTarget = this.document.elementFromPoint?.(last.x, last.y) ?? startTarget;
      dispatch(endTarget, "pointerup", last.x, last.y, 0);
      dispatch(endTarget, "mouseup", last.x, last.y, 0);
      return { dragged: true, dispatchedPoints };
    } finally {
      this.hideOperationPointer();
    }
  }

  private async clickAt(command: ClickAtCommand, signal?: AbortSignal): Promise<ClickOutcome> {
    const operationSignal = this.operationSignal(signal);
    if (operationSignal.aborted) throw abortError(operationSignal);
    const { target, actionTarget, clientX, clientY, resolution } = this.resolveClickAt({
      type: "resolveClickAt",
      x: command.x,
      y: command.y,
      space: command.space,
      ...(command.originX === undefined ? {} : { originX: command.originX }),
      ...(command.originY === undefined ? {} : { originY: command.originY }),
    });
    if (
      command.expectedTargetToken !== undefined &&
      command.expectedTargetToken !== resolution.targetToken
    ) {
      throw new PageControlError("STALE_TARGET", "审批后坐标命中目标已变化，请重新截图并重试");
    }
    if (command.expectedTargetToken === undefined && resolution.risk === "page-commit") {
      throw new PageControlError(
        "PERMISSION_DENIED",
        "该坐标点击可能提交表单或产生不可撤销操作，需要用户批准后执行",
      );
    }
    const pointer = this.getOperationPointer();
    if (pointer) {
      pointer.moveTo(clientX, clientY, { action: "点击", activate: true });
      pointer.highlightElement(target, "点击");
      pointer.pulse();
    } else {
      this.showOperationPointer(target, "点击", true, { x: clientX, y: clientY });
    }
    await this.dwellForDemoPointer(operationSignal);
    const originalLink = target.closest("a[href]") as HTMLAnchorElement | null;
    const originalHref = originalLink?.href ?? "";
    try {
      const latest = this.resolveClickAt({
        type: "resolveClickAt",
        x: command.x,
        y: command.y,
        space: command.space,
        ...(command.originX === undefined ? {} : { originX: command.originX }),
        ...(command.originY === undefined ? {} : { originY: command.originY }),
      });
      if (
        latest.target !== target ||
        latest.actionTarget !== actionTarget ||
        target.closest("a[href]") !== originalLink ||
        (originalLink?.href ?? "") !== originalHref
      ) {
        throw new PageControlError("STALE_TARGET", "点击前坐标命中目标已变化，请重新截图并重试");
      }
      if (actionTarget instanceof HTMLElement) actionTarget.focus();
      const focused = this.resolveClickAt({
        type: "resolveClickAt",
        x: command.x,
        y: command.y,
        space: command.space,
        ...(command.originX === undefined ? {} : { originX: command.originX }),
        ...(command.originY === undefined ? {} : { originY: command.originY }),
      });
      if (
        focused.target !== target ||
        focused.actionTarget !== actionTarget ||
        target.closest("a[href]") !== originalLink ||
        (originalLink?.href ?? "") !== originalHref
      ) {
        throw new PageControlError("STALE_TARGET", "聚焦后坐标命中目标已变化，请重新截图并重试");
      }
      const outcome = await this.observeClickEffect(
        target,
        () => clickElementAt(actionTarget, clientX, clientY, command),
        resolution.hit,
        mayNavigateCurrentTab(actionTarget, command),
      );
      const view = this.document.defaultView;
      const vw = Math.max(
        1,
        view?.innerWidth ?? this.document.documentElement?.clientWidth ?? 1280,
      );
      const vh = Math.max(
        1,
        view?.innerHeight ?? this.document.documentElement?.clientHeight ?? 720,
      );
      const isCanvasTarget = target.tagName.toUpperCase() === "CANVAS";
      if (isCanvasTarget) {
        const crect = target.getBoundingClientRect();
        if (crect.width > 0 && crect.height > 0) {
          outcome.canvasBounds = {
            left: Number((Math.max(0, crect.left) / vw).toFixed(3)),
            top: Number((Math.max(0, crect.top) / vh).toFixed(3)),
            right: Number((Math.min(vw, crect.right) / vw).toFixed(3)),
            bottom: Number((Math.min(vh, crect.bottom) / vh).toFixed(3)),
          };
        }
      }
      if (!outcome.verified && !isCanvasTarget) {
        const nearby = this.findNearbyInteractiveCandidates(clientX, clientY, 80);
        if (nearby.length > 0) {
          outcome.nearbyInteractive = nearby;
          const top = nearby[0]!;
          const idxPart = top.idx !== undefined ? `click_element({ idx: ${top.idx} })` : "";
          outcome.hint = `落点未触发预期变化，附近 ${top.distPx}px 处有可点击目标 [${top.idx ?? "?"}] "${top.label}" (normalized x=${top.x}, y=${top.y})；建议改用 ${idxPart || `click_at({ x: ${top.x}, y: ${top.y}, space: "normalized" })`}。`;
        }
      }
      return outcome;
    } finally {
      this.hideOperationPointer();
    }
  }

  private resolveClickAt(command: ResolveClickAtCommand): {
    target: Element;
    actionTarget: Element;
    clientX: number;
    clientY: number;
    resolution: ClickAtTargetResolution;
  } {
    const view = this.document.defaultView;
    if (!view) throw new PageControlError("NOT_FOUND", "The page viewport is unavailable");
    let clientX: number;
    let clientY: number;
    if (command.space === "normalized") {
      if (command.x < 0 || command.x > 1 || command.y < 0 || command.y > 1) {
        throw new PageControlError(
          "NOT_FOUND",
          "normalized 坐标范围为 0..1（视口相对比例），当前坐标超出范围；像素坐标请使用 space='viewport'",
        );
      }
      clientX = Math.min(Math.max(0, view.innerWidth - 0.5), command.x * view.innerWidth);
      // Compensate for Chrome debugger infobar / toolbar height contraction (e.g. 896 -> 840px)
      // plus any accompanying Chrome scroll-anchoring shift between the reference screenshot and click_at.
      const refVp = this.lastVisualGroundingViewport;
      const heightDelta = refVp ? Math.abs(refVp.height - view.innerHeight) : 0;
      const scrollDelta = refVp ? view.scrollY - refVp.scrollY : 0;
      if (
        refVp &&
        Date.now() - refVp.capturedAt < 90_000 &&
        refVp.width === view.innerWidth &&
        heightDelta >= 16 &&
        heightDelta <= 140 &&
        Math.abs(scrollDelta) <= 140
      ) {
        const compensatedY = command.y * refVp.height - scrollDelta;
        if (compensatedY < 0 || compensatedY >= view.innerHeight) {
          throw new PageControlError(
            "STALE_TARGET",
            `视口高度在截图后发生变化（${refVp.width}x${refVp.height} → ${view.innerWidth}x${view.innerHeight}），目标已超出当前可视区，请重新调用 take_screenshot 后再点击`,
          );
        }
        clientY = Math.min(Math.max(0, view.innerHeight - 0.5), compensatedY);
      } else {
        clientY = Math.min(Math.max(0, view.innerHeight - 0.5), command.y * view.innerHeight);
      }
    } else {
      if (
        command.space === "viewport" &&
        view.innerWidth >= 100 &&
        view.innerHeight >= 100 &&
        command.x > 0 &&
        command.x <= 1 &&
        command.y > 0 &&
        command.y <= 1
      ) {
        throw new PageControlError(
          "NOT_FOUND",
          `坐标 (${command.x}, ${command.y}) 落在 0..1 区间但 space="viewport"（像素坐标）；如为视口相对比例请改传 space="normalized"`,
        );
      }
      const documentX =
        command.space === "viewport"
          ? command.x + view.scrollX
          : command.space === "element"
            ? (command.originX ?? 0) + command.x
            : command.x;
      const documentY =
        command.space === "viewport"
          ? command.y + view.scrollY
          : command.space === "element"
            ? (command.originY ?? 0) + command.y
            : command.y;
      clientX = documentX - view.scrollX;
      clientY = documentY - view.scrollY;
    }
    if (clientX < 0 || clientY < 0 || clientX >= view.innerWidth || clientY >= view.innerHeight) {
      throw new PageControlError("NOT_FOUND", "The coordinate is outside the visible viewport");
    }
    let hitStack: Element[] = [];
    try {
      hitStack = this.document.elementsFromPoint?.(clientX, clientY) ?? [];
    } catch {
      hitStack = [];
    }
    if (hitStack.length === 0) {
      const topTarget = this.document.elementFromPoint?.(clientX, clientY);
      if (topTarget) hitStack.push(topTarget);
    }
    const target = hitStack.find((element) => !isExtensionMutationTarget(element));
    if (!target && hitStack.some(isExtensionMutationTarget)) {
      throw new PageControlError(
        "PERMISSION_DENIED",
        `Coordinate clicks cannot target ${PRODUCT_NAME} UI`,
      );
    }
    if (!target)
      throw new PageControlError("NOT_FOUND", "No page element exists at the coordinate");
    const actionTarget = coordinateActionTarget(target);
    let tokenEntry = this.coordinateTargetTokens.get(target);
    if (tokenEntry?.actionTarget !== actionTarget) {
      tokenEntry = { actionTarget, token: crypto.randomUUID() };
      this.coordinateTargetTokens.set(target, tokenEntry);
    }
    return {
      target,
      actionTarget,
      clientX,
      clientY,
      resolution: {
        hit: hitDescription(target),
        risk:
          clickTargetRisk(actionTarget) === "page-commit" ||
          clickTargetRisk(target) === "page-commit"
            ? "page-commit"
            : clickTargetRisk(actionTarget),
        targetToken: tokenEntry.token,
      },
    };
  }

  private async observeClickEffect(
    target: Element,
    dispatch: () => boolean | undefined,
    hit?: string,
    canNavigateCurrentTab = false,
  ): Promise<ClickOutcome> {
    const beforeUrl = this.document.location.href;
    const beforeSignature = clickEffectSignature(target);
    const causalCapture = startCausalDeltaCapture(this.document, this.network, {
      targetElement: target,
      maxLifetimeMs: 2_000,
    });
    let observedMutation = false;
    const MutationObserverConstructor =
      this.document.defaultView?.MutationObserver ?? MutationObserver;
    const observer = new MutationObserverConstructor((records) => {
      if (records.some((record) => !isExtensionMutationTarget(record.target))) {
        observedMutation = true;
      }
    });
    observer.observe(this.document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    let defaultPrevented = false;
    try {
      defaultPrevented = dispatch() === false;
      await Promise.resolve();
      const view = this.document.defaultView;
      await new Promise<void>((resolve) => {
        if (view) view.setTimeout(resolve, 0);
        else globalThis.setTimeout(resolve, 0);
      });
    } finally {
      observer.disconnect();
    }
    const delta = await causalCapture.collect(0);
    const verified =
      this.document.location.href !== beforeUrl ||
      clickEffectSignature(target) !== beforeSignature ||
      observedMutation ||
      Boolean(delta.network?.length);
    const navigationPending = canNavigateCurrentTab && !defaultPrevented && !verified;
    return {
      clicked: true,
      verified,
      ...(navigationPending ? { navigation_pending: true as const } : {}),
      ...(hit === undefined ? {} : { hit }),
      ...(delta.toasts ? { toasts: delta.toasts } : {}),
      ...(delta.validationErrors ? { validationErrors: delta.validationErrors } : {}),
      ...(delta.network ? { network: delta.network } : {}),
      ...(verified
        ? {}
        : {
            message: navigationPending
              ? "导航点击已派发，但当前文档尚未观察到跳转；若页面未加载新地址，请重新截图或调用 page_snapshot 验证。"
              : "点击事件已派发，但未观察到页面变化；请调用 page_snapshot 或 wait_for 验证结果后再继续。",
          }),
    };
  }

  private resolveUploadInput(
    command:
      | Extract<PageCommand, { type: "uploadFiles" }>
      | Extract<PageCommand, { type: "prepareUploadTarget" }>,
  ): HTMLInputElement {
    let candidate: Element | null = null;
    if (command.target?.selector) {
      let matches: Element[];
      try {
        matches = [...this.document.querySelectorAll(command.target.selector)];
      } catch {
        throw new PageControlError("NOT_FOUND", "上传控件 selector 无效");
      }
      if (matches.length !== 1) {
        throw new PageControlError("NOT_FOUND", "上传控件 selector 必须唯一匹配一个元素");
      }
      candidate = matches[0] ?? null;
    } else if (command.index !== undefined) {
      candidate = this.resolve(command.index, command.revision);
    } else if (command.target) {
      const label = command.target.label?.replace(/\s+/gu, " ").trim().toLowerCase();
      const name = command.target.name?.trim().toLowerCase();
      const accept = command.target.accept?.replace(/\s+/gu, "").toLowerCase();
      const matches = [...this.document.querySelectorAll('input[type="file"]')].filter(
        (element) => {
          const input = element as HTMLInputElement;
          const accessibleName = uploadInputName(input).toLowerCase();
          const inputName = (input.getAttribute("name") ?? "").trim().toLowerCase();
          const inputAccept = (input.getAttribute("accept") ?? "")
            .replace(/\s+/gu, "")
            .toLowerCase();
          return (
            (!label || accessibleName.includes(label)) &&
            (!name || inputName === name) &&
            (!accept || inputAccept === accept)
          );
        },
      );
      if (matches.length > 1) {
        throw new PageControlError(
          "NOT_FOUND",
          "匹配到多个上传控件，请提供更精确的 target.selector 或 target.name",
        );
      }
      candidate = matches[0] ?? null;
    }
    const input = asUploadInput(candidate);
    if (!input || !this.document.contains(input)) {
      throw new PageControlError("NOT_FOUND", "找不到当前文档中的 input[type=file]");
    }
    return input;
  }

  private prunePendingUploadTargets(): void {
    const now = Date.now();
    for (const [token, pending] of this.pendingUploadTargets) {
      if (pending.expiresAt <= now || !this.document.contains(pending.element)) {
        this.pendingUploadTargets.delete(token);
      }
    }
  }

  private manageSkillRecording(command: Extract<PageCommand, { type: "manageSkillRecording" }>) {
    this.skillRecordingConversationId = command.conversationId;
    if (!this.skillRecording) {
      const view = this.document.defaultView;
      if (!view) throw new PageControlError("PERMISSION_DENIED", "当前文档不支持演示录制");
      try {
        this.skillRecordingBar = createSkillRecordingBar({
          document: this.document,
          onPause: () => {
            this.skillRecording?.pause();
          },
          onResume: () => {
            this.skillRecording?.resume();
          },
          onFinish: (state) => {
            this.skillRecording?.pause();
            const detail: SkillRecordingFinishDetail = {
              conversationId: state.conversationId,
              recordingId: state.id,
              goal: state.goal,
              stepCount: state.steps.length,
            };
            view.dispatchEvent(new CustomEvent(SKILL_RECORDING_FINISH_EVENT, { detail }));
          },
          onCancel: () => {
            this.skillRecording?.cancel();
          },
        });
        this.skillRecording = createSkillRecordingController({
          document: this.document,
          window: view,
          storage: view.sessionStorage,
          getActiveConversationId: () => this.skillRecordingConversationId,
          onChange: (state) => this.skillRecordingBar?.update(state),
        });
        this.skillRecordingBar.update(this.skillRecording.state());
      } catch {
        this.skillRecordingBar?.dispose();
        this.skillRecordingBar = undefined;
        throw new PageControlError("PERMISSION_DENIED", "当前文档无法访问录制状态存储");
      }
    }
    this.skillRecording.conversationChanged(command.conversationId);
    const current = this.skillRecording.state();
    if (current && current.conversationId !== command.conversationId) {
      return {
        ok: false,
        code: "recording_session_mismatch",
        error: "演示录制属于另一个会话；请切回原会话后继续管理",
      };
    }
    if (command.action === "setArtifact") {
      if (!command.artifact) throw new PageControlError("PERMISSION_DENIED", "缺少录制文件信息");
      return this.skillRecording.setArtifact(command.artifact);
    }
    if (command.action === "cancel") {
      const expectedState = command.expectedState;
      if (
        !expectedState ||
        expectedState.recordingId !== (typeof current?.id === "string" ? current.id : null) ||
        expectedState.updatedAt !==
          (typeof current?.updatedAt === "number" ? current.updatedAt : null)
      ) {
        return {
          ok: false,
          code: "recording_changed",
          error: "演示录制状态在取消期间发生变化，请刷新状态后重试",
        };
      }
      return this.skillRecording.cancel();
    }
    if (command.action === "start") {
      return this.skillRecording.start({
        goal: command.goal ?? "",
        conversationId: command.conversationId,
      });
    }
    if (command.action === "status") return { ok: true, state: current };
    return this.skillRecording[command.action]();
  }

  private resolve(index: number, revision?: number): Element {
    const requestedRevision = revision ?? this.revision;
    const snapshotRecord = this.snapshotHistory.get(requestedRevision);
    const sameUrl =
      snapshotRecord !== undefined && this.document.location.href === snapshotRecord.url;

    if (revision !== undefined && revision !== this.revision) {
      // Safe element-level rebase across recent revisions when URL and element identity are unchanged.
      const historical = sameUrl ? snapshotRecord.entries.get(index) : undefined;
      if (
        historical &&
        historical.element.isConnected &&
        historical.element.ownerDocument === this.document &&
        !historical.fingerprint.sensitive &&
        fingerprintsMatch(elementFingerprint(historical.element), historical.fingerprint)
      ) {
        return historical.element;
      }
      if (historical && sameUrl) {
        const rebound = findUniqueReboundElement(this.document, historical.fingerprint);
        if (rebound) {
          historical.element = rebound;
          return rebound;
        }
      }
      throw new PageControlError("STALE_TARGET", "The page snapshot is stale");
    }

    const element = this.elements.get(index);
    if (!element) throw new PageControlError("NOT_FOUND", "The page target index does not exist");
    if (!isOwnedByDocumentTree(element, this.document)) {
      // Safe React/Vue re-render rebind: only when same URL and strictly 1 unique semantic match exists.
      const currentEntry = sameUrl ? snapshotRecord.entries.get(index) : undefined;
      if (currentEntry) {
        const rebound = findUniqueReboundElement(this.document, currentEntry.fingerprint);
        if (rebound) {
          currentEntry.element = rebound;
          this.elements.set(index, rebound);
          return rebound;
        }
      }
      throw new PageControlError("STALE_TARGET", "The page target is no longer attached");
    }
    return element;
  }
}
