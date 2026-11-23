import type { PageSnapshot, SnapshotNode } from "../features/page-control/types";
import { fieldValue, isSensitiveField } from "./redaction";

export const MAX_PAGE_SNAPSHOT_NODES = 250;
export const MAX_PAGE_SNAPSHOT_BYTES = 64 * 1024;
const MAX_PAGE_SNAPSHOT_SCAN_NODES = 20_000;
const MAX_OPEN_SHADOW_DEPTH = 64;
const MAX_SNAPSHOT_VALUE_CHARS = 512;
const MAX_SNAPSHOT_NAME_CHARS = 240;
const MAX_SNAPSHOT_ROLE_CHARS = 64;
const MAX_SNAPSHOT_URL_CHARS = 2_000;
const MAX_SNAPSHOT_TITLE_CHARS = 240;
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
      current.hasAttribute("data-web-assist-root") ||
      current.hasAttribute("data-web-assist-owned") ||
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
      ? (sensitive ? "" : input.placeholder) ||
        input.name ||
        (["button", "submit", "reset", "image"].includes(input.type) ? input.value : "")
      : element instanceof HTMLTextAreaElement
        ? (sensitive ? "" : element.placeholder) || element.name
        : element instanceof HTMLSelectElement
          ? element.name
          : "") ||
    textContent ||
    element.tagName.toLowerCase()
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SNAPSHOT_NAME_CHARS);
}

function collectBoundedElements(document: Document): { elements: Element[]; truncated: boolean } {
  const elements: Element[] = [];
  let scanned = 0;
  let truncated = false;
  const ancestorHiddenCache = new WeakMap<Element, boolean>();

  const visit = (root: Document | ShadowRoot, shadowDepth = 0): void => {
    const ownerDocument: Document =
      root.nodeType === 9 ? (root as Document) : (root as ShadowRoot).ownerDocument;
    const walker = ownerDocument.createTreeWalker(
      root,
      ownerDocument.defaultView?.NodeFilter.SHOW_ELEMENT ?? 1,
    );
    let current = walker.nextNode();
    while (current) {
      scanned += 1;
      if (scanned > MAX_PAGE_SNAPSHOT_SCAN_NODES) {
        truncated = true;
        return;
      }
      const element = current as Element;
      if (element.matches(ACTIONABLE_SELECTOR) && !isHidden(element, ancestorHiddenCache)) {
        if (elements.length === MAX_PAGE_SNAPSHOT_NODES) {
          truncated = true;
          return;
        }
        elements.push(element);
      }
      if (element.shadowRoot) {
        if (shadowDepth >= MAX_OPEN_SHADOW_DEPTH) {
          truncated = true;
          return;
        }
        visit(element.shadowRoot, shadowDepth + 1);
      }
      if (truncated) return;
      current = walker.nextNode();
    }
  };

  visit(document);
  return { elements, truncated };
}

export function createDomSnapshot(
  document: Document,
  documentId: string,
  revision: number,
): { snapshot: PageSnapshot; elements: Map<number, Element> } {
  const { elements: actionable, truncated } = collectBoundedElements(document);
  const elements = new Map<number, Element>();
  const nodes: SnapshotNode[] = [];
  let snapshotBytes = 2;
  let outputTruncated = truncated;
  for (const element of actionable) {
    const index = nodes.length + 1;
    const value = fieldValue(element);
    const disabled =
      element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";
    const role = (
      element.getAttribute("role")?.trim().split(/\s+/u)[0] || implicitRole(element)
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
    const select = element instanceof HTMLSelectElement ? element : undefined;
    const node: SnapshotNode = {
      index,
      tag: element.tagName.toLowerCase(),
      role,
      name: accessibleName(element),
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
        : element instanceof HTMLButtonElement
          ? { type: element.type }
          : {}),
      ...(element instanceof HTMLInputElement && element.placeholder && !isSensitiveField(element)
        ? { placeholder: element.placeholder.slice(0, 120) }
        : element instanceof HTMLTextAreaElement &&
            element.placeholder &&
            !isSensitiveField(element)
          ? { placeholder: element.placeholder.slice(0, 120) }
          : {}),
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
      ...(element instanceof HTMLIFrameElement ? { frameBoundary: true } : {}),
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
