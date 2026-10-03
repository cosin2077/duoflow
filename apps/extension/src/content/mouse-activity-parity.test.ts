import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type MouseActivitySnapshot, MouseActivityTracker } from "./mouse-activity";

const upstreamSource = await readFile(
  resolve(
    import.meta.dirname,
    "../../../../../web-assist-server/userscript/tampermonkey.web-assist.js",
  ),
  "utf8",
);
const upstreamStartupMarker = "\n  // ---------- J. 启动 ----------";

interface UpstreamMouseActivityApi {
  mousemove(event: MouseEvent): void;
  mouseover(event: MouseEvent): void;
  read(args?: { limit?: number }): Promise<Record<string, unknown>>;
}

interface UpstreamMouseActivityWindow {
  __mouseActivityParity?: UpstreamMouseActivityApi;
  TextEncoder: typeof TextEncoder;
  TextDecoder: typeof TextDecoder;
  structuredClone: typeof structuredClone;
  indexedDB: IDBFactory;
  GM_getValue: (key: string, fallback?: unknown) => unknown;
  GM_setValue: (key: string, value: unknown) => void;
  GM_deleteValue: (key: string) => void;
  GM_listValues: () => string[];
  GM_xmlhttpRequest: () => { abort(): void };
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (handle: number) => void;
  HTMLElement: { prototype: { scrollIntoView: () => void } };
  eval: (source: string) => void;
  setTimeout: (callback: () => void, delay?: number) => number;
  clearTimeout: (handle: number) => void;
  close: () => void;
  document: Document;
  MouseEvent: typeof MouseEvent;
}

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { url: string; runScripts: "outside-only"; pretendToBeVisual: boolean },
  ) => { window: UpstreamMouseActivityWindow };
};

function createUpstreamMouseActivityHarness(): {
  api: UpstreamMouseActivityApi;
  document: Document;
  MouseEvent: typeof MouseEvent;
  close: () => void;
} {
  const marker = upstreamSource.indexOf(upstreamStartupMarker);
  if (marker < 0) throw new Error("上游启动标记不存在");
  const storage = new Map<string, unknown>();
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://mouse-activity.test/page",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const window = dom.window;
  Object.assign(window, {
    TextEncoder,
    TextDecoder,
    structuredClone,
    indexedDB: new IDBFactory(),
    GM_getValue: (key: string, fallback?: unknown) =>
      structuredClone(storage.has(key) ? storage.get(key) : fallback),
    GM_setValue: (key: string, value: unknown) => storage.set(key, structuredClone(value)),
    GM_deleteValue: (key: string) => storage.delete(key),
    GM_listValues: () => [...storage.keys()],
    GM_xmlhttpRequest: () => ({ abort() {} }),
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(Date.now()), 0),
    cancelAnimationFrame: (handle: number) => window.clearTimeout(handle),
  });
  Object.defineProperty(window, "crypto", { value: webcrypto });
  Object.defineProperty(window, "Date", { value: Date });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.eval(`${upstreamSource.slice(0, marker)}
    GLOBAL.__mouseActivityParity = {
      mousemove: (event) => {
        lastMousePos = { x: event.clientX, y: event.clientY };
        const idle = Date.now() - trailLast.ts;
        if (idle > 5000 && Math.abs(event.clientX - trailLast.x) + Math.abs(event.clientY - trailLast.y) > 40) {
          recordMouseTrail(event.clientX, event.clientY, trailLast.el);
        }
      },
      mouseover: (event) => {
        const element = event.target && event.target.nodeType === 1 ? event.target : null;
        if (element) recordMouseTrail(event.clientX, event.clientY, element);
      },
      read: (args) => TOOL_IMPL.get_mouse_activity(args),
    };
  })();`);
  const api = window.__mouseActivityParity;
  if (!api) throw new Error("上游鼠标活动 API 未初始化");
  return {
    api,
    document: window.document,
    MouseEvent: window.MouseEvent,
    close: () => window.close(),
  };
}

function commonSnapshot(value: Record<string, unknown> | MouseActivitySnapshot) {
  const snapshot = value as MouseActivitySnapshot & {
    trail: MouseActivitySnapshot["trail"] & { segmentCount?: number };
  };
  return {
    now: snapshot.now,
    hover: snapshot.hover,
    trail: {
      count: snapshot.trail.count,
      window: snapshot.trail.window?.replace(" -> ", " → ") ?? null,
    },
    segments: snapshot.segments,
    activeElements: snapshot.activeElements,
  };
}

function dispatch(
  harness: ReturnType<typeof createUpstreamMouseActivityHarness>,
  type: "mousemove" | "mouseover",
  target: Element,
  x: number,
  y: number,
): void {
  target.dispatchEvent(
    new harness.MouseEvent(type, {
      bubbles: true,
      composed: true,
      view: harness.document.defaultView,
      clientX: x,
      clientY: y,
    }),
  );
}

describe("MouseActivityTracker 上游行为差分", () => {
  let close: (() => void) | undefined;

  afterEach(() => {
    vi.useRealTimers();
    close?.();
    close = undefined;
  });

  it("对同一页面事件给出相同的位置、hover、轨迹段和活跃元素", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T03:00:00.000Z"));
    const harness = createUpstreamMouseActivityHarness();
    close = harness.close;
    harness.document.body.innerHTML =
      '<button aria-label="Save draft"></button><a aria-label="Open report" href="#report"></a>';
    harness.document.addEventListener("mousemove", harness.api.mousemove);
    harness.document.addEventListener("mouseover", harness.api.mouseover);
    const tracker = new MouseActivityTracker(harness.document);
    const button = harness.document.querySelector("button");
    const link = harness.document.querySelector("a");
    if (!button || !link) throw new Error("鼠标活动 fixture 元素缺失");

    dispatch(harness, "mouseover", button, 8, 12);
    dispatch(harness, "mousemove", button, 8, 12);
    vi.advanceTimersByTime(100);
    dispatch(harness, "mousemove", button, 12, 15);
    vi.advanceTimersByTime(150);
    dispatch(harness, "mousemove", button, 40, 50);
    vi.advanceTimersByTime(25);
    dispatch(harness, "mouseover", link, 80, 90);
    dispatch(harness, "mousemove", link, 80, 90);
    vi.advanceTimersByTime(5_001);
    dispatch(harness, "mousemove", link, 140, 150);

    const upstream = await harness.api.read({ limit: 10 });
    const extension = tracker.snapshot(10);
    expect(commonSnapshot(upstream)).toEqual(commonSnapshot(extension));
    expect(extension.trail.segmentCount).toBe(2);
    expect(extension.trail.count).toBe(3);
    tracker.dispose();
  });

  it("对相同 limit 保持段数裁剪和最近活跃元素排序", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T03:05:00.000Z"));
    const harness = createUpstreamMouseActivityHarness();
    close = harness.close;
    harness.document.body.innerHTML = [
      '<button aria-label="First"></button>',
      '<button aria-label="Second"></button>',
      '<a aria-label="Third" href="#third"></a>',
    ].join("");
    harness.document.addEventListener("mousemove", harness.api.mousemove);
    harness.document.addEventListener("mouseover", harness.api.mouseover);
    const tracker = new MouseActivityTracker(harness.document);
    const targets = [...harness.document.querySelectorAll("button, a")];
    for (let index = 0; index < 12; index += 1) {
      const target = targets[index % targets.length];
      if (!target) throw new Error("鼠标活动 fixture 元素缺失");
      const x = index * 20;
      dispatch(harness, "mouseover", target, x, x);
      dispatch(harness, "mousemove", target, x, x);
      vi.advanceTimersByTime(300);
    }

    const upstream = await harness.api.read({ limit: 4 });
    const extension = tracker.snapshot(4);
    expect(commonSnapshot(upstream)).toEqual(commonSnapshot(extension));
    expect(extension.segments).toHaveLength(4);
    expect(extension.activeElements).toEqual([
      { tag: "button", text: 'button "First"', count: 4 },
      { tag: "button", text: 'button "Second"', count: 4 },
      { tag: "a", text: 'a "Third"', count: 4 },
    ]);
    tracker.dispose();
  });
});
