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
  key: string;
  tag: string;
  text: string;
  startedAt: number;
  endedAt: number;
}

interface TrackedSample {
  key: string;
  tag: string;
  text: string;
  timestamp: number;
  x: number;
  y: number;
}

const MAX_TRAIL_SAMPLES = 10_000;
const MAX_SNAPSHOT_SEGMENTS = 200;
const MIN_SNAPSHOT_SAMPLE_WINDOW = 200;
const INTERACTIVE_SELECTOR =
  'a,button,input,textarea,select,summary,label,[contenteditable],[role="button"],[role="link"],[role="tab"],[role="menuitem"],li';
const BLOCK_SELECTOR = "h1,h2,h3,h4,h5,h6,p,div,section,article,main,ul,ol";
const PRIVATE_CONTENT_SELECTOR = "input,textarea,select,[contenteditable]";

function isElement(value: EventTarget | null): value is Element {
  return value !== null && "nodeType" in value && value.nodeType === Node.ELEMENT_NODE;
}

function eventElement(event: MouseEvent): Element | null {
  const path = event.composedPath();
  if (path.some((item) => isElement(item) && item.matches(".wa-root, [data-duoflow-root]"))) {
    return null;
  }
  for (const item of path) {
    if (isElement(item)) return item;
  }
  return isElement(event.target) ? event.target : null;
}

function normalizeElement(element: Element): Element | null {
  if (element.closest(".wa-root, [data-duoflow-root]")) return null;
  return element.closest(INTERACTIVE_SELECTOR) ?? element.closest(BLOCK_SELECTOR) ?? element;
}

function compactText(value: string): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, 60);
}

function boundedElementText(element: Element, maxChars = 120): string {
  const doc = element.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function") {
    return (element.textContent ?? "").slice(0, maxChars);
  }
  const walker = doc.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  let out = "";
  let nodes = 0;
  for (
    let node = walker.nextNode();
    node && nodes < 16 && out.length < maxChars;
    node = walker.nextNode()
  ) {
    nodes += 1;
    const raw = node.nodeValue;
    if (raw) out += raw;
  }
  return out;
}

function safeElementText(element: Element): string {
  const attribute = ["aria-label", "title", "placeholder", "alt"]
    .map((name) => element.getAttribute(name) ?? "")
    .find((value) => compactText(value).length > 0);
  if (attribute !== undefined) return compactText(attribute);
  if (element.matches(PRIVATE_CONTENT_SELECTOR)) return "";
  return compactText(boundedElementText(element, 120));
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
  private readonly samples: TrackedSample[] = [];
  private readonly onMouseMove = (event: Event) => this.trackMouseMove(event as MouseEvent);
  private readonly onMouseOver = (event: Event) => this.record(event as MouseEvent);
  private lastSample: { key: string; timestamp: number; x: number; y: number } | undefined;
  private lastSampleTarget: Element | undefined;
  private lastPosition: { x: number; y: number } | undefined;
  private disposed = false;

  constructor(private readonly document: Document) {
    document.addEventListener("mousemove", this.onMouseMove, { passive: true });
    document.addEventListener("mouseover", this.onMouseOver, { passive: true });
  }

  private trackMouseMove(event: MouseEvent): void {
    if (this.disposed) return;
    const position = this.position(event);
    this.lastPosition = position;
    const last = this.lastSample;
    if (
      this.lastSampleTarget === undefined ||
      last === undefined ||
      Date.now() - last.timestamp <= 5_000 ||
      Math.abs(position.x - last.x) + Math.abs(position.y - last.y) <= 40
    ) {
      return;
    }
    if (
      event
        .composedPath()
        .some((item) => isElement(item) && item.matches(".wa-root, [data-duoflow-root]"))
    ) {
      return;
    }
    this.record(event, this.lastSampleTarget);
  }

  private position(event: MouseEvent): { x: number; y: number } {
    const view = this.document.defaultView;
    return {
      x: clampCoordinate(event.clientX, view?.innerWidth),
      y: clampCoordinate(event.clientY, view?.innerHeight),
    };
  }

  private record(event: MouseEvent, explicitTarget?: Element): void {
    if (this.disposed) return;
    const { x, y } = this.position(event);
    const timestamp = Date.now();
    const last = this.lastSample;
    const raw = explicitTarget ?? eventElement(event);
    if (raw === null || raw === undefined) return;
    const target = normalizeElement(raw);
    if (target === null || target.ownerDocument !== this.document) return;
    if (
      target === this.lastSampleTarget &&
      last !== undefined &&
      Math.abs(x - last.x) + Math.abs(y - last.y) < 12 &&
      timestamp - last.timestamp < 250
    ) {
      return;
    }
    const summary = summarizeElement(target);
    const key = `${summary.tag}|${summary.text}`;
    if (
      last?.key === key &&
      Math.abs(x - last.x) + Math.abs(y - last.y) < 12 &&
      timestamp - last.timestamp < 250
    ) {
      return;
    }
    this.samples.push({ key, ...summary, timestamp, x, y });
    if (this.samples.length > MAX_TRAIL_SAMPLES) {
      this.samples.splice(0, this.samples.length - MAX_TRAIL_SAMPLES);
    }
    this.lastSample = { key, timestamp, x, y };
    this.lastSampleTarget = target;
  }

  snapshot(limit = 40): MouseActivitySnapshot {
    const boundedLimit = Math.min(Math.max(Math.trunc(limit) || 40, 1), MAX_SNAPSHOT_SEGMENTS);
    const recentSamples = this.samples.slice(
      -Math.max(boundedLimit * 4, MIN_SNAPSHOT_SAMPLE_WINDOW),
    );
    const recentSegments: TrackedSegment[] = [];
    let segmentCount = 0;
    for (const [index, sample] of this.samples.entries()) {
      if (index === 0 || sample.key !== this.samples[index - 1]?.key) segmentCount += 1;
    }
    for (const sample of recentSamples) {
      const current = recentSegments.at(-1);
      if (current?.key === sample.key) {
        current.endedAt = sample.timestamp;
      } else {
        recentSegments.push({
          key: sample.key,
          tag: sample.tag,
          text: sample.text,
          startedAt: sample.timestamp,
          endedAt: sample.timestamp,
        });
      }
    }
    const first = this.samples[0];
    const last = this.samples.at(-1);
    const active = new Map<string, { tag: string; text: string; count: number }>();
    for (const segment of recentSegments) {
      const existing = active.get(segment.key);
      if (existing === undefined) {
        active.set(segment.key, { tag: segment.tag, text: segment.text, count: 1 });
      } else {
        existing.count += 1;
      }
    }
    const position = this.lastPosition;
    return {
      now: position === undefined ? null : { ...position, ts: formatTime(Date.now()) },
      hover: last === undefined ? null : { x: last.x, y: last.y, element: last.text },
      trail: {
        count: this.samples.length,
        segmentCount,
        window:
          first === undefined || last === undefined || first === last
            ? null
            : `${formatTime(first.timestamp)} -> ${formatTime(last.timestamp)}`,
      },
      segments: recentSegments.slice(-boundedLimit).map((segment) => ({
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
    this.document.removeEventListener("mousemove", this.onMouseMove);
    this.document.removeEventListener("mouseover", this.onMouseOver);
    this.samples.length = 0;
    this.lastSample = undefined;
    this.lastSampleTarget = undefined;
    this.lastPosition = undefined;
  }
}
