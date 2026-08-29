import {
  type ClickCommand,
  ClickCommandSchema,
  type DragCommand,
  type InputCommand,
  PageCommandSchema,
  PageControlError,
  type PageSnapshot,
} from "../features/page-control/types";
import { createTextQuoteForText } from "../features/research/text-quote";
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
import { MouseActivityTracker } from "./mouse-activity";
import { NetworkObserver } from "./network-observer";
import { PageModificationRegistry, type RunUiTool } from "./page-modifications";
import { closeSandboxVerification, verifyInSandbox } from "./sandbox-verifier";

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

function redactStorageValue(key: string, value: string) {
  const redacted = containsSensitiveTerm(key) || containsSensitiveTerm(value);
  return redacted
    ? { value: "[redacted]", redacted: true, truncated: false }
    : { value: value.slice(0, 2_000), truncated: value.length > 2_000 };
}

function storageEntries(storage: Storage) {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key !== null)
    .sort()
    .map((key) => {
      const complete = storage.getItem(key) ?? "";
      return { key, ...redactStorageValue(key, complete) };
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
  private revision = 0;
  private elements = new Map<number, Element>();
  private readonly modifications: PageModificationRegistry;
  private readonly mouseActivity: MouseActivityTracker;
  private readonly network: NetworkObserver;

  constructor(
    private readonly document: Document,
    readonly documentId: string,
    runUiTool?: RunUiTool,
  ) {
    this.modifications = new PageModificationRegistry(document, runUiTool);
    this.mouseActivity = new MouseActivityTracker(document);
    this.network = new NetworkObserver(document.defaultView?.performance ?? performance);
  }

  snapshot(): PageSnapshot {
    this.revision += 1;
    const result = createDomSnapshot(this.document, this.documentId, this.revision);
    this.elements = result.elements;
    return result.snapshot;
  }

  dispose(): void {
    this.mouseActivity.dispose();
    this.network.dispose();
  }

  async click(command: ClickCommand): Promise<void> {
    const parsed = ClickCommandSchema.parse({ type: "click", ...command });
    clickElement(this.resolve(parsed.index, parsed.revision), parsed);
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
        pressElementKey(
          command.index === undefined
            ? (this.document.activeElement ?? this.document.body)
            : this.resolve(command.index, command.revision),
          command.key,
          command.modifiers,
        );
        return { pressed: command.key };
      case "selectOption":
        selectElementOptions(this.resolve(command.index, command.revision), command.values);
        return { selected: command.values };
      case "hover":
        hoverElement(this.resolve(command.index, command.revision));
        return { hovered: true };
      case "check":
        return {
          checked: checkElement(this.resolve(command.index, command.revision), command.checked),
        };
      case "drag":
        this.drag(command);
        return { dragged: true };
      case "uploadFiles":
        uploadElementFiles(this.resolve(command.index, command.revision), command.files);
        return { uploaded: command.files.map(({ name }) => name) };
      case "scroll": {
        if (command.index !== undefined) {
          const element = this.resolve(command.index, command.revision);
          if ("scrollIntoView" in element && typeof element.scrollIntoView === "function") {
            element.scrollIntoView({ block: "center", inline: "center" });
          }
        } else if (command.direction === "top") {
          this.document.defaultView?.scrollTo({ top: 0, behavior: "smooth" });
        } else if (command.direction === "bottom") {
          this.document.defaultView?.scrollTo({
            top: this.document.documentElement.scrollHeight,
            behavior: "smooth",
          });
        } else if (command.direction) {
          const amount = this.document.defaultView?.innerHeight ?? 0;
          this.document.defaultView?.scrollBy({
            top: amount * (command.direction === "up" ? -0.8 : 0.8),
            behavior: "smooth",
          });
        } else {
          this.document.defaultView?.scrollBy({ left: command.x, top: command.y });
        }
        return { scrolled: true };
      }
      case "getElementText":
        return { text: elementText(this.resolve(command.index, command.revision)) };
      case "getElementRect": {
        const rect = this.resolve(command.index, command.revision).getBoundingClientRect();
        return {
          x: rect.left + (this.document.defaultView?.scrollX ?? 0),
          y: rect.top + (this.document.defaultView?.scrollY ?? 0),
          width: rect.width,
          height: rect.height,
        };
      }
      case "getPageText":
        return pageText(this.document, command.maxChars);
      case "getMouseActivity":
        return this.mouseActivity.snapshot(command.limit);
      case "resolveTextQuote":
        return createTextQuoteForText(command.text, this.document.body);
      case "wait":
        await new Promise((resolve) => setTimeout(resolve, command.milliseconds));
        return { waited: command.milliseconds };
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
          if (!element || !isVisible(element)) return false;
          return !("disabled" in element && Boolean(element.disabled));
        };
        while (!matches() && Date.now() - started < command.timeout) {
          await new Promise((resolve) => setTimeout(resolve, command.poll));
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
          const entries = storageEntries(storage);
          return { area: command.area, count: entries.length, entries };
        }
        if (command.action === "get") {
          const key = command.key ?? "";
          const value = storage.getItem(key);
          const exposed = value === null ? { value: null } : redactStorageValue(key, value);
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
          ),
        };
      }
      case "cleanupModifications":
        return { removed: this.modifications.cleanup(command.ownerId) };
      case "networkLog":
        if (command.action === "clear") return this.network.snapshot({ clear: true });
        return this.network.snapshot({
          ...(command.entryType === undefined ? {} : { type: command.entryType }),
          limit: command.limit,
        });
      case "verifyCode":
        return verifyInSandbox(this.document, {
          kind: command.kind,
          source: command.source,
          timeout: command.timeout,
          visual: command.visual,
          ...(command.width === undefined ? {} : { width: command.width }),
          ...(command.height === undefined ? {} : { height: command.height }),
        });
      case "closeVerification":
        return { closed: closeSandboxVerification(this.document, command.id) };
    }
  }

  private drag(command: DragCommand): void {
    const source = this.resolve(command.sourceIndex, command.revision);
    if (command.targetIndex !== undefined) {
      dragElement(source, this.resolve(command.targetIndex, command.revision), command.mode);
      return;
    }
    const bounds = source.getBoundingClientRect();
    const target = this.document.elementFromPoint?.(
      bounds.left + bounds.width / 2 + command.deltaX,
      bounds.top + bounds.height / 2 + command.deltaY,
    );
    if (!target) throw new PageControlError("NOT_FOUND", "The drag destination is unavailable");
    dragElement(source, target, command.mode);
  }

  private resolve(index: number, revision?: number): Element {
    if (revision !== undefined && revision !== this.revision) {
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
