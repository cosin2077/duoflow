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
