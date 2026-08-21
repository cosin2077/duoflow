import { PageControlError } from "../features/page-control/types";

type Undo = () => void;

const SAFE_ATTRIBUTE = /^(?:aria-[a-z-]+|data-[a-z0-9_-]+|class|id|role|title|type|value)$/i;
const SAFE_STYLE_PROPERTY =
  /^(?:background(?:-color)?|border(?:-[a-z]+)?|color|display|font(?:-[a-z]+)?|gap|height|margin(?:-[a-z]+)?|max-height|max-width|min-height|min-width|opacity|overflow|padding(?:-[a-z]+)?|position|text-align|transform|width|z-index)$/i;

function modificationId(): string {
  return `modification-${crypto.randomUUID()}`;
}

function applyAttributes(element: HTMLElement, attributes: Record<string, string>): void {
  for (const [name, value] of Object.entries(attributes)) {
    if (!SAFE_ATTRIBUTE.test(name) || name.toLowerCase().startsWith("on")) {
      throw new PageControlError("PERMISSION_DENIED", `Attribute is not allowed: ${name}`);
    }
    element.setAttribute(name, value);
  }
}

export class PageModificationRegistry {
  private readonly undoByOwner = new Map<string, Undo[]>();

  constructor(private readonly document: Document) {}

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
      if (!SAFE_STYLE_PROPERTY.test(property)) {
        throw new PageControlError(
          "PERMISSION_DENIED",
          `Style property is not allowed: ${property}`,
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

  createUi(ownerId: string, title: string, content: string): string {
    const section = this.document.createElement("section");
    section.dataset.webAssistModification = ownerId;
    section.setAttribute("role", "region");
    section.setAttribute("aria-label", title);
    const heading = this.document.createElement("h2");
    heading.textContent = title;
    const body = this.document.createElement("p");
    body.textContent = content;
    section.append(heading, body);
    this.document.body.append(section);
    this.record(ownerId, () => section.remove());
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
}
