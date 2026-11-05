import { describe, expect, it } from "vitest";

import {
  framePointerRectToParent,
  frameWindowIndex,
  resolveFrameElement,
  shouldEnableOperationPointerForFrame,
} from "./frame-operation-pointer";

describe("frame operation pointer coordinates", () => {
  it("maps same-URL children by browser WindowProxy identity", async () => {
    // A nested document avoids Vitest's synthetic top-window global proxy.
    const host = document.createElement("iframe");
    document.body.append(host);
    const parent = host.contentDocument;
    if (!parent) throw Error("fixture parent missing");
    const first = document.createElement("iframe"),
      second = document.createElement("iframe");
    first.src = second.src = "/same";
    parent.body.append(first, second);
    try {
      if (!second.contentWindow) throw Error("fixture frame missing");
      expect(frameWindowIndex(second.contentWindow)).toBe(1);
      expect(
        await resolveFrameElement(
          parent,
          async () => 1,
          (element) => element,
        ),
      ).toBe(second);
      expect(
        await resolveFrameElement(
          parent,
          async () => 0,
          (element) => element,
        ),
      ).toBe(first);
    } finally {
      first.remove();
      second.remove();
      host.remove();
    }
  });

  it("rejects an iframe reorder even if it is reverted during the authenticated query", async () => {
    const host = document.createElement("iframe");
    document.body.append(host);
    const parent = host.contentDocument;
    if (!parent) throw Error("fixture parent missing");
    const first = document.createElement("iframe"),
      second = document.createElement("iframe");
    parent.body.append(first, second);
    try {
      expect(
        await resolveFrameElement(
          parent,
          async () => 1,
          (element) => element,
        ),
      ).toBe(second);
      expect(
        await resolveFrameElement(
          parent,
          async () => {
            parent.body.prepend(second);
            parent.body.append(second);
            return 1;
          },
          (element) => element,
        ),
      ).toBeUndefined();
      expect(
        await resolveFrameElement(
          parent,
          async () => -1,
          (element) => element,
        ),
      ).toBeUndefined();
    } finally {
      first.remove();
      second.remove();
      host.remove();
    }
  });
  it("consumes geometry before a queued microtask can replace the browsing context", async () => {
    const host = document.createElement("iframe");
    document.body.append(host);
    const parent = host.contentDocument;
    if (!parent) throw Error("fixture parent missing");
    const child = parent.createElement("iframe");
    parent.body.append(child);
    const original = child.contentWindow;
    let consumed = false;
    let consumedBeforeReplacement = false;
    try {
      const pending = resolveFrameElement(
        parent,
        async () => 0,
        (element) => {
          expect(element.contentWindow).toBe(original);
          consumed = true;
        },
      );
      queueMicrotask(() => {
        consumedBeforeReplacement = consumed;
        child.remove();
        parent.body.append(child);
      });
      await pending;
      expect(consumed).toBe(true);
      expect(consumedBeforeReplacement).toBe(true);
      expect(child.contentWindow).not.toBe(original);
    } finally {
      host.remove();
    }
  });
  it("never enables a child-frame pointer even when the shared setting is enabled", () => {
    expect(shouldEnableOperationPointerForFrame(false, true)).toBe(false);
    expect(shouldEnableOperationPointerForFrame(true, true)).toBe(true);
    expect(shouldEnableOperationPointerForFrame(true, false)).toBe(false);
  });

  it("adds the iframe offset and border at native scale", () => {
    expect(
      framePointerRectToParent(
        { left: 20, top: 30, width: 40, height: 10 },
        { width: 300, height: 200 },
        {
          left: 100,
          top: 50,
          width: 304,
          height: 204,
          offsetWidth: 304,
          offsetHeight: 204,
          clientLeft: 2,
          clientTop: 2,
          clientWidth: 300,
          clientHeight: 200,
        },
      ),
    ).toEqual({ left: 122, top: 82, width: 40, height: 10 });
  });

  it("applies iframe CSS scaling to target offset and size", () => {
    expect(
      framePointerRectToParent(
        { left: 20, top: 30, width: 40, height: 10 },
        { width: 300, height: 200 },
        {
          left: 100,
          top: 50,
          width: 456,
          height: 306,
          offsetWidth: 304,
          offsetHeight: 204,
          clientLeft: 2,
          clientTop: 2,
          clientWidth: 300,
          clientHeight: 200,
        },
      ),
    ).toEqual({ left: 133, top: 98, width: 60, height: 15 });
  });

  it("rejects non-finite and zero-sized frame geometry", () => {
    expect(
      framePointerRectToParent(
        { left: Number.NaN, top: 0, width: 10, height: 10 },
        { width: 300, height: 200 },
        {
          left: 0,
          top: 0,
          width: 300,
          height: 200,
          offsetWidth: 300,
          offsetHeight: 200,
          clientLeft: 0,
          clientTop: 0,
          clientWidth: 300,
          clientHeight: 200,
        },
      ),
    ).toBeUndefined();
  });
});
