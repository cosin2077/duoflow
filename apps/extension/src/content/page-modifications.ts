import { PageControlError, type UiAction, type UiNodeSpec } from "../features/page-control/types";
import { preferredScrollBehavior } from "../platform/ui/reduced-motion";
import { inputElement } from "./dom-actions";

type Undo = () => void;
export type RunUiTool = (
  ownerId: string,
  name: string,
  definitionDigest: string,
  args: Record<string, unknown>,
) => Promise<unknown>;

const SAFE_ATTRIBUTE =
  /^(?:aria-[a-z-]+|data-[a-z0-9_-]+|alt|autocomplete|checked|class|cols|disabled|href|id|max|min|name|placeholder|readonly|rel|role|rows|spellcheck|src|step|target|title|type|value)$/i;
const SAFE_STYLE_PROPERTY =
  /^(?:--[a-z0-9_-]+|align-items|background(?:-color)?|border(?:-[a-z]+)?|color|display|flex(?:-[a-z]+)?|font(?:-[a-z]+)?|gap|grid(?:-[a-z]+)?|height|justify-content|margin(?:-[a-z]+)?|max-height|max-width|min-height|min-width|opacity|overflow|padding(?:-[a-z]+)?|position|text-align|transform|width|z-index)$/i;
const SAFE_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "date",
  "email",
  "number",
  "radio",
  "range",
  "search",
  "text",
  "time",
  "url",
]);

function modificationId(): string {
  return `modification-${crypto.randomUUID()}`;
}

function safeUrl(value: string, tag: string, attribute: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/^(?:javascript|vbscript):/iu.test(trimmed)) return false;
  if (/^data:/iu.test(trimmed)) {
    return tag === "IMG" && attribute === "src" && /^data:image\//iu.test(trimmed);
  }
  return !/^[a-z][a-z\d+.-]*:/iu.test(trimmed) || /^https?:/iu.test(trimmed);
}

function applyAttributes(
  element: HTMLElement,
  attributes: Record<string, string | number | boolean>,
): void {
  for (const [name, value] of Object.entries(attributes)) {
    if (!SAFE_ATTRIBUTE.test(name) || name.toLowerCase().startsWith("on")) {
      throw new PageControlError("PERMISSION_DENIED", `Attribute is not allowed: ${name}`);
    }
    const normalized = name.toLowerCase();
    const serialized = String(value);
    if (["href", "src"].includes(normalized) && !safeUrl(serialized, element.tagName, normalized)) {
      throw new PageControlError("PERMISSION_DENIED", `Unsafe URL is not allowed: ${name}`);
    }
    if (
      element instanceof HTMLInputElement &&
      normalized === "type" &&
      !SAFE_INPUT_TYPES.has(serialized.toLowerCase())
    ) {
      throw new PageControlError("PERMISSION_DENIED", `Input type is not allowed: ${serialized}`);
    }
    if (normalized === "checked" && element instanceof HTMLInputElement) {
      element.checked = Boolean(value);
      continue;
    }
    if (["disabled", "readonly"].includes(normalized)) {
      if (value) element.setAttribute(normalized, "");
      continue;
    }
    if (normalized === "value" && "value" in element) {
      (element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value = serialized;
      continue;
    }
    element.setAttribute(normalized, serialized);
  }
  if (element.getAttribute("target") === "_blank")
    element.setAttribute("rel", "noopener noreferrer");
}

function applyStyles(element: HTMLElement, styles: Record<string, string>): void {
  for (const [property, value] of Object.entries(styles)) {
    if (!SAFE_STYLE_PROPERTY.test(property) || /(?:url\s*\(|@import)/iu.test(value)) {
      throw new PageControlError("PERMISSION_DENIED", `Style property is not allowed: ${property}`);
    }
    element.style.setProperty(property, value);
  }
}

function insertAt(
  anchor: Element,
  element: Node,
  position: "append" | "prepend" | "before" | "after",
): void {
  if (position === "append") anchor.append(element);
  else if (position === "prepend") anchor.prepend(element);
  else if (position === "before") anchor.before(element);
  else anchor.after(element);
}

const BLOCKED_HTML_TAGS = new Set([
  "BASE",
  "BUTTON",
  "EMBED",
  "FORM",
  "IFRAME",
  "INPUT",
  "LINK",
  "META",
  "OBJECT",
  "SELECT",
  "SCRIPT",
  "STYLE",
  "TEXTAREA",
]);

function sanitizedHtmlFragment(document: Document, html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  let nodeCount = 0;
  const sanitize = (node: Node, depth: number): Node | undefined => {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent ?? "");
    if (!(node instanceof HTMLElement) || BLOCKED_HTML_TAGS.has(node.tagName)) return undefined;
    nodeCount += 1;
    if (nodeCount > 500 || depth > 20) {
      throw new PageControlError("PERMISSION_DENIED", "HTML insertion exceeds the size limit");
    }
    const clean = document.createElement(node.tagName.toLowerCase());
    for (const attribute of node.attributes) {
      try {
        applyAttributes(clean, { [attribute.name]: attribute.value });
      } catch {
        // Unsafe and unsupported attributes are omitted from model-provided HTML.
      }
    }
    for (const child of node.childNodes) {
      const sanitized = sanitize(child, depth + 1);
      if (sanitized) clean.append(sanitized);
    }
    return clean;
  };
  const fragment = document.createDocumentFragment();
  for (const child of template.content.childNodes) {
    const sanitized = sanitize(child, 0);
    if (sanitized) fragment.append(sanitized);
  }
  if (!fragment.childNodes.length) {
    throw new PageControlError("PERMISSION_DENIED", "HTML insertion contains no safe content");
  }
  return fragment;
}

export class PageModificationRegistry {
  private readonly undoByOwner = new Map<string, Undo[]>();

  constructor(
    private readonly document: Document,
    private readonly runUiTool?: RunUiTool,
  ) {}

  addElement(
    ownerId: string,
    reference: Element | undefined,
    position: "append" | "prepend" | "before" | "after",
    spec: { tag: string; text: string; attributes: Record<string, string> },
  ): string {
    const element = this.document.createElement(spec.tag);
    element.textContent = spec.text;
    applyAttributes(element, spec.attributes);
    element.dataset.webAssistModification = ownerId;
    const anchor = reference ?? this.document.body;
    if (position === "append") anchor.append(element);
    else if (position === "prepend") anchor.prepend(element);
    else if (position === "before") anchor.before(element);
    else anchor.after(element);
    this.record(ownerId, () => element.remove());
    return modificationId();
  }

  addHtml(
    ownerId: string,
    reference: Element | undefined,
    position: "append" | "prepend" | "before" | "after",
    html: string,
  ): string {
    const fragment = sanitizedHtmlFragment(this.document, html);
    const nodes = [...fragment.childNodes];
    for (const node of nodes) {
      if (node instanceof HTMLElement) node.dataset.webAssistModification = ownerId;
    }
    insertAt(reference ?? this.document.body, fragment, position);
    this.record(ownerId, () => {
      for (const node of nodes) node.parentNode?.removeChild(node);
    });
    return modificationId();
  }

  removeElement(ownerId: string, element: Element): string {
    const parent = element.parentNode;
    if (!parent) throw new PageControlError("STALE_TARGET", "The page target is detached");
    const marker = this.document.createComment("web-assist-removed-element");
    parent.replaceChild(marker, element);
    this.record(ownerId, () => {
      if (marker.parentNode) marker.parentNode.replaceChild(element, marker);
    });
    return modificationId();
  }

  setStyle(ownerId: string, element: Element, styles: Record<string, string>): string {
    if (!(element instanceof HTMLElement)) {
      throw new PageControlError("NOT_FOUND", "The target does not support inline styles");
    }
    const previous = new Map<string, { value: string; priority: string }>();
    for (const [property, value] of Object.entries(styles)) {
      if (!SAFE_STYLE_PROPERTY.test(property) || /(?:url\s*\(|@import)/iu.test(value)) {
        throw new PageControlError(
          "PERMISSION_DENIED",
          `Style property or value is not allowed: ${property}`,
        );
      }
      previous.set(property, {
        value: element.style.getPropertyValue(property),
        priority: element.style.getPropertyPriority(property),
      });
      element.style.setProperty(property, value);
    }
    this.record(ownerId, () => {
      for (const [property, state] of previous) {
        if (state.value) element.style.setProperty(property, state.value, state.priority);
        else element.style.removeProperty(property);
      }
    });
    return modificationId();
  }

  injectCss(ownerId: string, css: string): string {
    if (/@import|url\s*\(\s*["']?javascript:/iu.test(css)) {
      throw new PageControlError("PERMISSION_DENIED", "Unsafe CSS is not allowed");
    }
    const style = this.document.createElement("style");
    style.dataset.webAssistModification = ownerId;
    style.textContent = css;
    (this.document.head ?? this.document.documentElement).append(style);
    this.record(ownerId, () => style.remove());
    return modificationId();
  }

  createUi(
    ownerId: string,
    spec: UiNodeSpec,
    anchor: Element | undefined,
    position: "append" | "prepend" | "before" | "after",
  ): string {
    const idMap = new Map<string, HTMLElement>();
    let nodeCount = 0;
    const build = (nodeSpec: UiNodeSpec, depth: number): HTMLElement => {
      nodeCount += 1;
      if (nodeCount > 500 || depth > 20) {
        throw new PageControlError("PERMISSION_DENIED", "Structured UI exceeds the size limit");
      }
      const element = this.document.createElement(nodeSpec.tag);
      if (nodeSpec.id) {
        if (idMap.has(nodeSpec.id)) {
          throw new PageControlError("PERMISSION_DENIED", `Duplicate UI id: ${nodeSpec.id}`);
        }
        element.id = nodeSpec.id;
        idMap.set(nodeSpec.id, element);
      }
      if (nodeSpec.class !== undefined) element.className = nodeSpec.class;
      if (nodeSpec.text !== undefined) element.textContent = nodeSpec.text;
      if (nodeSpec.value !== undefined && "value" in element) {
        (element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value =
          nodeSpec.value;
      }
      if (nodeSpec.attrs !== undefined) applyAttributes(element, nodeSpec.attrs);
      if (nodeSpec.style !== undefined) applyStyles(element, nodeSpec.style);
      for (const [eventName, action] of Object.entries(nodeSpec.on ?? {})) {
        element.addEventListener(eventName, (event) => {
          event.preventDefault();
          void this.runUiAction(ownerId, action, idMap).catch((error: unknown) => {
            this.notify(error instanceof Error ? error.message : "UI action failed", "error");
          });
        });
      }
      for (const child of nodeSpec.children ?? []) element.append(build(child, depth + 1));
      return element;
    };

    const root = build(spec, 0);
    root.dataset.webAssistModification = ownerId;
    insertAt(anchor ?? this.document.body, root, position);
    this.record(ownerId, () => root.remove());
    return modificationId();
  }

  cleanup(ownerId: string): number {
    const undo = this.undoByOwner.get(ownerId) ?? [];
    for (const revert of [...undo].reverse()) revert();
    this.undoByOwner.delete(ownerId);
    return undo.length;
  }

  private record(ownerId: string, undo: Undo): void {
    const list = this.undoByOwner.get(ownerId) ?? [];
    list.push(undo);
    this.undoByOwner.set(ownerId, list);
  }

  private resolveValue(value: unknown, idMap: ReadonlyMap<string, HTMLElement>): unknown {
    if (Array.isArray(value)) return value.map((item) => this.resolveValue(item, idMap));
    if (typeof value !== "object" || value === null) return value;
    if ("ref" in value && typeof value.ref === "string") {
      const referenced = idMap.get(value.ref.replace(/^#/u, ""));
      if (!referenced)
        throw new PageControlError("NOT_FOUND", `UI reference not found: ${value.ref}`);
      if (referenced instanceof HTMLInputElement && referenced.type === "checkbox") {
        return referenced.checked;
      }
      if (
        referenced instanceof HTMLInputElement ||
        referenced instanceof HTMLTextAreaElement ||
        referenced instanceof HTMLSelectElement
      ) {
        return referenced.value;
      }
      return referenced.textContent ?? "";
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, this.resolveValue(item, idMap)]),
    );
  }

  private async runUiAction(
    ownerId: string,
    action: UiAction,
    idMap: ReadonlyMap<string, HTMLElement>,
  ): Promise<void> {
    if (action.type === "set_text") {
      const selector = String(this.resolveValue(action.selector, idMap) ?? "");
      let target: Element | null;
      try {
        target = this.document.querySelector(selector);
      } catch {
        throw new PageControlError("NOT_FOUND", "The UI action selector is invalid");
      }
      if (!target) throw new PageControlError("NOT_FOUND", `UI target not found: ${selector}`);
      inputElement(target, String(this.resolveValue(action.value, idMap) ?? ""));
      return;
    }
    if (action.type === "scroll_to") {
      const selector = String(this.resolveValue(action.selector, idMap) ?? "");
      const target = this.document.querySelector(selector);
      if (!target) throw new PageControlError("NOT_FOUND", `UI target not found: ${selector}`);
      target.scrollIntoView?.({
        block: "center",
        behavior: preferredScrollBehavior(this.document.defaultView),
      });
      return;
    }
    if (action.type === "notify") {
      this.notify(String(this.resolveValue(action.message, idMap) ?? ""), "info");
      return;
    }
    if (action.type === "copy") {
      const clipboard = this.document.defaultView?.navigator.clipboard;
      if (!clipboard) throw new PageControlError("PERMISSION_DENIED", "Clipboard is unavailable");
      await clipboard.writeText(String(this.resolveValue(action.text, idMap) ?? ""));
      this.notify("已复制", "success");
      return;
    }
    if (action.type === "ask_agent") {
      const question = String(this.resolveValue(action.question, idMap) ?? "").trim();
      if (!question) throw new PageControlError("NOT_FOUND", "Agent question is empty");
      this.document.defaultView?.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: { type: "web-assist.shell.ask-ui", question },
        }),
      );
      return;
    }
    if (action.type === "run_tool") {
      if (!this.runUiTool) {
        throw new PageControlError("PERMISSION_DENIED", "UI tool execution is unavailable");
      }
      if (action.definitionDigest === undefined) {
        throw new PageControlError("PERMISSION_DENIED", "UI tool identity is missing");
      }
      const resolved = this.resolveValue(action.args, idMap);
      if (typeof resolved !== "object" || resolved === null || Array.isArray(resolved)) {
        throw new PageControlError("NOT_FOUND", "UI tool arguments are invalid");
      }
      await this.runUiTool(
        ownerId,
        action.name,
        action.definitionDigest,
        resolved as Record<string, unknown>,
      );
      return;
    }
    const url = String(this.resolveValue(action.url, idMap) ?? "");
    if (!safeUrl(url, "A", "href")) {
      throw new PageControlError("PERMISSION_DENIED", "Unsafe UI navigation URL");
    }
    if (action.type === "open_url") {
      this.document.defaultView?.open(url, "_blank", "noopener");
    } else {
      this.document.defaultView?.location.assign(url);
    }
  }

  private notify(message: string, kind: "info" | "success" | "error"): void {
    this.document.defaultView?.dispatchEvent(
      new CustomEvent("web-assist:shell-command", {
        detail: { type: "web-assist.shell.notify", message, kind },
      }),
    );
  }
}
