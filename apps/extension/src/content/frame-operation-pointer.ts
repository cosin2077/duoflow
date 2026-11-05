export interface FrameOperationPointerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FrameOperationPointerViewport {
  width: number;
  height: number;
}

export interface FrameOperationPointerBox extends FrameOperationPointerRect {
  offsetWidth: number;
  offsetHeight: number;
  clientLeft: number;
  clientTop: number;
  clientWidth: number;
  clientHeight: number;
}

/** WindowProxy indexed access is browser-provided and works across origins. */
export function frameWindowIndex(view: Window): number | undefined {
  try {
    for (let index = 0; index < view.parent.length; index += 1) {
      if (view.parent[index] === view) return index;
    }
  } catch {
    /* Detached frames cannot establish a current parent identity. */
  }
  return undefined;
}

/** Resolve a browser-authenticated child against a stable local frame-tree snapshot. */
export async function resolveFrameElement<T>(
  document: Document,
  queryIndex: () => Promise<unknown>,
  consume: (element: HTMLIFrameElement | HTMLFrameElement) => T,
): Promise<T | undefined> {
  const view = document.defaultView;
  if (!view) return undefined;
  const frames = [
    ...document.querySelectorAll<HTMLIFrameElement | HTMLFrameElement>("iframe,frame"),
  ].map((element) => ({ element, proxy: element.contentWindow }));
  const proxies = Array.from({ length: view.length }, (_, index) => view[index]);
  let changed = false;
  const inspect = (records: MutationRecord[]) => {
    changed ||= records.some(
      (record) =>
        (record.type === "attributes" && (record.target as Element).matches("iframe,frame")) ||
        [...record.addedNodes, ...record.removedNodes].some(
          (node) =>
            node.nodeType === 1 &&
            ((node as Element).matches("iframe,frame") ||
              (node as Element).querySelector("iframe,frame") !== null),
        ),
    );
  };
  const observer = new MutationObserver(inspect);
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "srcdoc"],
  });
  try {
    const index = await queryIndex();
    inspect(observer.takeRecords());
    if (
      changed ||
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= proxies.length ||
      proxies.length !== view.length ||
      proxies.some((proxy, position) => proxy !== view[position])
    )
      return undefined;
    const frame = frames.find(
      ({ element, proxy }) =>
        proxy === proxies[index] && element.isConnected && element.contentWindow === proxy,
    )?.element;
    // Consume the verified proxy synchronously, while the frame-tree observation
    // is still active. Returning an element across another microtask would let a
    // page remove/reinsert it and replace its browsing context before consumption.
    return frame ? consume(frame) : undefined;
  } finally {
    observer.disconnect();
  }
}

/** Only the top document owns a rendered pointer; children forward authenticated actions. */
export function shouldEnableOperationPointerForFrame(
  topDocument: boolean,
  setting: boolean,
): boolean {
  return topDocument && setting;
}

/** Map a child-frame client rect into its parent's viewport, including iframe border and CSS scale. */
export function framePointerRectToParent(
  rect: FrameOperationPointerRect,
  viewport: FrameOperationPointerViewport,
  frame: FrameOperationPointerBox,
): FrameOperationPointerRect | undefined {
  if (
    ![
      rect.left,
      rect.top,
      rect.width,
      rect.height,
      viewport.width,
      viewport.height,
      frame.left,
      frame.top,
      frame.width,
      frame.height,
      frame.offsetWidth,
      frame.offsetHeight,
      frame.clientLeft,
      frame.clientTop,
      frame.clientWidth,
      frame.clientHeight,
    ].every(Number.isFinite) ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    frame.width <= 0 ||
    frame.height <= 0 ||
    frame.offsetWidth <= 0 ||
    frame.offsetHeight <= 0 ||
    frame.clientWidth <= 0 ||
    frame.clientHeight <= 0
  ) {
    return undefined;
  }
  const boxScaleX = frame.width / frame.offsetWidth;
  const boxScaleY = frame.height / frame.offsetHeight;
  const scaleX = (frame.clientWidth * boxScaleX) / viewport.width;
  const scaleY = (frame.clientHeight * boxScaleY) / viewport.height;
  return {
    left: frame.left + frame.clientLeft * boxScaleX + rect.left * scaleX,
    top: frame.top + frame.clientTop * boxScaleY + rect.top * scaleY,
    width: rect.width * scaleX,
    height: rect.height * scaleY,
  };
}
