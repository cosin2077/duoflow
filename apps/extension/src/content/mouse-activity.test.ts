import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MouseActivityTracker } from "./mouse-activity";

function append(document: Document, html: string): HTMLElement {
  document.body.innerHTML = html;
  const element = document.body.firstElementChild;
  if (!(element instanceof HTMLElement)) throw new Error("fixture element is missing");
  return element;
}

function mouseEvent(target: Element, type: "mousemove" | "mouseover", x: number, y: number): void {
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      composed: true,
      clientX: x,
      clientY: y,
    }),
  );
}

function move(target: Element, x: number, y: number): void {
  mouseEvent(target, "mouseover", x, y);
  mouseEvent(target, "mousemove", x, y);
}

describe("MouseActivityTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-27T03:00:00.000Z"));
    document.body.innerHTML = "";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("merges adjacent movement over the same semantic element", () => {
    const button = append(document, '<button aria-label="Save draft"><span>icon</span></button>');
    const tracker = new MouseActivityTracker(document);

    move(button.querySelector("span") ?? button, 10.2, 20.8);
    vi.advanceTimersByTime(300);
    move(button, 40.4, 60.6);

    expect(tracker.snapshot(40)).toMatchObject({
      trail: { count: 2 },
      hover: { x: 40, y: 61, element: 'button "Save draft"' },
      segments: [
        {
          element: 'button "Save draft"',
          dwellMs: 300,
        },
      ],
      activeElements: [{ tag: "button", text: 'button "Save draft"', count: 1 }],
    });
  });

  it("creates a new segment when movement crosses semantic elements", () => {
    document.body.innerHTML = '<button aria-label="Previous"></button><a href="#next">Next</a>';
    const button = document.querySelector("button");
    const link = document.querySelector("a");
    if (!button || !link) throw new Error("fixture elements are missing");
    const tracker = new MouseActivityTracker(document);

    move(button, 1, 2);
    vi.advanceTimersByTime(25);
    move(link, 3, 4);

    expect(tracker.snapshot(40).segments).toEqual([
      expect.objectContaining({ element: 'button "Previous"', dwellMs: 0 }),
      expect.objectContaining({ element: 'a "Next"', dwellMs: 0 }),
    ]);
  });

  it("samples element changes on mouseover and only adds same-element fallback after an idle move", () => {
    const first = append(document, '<button aria-label="First"></button>');
    const second = document.createElement("button");
    second.setAttribute("aria-label", "Second");
    document.body.append(second);
    const tracker = new MouseActivityTracker(document);

    mouseEvent(first, "mouseover", 5, 5);
    mouseEvent(first, "mousemove", 70, 70);
    expect(tracker.snapshot(40).trail.count).toBe(1);

    mouseEvent(second, "mouseover", 75, 75);
    expect(tracker.snapshot(40).segments.map(({ element }) => element)).toEqual([
      'button "First"',
      'button "Second"',
    ]);

    vi.advanceTimersByTime(5_001);
    mouseEvent(second, "mousemove", 130, 130);
    expect(tracker.snapshot(40).trail.count).toBe(3);
    expect(tracker.snapshot(40).segments.at(-1)).toMatchObject({
      element: 'button "Second"',
      dwellMs: 5_001,
    });
  });

  it("applies the upstream 200-sample minimum window and the requested segment limit", () => {
    const tracker = new MouseActivityTracker(document);
    for (let index = 0; index < 205; index += 1) {
      const element = document.createElement("button");
      element.setAttribute("aria-label", `Item ${index}`);
      document.body.append(element);
      move(element, index, index);
      vi.advanceTimersByTime(1);
    }

    const snapshot = tracker.snapshot(3);
    expect(snapshot.trail).toMatchObject({ count: 205, segmentCount: 205 });
    expect(snapshot.segments).toHaveLength(3);
    expect(snapshot.segments.map(({ element }) => element)).toEqual([
      'button "Item 202"',
      'button "Item 203"',
      'button "Item 204"',
    ]);
    expect(tracker.snapshot(500).segments).toHaveLength(200);
  });

  it("keeps a bounded 10000-sample trail while merging adjacent semantic segments", () => {
    const button = append(document, '<button aria-label="Page action"></button>');
    const tracker = new MouseActivityTracker(document);
    for (let index = 0; index < 10_005; index += 1) {
      move(button, (index % 80) * 12, 8);
      vi.advanceTimersByTime(1);
    }

    expect(tracker.snapshot(40).trail).toMatchObject({ count: 10_000, segmentCount: 1 });
    expect(tracker.snapshot(40).segments).toHaveLength(1);
  });

  it("never exposes password, form, or editable values", () => {
    document.body.innerHTML = [
      '<input type="password" aria-label="Account password" value="secret-password">',
      '<textarea aria-label="Private note">secret-note</textarea>',
      '<div contenteditable="true" aria-label="Message editor">secret-draft</div>',
    ].join("");
    const tracker = new MouseActivityTracker(document);
    for (const element of document.body.children) move(element, 10, 10);

    const serialized = JSON.stringify(tracker.snapshot(40));
    expect(serialized).toContain("Account password");
    expect(serialized).toContain("Private note");
    expect(serialized).toContain("Message editor");
    expect(serialized).not.toContain("secret-password");
    expect(serialized).not.toContain("secret-note");
    expect(serialized).not.toContain("secret-draft");
  });

  it("uses the composed Shadow DOM target instead of the host label", () => {
    const host = append(document, '<div aria-label="Outer host"></div>');
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = '<button aria-label="Shadow action"><span>icon</span></button>';
    const inner = shadow.querySelector("span");
    if (!inner) throw new Error("shadow fixture is missing");
    const tracker = new MouseActivityTracker(document);

    move(inner, 8, 9);

    expect(tracker.snapshot(40).segments).toEqual([
      expect.objectContaining({ element: 'button "Shadow action"' }),
    ]);
  });

  it("ignores events from the Web Assist light and shadow roots", () => {
    const lightRoot = append(
      document,
      "<div data-web-assist-root><button>Extension light button</button></div>",
    );
    const lightButton = lightRoot.querySelector("button");
    if (!lightButton) throw new Error("light DOM button is missing");
    const shadowRoot = append(document, "<div></div>").attachShadow({ mode: "open" });
    shadowRoot.innerHTML = '<div class="wa-root"><button>Extension shadow button</button></div>';
    const shadowButton = shadowRoot.querySelector("button");
    if (!shadowButton) throw new Error("shadow DOM button is missing");
    const tracker = new MouseActivityTracker(document);

    move(lightButton, 10, 10);
    move(shadowButton, 20, 20);
    vi.advanceTimersByTime(5_001);
    mouseEvent(shadowButton, "mousemove", 30, 30);

    expect(tracker.snapshot(40)).toMatchObject({
      now: { x: 30, y: 30 },
      hover: null,
      trail: { count: 0, segmentCount: 0 },
      segments: [],
    });
  });

  it("removes its listener and clears document memory on dispose", () => {
    const button = append(document, "<button>Before dispose</button>");
    const tracker = new MouseActivityTracker(document);
    move(button, 1, 1);

    tracker.dispose();
    move(button, 2, 2);

    expect(tracker.snapshot(40)).toMatchObject({
      now: null,
      hover: null,
      trail: { count: 0, segmentCount: 0, window: null },
      segments: [],
      activeElements: [],
    });
  });

  it("does not share activity between Document instances", () => {
    const first = document.implementation.createHTMLDocument("first");
    const second = document.implementation.createHTMLDocument("second");
    const firstButton = first.createElement("button");
    firstButton.textContent = "First";
    first.body.append(firstButton);
    const firstTracker = new MouseActivityTracker(first);
    const secondTracker = new MouseActivityTracker(second);

    move(firstButton, 7, 8);

    expect(firstTracker.snapshot(40).segments).toHaveLength(1);
    expect(secondTracker.snapshot(40).segments).toHaveLength(0);
  });
});
