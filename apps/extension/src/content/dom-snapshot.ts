import type { PageSnapshot, SnapshotNode } from "../features/page-control/types";
import { fieldValue } from "./redaction";

const ACTIONABLE_SELECTOR = [
  "a[href]",
  "button",
  "input:not([type='hidden'])",
  "textarea",
  "select",
  "iframe",
  "[contenteditable='true']",
  "[role='button']",
  "[role='link']",
  "[role='textbox']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='combobox']",
  "[role='menuitem']",
  "[role='option']",
  "[role='tab']",
  "[role='switch']",
].join(",");

const implicitRoles: Record<string, string> = {
  A: "link",
  BUTTON: "button",
  IFRAME: "iframe",
  INPUT: "textbox",
  SELECT: "combobox",
  TEXTAREA: "textbox",
};

function isHidden(element: Element): boolean {
  for (let current: Element | null = element; current; ) {
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (
      current.hasAttribute("data-web-assist-root") ||
      current.hasAttribute("hidden") ||
      current.getAttribute("aria-hidden") === "true" ||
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

function accessibleName(element: Element): string {
  return (
    element.getAttribute("aria-label") ||
    element.getAttribute("alt") ||
    element.getAttribute("title") ||
    (element instanceof HTMLInputElement ? element.placeholder || element.name : "") ||
    element.textContent ||
    element.tagName.toLowerCase()
  )
    .replace(/\s+/g, " ")
    .trim();
}

function collectElements(root: Document | ShadowRoot, output: Element[]): void {
  for (const element of root.querySelectorAll("*")) {
    if (element.matches(ACTIONABLE_SELECTOR) && !isHidden(element)) output.push(element);
    if (element.shadowRoot) collectElements(element.shadowRoot, output);
  }
}

export function createDomSnapshot(
  document: Document,
  documentId: string,
  revision: number,
): { snapshot: PageSnapshot; elements: Map<number, Element> } {
  const actionable: Element[] = [];
  collectElements(document, actionable);
  const elements = new Map<number, Element>();
  const nodes: SnapshotNode[] = actionable.map((element, offset) => {
    const index = offset + 1;
    elements.set(index, element);
    const value = fieldValue(element);
    const disabled =
      ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) ||
      element.getAttribute("aria-disabled") === "true";
    return {
      index,
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute("role") || implicitRoles[element.tagName] || "interactive",
      name: accessibleName(element),
      ...(value === undefined ? {} : { value }),
      ...(disabled ? { disabled: true } : {}),
      ...(element instanceof HTMLIFrameElement ? { frameBoundary: true } : {}),
    };
  });

  return {
    snapshot: {
      documentId,
      revision,
      url: document.location.href,
      title: document.title,
      nodes,
    },
    elements,
  };
}
