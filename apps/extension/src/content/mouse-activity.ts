export interface MouseActivitySegment {
  element: string;
  from: string;
  to: string;
  dwellMs: number;
}

export interface MouseActivitySnapshot {
  now: { x: number; y: number; ts: string } | null;
  hover: { x: number; y: number; element: string } | null;
  trail: { count: number; segmentCount: number; window: string | null };
  segments: MouseActivitySegment[];
  activeElements: Array<{ tag: string; text: string; count: number }>;
}

interface TrackedSegment {
  target: Element;
  tag: string;
  text: string;
  startedAt: number;
  endedAt: number;
}

const MAX_SEGMENTS = 200;
const INTERACTIVE_SELECTOR =
  'a,button,input,textarea,select,summary,label,[contenteditable],[role="button"],[role="link"],[role="tab"],[role="menuitem"],li';
const BLOCK_SELECTOR = "h1,h2,h3,h4,h5,h6,p,div,section,article,main,ul,ol";
const PRIVATE_CONTENT_SELECTOR = "input,textarea,select,[contenteditable]";

function isElement(value: EventTarget | null): value is Element {
  return value !== null && "nodeType" in value && value.nodeType === Node.ELEMENT_NODE;
}

function eventElement(event: MouseEvent): Element | null {
  for (const item of event.composedPath()) {
    if (isElement(item)) return item;
  }
  return isElement(event.target) ? event.target : null;
}

function normalizeElement(element: Element): Element | null {
  if (element.closest("[data-web-assist-root]")) return null;
  return element.closest(INTERACTIVE_SELECTOR) ?? element.closest(BLOCK_SELECTOR) ?? element;
}

function compactText(value: string): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, 60);
}

function safeElementText(element: Element): string {
  const attribute = ["aria-label", "title", "placeholder", "alt"]
    .map((name) => element.getAttribute(name) ?? "")
    .find((value) => compactText(value).length > 0);
  if (attribute !== undefined) return compactText(attribute);
  if (element.matches(PRIVATE_CONTENT_SELECTOR)) return "";
  return compactText(element.textContent ?? "");
}

function summarizeElement(element: Element): { tag: string; text: string } {
  const tag = element.tagName.toLowerCase();
  const label = safeElementText(element);
  return { tag, text: label ? `${tag} "${label}"` : tag };
}

function formatTime(timestamp: number): string {
  const value = new Date(timestamp);
  return [value.getHours(), value.getMinutes(), value.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function clampCoordinate(value: number, maximum: number | undefined): number {
  const rounded = Number.isFinite(value) ? Math.round(value) : 0;
  return Math.min(Math.max(rounded, 0), maximum ?? Number.MAX_SAFE_INTEGER);
}

export class MouseActivityTracker {
  private readonly segments: TrackedSegment[] = [];
  private readonly onPointerMove = (event: Event) => this.record(event as MouseEvent);
  private recordCount = 0;
  private lastSample: { target: Element; timestamp: number; x: number; y: number } | undefined;
  private lastPosition: { x: number; y: number } | undefined;
  private disposed = false;

  constructor(private readonly document: Document) {
    document.addEventListener("pointermove", this.onPointerMove, { passive: true });
  }

  record(event: MouseEvent): void {
    if (this.disposed) return;
    const raw = eventElement(event);
    if (raw === null) return;
    const target = normalizeElement(raw);
    if (target === null || target.ownerDocument !== this.document) return;
    const view = this.document.defaultView;
    const x = clampCoordinate(event.clientX, view?.innerWidth);
    const y = clampCoordinate(event.clientY, view?.innerHeight);
    const timestamp = Date.now();
    const last = this.lastSample;
    if (
      last?.target === target &&
      Math.abs(x - last.x) + Math.abs(y - last.y) < 12 &&
      timestamp - last.timestamp < 250
    ) {
      return;
    }
    const summary = summarizeElement(target);
    const current = this.segments.at(-1);
    if (current?.target === target) {
      current.endedAt = timestamp;
    } else {
      this.segments.push({
        target,
        tag: summary.tag,
        text: summary.text,
        startedAt: timestamp,
        endedAt: timestamp,
      });
      if (this.segments.length > MAX_SEGMENTS) this.segments.shift();
    }
    this.recordCount += 1;
    this.lastSample = { target, timestamp, x, y };
    this.lastPosition = { x, y };
  }

  snapshot(limit = 40): MouseActivitySnapshot {
    const boundedLimit = Math.min(Math.max(Math.trunc(limit) || 40, 1), MAX_SEGMENTS);
    const first = this.segments[0];
    const last = this.segments.at(-1);
    const active = new Map<string, { tag: string; text: string; count: number }>();
    for (const segment of this.segments) {
      const key = `${segment.tag}\u0000${segment.text}`;
      const existing = active.get(key);
      if (existing === undefined) {
        active.set(key, { tag: segment.tag, text: segment.text, count: 1 });
      } else {
        existing.count += 1;
      }
    }
    const position = this.lastPosition;
    return {
      now: position === undefined ? null : { ...position, ts: formatTime(Date.now()) },
      hover:
        position === undefined || last === undefined ? null : { ...position, element: last.text },
      trail: {
        count: this.recordCount,
        segmentCount: this.segments.length,
        window:
          first === undefined || last === undefined
            ? null
            : `${formatTime(first.startedAt)} -> ${formatTime(last.endedAt)}`,
      },
      segments: this.segments.slice(-boundedLimit).map((segment) => ({
        element: segment.text,
        from: formatTime(segment.startedAt),
        to: formatTime(segment.endedAt),
        dwellMs: segment.endedAt - segment.startedAt,
      })),
      activeElements: [...active.values()]
        .sort((left, right) => right.count - left.count)
        .slice(0, 8),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.document.removeEventListener("pointermove", this.onPointerMove);
    this.segments.length = 0;
    this.recordCount = 0;
    this.lastSample = undefined;
    this.lastPosition = undefined;
  }
}
