import {
  type ClickCommand,
  type InputCommand,
  PageCommandSchema,
  PageControlError,
  type PageSnapshot,
} from "../features/page-control/types";
import {
  checkElement,
  clickElement,
  dragElement,
  hoverElement,
  inputElement,
  pressElementKey,
  selectElementOptions,
  uploadElementFiles,
} from "./dom-actions";
import { createDomSnapshot } from "./dom-snapshot";
import { NetworkObserver } from "./network-observer";
import { PageModificationRegistry } from "./page-modifications";

function elementText(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50_000);
}

function pageText(document: Document, maxChars: number): { text: string; truncated: boolean } {
  const body = document.body.cloneNode(true);
  if (!(body instanceof HTMLElement)) return { text: "", truncated: false };
  for (const excluded of body.querySelectorAll(
    "script,style,noscript,[data-web-assist-root],[data-web-assist-modification]",
  )) {
    excluded.remove();
  }
  const complete = (body.textContent ?? "").replace(/\s+/g, " ").trim();
  return { text: complete.slice(0, maxChars), truncated: complete.length > maxChars };
}

export class ContentPageExecutor {
  private revision = 0;
  private elements = new Map<number, Element>();
  private readonly modifications: PageModificationRegistry;
  private readonly network: NetworkObserver;

  constructor(
    private readonly document: Document,
    readonly documentId: string,
  ) {
    this.modifications = new PageModificationRegistry(document);
    this.network = new NetworkObserver(document.defaultView?.performance ?? performance);
  }

  snapshot(): PageSnapshot {
    this.revision += 1;
    const result = createDomSnapshot(this.document, this.documentId, this.revision);
    this.elements = result.elements;
    return result.snapshot;
  }

  async click(command: ClickCommand): Promise<void> {
    clickElement(this.resolve(command.index, command.revision));
  }

  async input(command: InputCommand): Promise<void> {
    inputElement(this.resolve(command.index, command.revision), command.value);
  }

  async execute(input: unknown): Promise<unknown> {
    const command = PageCommandSchema.parse(input);
    switch (command.type) {
      case "snapshot":
        return this.snapshot();
      case "click":
        await this.click(command);
        return { clicked: true };
      case "input":
        await this.input(command);
        return { input: true };
      case "pressKey":
        pressElementKey(this.resolve(command.index, command.revision), command.key);
        return { pressed: command.key };
      case "selectOption":
        selectElementOptions(this.resolve(command.index, command.revision), command.values);
        return { selected: command.values };
      case "hover":
        hoverElement(this.resolve(command.index, command.revision));
        return { hovered: true };
      case "check":
        checkElement(this.resolve(command.index, command.revision), command.checked);
        return { checked: command.checked };
      case "drag":
        dragElement(
          this.resolve(command.sourceIndex, command.revision),
          this.resolve(command.targetIndex, command.revision),
        );
        return { dragged: true };
      case "uploadFiles":
        uploadElementFiles(this.resolve(command.index, command.revision), command.files);
        return { uploaded: command.files.map(({ name }) => name) };
      case "scroll": {
        if (command.index !== undefined && command.revision !== undefined) {
          const element = this.resolve(command.index, command.revision);
          if ("scrollIntoView" in element && typeof element.scrollIntoView === "function") {
            element.scrollIntoView({ block: "center", inline: "center" });
          }
        } else {
          this.document.defaultView?.scrollBy({ left: command.x, top: command.y });
        }
        return { scrolled: true };
      }
      case "getElementText":
        return { text: elementText(this.resolve(command.index, command.revision)) };
      case "getPageText":
        return pageText(this.document, command.maxChars);
      case "wait":
        await new Promise((resolve) => setTimeout(resolve, command.milliseconds));
        return { waited: command.milliseconds };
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
      case "createUi":
        return {
          modificationId: this.modifications.createUi(
            command.ownerId,
            command.title,
            command.content,
          ),
        };
      case "cleanupModifications":
        return { removed: this.modifications.cleanup(command.ownerId) };
      case "networkLog":
        return { entries: this.network.snapshot() };
    }
  }

  private resolve(index: number, revision: number): Element {
    if (revision !== this.revision) {
      throw new PageControlError("STALE_TARGET", "The page snapshot is stale");
    }
    const element = this.elements.get(index);
    if (!element) throw new PageControlError("NOT_FOUND", "The page target index does not exist");
    if (!element.isConnected || element.ownerDocument !== this.document) {
      throw new PageControlError("STALE_TARGET", "The page target is no longer attached");
    }
    return element;
  }
}
